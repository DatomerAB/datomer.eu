import { enqueueDeliveryStatement, sendDelivery } from './delivery.js'
import { resolveSigner } from './signers.js'
import { fetchCheckoutPriceIds, verifyStripeSignature } from './stripe.js'

const CHECKOUT_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
])
const RENEWAL_EVENT = 'invoice.paid'
const DAY_MS = 24 * 60 * 60 * 1000
const GRACE_DAYS = 3
const INTERVAL_DAYS = { monthly: 31, yearly: 366 }
const ISSUER = 'stripe-webhook'
const ISSUER_ROLE = 'system'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

// Deterministic UUIDv8 so Stripe retries map to the same IDs and admin routes accept them.
export async function deterministicUuid(name) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`datomer-tools-license:${name}`)
  )
  const hex = toHex(digest).slice(0, 32).split('')
  hex[12] = '8'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function isUniqueViolation(error) {
  return /UNIQUE constraint failed/i.test(String(error?.message || error))
}

function validUntilFor(offer, now) {
  if (offer.purchase_type === 'perpetual') return null
  if (offer.purchase_type === 'recurring' && INTERVAL_DAYS[offer.interval]) {
    return new Date(now + (INTERVAL_DAYS[offer.interval] + GRACE_DAYS) * DAY_MS).toISOString()
  }
  if (offer.purchase_type === 'fixed_term' && Number.isInteger(offer.duration_days)) {
    return new Date(now + offer.duration_days * DAY_MS).toISOString()
  }
  return undefined
}

async function findToolsOffersByPriceIds(db, priceIds) {
  const offers = []
  for (const priceId of new Set(priceIds)) {
    const offer = await db.prepare(`
      SELECT o.product_id, o.tier_revision_id, o.purchase_type, o.interval, o.duration_days,
             t.tier_id, t.revision, t.available, t.entitlements_json,
             p.status AS product_status
      FROM license_offers AS o
      JOIN license_tier_revisions AS t ON t.tier_revision_id = o.tier_revision_id
      JOIN license_products AS p ON p.product_id = o.product_id
      WHERE o.stripe_price_id = ? AND o.status = 'active' AND p.signing_key_set = 'tools'
      ORDER BY o.revision DESC
      LIMIT 1
    `).bind(priceId).first()
    if (offer) offers.push(offer)
  }
  return offers
}

function auditStatement(db, licenseId, action, createdAt) {
  return db.prepare(`
    INSERT INTO license_admin_audit (
      license_id, actor_email, actor_role, action, entity_type, entity_id, reason, created_at
    ) VALUES (?, ?, ?, ?, 'license', ?, NULL, ?)
  `).bind(licenseId, ISSUER, ISSUER_ROLE, action, licenseId, createdAt)
}

async function handleCheckout(event, env, { fetchImpl, now }) {
  const session = event.data?.object
  if (!session || typeof session.id !== 'string' || !session.id.startsWith('cs_')) {
    return { response: json({ error: 'Invalid checkout session' }, 400) }
  }
  if (session.payment_status !== 'paid') {
    return { response: json({ received: true, handled: false }) }
  }

  const db = env.LICENSE_DB
  const existing = await db.prepare(`
    SELECT license_id FROM stripe_checkout_licenses WHERE checkout_session_id = ?
  `).bind(session.id).first()
  if (existing) return { response: json({ received: true, duplicate: true }) }

  let priceIds
  try {
    priceIds = await fetchCheckoutPriceIds(session.id, env.STRIPE_SECRET_KEY, fetchImpl)
  } catch (error) {
    console.error('[stripe-webhook] line items unavailable:', error.message)
    return { response: json({ error: 'Line items unavailable' }, 500) }
  }

  // Prices that are not tools offers (for example Pär or website services) are ignored.
  // Sessions explicitly marked as tools are retried instead, so a catalog gap never drops a paid order.
  const markedAsTools = session.metadata?.datomer_product_line === 'tools'
  const offers = await findToolsOffersByPriceIds(db, priceIds)
  if (offers.length === 0) {
    if (markedAsTools) {
      console.error('[stripe-webhook] tools session has no matching offer; Stripe will retry:', session.id)
      return { response: json({ error: 'No tools offer for this purchase yet' }, 500) }
    }
    return { response: json({ received: true, handled: false, reason: 'not_a_tools_purchase' }) }
  }
  const offer = offers[0]
  const validUntil = validUntilFor(offer, now)
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : null
  if (
    offers.length !== 1 || offer.available !== 1 || offer.product_status !== 'active'
    || validUntil === undefined
    || (offer.purchase_type === 'recurring' && !subscriptionId)
  ) {
    console.error('[stripe-webhook] paid session has no single valid tools offer:', session.id)
    if (markedAsTools) {
      return { response: json({ error: 'Tools purchase cannot be mapped yet' }, 500) }
    }
    return { response: json({ received: true, handled: false, reason: 'unmapped' }) }
  }

  const createdAt = new Date(now).toISOString()
  const subject = typeof session.customer === 'string' && session.customer
    ? `stripe:${session.customer}`
    : `stripe-session:${session.id}`
  const licenseId = await deterministicUuid(`checkout:${session.id}`)
  const deliveryKey = `checkout:${session.id}`
  const deliveryId = await deterministicUuid(`delivery:${deliveryKey}`)

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO license_records (
          license_id, product_id, subject, tier_id, tier_revision, tier_revision_id,
          entitlements_json, valid_from, valid_until, issued_by, issued_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
      `).bind(
        licenseId, offer.product_id, subject, offer.tier_id, offer.revision,
        offer.tier_revision_id, offer.entitlements_json, createdAt, validUntil,
        ISSUER, createdAt
      ),
      auditStatement(db, licenseId, 'issue', createdAt),
      db.prepare(`
        INSERT INTO stripe_checkout_licenses (
          checkout_session_id, event_id, license_id, stripe_subscription_id, created_at
        ) VALUES (?, ?, ?, ?, ?)
      `).bind(session.id, event.id, licenseId, subscriptionId, createdAt),
      enqueueDeliveryStatement(db, {
        deliveryId,
        deliveryKey,
        licenseId,
        reason: 'purchase',
        recipientEmail: session.customer_details?.email,
        createdAt,
      }),
    ])
  } catch (error) {
    if (isUniqueViolation(error)) return { response: json({ received: true, duplicate: true }) }
    throw error
  }

  return { response: json({ received: true, handled: true }), deliveryId }
}

function invoiceSubscriptionId(invoice) {
  if (typeof invoice.subscription === 'string') return invoice.subscription
  const nested = invoice.parent?.subscription_details?.subscription
  return typeof nested === 'string' ? nested : null
}

function invoicePeriodEnd(invoice) {
  const ends = (invoice.lines?.data || [])
    .map((line) => line.period?.end)
    .filter((value) => Number.isInteger(value))
  return ends.length ? Math.max(...ends) : null
}

async function handleInvoicePaid(event, env, { now }) {
  const invoice = event.data?.object
  if (!invoice || typeof invoice.id !== 'string' || !invoice.id.startsWith('in_')) {
    return { response: json({ error: 'Invalid invoice' }, 400) }
  }
  // The first invoice is covered by checkout.session.completed.
  if (invoice.billing_reason === 'subscription_create') {
    return { response: json({ received: true, handled: false }) }
  }
  const subscriptionId = invoiceSubscriptionId(invoice)
  if (!subscriptionId) return { response: json({ received: true, handled: false }) }

  const db = env.LICENSE_DB
  const link = await db.prepare(`
    SELECT r.license_id, r.status, r.valid_until
    FROM stripe_checkout_licenses AS c
    JOIN license_records AS r ON r.license_id = c.license_id
    WHERE c.stripe_subscription_id = ?
  `).bind(subscriptionId).first()
  if (!link) {
    return { response: json({ received: true, handled: false, reason: 'not_a_tools_subscription' }) }
  }
  if (link.status !== 'active') {
    return { response: json({ received: true, handled: false, reason: 'license_not_active' }) }
  }

  const deliveryKey = `invoice:${invoice.id}`
  const existing = await db.prepare(
    'SELECT 1 AS found FROM license_deliveries WHERE delivery_key = ?'
  ).bind(deliveryKey).first()
  if (existing) return { response: json({ received: true, duplicate: true }) }

  const periodEnd = invoicePeriodEnd(invoice)
  if (!periodEnd) {
    console.error('[stripe-webhook] renewal invoice has no period end:', invoice.id)
    return { response: json({ error: 'Invoice period unavailable' }, 500) }
  }
  const renewedUntil = new Date(periodEnd * 1000 + GRACE_DAYS * DAY_MS).toISOString()
  const validUntil = link.valid_until && link.valid_until > renewedUntil ? link.valid_until : renewedUntil
  const createdAt = new Date(now).toISOString()
  const deliveryId = await deterministicUuid(`delivery:${deliveryKey}`)

  try {
    await db.batch([
      db.prepare(`
        UPDATE license_records SET valid_until = ? WHERE license_id = ? AND status = 'active'
      `).bind(validUntil, link.license_id),
      auditStatement(db, link.license_id, 'renew', createdAt),
      enqueueDeliveryStatement(db, {
        deliveryId,
        deliveryKey,
        licenseId: link.license_id,
        reason: 'renewal',
        recipientEmail: invoice.customer_email,
        createdAt,
      }),
    ])
  } catch (error) {
    if (isUniqueViolation(error)) return { response: json({ received: true, duplicate: true }) }
    throw error
  }

  return { response: json({ received: true, handled: true }), deliveryId }
}

export async function handleStripeWebhook(request, env, {
  fetchImpl = fetch,
  now = Date.now(),
  waitUntil,
} = {}) {
  if (!env?.STRIPE_WEBHOOK_SECRET || !env?.STRIPE_SECRET_KEY || !env?.LICENSE_DB) {
    return json({ error: 'Stripe webhook is not configured' }, 503)
  }
  if (!resolveSigner(env, 'tools')) {
    return json({ error: 'Tools license signing is not configured' }, 503)
  }

  const rawBody = await request.text()
  const verified = await verifyStripeSignature(
    rawBody,
    request.headers.get('stripe-signature'),
    env.STRIPE_WEBHOOK_SECRET,
    { now }
  )
  if (!verified) return json({ error: 'Invalid Stripe signature' }, 400)

  let event
  try {
    event = JSON.parse(rawBody)
  } catch {
    return json({ error: 'Invalid event payload' }, 400)
  }

  let result
  if (CHECKOUT_EVENTS.has(event.type)) {
    result = await handleCheckout(event, env, { fetchImpl, now })
  } else if (event.type === RENEWAL_EVENT) {
    result = await handleInvoicePaid(event, env, { now })
  } else {
    return json({ received: true, handled: false })
  }

  if (result.deliveryId && typeof waitUntil === 'function') {
    // The scheduled handler retries anything this immediate attempt does not send.
    waitUntil(
      sendDelivery(env.LICENSE_DB, env, result.deliveryId, { fetchImpl, now })
        .catch((error) => console.error('[stripe-webhook] immediate delivery failed:', error.message))
    )
  }
  return result.response
}

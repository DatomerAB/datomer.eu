import { signLicense } from './signing.js'
import { resolveSigner } from './signers.js'

const MAX_ATTEMPTS = 8
const LEASE_MS = 10 * 60 * 1000
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000
const BATCH_SIZE = 20

function backoffMs(attempts) {
  return Math.min(2 ** attempts * 60 * 1000, MAX_BACKOFF_MS)
}

export function deliveryConfigured(env) {
  return typeof env?.RESEND_API_KEY === 'string' && env.RESEND_API_KEY.length > 0
    && typeof env?.LICENSE_EMAIL_FROM === 'string' && env.LICENSE_EMAIL_FROM.length > 0
}

export function enqueueDeliveryStatement(db, {
  deliveryId, deliveryKey, licenseId, reason, recipientEmail, createdAt,
}) {
  return db.prepare(`
    INSERT INTO license_deliveries (
      delivery_id, delivery_key, license_id, reason, recipient_email,
      status, attempts, next_attempt_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
  `).bind(deliveryId, deliveryKey, licenseId, reason, recipientEmail || null, createdAt, createdAt)
}

const ACTIVATION_COMMANDS = {
  'marketing-planner': 'datomer-license install --product marketing-planner',
  'article-studio': 'datomer-license install --product article-studio',
  'datomer-co-pilot-kit': 'npm run license -- install',
}

function emailBody({ productId, productName, tier, validUntil, token, reason }) {
  const intro = reason === 'renewal'
    ? `Your ${productName} subscription has renewed. Here is your updated license key.`
    : `Thank you for purchasing ${productName}. Here is your license key.`
  const validity = validUntil
    ? `Valid until: ${validUntil.slice(0, 10)}`
    : 'Valid: perpetual'
  const command = ACTIVATION_COMMANDS[productId]
  const activation = command
    ? [`To activate, run \`${command}\`, paste the key below, then press Ctrl-D.`]
    : ['To activate, follow the License section of the product guide.']
  return [
    intro,
    '',
    `Tier: ${tier}`,
    validity,
    '',
    ...activation,
    '',
    token,
    '',
    'Keep this key private. Reply to this email if you need help.',
    '',
    'Datomer AB',
  ].join('\n')
}

async function finish(db, deliveryId, status, { sentAt = null, lastError = null, clearRecipient }) {
  await db.prepare(`
    UPDATE license_deliveries
    SET status = ?, sent_at = ?, last_error = ?,
        recipient_email = CASE WHEN ? THEN NULL ELSE recipient_email END
    WHERE delivery_id = ?
  `).bind(status, sentAt, lastError, clearRecipient ? 1 : 0, deliveryId).run()
}

// Sends one pending delivery. Returns 'sent', 'retry', 'failed', 'skipped', or 'not_configured'.
export async function sendDelivery(db, env, deliveryId, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!deliveryConfigured(env)) return 'not_configured'

  const nowIso = new Date(now).toISOString()
  const claimed = await db.prepare(`
    UPDATE license_deliveries
    SET attempts = attempts + 1, next_attempt_at = ?
    WHERE delivery_id = ? AND status = 'pending' AND next_attempt_at <= ?
  `).bind(new Date(now + LEASE_MS).toISOString(), deliveryId, nowIso).run()
  if (claimed.meta?.changes !== 1) return 'skipped'

  const row = await db.prepare(`
    SELECT d.recipient_email, d.reason, d.attempts,
           r.license_id, r.product_id, r.subject, r.tier_id, r.tier_revision,
           r.entitlements_json, r.valid_from, r.valid_until, r.status AS license_status,
           p.display_name, p.signing_key_set
    FROM license_deliveries AS d
    JOIN license_records AS r ON r.license_id = d.license_id
    JOIN license_products AS p ON p.product_id = r.product_id
    WHERE d.delivery_id = ?
  `).bind(deliveryId).first()
  if (!row) return 'skipped'
  if (row.license_status !== 'active') {
    await finish(db, deliveryId, 'failed', { lastError: 'license_not_active', clearRecipient: true })
    return 'failed'
  }
  if (!row.recipient_email) {
    await finish(db, deliveryId, 'failed', { lastError: 'no_recipient', clearRecipient: true })
    return 'failed'
  }
  const signer = resolveSigner(env, row.signing_key_set)
  if (!signer) {
    await db.prepare(`
      UPDATE license_deliveries SET attempts = attempts - 1, next_attempt_at = ?, last_error = ?
      WHERE delivery_id = ?
    `).bind(nowIso, 'signer_not_configured', deliveryId).run()
    return 'not_configured'
  }

  const token = await signLicense({
    subject: row.subject,
    productId: row.product_id,
    licenseId: row.license_id,
    tierId: row.tier_id,
    tierRevision: row.tier_revision,
    entitlements: JSON.parse(row.entitlements_json),
    validFrom: row.valid_from,
    validUntil: row.valid_until,
  }, { ...signer, now })

  let failure
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': deliveryId,
      },
      body: JSON.stringify({
        from: env.LICENSE_EMAIL_FROM,
        to: [row.recipient_email],
        subject: `Your ${row.display_name} license`,
        text: emailBody({
          productId: row.product_id,
          productName: row.display_name,
          tier: row.tier_id,
          validUntil: row.valid_until,
          token,
          reason: row.reason,
        }),
      }),
    })
    if (response.ok) {
      await finish(db, deliveryId, 'sent', { sentAt: nowIso, clearRecipient: true })
      return 'sent'
    }
    failure = `resend_status_${response.status}`
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    failure = 'resend_network_error'
  }

  console.error('[license-delivery] send failed:', deliveryId, failure)
  if (row.attempts >= MAX_ATTEMPTS) {
    await finish(db, deliveryId, 'failed', { lastError: failure, clearRecipient: false })
    return 'failed'
  }
  await db.prepare(`
    UPDATE license_deliveries SET next_attempt_at = ?, last_error = ? WHERE delivery_id = ?
  `).bind(new Date(now + backoffMs(row.attempts)).toISOString(), failure, deliveryId).run()
  return 'retry'
}

export async function processPendingDeliveries(db, env, options = {}) {
  if (!deliveryConfigured(env)) return []
  const now = options.now ?? Date.now()
  const { results = [] } = await db.prepare(`
    SELECT delivery_id FROM license_deliveries
    WHERE status = 'pending' AND next_attempt_at <= ?
    ORDER BY next_attempt_at LIMIT ?
  `).bind(new Date(now).toISOString(), BATCH_SIZE).all()
  const outcomes = []
  for (const { delivery_id: deliveryId } of results) {
    outcomes.push(await sendDelivery(db, env, deliveryId, { ...options, now }))
  }
  return outcomes
}

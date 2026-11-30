import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'

import worker from '../src/index.js'
import { processPendingDeliveries } from '../src/delivery.js'
import { verifyStripeSignature } from '../src/stripe.js'
import { deterministicUuid, handleStripeWebhook } from '../src/stripeWebhook.js'
import { createSqliteD1 } from './helpers/sqlite-d1.js'

const WEBHOOK_SECRET = 'whsec_test_secret_value'
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const TOOLS_TIER = '11111111-1111-4111-8111-111111111111'
const PAR_TIER = '22222222-2222-4222-8222-222222222222'

const toolsKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const defaultKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

function seed(db) {
  const at = '2026-01-01T00:00:00.000Z'
  db.sqlite.exec(`
    INSERT INTO license_products (product_id, display_name, product_type, access_mode, signing_key_set, created_at, updated_at)
    VALUES ('marketing-planner', 'Marketing Planner', 'web', 'online', 'tools', '${at}', '${at}'),
           ('par', 'Pär', 'desktop', 'online', 'default', '${at}', '${at}');
    INSERT INTO license_tier_revisions (tier_revision_id, product_id, tier_id, revision, display_name, entitlements_json, created_at)
    VALUES ('${TOOLS_TIER}', 'marketing-planner', 'pro', 1, 'Pro', '{"features":["planner"],"limits":{}}', '${at}'),
           ('${PAR_TIER}', 'par', 'plus', 1, 'Plus', '{"features":["history"],"limits":{}}', '${at}');
    INSERT INTO license_offers (offer_id, revision, product_id, tier_revision_id, purchase_type, amount_minor, currency, interval, duration_days, stripe_price_id, created_at)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 1, 'marketing-planner', '${TOOLS_TIER}', 'perpetual', 9900, 'EUR', NULL, NULL, 'price_once', '${at}'),
           ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', 1, 'marketing-planner', '${TOOLS_TIER}', 'recurring', 900, 'EUR', 'monthly', NULL, 'price_monthly', '${at}'),
           ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', 1, 'marketing-planner', '${TOOLS_TIER}', 'fixed_term', 4900, 'EUR', NULL, 90, 'price_term', '${at}'),
           ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4', 1, 'par', '${PAR_TIER}', 'perpetual', 9900, 'EUR', NULL, NULL, 'price_par', '${at}');
  `)
  return db
}

function makeEnv(overrides = {}) {
  return {
    LICENSE_DB: seed(createSqliteD1()),
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_SECRET_KEY: 'sk_test_placeholder',
    TOOLS_LICENSE_SIGNING_KEY_PEM: toolsKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    TOOLS_LICENSE_KEY_ID: 'datomer-tools-test-1',
    LICENSE_V2_SIGNING_KEY_PEM: defaultKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    LICENSE_V2_KEY_ID: 'default-test-1',
    RESEND_API_KEY: 're_test_placeholder',
    LICENSE_EMAIL_FROM: 'Datomer Licenses <licenses@example.test>',
    ...overrides,
  }
}

function signedRequest(body, { secret = WEBHOOK_SECRET, timestamp = Math.floor(NOW / 1000) } = {}) {
  const rawBody = JSON.stringify(body)
  const signature = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')
  return new Request('https://admin.products.datomer.eu/webhook/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    body: rawBody,
  })
}

function checkoutEvent({
  id = 'evt_1', sessionId = 'cs_test_1', paymentStatus = 'paid', customer = 'cus_1',
  type = 'checkout.session.completed', subscription = null, email = 'buyer@example.test',
  metadata = {},
} = {}) {
  return {
    id,
    type,
    data: {
      object: {
        id: sessionId,
        payment_status: paymentStatus,
        customer,
        subscription,
        customer_details: { email },
        metadata,
      },
    },
  }
}

function invoiceEvent({
  id = 'evt_inv', invoiceId = 'in_1', subscription = 'sub_1', periodEnd,
  billingReason = 'subscription_cycle', email = 'buyer@example.test', nested = false,
} = {}) {
  const invoice = {
    id: invoiceId,
    billing_reason: billingReason,
    customer_email: email,
    lines: { data: [{ period: { start: periodEnd - 30 * 86400, end: periodEnd } }] },
  }
  if (nested) invoice.parent = { subscription_details: { subscription } }
  else invoice.subscription = subscription
  return { id, type: 'invoice.paid', data: { object: invoice } }
}

function fakeFetch(priceIdsBySession, { resendStatus = 200 } = {}) {
  const emails = []
  const stripeCalls = []
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith('https://api.stripe.com/')) {
      stripeCalls.push({ url, init })
      const sessionId = decodeURIComponent(url.match(/sessions\/([^/]+)\/line_items/)[1])
      const priceIds = priceIdsBySession[sessionId] || []
      return new Response(JSON.stringify({
        has_more: false,
        data: priceIds.map((id) => ({ price: { id } })),
      }), { status: 200 })
    }
    if (url === 'https://api.resend.com/emails') {
      emails.push({ headers: init.headers, body: JSON.parse(init.body) })
      return new Response('{}', { status: resendStatus })
    }
    throw new Error(`Unexpected fetch ${url}`)
  }
  return { fetchImpl, emails, stripeCalls }
}

async function send(env, event, { fetchImpl, now = NOW, ...requestOptions } = {}) {
  const pending = []
  const signing = { timestamp: Math.floor(now / 1000), ...requestOptions }
  const response = await handleStripeWebhook(signedRequest(event, signing), env, {
    fetchImpl,
    now,
    waitUntil: (promise) => pending.push(promise),
  })
  await Promise.all(pending)
  return { status: response.status, body: await response.json() }
}

function rows(env, sql, ...values) {
  return env.LICENSE_DB.sqlite.prepare(sql).all(...values).map((row) => ({ ...row }))
}

function tokenFromEmail(email) {
  return email.body.text.split('\n').find((line) => line.split('.').length === 3 && line.length > 100)
}

function decodeToken(token, publicKey) {
  const [header, payload, signature] = token.split('.')
  const valid = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url')
  )
  return {
    valid,
    header: JSON.parse(Buffer.from(header, 'base64url')),
    payload: JSON.parse(Buffer.from(payload, 'base64url')),
  }
}

test('rejects an invalid or stale signature without writing anything', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({})
  const wrong = await send(env, checkoutEvent(), { fetchImpl, secret: 'whsec_wrong' })
  const stale = await send(env, checkoutEvent(), { fetchImpl, timestamp: Math.floor(NOW / 1000) - 3600 })
  assert.equal(wrong.status, 400)
  assert.equal(stale.status, 400)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)
})

test('returns 503 when Stripe or the tools signer is not configured', async () => {
  const { fetchImpl } = fakeFetch({})
  const noStripe = await send(makeEnv({ STRIPE_SECRET_KEY: undefined }), checkoutEvent(), { fetchImpl })
  const noTools = await send(makeEnv({ TOOLS_LICENSE_KEY_ID: undefined }), checkoutEvent(), { fetchImpl })
  assert.equal(noStripe.status, 503)
  assert.equal(noTools.status, 503)
  assert.equal(noTools.body.error, 'Tools license signing is not configured')
})

test('a perpetual tools purchase issues one license and emails a tools-signed token', async () => {
  const env = makeEnv()
  const { fetchImpl, emails, stripeCalls } = fakeFetch({ cs_once: ['price_once'] })
  const result = await send(env, checkoutEvent({ sessionId: 'cs_once' }), { fetchImpl })

  assert.equal(result.body.handled, true)
  assert.equal(stripeCalls[0].init.headers.Authorization, 'Bearer sk_test_placeholder')
  const [license] = rows(env, 'SELECT * FROM license_records')
  assert.equal(license.license_id, await deterministicUuid('checkout:cs_once'))
  assert.match(license.license_id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(license.product_id, 'marketing-planner')
  assert.equal(license.subject, 'stripe:cus_1')
  assert.equal(license.valid_until, null)
  assert.equal(license.issued_by, 'stripe-webhook')

  assert.equal(emails.length, 1)
  assert.deepEqual(emails[0].body.to, ['buyer@example.test'])
  assert.match(emails[0].body.text, /datomer-license install --product marketing-planner/)
  assert.equal(emails[0].headers['Idempotency-Key'], await deterministicUuid('delivery:checkout:cs_once'))
  const token = tokenFromEmail(emails[0])
  const decoded = decodeToken(token, toolsKeys.publicKey)
  assert.equal(decoded.valid, true)
  assert.equal(decoded.header.kid, 'datomer-tools-test-1')
  assert.equal(decoded.payload.aud, 'marketing-planner')
  assert.equal(decoded.payload.license_id, license.license_id)
  assert.equal(decodeToken(token, defaultKeys.publicKey).valid, false)

  const [delivery] = rows(env, 'SELECT * FROM license_deliveries')
  assert.equal(delivery.status, 'sent')
  assert.equal(delivery.recipient_email, null)
  assert.equal(rows(env, 'SELECT * FROM license_records').some((row) => JSON.stringify(row).includes(token)), false)
})

test('recurring and fixed-term offers get bounded validity', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_sub: ['price_monthly'], cs_term: ['price_term'] })
  await send(env, checkoutEvent({ sessionId: 'cs_sub', subscription: 'sub_1' }), { fetchImpl })
  await send(env, checkoutEvent({ id: 'evt_2', sessionId: 'cs_term', customer: 'cus_2' }), { fetchImpl })
  const bySession = Object.fromEntries(rows(env, `
    SELECT c.checkout_session_id, c.stripe_subscription_id, r.valid_until
    FROM stripe_checkout_licenses c JOIN license_records r ON r.license_id = c.license_id
  `).map((row) => [row.checkout_session_id, row]))
  assert.equal(bySession.cs_sub.valid_until, new Date(NOW + 34 * DAY_MS).toISOString())
  assert.equal(bySession.cs_sub.stripe_subscription_id, 'sub_1')
  assert.equal(bySession.cs_term.valid_until, new Date(NOW + 90 * DAY_MS).toISOString())
})

test('a recurring offer without a subscription is not issued', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_bad: ['price_monthly'] })
  const result = await send(env, checkoutEvent({ sessionId: 'cs_bad' }), { fetchImpl })
  assert.equal(result.body.reason, 'unmapped')
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)
})

test('redelivered checkout events issue and email only once', async () => {
  const env = makeEnv()
  const { fetchImpl, emails } = fakeFetch({ cs_dup: ['price_once'] })
  const first = await send(env, checkoutEvent({ id: 'evt_a', sessionId: 'cs_dup' }), { fetchImpl })
  const second = await send(env, checkoutEvent({ id: 'evt_b', sessionId: 'cs_dup' }), { fetchImpl })
  const third = await send(env, checkoutEvent({
    id: 'evt_c', sessionId: 'cs_dup', type: 'checkout.session.async_payment_succeeded',
  }), { fetchImpl })
  assert.equal(first.body.handled, true)
  assert.equal(second.body.duplicate, true)
  assert.equal(third.body.duplicate, true)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 1)
  assert.equal(emails.length, 1)
})

test('a concurrent duplicate that loses the unique race writes nothing extra', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_race: ['price_once'] })
  await send(env, checkoutEvent({ sessionId: 'cs_race' }), { fetchImpl })
  const db = env.LICENSE_DB
  const prepare = db.prepare.bind(db)
  db.prepare = (sql) => {
    const statement = prepare(sql)
    if (sql.includes('FROM stripe_checkout_licenses WHERE checkout_session_id')) {
      statement.first = async () => null
    }
    return statement
  }
  const result = await send(env, checkoutEvent({ id: 'evt_race', sessionId: 'cs_race' }), { fetchImpl })
  assert.equal(result.body.duplicate, true)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 1)
  assert.equal(rows(env, 'SELECT * FROM license_deliveries').length, 1)
})

test('Pär and other non-tools prices are ignored', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_par: ['price_par'], cs_other: ['price_unknown'] })
  const par = await send(env, checkoutEvent({ sessionId: 'cs_par' }), { fetchImpl })
  const other = await send(env, checkoutEvent({ sessionId: 'cs_other' }), { fetchImpl })
  assert.equal(par.body.reason, 'not_a_tools_purchase')
  assert.equal(other.body.reason, 'not_a_tools_purchase')
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)
})

test('a tools-marked purchase with no matching offer is retried, then issued once the catalog is fixed', async () => {
  const env = makeEnv()
  const marked = { datomer_product_line: 'tools' }
  const missing = fakeFetch({ cs_gap: ['price_not_seeded'] })
  const first = await send(env, checkoutEvent({ sessionId: 'cs_gap', metadata: marked }), { fetchImpl: missing.fetchImpl })
  assert.equal(first.status, 500)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)

  const ambiguous = fakeFetch({ cs_gap: ['price_once', 'price_term'] })
  const second = await send(env, checkoutEvent({ sessionId: 'cs_gap', metadata: marked }), { fetchImpl: ambiguous.fetchImpl })
  assert.equal(second.status, 500)

  const fixed = fakeFetch({ cs_gap: ['price_once'] })
  const retried = await send(env, checkoutEvent({ sessionId: 'cs_gap', metadata: marked }), { fetchImpl: fixed.fetchImpl })
  assert.equal(retried.body.handled, true)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 1)
})

test('several tools prices in one session are ambiguous and issue nothing', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_multi: ['price_once', 'price_term'] })
  const result = await send(env, checkoutEvent({ sessionId: 'cs_multi' }), { fetchImpl })
  assert.equal(result.body.reason, 'unmapped')
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)
})

test('unpaid sessions and unrelated events are ignored without calling Stripe', async () => {
  const env = makeEnv()
  const { fetchImpl, stripeCalls } = fakeFetch({})
  const unpaid = await send(env, checkoutEvent({ paymentStatus: 'unpaid' }), { fetchImpl })
  const other = await send(env, { id: 'evt_x', type: 'customer.created', data: { object: {} } }, { fetchImpl })
  assert.equal(unpaid.body.handled, false)
  assert.equal(other.body.handled, false)
  assert.equal(stripeCalls.length, 0)
})

test('a Stripe line-items failure is retryable and writes nothing', async () => {
  const env = makeEnv()
  const fetchImpl = async () => new Response('{}', { status: 500 })
  const result = await send(env, checkoutEvent({ sessionId: 'cs_retry' }), { fetchImpl })
  assert.equal(result.status, 500)
  assert.equal(rows(env, 'SELECT * FROM license_records').length, 0)
})

test('invoice.paid renews the subscription license once and emails a new token', async () => {
  const env = makeEnv()
  const { fetchImpl, emails } = fakeFetch({ cs_sub: ['price_monthly'] })
  await send(env, checkoutEvent({ sessionId: 'cs_sub', subscription: 'sub_1' }), { fetchImpl })
  const periodEnd = Math.floor((NOW + 61 * DAY_MS) / 1000)
  const later = NOW + 30 * DAY_MS

  const first = await send(env, invoiceEvent({ periodEnd }), { fetchImpl, now: later })
  const again = await send(env, invoiceEvent({ id: 'evt_inv_retry', periodEnd }), { fetchImpl, now: later })
  assert.equal(first.body.handled, true)
  assert.equal(again.body.duplicate, true)

  const [license] = rows(env, 'SELECT * FROM license_records')
  const expected = new Date(periodEnd * 1000 + 3 * DAY_MS).toISOString()
  assert.equal(license.valid_until, expected)
  assert.equal(emails.length, 2)
  const decoded = decodeToken(tokenFromEmail(emails[1]), toolsKeys.publicKey)
  assert.equal(decoded.valid, true)
  assert.equal(decoded.payload.exp, Math.floor(Date.parse(expected) / 1000))
  assert.deepEqual(
    rows(env, "SELECT action FROM license_admin_audit WHERE actor_email = 'stripe-webhook' ORDER BY id").map((row) => row.action),
    ['issue', 'renew']
  )
})

test('invoice.paid supports the nested subscription field and ignores unknown or first invoices', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_sub: ['price_monthly'] })
  await send(env, checkoutEvent({ sessionId: 'cs_sub', subscription: 'sub_1' }), { fetchImpl })
  const periodEnd = Math.floor((NOW + 61 * DAY_MS) / 1000)

  const create = await send(env, invoiceEvent({ invoiceId: 'in_create', periodEnd, billingReason: 'subscription_create' }), { fetchImpl })
  const unknown = await send(env, invoiceEvent({ invoiceId: 'in_other', subscription: 'sub_par', periodEnd }), { fetchImpl })
  const nested = await send(env, invoiceEvent({ invoiceId: 'in_nested', periodEnd, nested: true }), { fetchImpl })
  assert.equal(create.body.handled, false)
  assert.equal(unknown.body.reason, 'not_a_tools_subscription')
  assert.equal(nested.body.handled, true)
})

test('a revoked subscription license is not renewed', async () => {
  const env = makeEnv()
  const { fetchImpl } = fakeFetch({ cs_sub: ['price_monthly'] })
  await send(env, checkoutEvent({ sessionId: 'cs_sub', subscription: 'sub_1' }), { fetchImpl })
  env.LICENSE_DB.sqlite.exec(`
    UPDATE license_records SET status = 'revoked', revoked_by = 'ops@example.test',
      revoked_at = '2026-01-20T00:00:00.000Z', revocation_reason = 'refund'
  `)
  const result = await send(env, invoiceEvent({ periodEnd: Math.floor((NOW + 61 * DAY_MS) / 1000) }), { fetchImpl })
  assert.equal(result.body.reason, 'license_not_active')
})

test('deliveries wait while email is unconfigured and the scheduler sends them later', async () => {
  const env = makeEnv({ RESEND_API_KEY: undefined })
  const { fetchImpl, emails } = fakeFetch({ cs_wait: ['price_once'] })
  await send(env, checkoutEvent({ sessionId: 'cs_wait' }), { fetchImpl })
  assert.equal(emails.length, 0)
  assert.equal(rows(env, 'SELECT status FROM license_deliveries')[0].status, 'pending')

  env.RESEND_API_KEY = 're_test_placeholder'
  assert.deepEqual(await processPendingDeliveries(env.LICENSE_DB, env, { fetchImpl, now: NOW }), ['sent'])
  assert.equal(emails.length, 1)
  assert.deepEqual(await processPendingDeliveries(env.LICENSE_DB, env, { fetchImpl, now: NOW }), [])
})

test('failed email sends back off, keep the recipient, and eventually give up', async () => {
  const env = makeEnv({ RESEND_API_KEY: undefined })
  const ok = fakeFetch({ cs_fail: ['price_once'] })
  await send(env, checkoutEvent({ sessionId: 'cs_fail' }), { fetchImpl: ok.fetchImpl })
  env.RESEND_API_KEY = 're_test_placeholder'
  const failing = fakeFetch({}, { resendStatus: 503 })

  let now = NOW
  const outcomes = []
  for (let attempt = 0; attempt < 12; attempt += 1) {
    outcomes.push(...await processPendingDeliveries(env.LICENSE_DB, env, { fetchImpl: failing.fetchImpl, now }))
    now += 7 * 60 * 60 * 1000
  }
  assert.equal(outcomes.filter((outcome) => outcome === 'retry').length, 7)
  assert.equal(outcomes.at(-1), 'failed')
  const [delivery] = rows(env, 'SELECT * FROM license_deliveries')
  assert.equal(delivery.status, 'failed')
  assert.equal(delivery.last_error, 'resend_status_503')
  assert.equal(delivery.recipient_email, 'buyer@example.test')
})

test('a delivery for a revoked license is not sent', async () => {
  const env = makeEnv({ RESEND_API_KEY: undefined })
  const { fetchImpl, emails } = fakeFetch({ cs_rev: ['price_once'] })
  await send(env, checkoutEvent({ sessionId: 'cs_rev' }), { fetchImpl })
  env.LICENSE_DB.sqlite.exec(`
    UPDATE license_records SET status = 'revoked', revoked_by = 'ops@example.test',
      revoked_at = '2026-01-20T00:00:00.000Z', revocation_reason = 'refund'
  `)
  env.RESEND_API_KEY = 're_test_placeholder'
  assert.deepEqual(await processPendingDeliveries(env.LICENSE_DB, env, { fetchImpl, now: NOW }), ['failed'])
  assert.equal(emails.length, 0)
  assert.equal(rows(env, 'SELECT recipient_email FROM license_deliveries')[0].recipient_email, null)
})

test('the Stripe route is dispatched without Cloudflare Access identity', async () => {
  const response = await worker.fetch(
    new Request('https://admin.products.datomer.eu/webhook/stripe', { method: 'POST', body: '{}' }),
    makeEnv(),
    { waitUntil() {} }
  )
  assert.equal(response.status, 400)
})

test('verifyStripeSignature accepts any matching v1 signature and rejects tampering', async () => {
  const timestamp = Math.floor(NOW / 1000)
  const body = '{"id":"evt_x"}'
  const good = createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex')
  const header = `t=${timestamp},v1=${'0'.repeat(64)},v1=${good}`
  assert.equal(await verifyStripeSignature(body, header, WEBHOOK_SECRET, { now: NOW }), true)
  assert.equal(await verifyStripeSignature(`${body} `, header, WEBHOOK_SECRET, { now: NOW }), false)
  assert.equal(await verifyStripeSignature(body, null, WEBHOOK_SECRET, { now: NOW }), false)
})

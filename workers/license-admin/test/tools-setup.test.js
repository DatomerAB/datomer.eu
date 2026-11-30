import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  SetupError,
  WEBHOOK_EVENTS,
  checkResendDomain,
  ensureAccessBypass,
  ensurePaymentLinks,
  ensureSigningKey,
  ensureStripeCatalog,
  ensureWebhookEndpoint,
  preflight,
  setEmailFrom,
  setWorkerSecrets,
  verifyWebhookReachable,
} from '../scripts/lib/tools-setup.mjs'

const workerDir = fileURLToPath(new URL('..', import.meta.url))
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const SECRETS = {
  STRIPE_SETUP_KEY: 'sk_test_setupsecret123',
  STRIPE_WORKER_KEY: 'rk_test_workersecret456',
  RESEND_API_KEY: 're_resendsecret789',
  CLOUDFLARE_API_TOKEN: 'cf_tokensecret000',
}

function filledMaster() {
  const master = JSON.parse(readFileSync(join(workerDir, 'catalog', 'tools-product-master.json'), 'utf8'))
  for (const entry of master.products) {
    entry.release = true
    for (const tier of entry.tiers) tier.entitlements = { features: ['pro'], limits: {} }
    entry.offers.forEach((offer, index) => { offer.amount_minor = index === 0 ? 900 : 9000 })
  }
  return master
}

function fakeStripe() {
  const state = { products: new Map(), prices: [], webhooks: [], links: [], posts: [] }
  let counter = 0
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
  const handle = (url, init) => {
    const { pathname, searchParams } = new URL(url)
    const path = pathname.replace('/v1', '')
    const form = new URLSearchParams(init.body || '')
    if (init.method === 'POST') state.posts.push({ path, form, headers: init.headers })
    if (path.startsWith('/products/') && init.method === 'GET') {
      const product = state.products.get(path.slice('/products/'.length))
      return product ? json(product) : json({ error: { code: 'resource_missing', message: 'No such product' } }, 404)
    }
    if (path === '/products' && init.method === 'POST') {
      const product = { id: form.get('id'), name: form.get('name') }
      state.products.set(product.id, product)
      return json(product)
    }
    if (path === '/prices' && init.method === 'GET') {
      return json({ data: state.prices.filter((price) => price.lookup_key === searchParams.get('lookup_keys[]')) })
    }
    if (path === '/prices' && init.method === 'POST') {
      const interval = form.get('recurring[interval]')
      const price = {
        id: `price_${++counter}`,
        lookup_key: form.get('lookup_key'),
        unit_amount: Number(form.get('unit_amount')),
        currency: form.get('currency'),
        recurring: interval ? { interval } : null,
      }
      state.prices.push(price)
      return json(price)
    }
    if (path === '/webhook_endpoints' && init.method === 'GET') return json({ data: state.webhooks, has_more: false })
    if (path === '/webhook_endpoints' && init.method === 'POST') {
      const endpoint = { id: `we_${++counter}`, url: form.get('url'), enabled_events: [...form.entries()].filter(([key]) => key.startsWith('enabled_events')).map(([, value]) => value), secret: 'whsec_created_secret' }
      state.webhooks.push(endpoint)
      return json(endpoint)
    }
    if (path.startsWith('/webhook_endpoints/') && init.method === 'POST') {
      const endpoint = state.webhooks.find((item) => path.endsWith(item.id))
      endpoint.enabled_events = [...form.entries()].map(([, value]) => value)
      return json(endpoint)
    }
    if (path === '/payment_links' && init.method === 'GET') return json({ data: state.links, has_more: false })
    if (path === '/payment_links' && init.method === 'POST') {
      const link = {
        id: `plink_${++counter}`,
        url: `https://buy.stripe.com/test_${counter}`,
        metadata: { datomer_product_line: form.get('metadata[datomer_product_line]'), datomer_offer_id: form.get('metadata[datomer_offer_id]') },
        price: form.get('line_items[0][price]'),
      }
      state.links.push(link)
      return json(link)
    }
    throw new Error(`Unexpected Stripe call ${init.method} ${path}`)
  }
  return { state, handle }
}

function makeCtx({ env = 'preview', apply = true, secrets = SECRETS, config = {}, fetchImpl } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tools-setup-'))
  mkdirSync(join(dir, 'catalog'))
  mkdirSync(join(dir, 'trust'))
  writeFileSync(join(dir, 'trust', `tools-license-keys.${env}.json`), '{}\n')
  cpSync(join(workerDir, 'wrangler.toml'), join(dir, 'wrangler.toml'))
  const master = filledMaster()
  writeFileSync(join(dir, 'catalog', 'tools-product-master.json'), JSON.stringify(master))
  const baseConfig = JSON.parse(readFileSync(join(workerDir, 'catalog', 'tools-licensing.setup.json'), 'utf8'))
  const fullConfig = { ...baseConfig, email_from: 'Datomer Licenses <licenses@datomer.eu>', cloudflare_account_id: ACCOUNT, ...config }
  const commands = []
  const ctx = {
    env,
    environment: fullConfig.environments[env],
    config: fullConfig,
    master,
    secrets,
    fetch: fetchImpl,
    run: (command, args, options = {}) => {
      commands.push({ command, args, input: options.input })
      return { status: 0 }
    },
    apply,
    paths: { workerDir: dir, master: join(dir, 'catalog', 'tools-product-master.json'), wrangler: join(dir, 'wrangler.toml') },
  }
  return { ctx, dir, commands, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function stripeOnly(stripe) {
  return async (url, init = {}) => {
    if (url.startsWith('https://api.stripe.com/')) return stripe.handle(url, { method: 'GET', ...init })
    throw new Error(`Unexpected fetch ${url}`)
  }
}

test('preflight lists every remaining placeholder and wrong-mode key without echoing secrets', () => {
  const { ctx, cleanup } = makeCtx({
    secrets: { STRIPE_SETUP_KEY: 'sk_live_abcdef', STRIPE_WORKER_KEY: 'sk_test_full', RESEND_API_KEY: '', CLOUDFLARE_API_TOKEN: '' },
    config: { email_from: 'REPLACE_ME', cloudflare_account_id: 'REPLACE_ME' },
  })
  try {
    ctx.master = JSON.parse(readFileSync(join(workerDir, 'catalog', 'tools-product-master.json'), 'utf8'))
    for (const entry of ctx.master.products) entry.release = true
    ctx.master.products[0].tiers[0].entitlements = { features: ['REPLACE_ME'], limits: {} }
    const { ok, problems } = preflight(ctx)
    assert.equal(ok, false)
    const text = problems.join('\n')
    assert.match(text, /setup config: fill email_from/)
    assert.match(text, /setup config: fill cloudflare_account_id/)
    assert.match(text, /marketing-planner\/pro entitlements/)
    assert.match(text, /article-studio yearly amount_minor/)
    assert.match(text, /STRIPE_SETUP_KEY is a live-mode key; preview needs test mode/)
    assert.match(text, /STRIPE_WORKER_KEY should be a restricted key/)
    assert.match(text, /RESEND_API_KEY is not set/)
    assert.doesNotMatch(text, /sk_live_abcdef|sk_test_full/)
  } finally {
    cleanup()
  }
})

test('stripe catalog: dry run creates nothing; apply creates products and prices once and records price IDs', async () => {
  const stripe = fakeStripe()
  const dry = makeCtx({ apply: false, fetchImpl: stripeOnly(stripe) })
  try {
    const planned = await ensureStripeCatalog(dry.ctx)
    assert.equal(stripe.state.posts.length, 0)
    assert.equal(planned.filter((line) => line.startsWith('create Stripe product')).length, 3)
    assert.equal(planned.filter((line) => line.startsWith('create Stripe price')).length, 6)
  } finally {
    dry.cleanup()
  }

  const { ctx, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe) })
  try {
    await ensureStripeCatalog(ctx)
    assert.deepEqual([...stripe.state.products.keys()], ['tools_marketing_planner', 'tools_article_studio', 'tools_datomer_co_pilot_kit'])
    assert.equal(stripe.state.prices.length, 6)
    const monthly = stripe.state.prices.find((price) => price.lookup_key === 'tools_marketing-planner_pro_monthly')
    assert.deepEqual([monthly.unit_amount, monthly.currency, monthly.recurring.interval], [900, 'eur', 'month'])
    assert.ok(stripe.state.posts.every((post) => post.headers['Idempotency-Key']))

    const saved = JSON.parse(readFileSync(ctx.paths.master, 'utf8'))
    const offer = saved.products[0].offers[0]
    assert.equal(offer.stripe_price_id.preview, monthly.id)
    assert.equal(offer.stripe_price_id.production, 'REPLACE_ME')

    const postsBefore = stripe.state.posts.length
    const again = await ensureStripeCatalog(ctx)
    assert.deepEqual(again, [])
    assert.equal(stripe.state.posts.length, postsBefore)
  } finally {
    cleanup()
  }
})

test('stripe catalog refuses to silently change an existing price and requires amounts', async () => {
  const stripe = fakeStripe()
  stripe.state.prices.push({ id: 'price_old', lookup_key: 'tools_marketing-planner_pro_monthly', unit_amount: 500, currency: 'eur', recurring: { interval: 'month' } })
  const { ctx, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe) })
  try {
    await assert.rejects(ensureStripeCatalog(ctx), /exists with different terms/)
    ctx.master.products[0].offers[0].amount_minor = 'REPLACE_ME'
    await assert.rejects(ensureStripeCatalog(ctx), /amount_minor must be filled in/)
  } finally {
    cleanup()
  }
})

test('stripe catalog refuses a key from the wrong mode before calling Stripe', async () => {
  const stripe = fakeStripe()
  const { ctx, cleanup } = makeCtx({ env: 'production', fetchImpl: stripeOnly(stripe) })
  try {
    await assert.rejects(ensureStripeCatalog(ctx), /test-mode key; production needs live mode/)
    assert.equal(stripe.state.posts.length, 0)
  } finally {
    cleanup()
  }
})

test('webhook endpoint is created once and its secret goes to Wrangler through stdin only', async () => {
  const stripe = fakeStripe()
  const { ctx, commands, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe) })
  try {
    const created = await ensureWebhookEndpoint(ctx)
    assert.match(created, /created https:\/\/admin-preview\.products\.datomer\.eu\/webhook\/stripe/)
    assert.deepEqual(stripe.state.webhooks[0].enabled_events, WEBHOOK_EVENTS)
    assert.deepEqual(commands, [{
      command: 'npx',
      args: ['wrangler', 'secret', 'put', 'STRIPE_WEBHOOK_SECRET', '--env', 'preview'],
      input: 'whsec_created_secret',
    }])
    assert.equal(await ensureWebhookEndpoint(ctx), 'exists')

    stripe.state.webhooks[0].enabled_events = ['checkout.session.completed']
    assert.match(await ensureWebhookEndpoint(ctx), /updated events/)
    assert.deepEqual(stripe.state.webhooks[0].enabled_events, WEBHOOK_EVENTS)
    assert.equal(commands.length, 1)
  } finally {
    cleanup()
  }
})

test('payment links carry the tools marker, are created once, and are written to a file', async () => {
  const stripe = fakeStripe()
  const { ctx, dir, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe), config: { payment_link_redirect_url: 'https://datomer.eu/thanks' } })
  try {
    await ensureStripeCatalog(ctx)
    await ensurePaymentLinks(ctx)
    assert.equal(stripe.state.links.length, 6)
    assert.ok(stripe.state.links.every((link) => link.metadata.datomer_product_line === 'tools'))
    const linkPost = stripe.state.posts.find((post) => post.path === '/payment_links')
    assert.equal(linkPost.form.get('after_completion[redirect][url]'), 'https://datomer.eu/thanks')
    const written = JSON.parse(readFileSync(join(dir, 'catalog', 'tools-payment-links.preview.json'), 'utf8'))
    assert.equal(written.length, 6)
    assert.match(written[0].url, /^https:\/\/buy\.stripe\.com\//)

    const again = await ensurePaymentLinks(ctx)
    assert.equal(stripe.state.links.length, 6)
    assert.deepEqual(again, [])
  } finally {
    cleanup()
  }
})

test('payment links are skipped until a price exists for the environment', async () => {
  const stripe = fakeStripe()
  const { ctx, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe) })
  try {
    const actions = await ensurePaymentLinks(ctx)
    assert.equal(actions.length, 6)
    assert.ok(actions.every((line) => line.startsWith('skip')))
    assert.equal(stripe.state.posts.length, 0)
  } finally {
    cleanup()
  }
})

test('Access bypass is created with a bypass/everyone policy scoped to the webhook path', async () => {
  const apps = []
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    assert.equal(init.headers.Authorization, `Bearer ${SECRETS.CLOUDFLARE_API_TOKEN}`)
    if (init.method === 'GET') {
      return new Response(JSON.stringify({ success: true, result: apps, result_info: { total_pages: 1 } }))
    }
    const body = JSON.parse(init.body)
    apps.push(body)
    return new Response(JSON.stringify({ success: true, result: body }))
  }
  const { ctx, cleanup } = makeCtx({ fetchImpl })
  try {
    assert.match(await ensureAccessBypass(ctx), /created bypass/)
    assert.match(calls[1].url, new RegExp(`/accounts/${ACCOUNT}/access/apps$`))
    assert.deepEqual(apps[0].policies, [{ name: 'Stripe webhook bypass', decision: 'bypass', include: [{ everyone: {} }] }])
    assert.equal(apps[0].domain, 'admin-preview.products.datomer.eu/webhook/stripe')
    assert.equal(apps[0].type, 'self_hosted')
    assert.equal(await ensureAccessBypass(ctx), 'exists')

    apps[0].policies = [{ decision: 'allow' }]
    await assert.rejects(ensureAccessBypass(ctx), /without a Bypass policy/)
    ctx.config.cloudflare_account_id = 'REPLACE_ME'
    await assert.rejects(ensureAccessBypass(ctx), /32-character account ID/)
  } finally {
    cleanup()
  }
})

test('email sender is written only to the selected environment and validated', () => {
  const { ctx, cleanup } = makeCtx()
  try {
    assert.equal(setEmailFrom(ctx), 'updated')
    const text = readFileSync(ctx.paths.wrangler, 'utf8')
    const preview = text.slice(text.indexOf('[env.preview.vars]'), text.indexOf('[env.preview.triggers]'))
    const production = text.slice(text.indexOf('[env.production.vars]'), text.indexOf('[env.production.triggers]'))
    assert.match(preview, /LICENSE_EMAIL_FROM = "Datomer Licenses <licenses@datomer.eu>"/)
    assert.match(production, /LICENSE_EMAIL_FROM = ""/)
    assert.equal(setEmailFrom(ctx), 'unchanged')

    ctx.config.email_from = 'not an email'
    assert.throws(() => setEmailFrom(ctx), SetupError)
    ctx.config.email_from = 'REPLACE_ME'
    assert.throws(() => setEmailFrom(ctx), /placeholder/)
  } finally {
    cleanup()
  }
})

test('email sender dry run does not touch wrangler.toml', () => {
  const { ctx, cleanup } = makeCtx({ apply: false })
  try {
    const before = readFileSync(ctx.paths.wrangler, 'utf8')
    assert.equal(setEmailFrom(ctx), 'updated')
    assert.equal(readFileSync(ctx.paths.wrangler, 'utf8'), before)
  } finally {
    cleanup()
  }
})

test('Resend domain check accepts verified, rejects unverified, and tolerates sending-only keys', async () => {
  const respond = (status, body) => async () => new Response(JSON.stringify(body), { status })
  const { ctx, cleanup } = makeCtx()
  try {
    ctx.fetch = respond(200, { data: [{ name: 'datomer.eu', status: 'verified' }] })
    assert.equal(await checkResendDomain(ctx), 'datomer.eu verified')
    ctx.fetch = respond(200, { data: [{ name: 'datomer.eu', status: 'pending' }] })
    await assert.rejects(checkResendDomain(ctx), /pending, not verified/)
    ctx.fetch = respond(200, { data: [] })
    await assert.rejects(checkResendDomain(ctx), /no domain datomer.eu/)
    ctx.fetch = respond(401, { message: 'restricted_api_key' })
    assert.match(await checkResendDomain(ctx), /sending-only keys/)
  } finally {
    cleanup()
  }
})

test('Worker secrets go through stdin, and a full Stripe secret key is refused for the Worker', () => {
  const { ctx, commands, cleanup } = makeCtx()
  try {
    setWorkerSecrets(ctx)
    assert.deepEqual(commands.map((command) => [command.args[3], command.input]), [
      ['STRIPE_SECRET_KEY', SECRETS.STRIPE_WORKER_KEY],
      ['RESEND_API_KEY', SECRETS.RESEND_API_KEY],
    ])
    ctx.secrets = { ...SECRETS, STRIPE_WORKER_KEY: 'sk_test_full' }
    assert.throws(() => setWorkerSecrets(ctx), /restricted key/)
  } finally {
    cleanup()
  }
})

test('signing key is provisioned only when the trust store is empty', () => {
  const { ctx, dir, commands, cleanup } = makeCtx()
  try {
    assert.equal(ensureSigningKey(ctx), 'generated')
    assert.deepEqual(commands[0].args, ['scripts/provision-tools-signing-key.mjs', '--env', 'preview'])
    writeFileSync(join(dir, 'trust', 'tools-license-keys.preview.json'), JSON.stringify({ 'datomer-tools-preview-1': 'eA==' }))
    assert.match(ensureSigningKey(ctx), /exists \(datomer-tools-preview-1\)/)
    assert.equal(commands.length, 1)
  } finally {
    cleanup()
  }
})

test('webhook reachability distinguishes configured, unconfigured, and Access-blocked', async () => {
  const { ctx, cleanup } = makeCtx()
  try {
    ctx.fetch = async () => new Response(JSON.stringify({ error: 'Invalid Stripe signature' }), { status: 400 })
    assert.equal(await verifyWebhookReachable(ctx), 'reachable and configured')
    ctx.fetch = async () => new Response(JSON.stringify({ error: 'Tools license signing is not configured' }), { status: 503 })
    await assert.rejects(verifyWebhookReachable(ctx), /not configured: Tools license signing/)
    ctx.fetch = async () => new Response('<html>login</html>', { status: 302 })
    await assert.rejects(verifyWebhookReachable(ctx), /Access is blocking/)
  } finally {
    cleanup()
  }
})

test('Stripe errors never include the API key', async () => {
  const { ctx, cleanup } = makeCtx({
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid API Key provided' } }), { status: 401 }),
  })
  try {
    await assert.rejects(ensureStripeCatalog(ctx), (error) => {
      assert.match(error.message, /Stripe GET \/products\/tools_marketing_planner failed \(401\)/)
      assert.doesNotMatch(error.message, /sk_test_setupsecret123/)
      return true
    })
  } finally {
    cleanup()
  }
})

test('the CLI lists steps and refuses production changes without --yes', () => {
  const script = join(workerDir, 'scripts', 'setup-tools-licensing.mjs')
  const list = spawnSync('node', [script, '--list'], { encoding: 'utf8' })
  assert.equal(list.status, 0)
  assert.match(list.stdout, /stripe-catalog/)
  const refused = spawnSync('node', [script, '--env', 'production', '--apply'], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /Refusing to change production without --yes/)
})

test('unreleased products get no Stripe products, prices, or Payment Links', async () => {
  const stripe = fakeStripe()
  const { ctx, cleanup } = makeCtx({ fetchImpl: stripeOnly(stripe) })
  try {
    ctx.master.products[0].release = false
    ctx.master.products[1].release = false
    await ensureStripeCatalog(ctx)
    await ensurePaymentLinks(ctx)
    assert.deepEqual([...stripe.state.products.keys()], ['tools_datomer_co_pilot_kit'])
    assert.equal(stripe.state.prices.length, 2)
    assert.equal(stripe.state.links.length, 2)
    assert.ok(stripe.state.prices.every((price) => price.lookup_key.startsWith('tools_datomer-co-pilot-kit_')))
  } finally {
    cleanup()
  }
})

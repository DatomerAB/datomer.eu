// Idempotent setup for tools licensing: Stripe catalog, webhook, Payment Links, Worker
// secrets, Resend sender, Cloudflare Access bypass, signing key, and catalog seed.
// Secrets are read from ctx.secrets (environment variables) and never logged or written.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { placeholderPaths, releasedProducts } from './catalog-seed.mjs'

export const WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'invoice.paid',
]
const STRIPE_INTERVALS = { monthly: 'month', yearly: 'year' }
const PRODUCT_LINE = 'tools'

export class SetupError extends Error {}

export function stripeProductId(productId) {
  return `tools_${productId.replace(/[^a-z0-9]/g, '_')}`
}

export function priceLookupKey(productId, offer, tierId) {
  const term = offer.interval || offer.purchase_type
  return `tools_${productId}_${tierId}_${term}`
}

function tierIdFor(entry, offer) {
  return entry.tiers.find((tier) => tier.tier_revision_id === offer.tier_revision_id)?.tier_id || 'tier'
}

export function webhookUrl(ctx) {
  return `https://${ctx.environment.worker_host}/webhook/stripe`
}

function accessDomain(ctx) {
  return `${ctx.environment.worker_host}/webhook/stripe`
}

function expectedKeyMode(ctx) {
  return ctx.environment.stripe_mode === 'live' ? '_live_' : '_test_'
}

export function checkStripeKey(name, value, ctx, { restricted = false } = {}) {
  if (!value) return `${name} is not set`
  if (!/^(sk|rk)_(test|live)_/.test(value)) return `${name} is not a Stripe secret or restricted key`
  if (!value.includes(expectedKeyMode(ctx))) {
    return `${name} is a ${value.includes('_live_') ? 'live' : 'test'}-mode key; ${ctx.env} needs ${ctx.environment.stripe_mode} mode`
  }
  if (restricted && !value.startsWith('rk_')) return `${name} should be a restricted key (rk_…), not a full secret key`
  return null
}

async function stripe(ctx, method, path, params = {}, { idempotencyKey } = {}) {
  let url = `https://api.stripe.com/v1${path}`
  const init = { method, headers: { Authorization: `Bearer ${ctx.secrets.STRIPE_SETUP_KEY}` } }
  const search = new URLSearchParams(params).toString()
  if (method === 'GET') {
    if (search) url += `?${search}`
  } else {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (idempotencyKey) init.headers['Idempotency-Key'] = idempotencyKey
    init.body = search
  }
  const response = await ctx.fetch(url, init)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new SetupError(`Stripe ${method} ${path} failed (${response.status}): ${body.error?.message || 'no message'}`)
    error.status = response.status
    error.code = body.error?.code
    throw error
  }
  return body
}

async function stripeList(ctx, path, params = {}) {
  const items = []
  let startingAfter
  for (let page = 0; page < 20; page += 1) {
    const body = await stripe(ctx, 'GET', path, {
      limit: '100', ...params, ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    items.push(...(body.data || []))
    if (!body.has_more || !body.data?.length) return items
    startingAfter = body.data.at(-1).id
  }
  throw new SetupError(`Stripe ${path} has too many pages`)
}

async function cloudflare(ctx, method, path, body) {
  const response = await ctx.fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.secrets.CLOUDFLARE_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await response.json().catch(() => ({}))
  if (!response.ok || json.success === false) {
    const message = (json.errors || []).map((error) => error.message).join('; ') || `status ${response.status}`
    throw new SetupError(`Cloudflare ${method} ${path} failed: ${message}`)
  }
  return json
}

function putSecret(ctx, name, value) {
  const result = ctx.run('npx', ['wrangler', 'secret', 'put', name, '--env', ctx.env], { input: value })
  if (result.status !== 0) throw new SetupError(`wrangler secret put ${name} failed`)
}

function runOrThrow(ctx, command, args, label) {
  const result = ctx.run(command, args)
  if (result.status !== 0) throw new SetupError(`${label} failed`)
}

function saveMaster(ctx) {
  writeFileSync(ctx.paths.master, `${JSON.stringify(ctx.master, null, 2)}\n`)
}

// ---- steps -----------------------------------------------------------------

export function preflight(ctx) {
  const problems = []
  const configPlaceholders = placeholderPaths({
    email_from: ctx.config.email_from,
    cloudflare_account_id: ctx.config.cloudflare_account_id,
  })
  for (const path of configPlaceholders) problems.push(`setup config: fill ${path}`)
  for (const entry of releasedProducts(ctx.master)) {
    for (const tier of entry.tiers) {
      for (const path of placeholderPaths(tier.entitlements)) {
        problems.push(`product master: fill ${entry.product.product_id}/${tier.tier_id} entitlements.${path}`)
      }
    }
    for (const offer of entry.offers) {
      if (placeholderPaths(offer.amount_minor).length) {
        problems.push(`product master: fill ${entry.product.product_id} ${offer.interval || offer.purchase_type} amount_minor`)
      }
    }
  }
  const keyProblems = [
    checkStripeKey('STRIPE_SETUP_KEY', ctx.secrets.STRIPE_SETUP_KEY, ctx),
    checkStripeKey('STRIPE_WORKER_KEY', ctx.secrets.STRIPE_WORKER_KEY, ctx, { restricted: true }),
    ctx.secrets.RESEND_API_KEY ? null : 'RESEND_API_KEY is not set',
    ctx.secrets.CLOUDFLARE_API_TOKEN ? null : 'CLOUDFLARE_API_TOKEN is not set',
  ].filter(Boolean)
  problems.push(...keyProblems)
  return { ok: problems.length === 0, problems }
}

export function setEmailFrom(ctx) {
  const from = ctx.config.email_from
  if (placeholderPaths(from).length) throw new SetupError('email_from is still a placeholder')
  if (!/^([^<>"\n]+ <)?[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+>?$/.test(from)) {
    throw new SetupError('email_from must look like "Name <address@domain>" or "address@domain"')
  }
  const text = readFileSync(ctx.paths.wrangler, 'utf8')
  const header = `[env.${ctx.env}.vars]`
  const start = text.indexOf(header)
  if (start < 0) throw new SetupError(`${header} not found in wrangler.toml`)
  const sectionEnd = text.indexOf('\n[', start + header.length)
  const section = text.slice(start, sectionEnd < 0 ? undefined : sectionEnd)
  const line = /^LICENSE_EMAIL_FROM = ".*"$/m
  if (!line.test(section)) throw new SetupError(`LICENSE_EMAIL_FROM not found in ${header}`)
  const updated = section.replace(line, `LICENSE_EMAIL_FROM = ${JSON.stringify(from)}`)
  if (updated === section) return 'unchanged'
  if (ctx.apply) writeFileSync(ctx.paths.wrangler, text.replace(section, updated))
  return 'updated'
}

export async function checkResendDomain(ctx) {
  if (!ctx.secrets.RESEND_API_KEY) throw new SetupError('RESEND_API_KEY is not set')
  if (placeholderPaths(ctx.config.email_from).length) throw new SetupError('email_from is still a placeholder')
  const domain = ctx.config.email_from.match(/@([^>\s]+)/)?.[1]?.toLowerCase()
  const response = await ctx.fetch('https://api.resend.com/domains', {
    headers: { Authorization: `Bearer ${ctx.secrets.RESEND_API_KEY}` },
  })
  if (response.status === 401 || response.status === 403) {
    return `cannot list domains with this key (sending-only keys cannot); confirm ${domain} is verified in Resend`
  }
  if (!response.ok) throw new SetupError(`Resend domain check failed (${response.status})`)
  const { data = [] } = await response.json()
  const match = data.find((item) => item.name?.toLowerCase() === domain)
  if (!match) throw new SetupError(`Resend has no domain ${domain}; add and verify it first`)
  if (match.status !== 'verified') throw new SetupError(`Resend domain ${domain} is ${match.status}, not verified`)
  return `${domain} verified`
}

export function setWorkerSecrets(ctx) {
  const problem = checkStripeKey('STRIPE_WORKER_KEY', ctx.secrets.STRIPE_WORKER_KEY, ctx, { restricted: true })
  if (problem) throw new SetupError(problem)
  if (!ctx.secrets.RESEND_API_KEY) throw new SetupError('RESEND_API_KEY is not set')
  if (!ctx.apply) return ['STRIPE_SECRET_KEY', 'RESEND_API_KEY']
  putSecret(ctx, 'STRIPE_SECRET_KEY', ctx.secrets.STRIPE_WORKER_KEY)
  putSecret(ctx, 'RESEND_API_KEY', ctx.secrets.RESEND_API_KEY)
  return ['STRIPE_SECRET_KEY', 'RESEND_API_KEY']
}

export function ensureSigningKey(ctx) {
  const trustPath = join(ctx.paths.workerDir, 'trust', `tools-license-keys.${ctx.env}.json`)
  const store = JSON.parse(readFileSync(trustPath, 'utf8'))
  if (Object.keys(store).length) return `exists (${Object.keys(store).join(', ')})`
  if (!ctx.apply) return 'would generate'
  runOrThrow(ctx, 'node', ['scripts/provision-tools-signing-key.mjs', '--env', ctx.env], 'Signing key provisioning')
  return 'generated'
}

function requireSetupKey(ctx) {
  const problem = checkStripeKey('STRIPE_SETUP_KEY', ctx.secrets.STRIPE_SETUP_KEY, ctx)
  if (problem) throw new SetupError(problem)
}

export async function ensureStripeCatalog(ctx) {
  requireSetupKey(ctx)
  const actions = []
  let changed = false

  for (const entry of releasedProducts(ctx.master)) {
    const productId = entry.product.product_id
    const stripeId = stripeProductId(productId)
    try {
      await stripe(ctx, 'GET', `/products/${stripeId}`)
    } catch (error) {
      if (error.status !== 404) throw error
      actions.push(`create Stripe product ${stripeId}`)
      if (ctx.apply) {
        await stripe(ctx, 'POST', '/products', {
          id: stripeId,
          name: entry.product.display_name,
          'metadata[datomer_product_id]': productId,
          'metadata[datomer_product_line]': PRODUCT_LINE,
        }, { idempotencyKey: `tools-setup-product-${stripeId}` })
      }
    }

    for (const offer of entry.offers) {
      if (placeholderPaths(offer.amount_minor).length || !Number.isInteger(offer.amount_minor)) {
        throw new SetupError(`${productId} ${offer.interval || offer.purchase_type}: amount_minor must be filled in`)
      }
      const recurring = offer.purchase_type === 'recurring'
      if (recurring && !STRIPE_INTERVALS[offer.interval]) {
        throw new SetupError(`${productId}: unsupported interval ${offer.interval}`)
      }
      const lookupKey = priceLookupKey(productId, offer, tierIdFor(entry, offer))
      const currency = String(offer.currency || '').toLowerCase()
      const [existing] = (await stripe(ctx, 'GET', '/prices', {
        'lookup_keys[]': lookupKey, active: 'true', limit: '1',
      })).data || []

      let priceId = existing?.id
      if (existing) {
        const sameTerms = existing.unit_amount === offer.amount_minor
          && existing.currency === currency
          && (existing.recurring?.interval ?? null) === (recurring ? STRIPE_INTERVALS[offer.interval] : null)
        if (!sameTerms) {
          throw new SetupError(
            `Stripe price ${lookupKey} exists with different terms. Prices are immutable: `
            + 'archive it in Stripe (or add a new offer) before changing the amount.'
          )
        }
      } else {
        actions.push(`create Stripe price ${lookupKey} (${offer.amount_minor} ${currency})`)
        if (ctx.apply) {
          const created = await stripe(ctx, 'POST', '/prices', {
            product: stripeId,
            currency,
            unit_amount: String(offer.amount_minor),
            lookup_key: lookupKey,
            'metadata[datomer_offer_id]': offer.offer_id,
            'metadata[datomer_product_line]': PRODUCT_LINE,
            ...(recurring ? { 'recurring[interval]': STRIPE_INTERVALS[offer.interval] } : {}),
          }, { idempotencyKey: `tools-setup-price-${lookupKey}-${offer.amount_minor}-${currency}` })
          priceId = created.id
        }
      }

      if (priceId && offer.stripe_price_id?.[ctx.env] !== priceId) {
        offer.stripe_price_id = { ...offer.stripe_price_id, [ctx.env]: priceId }
        changed = true
        actions.push(`record ${lookupKey} = ${priceId} in product master`)
      }
    }
  }
  if (changed && ctx.apply) saveMaster(ctx)
  return actions
}

export function seedCatalog(ctx) {
  const args = ['scripts/seed-tools-catalog.mjs', '--env', ctx.env]
  if (!ctx.apply) args.push('--dry-run')
  runOrThrow(ctx, 'node', args, 'Catalog seed')
  return ctx.apply ? 'seeded' : 'dry run'
}

export async function ensureAccessBypass(ctx) {
  const accountId = ctx.config.cloudflare_account_id
  if (placeholderPaths(accountId).length || !/^[0-9a-f]{32}$/.test(accountId || '')) {
    throw new SetupError('cloudflare_account_id must be the 32-character account ID')
  }
  if (!ctx.secrets.CLOUDFLARE_API_TOKEN) throw new SetupError('CLOUDFLARE_API_TOKEN is not set')
  const domain = accessDomain(ctx)
  const apps = []
  for (let page = 1; page <= 20; page += 1) {
    const json = await cloudflare(ctx, 'GET', `/accounts/${accountId}/access/apps?per_page=100&page=${page}`)
    apps.push(...(json.result || []))
    if (page >= (json.result_info?.total_pages || 1)) break
  }
  const existing = apps.find((app) => app.domain === domain)
  if (existing) {
    const bypasses = (existing.policies || []).some((policy) => policy.decision === 'bypass')
    if (!bypasses) {
      throw new SetupError(`Access application for ${domain} exists without a Bypass policy; fix it in Zero Trust`)
    }
    return 'exists'
  }
  if (!ctx.apply) return `would create bypass for ${domain}`
  await cloudflare(ctx, 'POST', `/accounts/${accountId}/access/apps`, {
    name: `Stripe webhook (${ctx.env})`,
    type: 'self_hosted',
    domain,
    session_duration: '24h',
    policies: [{ name: 'Stripe webhook bypass', decision: 'bypass', include: [{ everyone: {} }] }],
  })
  return `created bypass for ${domain}`
}

export async function ensureWebhookEndpoint(ctx) {
  requireSetupKey(ctx)
  const url = webhookUrl(ctx)
  const endpoints = await stripeList(ctx, '/webhook_endpoints')
  const existing = endpoints.find((endpoint) => endpoint.url === url)
  if (existing) {
    const missing = WEBHOOK_EVENTS.filter((event) => !existing.enabled_events?.includes(event)
      && !existing.enabled_events?.includes('*'))
    if (missing.length && ctx.apply) {
      const params = {}
      WEBHOOK_EVENTS.forEach((event, index) => { params[`enabled_events[${index}]`] = event })
      await stripe(ctx, 'POST', `/webhook_endpoints/${existing.id}`, params)
    }
    return missing.length ? `updated events (${missing.join(', ')})` : 'exists'
  }
  if (!ctx.apply) return `would create ${url}`
  const params = { url, description: `Datomer tools licensing (${ctx.env})` }
  WEBHOOK_EVENTS.forEach((event, index) => { params[`enabled_events[${index}]`] = event })
  const created = await stripe(ctx, 'POST', '/webhook_endpoints', params)
  try {
    putSecret(ctx, 'STRIPE_WEBHOOK_SECRET', created.secret)
  } catch (error) {
    throw new SetupError(
      `${error.message}. The endpoint ${created.id} exists but its secret was not stored: `
      + 'roll its signing secret in the Stripe dashboard and run `wrangler secret put STRIPE_WEBHOOK_SECRET`.'
    )
  }
  return `created ${url} and stored STRIPE_WEBHOOK_SECRET`
}

export async function ensurePaymentLinks(ctx) {
  requireSetupKey(ctx)
  const links = await stripeList(ctx, '/payment_links', { active: 'true' })
  const byOffer = new Map(links
    .filter((link) => link.metadata?.datomer_product_line === PRODUCT_LINE)
    .map((link) => [link.metadata?.datomer_offer_id, link]))
  const result = []
  const actions = []
  for (const entry of releasedProducts(ctx.master)) {
    for (const offer of entry.offers) {
      const priceId = offer.stripe_price_id?.[ctx.env]
      const label = `${entry.product.product_id} ${offer.interval || offer.purchase_type}`
      if (!priceId || placeholderPaths(priceId).length) {
        actions.push(`skip ${label}: no ${ctx.env} price yet`)
        continue
      }
      let link = byOffer.get(offer.offer_id)
      if (!link) {
        actions.push(`create Payment Link for ${label}`)
        if (!ctx.apply) continue
        const params = {
          'line_items[0][price]': priceId,
          'line_items[0][quantity]': '1',
          'metadata[datomer_product_line]': PRODUCT_LINE,
          'metadata[datomer_offer_id]': offer.offer_id,
        }
        if (ctx.config.payment_link_redirect_url) {
          params['after_completion[type]'] = 'redirect'
          params['after_completion[redirect][url]'] = ctx.config.payment_link_redirect_url
        }
        link = await stripe(ctx, 'POST', '/payment_links', params, {
          idempotencyKey: `tools-setup-link-${ctx.env}-${offer.offer_id}-${priceId}`,
        })
      }
      result.push({ product_id: entry.product.product_id, offer_id: offer.offer_id, interval: offer.interval ?? null, url: link.url })
    }
  }
  if (ctx.apply) {
    writeFileSync(
      join(ctx.paths.workerDir, 'catalog', `tools-payment-links.${ctx.env}.json`),
      `${JSON.stringify(result, null, 2)}\n`
    )
  }
  return actions
}

export async function verifyWebhookReachable(ctx) {
  const response = await ctx.fetch(webhookUrl(ctx), { method: 'POST', body: '{}', redirect: 'manual' })
  const text = await response.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  if (response.status === 400 && body?.error === 'Invalid Stripe signature') return 'reachable and configured'
  if (response.status === 503 && body?.error) throw new SetupError(`Worker reachable but not configured: ${body.error}`)
  if ([301, 302, 303, 401, 403].includes(response.status)) {
    throw new SetupError(`Access is blocking ${webhookUrl(ctx)} (status ${response.status})`)
  }
  throw new SetupError(`Unexpected webhook response ${response.status}`)
}

export const STEPS = [
  ['email-from', 'Set LICENSE_EMAIL_FROM in wrangler.toml', setEmailFrom],
  ['resend-domain', 'Check the Resend sender domain', checkResendDomain],
  ['migrate', 'Apply D1 migrations', (ctx) => {
    if (!ctx.apply) return 'would apply'
    runOrThrow(ctx, 'npx', ['wrangler', 'd1', 'migrations', 'apply', ctx.environment.d1_database, '--remote', '--env', ctx.env], 'D1 migrations')
    return 'applied'
  }],
  ['deploy', 'Deploy the Worker', (ctx) => {
    if (!ctx.apply) return 'would deploy'
    runOrThrow(ctx, 'npx', ['wrangler', 'deploy', '--env', ctx.env], 'Deploy')
    return 'deployed'
  }],
  ['signing-key', 'Provision the tools signing key', ensureSigningKey],
  ['worker-secrets', 'Store Stripe and Resend Worker secrets', setWorkerSecrets],
  ['stripe-catalog', 'Create Stripe products and prices', ensureStripeCatalog],
  ['seed', 'Seed the D1 catalog', seedCatalog],
  ['access', 'Create the Cloudflare Access bypass for the webhook', ensureAccessBypass],
  ['stripe-webhook', 'Create the Stripe webhook endpoint', ensureWebhookEndpoint],
  ['payment-links', 'Create Stripe Payment Links', ensurePaymentLinks],
  ['verify', 'Check the webhook is reachable', verifyWebhookReachable],
]

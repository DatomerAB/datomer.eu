import { CatalogApiError, createOffer, createProduct, createTier } from '../../src/catalog.js'

export const SEED_ACTOR = { email: 'catalog-seed', role: 'catalog-admin' }
const PLACEHOLDER = 'REPLACE_ME'

// Only entries explicitly marked "release": true are seeded or sold.
export function releasedProducts(master) {
  return (master.products || []).filter((entry) => entry.release === true)
}

export function unreleasedProducts(master) {
  return (master.products || []).filter((entry) => entry.release !== true)
}

export function placeholderPaths(value, path = '') {
  if (typeof value === 'string') return value.includes(PLACEHOLDER) ? [path || '(root)'] : []
  if (Array.isArray(value)) return value.flatMap((item, index) => placeholderPaths(item, `${path}[${index}]`))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => placeholderPaths(item, path ? `${path}.${key}` : key))
  }
  return []
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Cannot render a non-finite number')
    return String(value)
  }
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`
  throw new Error(`Cannot render SQL value of type ${typeof value}`)
}

function render(statement) {
  let index = 0
  const sql = statement.sql.replace(/\?/g, () => sqlLiteral(statement.values[index++]))
  if (index !== statement.values.length) throw new Error('Placeholder count mismatch while rendering SQL')
  return `${sql.trim().replace(/\s+\n/g, '\n')};`
}

// Answers the catalog functions' read queries from the planned state instead of D1.
function recordingDb(state) {
  const statements = []
  return {
    statements,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          statement.values = values
          return statement
        },
        async first() {
          const [value] = statement.values
          if (sql.includes('SELECT 1 AS found FROM license_products')) {
            return state.products.has(value) ? { found: 1 } : null
          }
          if (sql.includes('SELECT product_id FROM license_tier_revisions')) {
            return state.tiers.has(value) ? { product_id: state.tiers.get(value) } : null
          }
          if (sql.includes('MAX(revision)')) return null
          throw new Error(`Unexpected seed query: ${sql}`)
        },
      }
      return statement
    },
    async batch(list) {
      statements.push(...list)
      return list.map(() => ({ meta: { changes: 1 } }))
    },
  }
}

export async function buildSeedSql(master, env, existing = {}) {
  if (!['preview', 'production'].includes(env)) throw new Error('env must be preview or production')
  const known = {
    products: new Set(existing.products || []),
    tiers: new Set(existing.tiers || []),
    offers: new Set(existing.offers || []),
  }
  const state = { products: new Set(), tiers: new Map() }
  const db = recordingDb(state)
  const blockers = []
  const pending = []
  const planned = []

  for (const entry of unreleasedProducts(master)) {
    pending.push(`${entry.product?.product_id}: not released (release is not true)`)
  }

  for (const entry of releasedProducts(master)) {
    const productId = entry.product?.product_id
    if (entry.product?.signing_key_set !== 'tools') {
      blockers.push(`${productId}: product master entries must use signing_key_set "tools"`)
      continue
    }
    const productPlaceholders = placeholderPaths(entry.product)
    if (productPlaceholders.length) {
      blockers.push(`${productId}: fill ${productPlaceholders.join(', ')}`)
      continue
    }
    try {
      if (!known.products.has(productId)) {
        await createProduct(db, entry.product, SEED_ACTOR)
        planned.push(`product ${productId}`)
      }
      state.products.add(productId)

      for (const tier of entry.tiers || []) {
        const tierLabel = `${productId}/${tier.tier_id}`
        if (known.tiers.has(tier.tier_revision_id)) {
          state.tiers.set(tier.tier_revision_id, productId)
          continue
        }
        const tierPlaceholders = placeholderPaths(tier)
        if (tierPlaceholders.length) {
          blockers.push(`tier ${tierLabel}: fill ${tierPlaceholders.join(', ')}`)
          continue
        }
        await createTier(db, { ...tier, product_id: productId }, SEED_ACTOR)
        state.tiers.set(tier.tier_revision_id, productId)
        planned.push(`tier ${tierLabel}`)
      }

      for (const offer of entry.offers || []) {
        const offerLabel = `${productId} ${offer.purchase_type}${offer.interval ? `/${offer.interval}` : ''}`
        if (known.offers.has(offer.offer_id)) continue
        if (!state.tiers.has(offer.tier_revision_id)) {
          pending.push(`offer ${offerLabel}: waiting for its tier`)
          continue
        }
        const { stripe_price_id: prices, ...terms } = offer
        const priceId = prices?.[env] ?? null
        const offerPlaceholders = placeholderPaths({ ...terms, stripe_price_id: priceId })
        if (offerPlaceholders.length) {
          pending.push(`offer ${offerLabel}: fill ${offerPlaceholders.join(', ')} for ${env}`)
          continue
        }
        await createOffer(db, { ...terms, product_id: productId, stripe_price_id: priceId }, SEED_ACTOR)
        planned.push(`offer ${offerLabel}`)
      }
    } catch (error) {
      if (!(error instanceof CatalogApiError)) throw error
      blockers.push(`${productId}: ${error.message}`)
    }
  }

  return { sql: db.statements.map(render).join('\n\n'), planned, pending, blockers }
}

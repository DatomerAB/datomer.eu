import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { buildSeedSql, placeholderPaths } from '../scripts/lib/catalog-seed.mjs'
import { createSqliteD1 } from './helpers/sqlite-d1.js'

const masterPath = new URL('../catalog/tools-product-master.json', import.meta.url)

function loadMaster() {
  return JSON.parse(readFileSync(masterPath, 'utf8'))
}

function filledMaster({ withPreviewPrices = true } = {}) {
  const master = loadMaster()
  master.products.forEach((entry, productIndex) => {
    entry.release = true
    for (const tier of entry.tiers) {
      tier.entitlements = { features: [`${entry.product.product_id}.pro`], limits: {} }
    }
    entry.offers.forEach((offer, offerIndex) => {
      offer.amount_minor = 900 + offerIndex * 9000
      offer.stripe_price_id = {
        preview: withPreviewPrices ? `price_test_${productIndex}_${offerIndex}` : 'REPLACE_ME',
        production: 'REPLACE_ME',
      }
    })
  })
  return master
}

test('the committed product master covers the three first-release tools products', () => {
  const master = loadMaster()
  assert.deepEqual(
    master.products.map((entry) => entry.product.product_id),
    ['marketing-planner', 'article-studio', 'datomer-co-pilot-kit']
  )
  for (const entry of master.products) {
    assert.equal(entry.product.signing_key_set, 'tools')
    for (const offer of entry.offers) {
      assert.ok(entry.tiers.some((tier) => tier.tier_revision_id === offer.tier_revision_id))
    }
  }
})

test('placeholders block tiers so nothing incomplete is seeded', async () => {
  const master = loadMaster()
  for (const entry of master.products) {
    entry.release = true
    for (const tier of entry.tiers) tier.entitlements = { features: ['REPLACE_ME'], limits: {} }
  }
  const result = await buildSeedSql(master, 'preview')
  assert.equal(result.blockers.length, 3)
  assert.match(result.blockers[0], /tier marketing-planner\/pro: fill entitlements\.features\[0\]/)
})

test('a filled master seeds valid catalog rows that the webhook can use', async () => {
  const { sql, planned, pending, blockers } = await buildSeedSql(filledMaster(), 'preview')
  assert.deepEqual(blockers, [])
  assert.deepEqual(pending, [])
  assert.equal(planned.length, 12)

  const db = createSqliteD1()
  db.sqlite.exec(sql)
  const products = db.sqlite.prepare('SELECT product_id, signing_key_set FROM license_products ORDER BY product_id').all()
  assert.deepEqual(products.map((row) => row.signing_key_set), ['tools', 'tools', 'tools'])
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM license_tier_revisions').get().count, 3)
  const offers = db.sqlite.prepare('SELECT purchase_type, interval, stripe_price_id FROM license_offers').all()
  assert.equal(offers.length, 6)
  assert.ok(offers.every((offer) => offer.purchase_type === 'recurring' && offer.stripe_price_id.startsWith('price_test_')))
  const audit = db.sqlite.prepare("SELECT COUNT(*) AS count FROM license_admin_audit WHERE actor_email = 'catalog-seed'").get()
  assert.equal(audit.count, 12)
})

test('offers wait for their environment price ID while products and tiers are seeded', async () => {
  const { planned, pending, blockers } = await buildSeedSql(filledMaster({ withPreviewPrices: false }), 'preview')
  assert.deepEqual(blockers, [])
  assert.equal(planned.length, 6)
  assert.equal(pending.length, 6)
  assert.match(pending[0], /stripe_price_id for preview/)
})

test('re-running skips everything that already exists', async () => {
  const master = filledMaster()
  const existing = {
    products: master.products.map((entry) => entry.product.product_id),
    tiers: master.products.flatMap((entry) => entry.tiers.map((tier) => tier.tier_revision_id)),
    offers: master.products.flatMap((entry) => entry.offers.map((offer) => offer.offer_id)),
  }
  const result = await buildSeedSql(master, 'preview', existing)
  assert.equal(result.sql, '')
  assert.deepEqual(result.planned, [])
})

test('placeholderPaths reports nested locations', () => {
  assert.deepEqual(
    placeholderPaths({ a: { b: ['ok', 'REPLACE_ME'] }, c: 'REPLACE_ME' }),
    ['a.b[1]', 'c']
  )
})

test('the committed master releases all three first-release products', async () => {
  const master = loadMaster()
  assert.deepEqual(
    master.products.map((entry) => [entry.product.product_id, entry.release]),
    [['marketing-planner', true], ['article-studio', true], ['datomer-co-pilot-kit', true]]
  )
  assert.deepEqual(
    master.products.map((entry) => entry.tiers[0].entitlements.features),
    [['generate'], ['generate', 'polish', 'serve'], ['advanced-agents', 'scoped-instructions', 'discovery-skill']]
  )
})

test('an unreleased product is skipped and reported', async () => {
  const master = filledMaster()
  master.products[0].release = false
  const { sql, planned, pending } = await buildSeedSql(master, 'preview')
  assert.ok(pending.includes('marketing-planner: not released (release is not true)'))
  assert.ok(planned.every((item) => !item.includes('marketing-planner')))
  assert.doesNotMatch(sql, /marketing-planner/)
})

test('a product without an explicit release flag is treated as not released', async () => {
  const master = filledMaster()
  delete master.products[0].release
  const { planned } = await buildSeedSql(master, 'preview')
  assert.ok(planned.every((item) => !item.includes('marketing-planner')))
})

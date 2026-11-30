import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'

import { createProduct, createTier } from '../src/catalog.js'
import { issueLicense, reissueLicense } from '../src/licenses.js'
import { createSqliteD1 } from './helpers/sqlite-d1.js'

const actor = { email: 'ops@example.test', role: 'security-admin' }
const toolsKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const defaultKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

function pem(keys) {
  return keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

function verifyWith(token, keys) {
  const [header, payload, signature] = token.split('.')
  return {
    valid: verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: keys.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    ),
    kid: JSON.parse(Buffer.from(header, 'base64url')).kid,
  }
}

async function catalog(db, productId, signingKeySet) {
  const product = { product_id: productId, display_name: productId, software_type: 'web', access_mode: 'online' }
  if (signingKeySet) product.signing_key_set = signingKeySet
  await createProduct(db, product, actor)
  return createTier(db, {
    product_id: productId,
    tier_id: 'pro',
    display_name: 'Pro',
    entitlements: { features: ['all'], limits: {} },
  }, actor)
}

const fullEnv = (db) => ({
  LICENSE_DB: db,
  LICENSE_V2_SIGNING_KEY_PEM: pem(defaultKeys),
  LICENSE_V2_KEY_ID: 'default-1',
  TOOLS_LICENSE_SIGNING_KEY_PEM: pem(toolsKeys),
  TOOLS_LICENSE_KEY_ID: 'tools-1',
})

test('products default to the existing key set and can opt into the tools key set', async () => {
  const db = createSqliteD1()
  await catalog(db, 'legacy-product')
  await catalog(db, 'article-studio', 'tools')
  const rows = db.sqlite.prepare('SELECT product_id, signing_key_set FROM license_products ORDER BY product_id').all()
  assert.deepEqual(rows.map((row) => ({ ...row })), [
    { product_id: 'article-studio', signing_key_set: 'tools' },
    { product_id: 'legacy-product', signing_key_set: 'default' },
  ])
  await assert.rejects(
    createProduct(db, {
      product_id: 'bad', display_name: 'Bad', software_type: 'web', access_mode: 'online',
      signing_key_set: 'par-prod',
    }, actor),
    /Invalid signing_key_set/
  )
})

test('portal issuance and reissue sign each product with its own key set', async () => {
  const db = createSqliteD1()
  const legacyTier = await catalog(db, 'legacy-product')
  const toolsTier = await catalog(db, 'article-studio', 'tools')
  const env = fullEnv(db)

  const legacy = await issueLicense(db, env, {
    product_id: 'legacy-product', tier_revision_id: legacyTier.tier_revision_id, subject: 'customer-1',
  }, actor)
  const tools = await issueLicense(db, env, {
    product_id: 'article-studio', tier_revision_id: toolsTier.tier_revision_id, subject: 'customer-2',
  }, actor)

  assert.deepEqual(verifyWith(legacy.token, defaultKeys), { valid: true, kid: 'default-1' })
  assert.deepEqual(verifyWith(tools.token, toolsKeys), { valid: true, kid: 'tools-1' })
  assert.equal(verifyWith(tools.token, defaultKeys).valid, false)

  const reissued = await reissueLicense(db, env, tools.record.license_id, actor)
  assert.deepEqual(verifyWith(reissued.token, toolsKeys), { valid: true, kid: 'tools-1' })
})

test('a tools product never falls back to the default key when the tools key is missing', async () => {
  const db = createSqliteD1()
  const toolsTier = await catalog(db, 'article-studio', 'tools')
  const env = fullEnv(db)
  delete env.TOOLS_LICENSE_SIGNING_KEY_PEM

  await assert.rejects(
    issueLicense(db, env, {
      product_id: 'article-studio', tier_revision_id: toolsTier.tier_revision_id, subject: 'customer-2',
    }, actor),
    (error) => error.status === 503 && error.message === 'Tools license signing is not configured'
  )
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM license_records').get().count, 0)
})

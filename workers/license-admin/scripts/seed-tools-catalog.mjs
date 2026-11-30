#!/usr/bin/env node
// Seeds the tools product master into the license registry D1 database.
//
//   node scripts/seed-tools-catalog.mjs --env preview --dry-run   # print SQL, touch nothing
//   node scripts/seed-tools-catalog.mjs --env preview             # apply to preview D1
//   node scripts/seed-tools-catalog.mjs --env production          # apply to production D1
//
// Re-running is safe: products, tiers, and offers that already exist are skipped.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildSeedSql } from './lib/catalog-seed.mjs'

const workerDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const DATABASES = {
  preview: 'datomer-license-registry-preview',
  production: 'datomer-license-registry-production',
}

function parseArgs(argv) {
  const args = { dryRun: false, master: join(workerDir, 'catalog', 'tools-product-master.json') }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--env') args.env = argv[++index]
    else if (value === '--master') args.master = argv[++index]
    else if (value === '--dry-run') args.dryRun = true
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (!DATABASES[args.env]) throw new Error('--env must be preview or production')
  return args
}

function wrangler(args, { capture = false } = {}) {
  const result = spawnSync('npx', ['wrangler', ...args], {
    cwd: workerDir,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
  })
  if (result.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed`)
  return result.stdout
}

function existingIds(env) {
  const output = wrangler([
    'd1', 'execute', DATABASES[env], '--remote', '--env', env, '--json', '--command',
    "SELECT 'product' AS kind, product_id AS id FROM license_products "
    + "UNION ALL SELECT 'tier', tier_revision_id FROM license_tier_revisions "
    + "UNION ALL SELECT 'offer', offer_id FROM license_offers",
  ], { capture: true })
  const parsed = JSON.parse(output.slice(output.indexOf('[')))
  const rows = parsed.flatMap((result) => result.results || [])
  const ids = { products: [], tiers: [], offers: [] }
  for (const row of rows) ids[`${row.kind}s`]?.push(row.id)
  return ids
}

function report(label, items) {
  if (!items.length) return
  console.log(`${label}:`)
  for (const item of items) console.log(`  - ${item}`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const master = JSON.parse(readFileSync(args.master, 'utf8'))
  const existing = args.dryRun ? {} : existingIds(args.env)
  const { sql, planned, pending, blockers } = await buildSeedSql(master, args.env, existing)

  report('Blocked (fix the product master first)', blockers)
  report('Will create', planned)
  report('Not yet seeded', pending)
  if (blockers.length) {
    process.exitCode = 1
    return
  }
  if (!sql) {
    console.log('Nothing to seed.')
    return
  }
  if (args.dryRun) {
    console.log('\n-- SQL (dry run, not applied) --\n')
    console.log(sql)
    return
  }

  const directory = mkdtempSync(join(tmpdir(), 'tools-catalog-seed-'))
  const file = join(directory, 'seed.sql')
  try {
    writeFileSync(file, `${sql}\n`)
    wrangler(['d1', 'execute', DATABASES[args.env], '--remote', '--env', args.env, '--file', file])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  console.log(`Seeded ${planned.length} catalog item(s) into ${args.env}.`)
}

main().catch((error) => {
  console.error(`seed-tools-catalog: ${error.message}`)
  process.exit(1)
})

#!/usr/bin/env node
// One command for tools licensing setup. Dry run by default; nothing changes without --apply.
//
//   node scripts/setup-tools-licensing.mjs --env preview                 # plan only
//   node scripts/setup-tools-licensing.mjs --env preview --apply
//   node scripts/setup-tools-licensing.mjs --env preview --apply --only stripe-catalog,seed
//   node scripts/setup-tools-licensing.mjs --env production --apply --yes
//
// Secrets come from environment variables only: STRIPE_SETUP_KEY, STRIPE_WORKER_KEY,
// RESEND_API_KEY, CLOUDFLARE_API_TOKEN. See TOOLS_LICENSING_SETUP.md.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { STEPS, SetupError, preflight } from './lib/tools-setup.mjs'

const workerDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const SECRET_NAMES = ['STRIPE_SETUP_KEY', 'STRIPE_WORKER_KEY', 'RESEND_API_KEY', 'CLOUDFLARE_API_TOKEN']

function parseArgs(argv) {
  const args = { apply: false, yes: false, only: null, skip: new Set() }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--env') args.env = argv[++index]
    else if (value === '--apply') args.apply = true
    else if (value === '--yes') args.yes = true
    else if (value === '--only') args.only = new Set(argv[++index].split(','))
    else if (value === '--skip') args.skip = new Set(argv[++index].split(','))
    else if (value === '--list') args.list = true
    else throw new SetupError(`Unknown argument: ${value}`)
  }
  return args
}

function run(command, args, { input } = {}) {
  return spawnSync(command, args, {
    cwd: workerDir,
    input,
    stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.list) {
    for (const [name, description] of STEPS) console.log(`${name.padEnd(15)} ${description}`)
    return
  }
  const paths = {
    workerDir,
    master: join(workerDir, 'catalog', 'tools-product-master.json'),
    config: join(workerDir, 'catalog', 'tools-licensing.setup.json'),
    wrangler: join(workerDir, 'wrangler.toml'),
  }
  const config = JSON.parse(readFileSync(paths.config, 'utf8'))
  const environment = config.environments?.[args.env]
  if (!environment) throw new SetupError('--env must be preview or production')
  if (args.apply && args.env === 'production' && !args.yes) {
    throw new SetupError('Refusing to change production without --yes')
  }
  const unknown = [...(args.only || []), ...args.skip].filter((name) => !STEPS.some(([step]) => step === name))
  if (unknown.length) throw new SetupError(`Unknown step(s): ${unknown.join(', ')} (see --list)`)

  const ctx = {
    env: args.env,
    environment,
    config,
    master: JSON.parse(readFileSync(paths.master, 'utf8')),
    secrets: Object.fromEntries(SECRET_NAMES.map((name) => [name, process.env[name] || ''])),
    fetch: globalThis.fetch,
    run,
    apply: args.apply,
    paths,
  }

  console.log(`Tools licensing setup for ${args.env} (${args.apply ? 'APPLY' : 'dry run'})`)
  const check = preflight(ctx)
  if (!check.ok) {
    console.log('Still to provide:')
    for (const problem of check.problems) console.log(`  - ${problem}`)
  }

  let failed = 0
  for (const [name, description, step] of STEPS) {
    if ((args.only && !args.only.has(name)) || args.skip.has(name)) continue
    try {
      const result = await step(ctx)
      const detail = Array.isArray(result) ? (result.length ? `\n      ${result.join('\n      ')}` : 'nothing to do') : result
      console.log(`✔ ${name}: ${detail}`)
    } catch (error) {
      if (!(error instanceof SetupError)) throw error
      failed += 1
      console.log(`✖ ${name}: ${error.message}`)
      if (args.apply) {
        console.log('Stopped. Fix the problem above and re-run; completed steps are skipped automatically.')
        process.exitCode = 1
        return
      }
    }
  }
  if (failed) process.exitCode = 1
}

main().catch((error) => {
  console.error(`setup-tools-licensing: ${error.message}`)
  process.exit(1)
})

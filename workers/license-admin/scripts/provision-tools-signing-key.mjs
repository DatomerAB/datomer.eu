#!/usr/bin/env node
// Generates the tools license signing keypair in memory, stores the private key and key ID
// as Worker secrets through Wrangler stdin, and writes only the public trust store to disk.
//
//   node scripts/provision-tools-signing-key.mjs --env preview
//   node scripts/provision-tools-signing-key.mjs --env production
//   node scripts/provision-tools-signing-key.mjs --env preview --dry-run
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ENVIRONMENTS = new Set(['preview', 'production'])
const workerDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = { dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--env') args.env = argv[++index]
    else if (value === '--kid') args.kid = argv[++index]
    else if (value === '--dry-run') args.dryRun = true
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (!ENVIRONMENTS.has(args.env)) throw new Error('--env must be preview or production')
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  args.kid ??= `datomer-tools-${args.env}-${today}-1`
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(args.kid)) throw new Error('Invalid --kid')
  return args
}

function putSecret(name, value, env) {
  const result = spawnSync('npx', ['wrangler', 'secret', 'put', name, '--env', env], {
    cwd: workerDir,
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  if (result.status !== 0) throw new Error(`wrangler secret put ${name} failed`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const trustPath = join(workerDir, 'trust', `tools-license-keys.${args.env}.json`)
  if (existsSync(trustPath)) {
    const current = JSON.parse(readFileSync(trustPath, 'utf8'))
    if (Object.keys(current).length > 0) {
      throw new Error(
        `${trustPath} already lists ${Object.keys(current).join(', ')}. `
        + 'Rotation is a coordinated release; follow TOOLS_LICENSING_SETUP.md instead of re-running.'
      )
    }
  }

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const trustStore = { [args.kid]: Buffer.from(publicPem).toString('base64') }

  if (args.dryRun) {
    console.log(`Dry run: key ID ${args.kid}; private key discarded, nothing stored.`)
    console.log(JSON.stringify(trustStore, null, 2))
    return
  }

  putSecret('TOOLS_LICENSE_SIGNING_KEY_PEM', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), args.env)
  putSecret('TOOLS_LICENSE_KEY_ID', args.kid, args.env)

  mkdirSync(dirname(trustPath), { recursive: true })
  writeFileSync(trustPath, `${JSON.stringify(trustStore, null, 2)}\n`)
  console.log(`Stored secrets for ${args.env} with key ID ${args.kid}.`)
  console.log(`Public trust store written to ${trustPath}. Commit it and copy it into each product verifier.`)
}

try {
  main()
} catch (error) {
  console.error(`provision-tools-signing-key: ${error.message}`)
  process.exit(1)
}

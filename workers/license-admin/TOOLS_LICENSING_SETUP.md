# Tools licensing setup

Automated licensing for the first tools release: **Marketing Planner**, **Article Studio**,
and **Datomer Co-pilot Kit**. Pär is out of scope and unaffected: it keeps its own
checkout, webhook, and `LICENSE_V2_*` signing key.

```text
Stripe Payment Link ──► Checkout ──► POST /webhook/stripe (this Worker)
                                       │ verify signature, map price → tools offer
                                       ▼
                         D1: license record + delivery outbox (one per session)
                                       │ sign with TOOLS key at send time
                                       ▼
                         Resend email ──► customer installs key ──► app verifies offline
invoice.paid ──► extend valid_until ──► new key emailed
```

Everything below is a placeholder until you fill it in. The code fails closed while any of
it is missing: no key means no issuance (503, Stripe retries), no email config means
deliveries wait in the outbox, and an empty trust store means the apps reject every key.

## Fast path: one command

`scripts/setup-tools-licensing.mjs` does all of the steps below for one environment. It is
idempotent (re-running skips what exists), dry-run by default, and stops at the first failure
when applying.

**1. Fill the placeholders (two files, no secrets):**

| File | Fill |
|------|------|
| `catalog/tools-product-master.json` | `amount_minor` per offer (cents, e.g. `900` = €9.00). Feature IDs are already set. Leave `stripe_price_id` as is; the script fills it. Only entries with `"release": true` are seeded and sold; all three products are released. |
| `catalog/tools-licensing.setup.json` | `email_from` (sender on a Resend-verified domain), `cloudflare_account_id` (32 hex characters: `npx wrangler whoami`), optional `payment_link_redirect_url`. |

**2. Get four credentials and export them only in your terminal session.** `read -rs`
keeps them out of shell history and off the screen:

```sh
read -rs STRIPE_SETUP_KEY && export STRIPE_SETUP_KEY
read -rs STRIPE_WORKER_KEY && export STRIPE_WORKER_KEY
read -rs RESEND_API_KEY && export RESEND_API_KEY
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
npx wrangler login
```

| Variable | What it is | Where to get it |
|----------|-----------|-----------------|
| `STRIPE_SETUP_KEY` | Used only by this script to create products, prices, Payment Links, and the webhook. Not stored. | Stripe → Developers → API keys: the secret key (`sk_test_…` for preview, `sk_live_…` for production), or a restricted key with write access to Products, Prices, Payment Links, and Webhook Endpoints. |
| `STRIPE_WORKER_KEY` | Stored as the Worker's `STRIPE_SECRET_KEY`; only lists Checkout Session line items. | Stripe → Developers → API keys → **Create restricted key** (`rk_…`) with read access to Checkout Sessions. |
| `RESEND_API_KEY` | Stored as the Worker's `RESEND_API_KEY`. | Resend → API Keys → **Create**, *Sending access*, domain `datomer.eu`. A full-access key also lets the script confirm the domain is verified. |
| `CLOUDFLARE_API_TOKEN` | Used only by this script to create the Access bypass. Not stored. | Cloudflare → My Profile → API Tokens → **Create custom token** with *Account → Access: Apps and Policies → Edit*. |

The script checks each Stripe key's mode: preview needs test-mode keys, production needs
live-mode keys.

**3. Run it:**

```sh
node scripts/setup-tools-licensing.mjs --env preview                 # plan: lists what is missing
node scripts/setup-tools-licensing.mjs --env preview --apply         # do it
node scripts/setup-tools-licensing.mjs --list                        # step names
node scripts/setup-tools-licensing.mjs --env preview --apply --only stripe-catalog,seed
node scripts/setup-tools-licensing.mjs --env production --apply --yes
```

Steps, in order: `email-from`, `resend-domain`, `migrate`, `deploy`, `signing-key`,
`worker-secrets`, `stripe-catalog`, `seed`, `access`, `stripe-webhook`, `payment-links`,
and `verify`. The script then writes:

- `trust/tools-license-keys.<env>.json`: the public key to commit and copy into the apps (step 10).
- `catalog/tools-product-master.json`: now with the Stripe price IDs; commit it.
- `catalog/tools-payment-links.<env>.json`: the buy links for the datomer.eu product pages.
- `wrangler.toml`: `LICENSE_EMAIL_FROM` for the environment; commit it. The script redeploys
  in its `deploy` step. If you change the sender later, re-run with `--only email-from,deploy`.

Then do the end-to-end test (step 11). The manual steps below are what the script automates;
use them if you prefer the dashboards.

## What you need to fetch

Never paste secret values into chat, tickets, or files. Secrets go straight into
`wrangler secret put`, which reads from your terminal.

| # | Item | Where it goes | How to get it |
|---|------|---------------|---------------|
| 1 | Tools signing keypair | Secrets `TOOLS_LICENSE_SIGNING_KEY_PEM`, `TOOLS_LICENSE_KEY_ID`; public half in `trust/tools-license-keys.<env>.json` | Generated by `scripts/provision-tools-signing-key.mjs` (step 2). Nothing to fetch. |
| 2 | Stripe products and prices | `catalog/tools-product-master.json` → `stripe_price_id.preview` (test mode) and `.production` (live mode) | Stripe → Product catalog → **Add product**, one per tool, each with a monthly and yearly recurring EUR price. Copy the `price_…` IDs. Do it once in test mode and once in live mode. |
| 3 | Prices and entitlements | `catalog/tools-product-master.json` → `amount_minor` (cents) and `entitlements.features` | Your product decision. Features are short IDs the apps check, e.g. `campaigns`, `advanced-agents`. |
| 4 | `STRIPE_SECRET_KEY` | Worker secret | Stripe → Developers → API keys → **Create restricted key** with read access to **Checkout Sessions** (the Worker only lists a session's line items). Test-mode key for preview, live-mode key for production. If the Worker logs `line items request failed with status 403`, add the permission Stripe names in that error. |
| 5 | `STRIPE_WEBHOOK_SECRET` | Worker secret | Stripe → Developers → Webhooks → **Add endpoint** (details in step 4). Reveal the signing secret (`whsec_…`). |
| 6 | `RESEND_API_KEY` | Worker secret | Resend → API Keys → **Create**, permission *Sending access*, domain `datomer.eu`. |
| 7 | `LICENSE_EMAIL_FROM` | `wrangler.toml` `[env.*.vars]` | A sender on a Resend-verified domain, e.g. `Datomer Licenses <licenses@datomer.eu>`. Check Resend → Domains shows `datomer.eu` as verified. |
| 8 | Payment Links | datomer.eu product pages | Created from the price IDs (step 8). |
| 9 | Access bypass for the webhook | Cloudflare Zero Trust | Step 5. |

## Order of operations

Do everything in **preview** (Stripe test mode) first, run the end-to-end test, then repeat
for **production** (Stripe live mode).

### 1. Deploy the Worker

```sh
cd workers/license-admin
npx wrangler d1 migrations apply datomer-license-registry-preview --remote --env preview
npm run deploy:preview
```

Migrations `0004` (Stripe link + delivery outbox) and `0005` (`signing_key_set`, default
`default`) do not change existing rows' behavior.

### 2. Provision the tools signing key

```sh
node scripts/provision-tools-signing-key.mjs --env preview
```

The private key is generated in memory and piped into `wrangler secret put`; it is never
written to disk or shown. The script writes the public trust store to
`trust/tools-license-keys.preview.json`. Commit that file. It refuses to run again once a
key exists; see [Key rotation](#key-rotation).

### 3. Stripe products and the restricted key

Dashboard (test mode) or Stripe CLI:

```sh
stripe products create --name "Marketing Planner"
stripe prices create --product prod_XXX --currency eur --unit-amount 900 -d "recurring[interval]=month"
stripe prices create --product prod_XXX --currency eur --unit-amount 9000 -d "recurring[interval]=year"
# repeat for Article Studio and Datomer Co-pilot Kit; add --live for live mode
```

Create the restricted key (item 4), then:

```sh
npx wrangler secret put STRIPE_SECRET_KEY --env preview
```

### 4. Stripe webhook endpoint

Add a **new** endpoint; do not change the existing datomer.eu `/api/stripe-webhook` one.

- URL: `https://admin-preview.products.datomer.eu/webhook/stripe` (live mode:
  `https://admin.products.datomer.eu/webhook/stripe`)
- Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `invoice.paid`

```sh
stripe webhook_endpoints create \
  --url https://admin-preview.products.datomer.eu/webhook/stripe \
  -d "enabled_events[]=checkout.session.completed" \
  -d "enabled_events[]=checkout.session.async_payment_succeeded" \
  -d "enabled_events[]=invoice.paid"
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env preview
```

The Worker uses the `whsec_…` value exactly as Stripe shows it, like Stripe's own
libraries.

### 5. Let Stripe through Cloudflare Access

The admin hostname is behind Access, which would block Stripe. In Zero Trust → Access →
Applications, add a self-hosted application for path `/webhook/stripe` on
`admin-preview.products.datomer.eu` (and later `admin.products.datomer.eu`) with a single
**Bypass / Everyone** policy. Everything else stays protected.

Check it:

```sh
curl -si -X POST https://admin-preview.products.datomer.eu/webhook/stripe | head -1
```

Expect `HTTP/2 400` (invalid signature) or `503` (secrets missing). A `302` or `403` from
Access means the bypass is not active.

### 6. Email

```sh
npx wrangler secret put RESEND_API_KEY --env preview
```

Set `LICENSE_EMAIL_FROM` in `wrangler.toml` for the environment and redeploy. Until both
are set, deliveries stay queued and the 5-minute cron sends them once configured.

### 7. Seed the catalog

Fill in the REPLACE_ME values in `catalog/tools-product-master.json`, then:

```sh
node scripts/seed-tools-catalog.mjs --env preview --dry-run   # review SQL
node scripts/seed-tools-catalog.mjs --env preview
```

Products and tiers are seeded once entitlements are filled. Each offer is seeded once its
price and Stripe price ID for that environment exist. Re-running skips what is already
there. Later changes go through the admin portal (tier revisions are immutable).

### 8. Payment Links

One link per price. The `datomer_product_line=tools` metadata is copied onto each Checkout
Session and makes the legacy Pär webhook skip the purchase, so tools buyers never receive a
Pär key.

```sh
stripe payment_links create \
  -d "line_items[0][price]=price_XXX" -d "line_items[0][quantity]=1" \
  -d "metadata[datomer_product_line]=tools"
```

Every tools checkout must carry that metadata. Without it, the legacy webhook also emails a
`PÄR-…` key. Create links only after the offers are seeded (step 7). If a marked purchase
arrives before its offer exists, the Worker answers 500 and logs the session ID, so Stripe
retries for up to 3 days; seed the offer and the next retry issues the license.

### 9. Check configuration

Open `https://admin-preview.products.datomer.eu/api/me` while signed in.
`signing_configuration.key_sets.tools` must show both values `true`.

### 10. Ship the trust store to the apps

| App | Trust store file |
|-----|------------------|
| Marketing Planner, Article Studio | `tools/datomer_license/src/datomer_license/trusted_keys.json` |
| Datomer Co-pilot Kit | `coding-agent-kit/license/trusted-keys.json` |

Release builds contain **only** the production store
(`trust/tools-license-keys.production.json`). For preview testing, copy the preview store
into a test branch of the app; never release it. All three files use the same
`{ "kid": "base64 PEM" }` format, so a copy is enough (paths assume the repos sit side by
side, with this file's folder as the working directory):

```sh
cp trust/tools-license-keys.production.json ../../../tools/datomer_license/src/datomer_license/trusted_keys.json
cp trust/tools-license-keys.production.json ../../../datomer-co-pilot-kit/license/trusted-keys.json
```

Then run each app's tests and `status` command to confirm the key loads.

Do this **before** merging the tools changes that add the license gate. Until the
trust store has a key, `marketing-planner generate` and `article-studio generate|polish|serve`
fail for everyone. Issue Datomer staff licenses from the admin portal and install them
with `datomer-license install --product <id>` at the same time.

### 11. End-to-end test (preview)

1. Open a test Payment Link and pay with card `4242 4242 4242 4242`.
2. The license email arrives; install the key
   (`datomer-license install --product marketing-planner` or `npm run license -- install`),
   then run `status`.
3. Resend the event (`stripe events resend evt_…`): no second license and no second email.
4. Renewal: create the subscription on a
   [test clock](https://docs.stripe.com/billing/testing/test-clocks), advance one month,
   and confirm a renewal email with a later expiry.
5. Revoke the license in the portal; pending deliveries for it are not sent.

### 12. Production

Repeat steps 1–10 with `--env production`, Stripe live mode, and the production URLs.

## Operations

- **Pause issuance:** disable the endpoint in Stripe, or delete `TOOLS_LICENSE_KEY_ID`
  (the webhook returns 503; Stripe retries for up to 3 days).
- **Failed emails:** `license_deliveries` rows with `status = 'failed'` keep the recipient
  for a manual retry; set `status = 'pending'`, `attempts = 0`, `next_attempt_at` to now.
- **Refunds:** revoke the license in the portal. Subscriptions also lapse on their own
  three days after the last paid period.

## Key rotation

Rotation is a coordinated release, never a quick fix:

1. Generate a new key with a new `kid`, without switching the Worker yet.
2. Add the new public key to every app's trust store **alongside** the old one, and
   release the apps.
3. Switch the Worker secrets to the new key.
4. Keep the old `kid` in trust stores while any license signed with it is valid. Perpetual
   licenses mean forever, so only offer recurring plans unless you accept that.

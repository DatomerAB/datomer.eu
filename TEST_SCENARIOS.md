# Human tester scenarios

This document is designed for a person who is testing the site without prior product knowledge. It covers the main user journeys, the key checks, and the expected outcomes.

## New feature: Daily summary subsystem

This section covers the automated daily summary introduced in August 2026. Test it separately from the main site flows.

### Goal

Ensure every form submission is stored, counted, and included in the daily CSV summary email sent to `hello@datomer.eu`.

### Prerequisites

- Staging site is deployed.
- Daily-summary Worker is deployed to preview.
- `DAILY_SUMMARY_SECRET` is configured in Cloudflare Pages preview environment.
- `PREVIEW_DAILY_SUMMARY_SECRET` is configured in GitHub and on the Worker.
- Resend API key is configured for both Pages and Worker preview environments.

### Scenario D1: Submit a contact form

#### Steps
1. Open the staging preview URL.
2. Scroll to the contact section.
3. Fill in all required fields.
4. Complete the Turnstile challenge if shown.
5. Submit the form.

#### Expected outcome
- The user sees a success message.
- A confirmation email is sent to the user's address.
- The submission is stored in D1.

### Scenario D2: Submit the waitlist form

#### Steps
1. Open the staging preview URL.
2. Find the waitlist form.
3. Enter a valid email address.
4. Submit the form.

#### Expected outcome
- The user sees a success message.
- A confirmation email is sent to the user.
- The submission appears in D1 with source `waitlist`.

### Scenario D3: Submit the newsletter form

#### Steps
1. Open the staging preview URL.
2. Find the newsletter signup form.
3. Enter a valid email address.
4. Submit the form.

#### Expected outcome
- The user sees a success message.
- The submission appears in D1 with source `newsletter`.

### Scenario D4: Trigger the daily summary manually

#### Steps
1. Submit at least one form so data exists in D1.
2. Trigger the summary using any of the supported methods:

   **Option A — npm script (recommended):**
   ```bash
   DAILY_SUMMARY_SECRET=<secret> npm run summary
   ```

   **Option B — curl the Worker directly:**
   ```bash
   curl -X POST -H "Authorization: Bearer <PREVIEW_DAILY_SUMMARY_SECRET>" \
     https://datomer-daily-summary-preview.jay-tchinnaswamy.workers.dev/
   ```

   **Option C — curl the Pages admin endpoint:**
   ```bash
   curl -X POST -L -H "Authorization: Bearer <DAILY_SUMMARY_SECRET>" \
     https://<preview-url>/api/admin/daily-summary
   ```
3. Note the JSON response.

#### Expected outcome
- Response shows `ok: true`.
- `count` matches the number of submissions in the last 24 hours.
- `emailResult.sent` is `true`.

### Scenario D5: Verify the summary email

#### Steps
1. Open the inbox for `hello@datomer.eu`.
2. Find the latest daily summary email.
3. Open the email and download the CSV attachment.
4. Open the CSV in a spreadsheet or text editor.

#### Expected outcome
- Email subject contains the date and "Daily summary".
- CSV includes all submitted forms from the last 24 hours.
- Each row has the correct category, time, email, name, and message.
- The email body shows a breakdown by category.

### Scenario D6: Verify the Pages admin endpoint

#### Steps
1. Find the staging preview URL in Cloudflare Pages.
2. Trigger the Pages admin endpoint. Examples:
   ```bash
   # npm script
   DAILY_SUMMARY_SECRET=<secret> npm run summary:pages -- https://<preview-url>

   # curl directly
   curl -X POST -L -H "Authorization: Bearer <DAILY_SUMMARY_SECRET>" \
     https://<preview-url>/api/admin/daily-summary
   ```

#### Expected outcome
- Response shows `ok: true`.
- The summary email is sent.

### Scenario D7: Empty day behavior

#### Steps
1. Ensure no new submissions exist in the last 24 hours.
2. Trigger the summary manually.

#### Expected outcome
- Response shows `ok: true` and `count: 0`.
- A summary email is still sent stating there were no submissions.

### Scenario D8: Unauthorized access

#### Steps
1. Trigger the Worker without a token:
   ```bash
   curl https://datomer-daily-summary-preview.jay-tchinnaswamy.workers.dev/
   ```
2. Trigger the Pages endpoint with a wrong token:
   ```bash
   curl -L -H "Authorization: Bearer wrong" \
     https://<preview-url>/api/admin/daily-summary
   ```

#### Expected outcome
- Worker returns `401 Unauthorized`.
- Pages endpoint returns `401 Unauthorized`.

### Daily summary test checklist

- [ ] Contact form submission stores in D1.
- [ ] Waitlist form submission stores in D1.
- [ ] Newsletter form submission stores in D1.
- [ ] User receives confirmation email after each form.
- [ ] Worker manual trigger returns `ok: true`.
- [ ] Summary email arrives at `hello@datomer.eu`.
- [ ] CSV attachment contains correct data.
- [ ] Empty day still sends a "no submissions" email.
- [ ] Pages admin endpoint works with correct token.
- [ ] Both endpoints reject requests without valid tokens.

---

## Tracking and conversion analytics

This section verifies that submissions carry enough context for internal reporting while staying privacy-first.

### Goal

Every form submission should record which CTA the user clicked, how long they spent on the site, and their coarse geo location. Anonymous heartbeat events should only be sent after the user accepts analytics cookies.

### Scenario T1: CTA differentiation

#### Steps
1. Open the staging preview URL.
2. Submit the waitlist form in the CTA band.
3. Submit the download form from the top bar.
4. Submit the download form from the hero section.
5. Submit the download form from the pricing free-tier card.
6. Submit the newsletter form in the footer.
7. Submit the contact form.

#### Expected outcome
- Each submission in D1 has a distinct `metadata.action` value (e.g. `waitlist-cta-band`, `download-topbar`, `download-hero`, `download-pricing-free`).
- The internal support email subject reflects the action.
- The daily summary CSV groups submissions by `environment · source · action`.

### Scenario T2: Geo and time-on-site context

#### Steps
1. Submit a form from a non-local network if possible.
2. Inspect the `submissions` row in D1.

#### Expected outcome
- `country`, `city`, `region`, and `timezone` are populated from Cloudflare `request.cf` or show `unknown`.
- `time_on_site_ms` is a positive number representing milliseconds since the page loaded.

### Scenario T3: Analytics consent and events

#### Steps
1. Open the staging preview URL in an incognito window.
2. Confirm the cookie consent banner appears.
3. Decline analytics and wait 30 seconds.
4. Accept analytics and wait 30 seconds.
5. Submit the waitlist form.
6. Inspect the `events` table in D1.

#### Expected outcome
- No events are written while analytics is declined.
- After consent, `pageview` and `heartbeat` events appear for the session.
- `events.session_id` matches the session ID sent with the form submission.

### Scenario T4: Environment flag in internal reports only

#### Steps
1. Submit a form in staging.
2. Check the user confirmation email.
3. Check the internal support email and the daily summary CSV.

#### Expected outcome
- The user confirmation email does **not** mention staging or production.
- The internal support email shows the `Environment` field.
- The daily summary CSV contains an `environment` column and groups by it.

### Tracking checklist

- [ ] Each CTA has a unique `metadata.action`.
- [ ] Country and city are captured when available.
- [ ] Time-on-site is captured in milliseconds.
- [ ] Events are only written after analytics consent.
- [ ] Session ID links form submissions to event rows.
- [ ] Environment flag appears only in internal emails and CSV.

## Email branding and messaging

This section verifies that every automated email feels on-brand, professional, and privacy-respectful.

### Goal

Every email sent by the site should look like it comes from Pär by Datomer, address the user by first name, use a relevant subject line, and include a clear contact email and signature.

### Scenario E1: Contact form emails

#### Steps
1. Submit the contact form with the name "Anna Svensson".
2. Check the internal support email.
3. Check the user confirmation email.

#### Expected outcome
- Support subject: `New message from Anna — Pär`.
- Confirmation subject: `We received your message — Pär`.
- Both emails use the same colors, font, and rounded card layout as the website.
- Confirmation greets the user as "Hi Anna".
- Both emails include `hello@datomer.eu` and the Datomer AB signature.
- Confirmation mentions privacy, transparency, and ownership.

### Scenario E2: Waitlist with beta access selected

#### Steps
1. Open the waitlist form.
2. Enter email and keep "Early beta access" checked.
3. Submit.

#### Expected outcome
- Support subject: `<First name> joined the Pär beta waitlist`.
- Confirmation subject: `You are on the Pär beta waitlist — Pär`.
- Confirmation lists the selected interests.
- Confirmation mentions that beta spots are limited and rolled out in batches.

### Scenario E3: Waitlist without beta access

#### Steps
1. Open the waitlist form.
2. Enter email and uncheck "Early beta access".
3. Submit.

#### Expected outcome
- Support subject: `<First name> joined the Pär waitlist`.
- Confirmation subject: `You are on the Pär waitlist — Pär`.
- Confirmation does not mention beta access.

### Scenario E4: Newsletter with beta access

#### Steps
1. Open the newsletter form.
2. Enter email and keep "Early beta access" checked.
3. Submit.

#### Expected outcome
- Support subject: `<First name> wants Pär beta access and product updates`.
- Confirmation subject: `Beta access + product updates confirmed — Pär`.

### Scenario E5: Download from the top bar

#### Steps
1. Click **Download free version** in the top navigation bar.
2. Fill in name, email, and country.
3. Submit.

#### Expected outcome
- Support subject: `<First name> downloaded the free version of Pär`.
- Confirmation subject: `Your Pär free version download — Pär`.
- Confirmation body says: "Hi <First name>, thank you for downloading the free version of Pär."

### Scenario E6: Download from the hero section

#### Steps
1. Click **Free tier download** in the hero section.
2. Fill in name, email, and country.
3. Submit.

#### Expected outcome
- Support subject: `<First name> downloaded Pär for Mac`.
- Confirmation subject: `Your Pär for Mac download — Pär`.
- Confirmation body says: "Hi <First name>, thank you for downloading Pär for Mac."

### Scenario E7: Download from the pricing free-tier card

#### Steps
1. Scroll to the pricing section.
2. Click **Free tier download** on the free card.
3. Fill in name, email, and country.
4. Submit.

#### Expected outcome
- Support subject: `<First name> downloaded the Pär free tier`.
- Confirmation subject: `Your Pär free tier download — Pär`.
- Confirmation body says: "Hi <First name>, thank you for downloading the Pär free tier."

### Scenario E8: Download from the bottom CTA band

#### Steps
1. Scroll to the bottom CTA band.
2. Click **Mac download**.
3. Fill in name, email, and country.
4. Submit.

#### Expected outcome
- Support subject: `<First name> downloaded the Pär Mac beta`.
- Confirmation subject: `Your Pär Mac beta download — Pär`.
- Confirmation body says: "Hi <First name>, thank you for downloading the Pär Mac beta."

### Scenario E9: Newsletter in the footer

#### Steps
1. Scroll to the footer.
2. Enter a name and email in the newsletter form.
3. Submit.

#### Expected outcome
- Support subject reflects the selected interests, e.g. `<First name> subscribed to Pär product updates`.
- Confirmation subject reflects the selected interests, e.g. `Product updates confirmed — Pär`.
- Confirmation greets the user by first name and lists selected interests.

### Scenario E10: Purchase Plus or Pro

> Paused: online purchase is not offered and license keys are issued by hand. The pricing buttons **Ask about Plus** and **Ask about Pro** open the contact form.

#### Steps
1. Scroll to the pricing section.
2. Click **Get Plus** or **Get Pro**.
3. Complete the Turnstile challenge and Stripe checkout using a test card.
4. Wait for the webhook to process.

#### Expected outcome
- Internal support subject: `Purchase: Pär Plus — <customer@email.com>` or `Purchase: Pär Pro — <customer@email.com>`.
- User confirmation subject: `Your Pär Plus purchase confirmation` or `Your Pär Pro purchase confirmation`.
- Confirmation title says: `Thank you, <First name>`.
- Confirmation body says the subscription is active and shows the license key.
- The email is clearly a purchase confirmation, not a download or waitlist message.

### Scenario E11: Responsive email rendering

#### Steps
1. Open the confirmation email on a phone, tablet, and desktop client.
2. Verify the layout adapts to the screen width.

#### Expected outcome
- Email card is readable without horizontal scrolling.
- Logo, headings, body text, and footer stack correctly.
- Buttons and links are tappable.

### Email branding checklist

- [ ] Subject lines are action-specific and include the user's first name.
- [ ] Emails use the Pär/Datomer visual style.
- [ ] Every email greets the user by first name.
- [ ] Contact email `hello@datomer.eu` is visible.
- [ ] Datomer AB signature and website link are present.
- [ ] Waitlist/newsletter emails reference selected interests.
- [ ] Privacy and transparency messaging is present.
- [ ] Emails render correctly on mobile, tablet, and desktop.
- [ ] Sender name is `Pär by Datomer` and from address is `hello@datomer.eu`.
- [ ] Support/internal emails show environment, action, country, and city.
- [ ] Each download CTA sends a distinct subject and body reflecting the button that was clicked.
- [ ] Checkout/purchase emails say "Thank you for purchasing" and show the plan name and license key.
- [ ] Newsletter footer submissions do not reuse waitlist subject lines.

## Goal

The tester should be able to understand the product, navigate the website, evaluate the pricing, and complete the main CTA flows without needing technical or product context.

## Current live staging test status (2026-08-24)

This project was tested against the live preview deployment after the latest staging push.

### Verified working
- Homepage and public routes return successful responses.
- Navigation and page rendering are healthy.
- The pricing UI loads and the CTA buttons render correctly.

### Verified issue
- The live preview checkout flow is still blocked by Cloudflare Turnstile.
- Clicking Get Plus triggers repeated Cloudflare Turnstile error 110200 and the message “Security check failed. Please try again.”
- This is an environment/configuration issue, not a page rendering issue.

### Conclusion
- App code is healthy.
- Preview configuration must be corrected in Cloudflare before the checkout flow can be considered fully functional.

---

## Deployment configuration checklist for Turnstile and Stripe

Use this checklist whenever a payment or challenge flow is failing in preview or production.

### Cloudflare Pages environment checklist
- [ ] Confirm the target deployment is the correct project: preview/staging vs production.
- [ ] Verify the project is using the same hostname that the Turnstile widget was created for.
- [ ] Check that the public vars in Wrangler match the environment you expect to deploy.
- [ ] Check the Cloudflare Pages dashboard for the actual runtime values, not just the repo file.
- [ ] Verify that `VITE_TURNSTILE_SITE_KEY` matches the exact widget used by the site.
- [ ] Verify that `TURNSTILE_SECRET_KEY` matches that same widget secret.
- [ ] Verify `STRIPE_SECRET_KEY` is the correct Stripe secret for the active environment.
- [ ] Verify `VITE_STRIPE_PUBLISHABLE_KEY` matches the same Stripe account and environment.
- [ ] Verify `SITE_URL` is correct for the live host (`https://datomer.eu` for production, preview URL for staging).
- [ ] Confirm preview and production secrets are not mixed across projects.
- [ ] Confirm no old/expired widget pair is still being used after a Turnstile reset or widget recreation.

### Stripe and pricing checklist
- [ ] Confirm each plan has a valid `priceId` in the target environment.
- [ ] Verify the values for `VITE_STRIPE_PLUS_MONTHLY`, `VITE_STRIPE_PLUS_YEARLY`, `VITE_STRIPE_PRO_MONTHLY`, and `VITE_STRIPE_PRO_YEARLY` are not empty.
- [ ] Check whether the deployed environment is using test-mode or live-mode Stripe keys.
- [ ] Confirm the checkout button is not hitting the fallback path because the `priceId` is blank.
- [ ] Validate that the button text and the connected `priceId` belong to the same plan.

### Turnstile diagnosis checklist
- [ ] Open the page and inspect the browser console for Cloudflare Turnstile error codes.
- [ ] Confirm the error is not caused by a hidden or duplicate widget on the page.
- [ ] Verify the site key is the public key from the same widget in Cloudflare.
- [ ] Verify the secret is the private secret from the same widget in Cloudflare.
- [ ] Confirm the hostname used by the challenge matches the deployment domain.
- [ ] Confirm the deployment has been reloaded after updating Cloudflare secret values.
- [ ] If the widget was recreated, ensure the app was redeployed and the correct key is being loaded.

### Production validation checklist
- [ ] Open the production domain and confirm the UI loads.
- [ ] Click the pricing CTA and verify the challenge loads without error.
- [ ] Confirm the backend route `/api/checkout` receives the Turnstile token.
- [ ] Confirm the server verifies the token using the correct `TURNSTILE_SECRET_KEY`.
- [ ] Confirm Stripe checkout starts only after Turnstile passes.
- [ ] Complete a Stripe test checkout in preview before promoting to production.
- [ ] Repeat the same validation in production after deployment.

### Expected final state
- The frontend site key matches the Cloudflare widget.
- The backend secret matches the same widget.
- The Stripe price IDs are present and valid in the target environment.
- The payment flow reaches Stripe only after the Turnstile challenge succeeds.
- Preview and production are not using mixed key pairs.

---

## Scenario 0: Preview configuration sanity check

### Objective
Verify the deployment is using the correct staging preview configuration and that the environment is not mixed with production values.

### Steps
1. Open the Cloudflare Pages project for the staging/preview deployment.
2. Confirm the environment is the preview/staging project, not production.
3. Check that the public preview values are defined in Wrangler for the project.
4. Confirm the secret values exist in the Cloudflare dashboard as encrypted secrets.
5. Verify the Stripe keys are test-mode values.
6. Verify the Turnstile keys are the preview/staging site key and secret pair.

### Expected outcome
- Preview values are configured for the staging environment only.
- Secret values are present in Cloudflare and not committed to the repo.
- Test-mode Stripe and Turnstile keys are used for preview.

### What to look for
- No mixing of preview and production keys.
- No missing site key or secret pair.
- No payment flow blocked by a missing or mismatched challenge configuration.

---

## Scenario 1: First impression and basic navigation

### Objective
Check whether the landing page feels clear, professional, and easy to understand.

### Steps
1. Open the homepage.
2. Look at the top navigation and page headline.
3. Scroll through the page.
4. Click the main navigation links: Product, Features, Pricing, FAQ, Blog.

### Expected outcome
- The site should look polished and easy to understand.
- The headline should explain what the product is.
- The navigation should work without errors.
- Anchors should scroll to the correct sections.

### What to look for
- Content is readable and coherent.
- Buttons are obvious and visually consistent.
- No broken links or empty sections.

---

## Scenario 2: Download flow

### Objective
Check whether a user can discover the download CTA and start the download flow.

### Steps
1. On the homepage, click Download.
2. If a modal appears, review the fields.
3. Fill in the form with realistic values.
4. Complete the Turnstile challenge if present.
5. Submit the form.

### Expected outcome
- The form appears clearly and is easy to use.
- Required fields are obvious.
- The submit flow works without errors.
- The app gives a clear success or next step message.

### What to look for
- No confusing validation errors.
- The user knows what happens next.
- The flow is smooth and not blocked by unexpected steps.

---

## Scenario 3: Pricing page review

### Objective
Check whether the pricing section is understandable and credible.

### Steps
1. Go to the pricing section.
2. Switch between Monthly and Yearly billing.
3. Review the content of each plan.
4. Check which plan is highlighted and why.

### Expected outcome
- The toggle works correctly.
- Pricing displays the correct monthly or yearly values.
- Labels are understandable.
- The highlighted plan is visually obvious.

### What to look for
- No incorrect amount or period mismatch.
- No blank or broken values.
- The selected billing interval is clearly reflected in the view.

---

## Scenario 4: Purchase flow for Plus plan

> Paused with scenario 5: verify instead that **Ask about Plus** and **Ask about Pro** open the contact form and that no checkout starts.

### Objective
Test the checkout path for the Plus monthly or yearly plan.

### Steps
1. Click Get Plus.
2. Check whether the button is active and clickable.
3. Complete the Turnstile challenge if required.
4. Continue to Stripe checkout using a test card.
5. Complete the payment.
6. Check the redirect after checkout.

### Expected outcome
- The user is taken to Stripe checkout.
- The challenge does not fail unexpectedly.
- Payment can be completed with a test card.
- The page redirects to the success state.

### Test card to use
- Card number: 4242 4242 4242 4242
- Any future expiry date
- Any 3-digit CVC

### What to look for
- The plan is correctly identified.
- The redirect occurs after successful payment.
- There are no confusing error messages.

---

## Scenario 5: Purchase flow for Pro plan

### Objective
Test the Pro pricing path.

### Steps
1. Click Get Pro.
2. Check the button state and price selection.
3. Continue through the Stripe payment flow.
4. Complete the payment with a test card.
5. Confirm the redirect and success screen.

### Expected outcome
- The user can complete the purchase without technical issues.
- The correct plan is selected.
- The success state is clear and easy to understand.

### What to look for
- No mismatch between selected plan and checkout session.
- No dead end or confusing error.

---

## Scenario 6: Contact / sales flow

### Objective
Check whether a user can contact the company if they want a business or custom plan.

### Steps
1. Click Contact sales or navigate to the Contact page.
2. Review the contact form or email route.
3. Attempt to send a message.

### Expected outcome
- The action takes the user to a clear contact route or email flow.
- The message is easy to understand.
- The form or contact link works properly.

### What to look for
- Clear fields and labels.
- Easy completion without friction.
- No misleading or broken contact path.

---

## Scenario 7: Legal and trust pages

### Objective
Check whether the site provides trust and compliance information.

### Steps
1. Open the About page.
2. Open the Privacy page.
3. Open the Terms page.
4. Open the Cookies page.

### Expected outcome
- These pages load correctly.
- Company information is present and readable.
- The legal links are consistent and accurate.

### What to look for
- No missing content.
- No broken links.
- No inconsistent branding or copy.

---

## Scenario 8: Cookie consent behavior

### Objective
Validate the cookie banner and consent flow.

### Steps
1. Load the homepage.
2. Observe the cookie consent banner.
3. Click Accept.
4. Reload the page.
5. Click Decline.

### Expected outcome
- The banner appears and is understandable.
- Accept and Decline both work.
- The page remains usable after consent choice.

### What to look for
- Consent interaction is clear and not blocking.
- The banner does not repeatedly appear unnecessarily.

---

## Scenario 9: Mobile and small-screen usability

### Objective
Check whether the site is usable on a smaller screen.

### Steps
1. Open the page in a narrow browser width or mobile emulation.
2. Verify the navigation and buttons still look usable.
3. Scroll through the page.
4. Try a CTA button.

### Expected outcome
- Content remains readable.
- Buttons and links are still reachable.
- No text overlap or broken layout.

### What to look for
- Responsive behavior is acceptable.
- Important actions remain easy to hit.

---

## Scenario 10: Favicon and browser identity check

### Objective
Verify that the browser tab shows the correct branding.

### Steps
1. Open the homepage in a browser tab.
2. Check the favicon in the browser tab.
3. Check the browser tab title.

### Expected outcome
- The correct brand icon appears in the tab.
- The title is professional and consistent.

### What to look for
- The icon is clear and matches the brand.
- No broken or placeholder icon remains.

---

## Scenario 11: Error handling sanity check

### Objective
Check whether the site behaves sensibly when something goes wrong.

### Steps
1. Try a payment button with a forced error or blocked challenge.
2. Submit the form with empty required fields.
3. Check for validation feedback.

### Expected outcome
- Errors are understandable.
- The user is told what to do next.
- The site does not appear broken or blank.

### What to look for
- Clear messaging.
- No silent failure.
- No confusing technical text unless necessary.

---

## Pass criteria

The tester should be able to complete the following without confusion:

- understand the product from the homepage
- navigate the site
- review pricing and billing options
- trigger a purchase flow
- complete a test checkout with Stripe
- contact the company
- understand the legal/privacy information
- complete the main CTA without needing product background

## Notes for the tester

- Use realistic personal information when testing forms.
- Use the provided Stripe test card when testing checkout.
- Do not rely on product knowledge or internal team context.
- Record any confusion, dead ends, or broken steps.

---

## Suggested bug report format

When you find an issue, record:

- scenario number
- action taken
- expected result
- actual result
- browser/device used
- screenshot if possible
- rough severity (low / medium / high)

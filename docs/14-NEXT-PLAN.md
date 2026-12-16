# 14 · Plan from here: demo → public product

Status date: 2026-12-11. Linktuno is a public tool launched by Appic Softwares for any website owner in any niche. It is not built around appicsoftwares.com (that was only the test site).

## 1. Where we are

| Area | State |
|---|---|
| App code, phases 1–4 (analysis, auth, claim, targets, campaigns, sending, unsubscribe, webhooks, status page) | Built; 224 tests + 1 Playwright flow pass |
| Live demo | Vercel (web) + Render free API (jobs inline) + Neon Postgres + Upstash Redis. Analysis completes (verified 2026-12-11) |
| Demo limits | Results are demo data (`PROVIDER_MODE=mock`); outreach is off (`EMAIL_PROVIDER=none`, `SENDING_ENABLED=false`); no emails are sent at all, verification links only appear in API logs |
| Real data | OpenSEO SERP + authority metrics (30d shared cache) + `SiteContactProvider` (ReDoS-safe `robots.txt` + MX check) + `LlmProvider` (`claude-haiku-5-5` / `gemini-2.5-flash`) wired; production outreach ESP (ADR-003) and Moz adapter pending |

### Built and wired
- `SiteContactProvider` (Phase B): reads a site's own contact pages (ReDoS-safe `robots.txt` respected, same-domain redirect check, Cloudflare-protected and "[at]" addresses decoded, MX check, role-mailbox ranking). Wired under `CONTACT_PROVIDER=site`.
- `LlmProvider` with Claude (official SDK, `claude-haiku-5-5` by default for cost control, `LLM_MODEL` to change, refusal fallbacks on) and Gemini (REST). Tasks: `extractKeywords`, `classifySites`, `suggestEditorialTopics` (with XML fence escaping and `SpendTracker` accounting). Enabled with `LLM_PROVIDER` + key; absent = heuristics.
- `OpenSeoClient` + `OpenSeoSerpProvider` + `rankCandidates` + `detectSiteType` (`blog`, `listicle`, `directory`, `competitor`), user `ownRank` profiling, and masked contact previews (`ed***@domain.com` — API reads never decrypt `contact_email_enc`, closing ADR-006).
- Phase M core & Postgres (migrations 0002–0007): double-entry ledger (`ledger.ts`, `PgLedgerRepo`), 3-lane `orders` (`paid`, `exchange` with Peer-Rank & competitor gate, and `free` editorial guest-post pitch with topic headlines + verified sample URLs), `OrderService`, `OutreachService`, 1-Click Publisher Reply Card (`/p/:orderId/:sig`) populating `publisher_catalog` for instant future auto-quotes, industry-grouped Review screen with inline target removal, Orders + Operator queue, and `safeFetch` live-link verification.
- Still to finalize before real-money public launch: Moz direct adapter (if chosen over OpenSEO metrics in D1), production outreach ESP (ADR-003), payment gateway top-up adapter (Razorpay/Stripe), and legal pages (D6–D7).

## 2. Product decisions already made

1. **Target sites** = sites that **rank above the user** on the user's own keywords (content sites, listicles, blogs, directories, and optionally direct competitors, each labelled).
2. **Quality filter** = only sites with verified **DA, PA and Spam Score** from Moz. Cards show the numbers and the date of the data.
3. **Generic for every niche**: keywords come from the user's own site; the 28 categories are labels only.
4. Operator is Appic Softwares: abuse controls (verified domain, daily cap, 7/30-day cooldowns, auto-suspend) stay on.
5. **Managed marketplace model (decided).** Linktuno sits between the customer (A) and the publisher site (C). It finds best-matched sites, emails C on A's behalf, gets a quote, shows A the price plus Linktuno's fee, holds the money from A's wallet, and pays C (minus fee) only after the link is verified live. See Phase M.

## 3. Open decisions (they block the phases below)

| # | Decision | Needed for | Default if undecided |
|---|---|---|---|
| D1 | Moz API (real DA/PA/SS) or DataForSEO only (its own Rank + Spam Score, not DA/PA) | Phase A | Moz + DataForSEO |
| D2 | Thresholds: DA ≥ 20, PA ≥ 15, Spam Score ≤ 5 %; can users change them? | Phase A | those numbers, not editable at first |
| D3 | Google country (India / global / user chooses) and how many keywords to check (10–20) | Phase A | user chooses, 15 keywords |
| D4 | Show direct competitors (labelled) or hide them | Phase A | show, labelled |
| D5 | ~~How outreach is sent~~ **Decided by the marketplace model: the platform sends on the customer's behalf** from its own authenticated sending domain; replies come to a platform inbox and are routed to the right order. Gmail/Outlook OAuth is no longer needed. | Phase C | platform domain |
| D6 | Fee: a percentage or a flat amount on top of C's price; wallet top-up amounts; refund rules | Phase M | percentage fee, internal wallet first |
| D7 | Name, domain, legal entity text (Privacy, Terms, address) | Phase D | needs Appic input |

## 4. Phases

### Built since (Dec 2026)
- **Dashboard** (`/dashboard`, `GET /api/analyses`): the user's past analyses and order counts.
- **Anchor text and article brief**: set at order time or edited until publication (`PATCH /api/orders/:id/brief`), shown to the publisher on the quote page, and enforced by our link check when an anchor is set. Migration 0008.
- **Payments**: provider interface (`backend/src/payments`) with a dev-only mock checkout and a Razorpay Payment Links adapter. Wallet credit happens only from the signed webhook `POST /api/webhooks/payments` (amount and reference must match; idempotent). Migration 0009. Needs the company's Razorpay keys (`PAYMENT_PROVIDER=razorpay`, `RAZORPAY_*`); the adapter has unit tests with a fake HTTP layer and must be confirmed once in Razorpay test mode.
- **Email feedback for order mail**: provider message ids are stored (migration 0010), so a hard bounce or complaint reported to `/api/webhooks/email` suppresses the publisher for everyone and is noted on the order. Production sending works through any SMTP provider (`EMAIL_PROVIDER=smtp`); a vendor-specific webhook translator (SES/SNS, Postmark, ...) is added once the provider is chosen.
- **Legal pages**: `/terms`, `/privacy`, `/refunds` plus a footer. Draft text with [placeholders]; needs the company's legal review.
- **Error monitoring**: optional Sentry (`SENTRY_DSN`) in the API and worker; 5xx and final job failures only, no request bodies. The separate worker is already described at the end of `render.yaml`.
- **DNS domain verification**: besides the meta tag and well-known file, a customer can add a TXT record `_linktuno-verify.<domain>` = `linktuno-verify=<token>` (no website change; works even before a site exists). Checked first, with a 4 s timeout; a failing lookup counts as no record. Tests never query real DNS.
- **Manual publisher payouts** (company decision: pay by hand, collect bank or PayPal details): a publisher saves details once from their signed reply link (`POST /api/outreach/payout/:orderId/:sig`, encrypted, no self-service overwrite so a leaked link cannot redirect money). Operators see who is owed what and the decrypted details on `/operator` (`GET /api/operator/payouts`), pay outside the app, then record it with the bank or PayPal reference (`POST /api/operator/payouts/paid`, idempotent per reference, ledger `payout` entry). Migration 0011. Not built: automatic payouts, KYC or tax forms, operator UI to correct saved details (API exists: `POST /api/operator/payouts/details`).

### Phase A · Real target discovery (needs D1–D4 and vendor keys)
Goal: the list the user sees is real.
1. **DataForSEO adapter** (`SerpProvider`): the user's ranked keywords (or keywords from the site content if it ranks for none), Google top 10 for each, collect domains ranking above the user, count "above you on N keywords", average position.
2. **Moz adapter** (`MetricsProvider`, new interface): DA, PA, Spam Score per domain, in batches.
3. **Shared domain cache**: store metrics per domain for 30 days in `domain_cache`, shared across all users, so one site costs one Moz row per month, not per user.
4. **Filter + rank**: drop the user's own site, big platforms (Wikipedia, YouTube, LinkedIn, Reddit, Quora, Medium…), and anything under the thresholds; fetch ~100 candidates so enough survive; rank by keywords-above-you, then DA.
5. **Labels**: Competitor / Blog / Listicle / Directory (rule-based first).
6. **UI**: cards show DA · PA · SS, "N keywords above you", label, "Moz data, <date>"; remove the "demo data" note when live.
7. **Tests**: adapters against recorded vendor responses, filter/ranking unit tests, a live smoke test behind a flag. Turn on `PROVIDER_MODE=live` only when all adapters exist (Turnstile keys also required).
Cost control: global daily spend limit already exists; add per-user analysis limit (Phase D).

### Phase B · Real contacts (free first)
1. **Site contact finder**: fetch home, `/contact`, `/write-for-us`, `/about`, `/advertise` through the safe fetcher; extract `mailto:` and visible emails; prefer same-domain addresses (editor@, contact@); check the domain has MX records; store which page it came from.
2. **Fallback vendor** (Hunter or similar) for sites where nothing is found; behind the `ContactProvider` interface.
3. Optional AI only to pick among addresses already on the page, never to invent one.
4. Close the ADR-006 gap: only the send worker decrypts contact emails.

### Phase C · Real platform sending & inbound routing (D5 decided: platform domain)
1. **Platform-domain sending (per D5):** Outreach is sent on the customer's behalf from an authenticated Linktuno sending subdomain (SPF, DKIM, DMARC) with slow warm-up, global recipient cooldowns, and a 1-click Publisher Reply Card (`/p/<orderId>/<sig>`) plus `order+<id>@...` inbound reply routing. Every publisher response populates `publisher_catalog` so repeat matches use instant catalog quotes instead of repeat cold emails. *(Gmail/Outlook user-mailbox OAuth is superseded by D5.)*
2. Provider adapter honours the idempotency key; webhook mapping into `/api/webhooks/email` and `/api/webhooks/inbound-email` (signature scheme per provider).
3. Live kill switch (no restart; queued rows are held, not failed); reaper asks the provider before requeueing (no duplicates).
4. Real transactional email (verification, password reset) via SMTP, e.g. Brevo, so signup verification works on the live site.

### Phase M · Marketplace: wallet, orders, quotes, payouts (new, decided)
Flow: A gives site + budget -> Linktuno matches sites (Phase A) -> emails C for A -> C replies with a quote or an exchange condition -> A sees price + fee and approves -> A's wallet is **held** -> C publishes -> Linktuno verifies the link is live (domain recheck) -> release: fee to Linktuno, rest to C.
1. **Ledger first, real money later.** Append-only `ledger_entries` (credit, hold, release, fee, refund) per wallet; balances are derived; every move is idempotent and double-entry so the books always sum to zero. Provider interface `PaymentProvider` with a fake for now; Razorpay or Stripe later behind it.
2. **Orders and quotes**: states `matched -> contacted -> quoted -> approved -> held -> published -> verified -> released` plus `declined`, `expired`, `disputed`, `refunded`. A hold is never released before the verify step.
3. **Publisher side (C)**: payout details captured when they accept; initially a manual payout list for the operator, automated later.
4. **Inbound email**: replies routed by a per-order address (`order+<id>@...`) into the order timeline; parsing is advisory, a human or the customer confirms the quote.
5. **Frontend**: A's flow becomes budget -> matches -> quotes to approve -> wallet/orders pages. The earlier "choose sites, price, exchange" screens are kept for link-exchange offers (confirm popup, then an "Exchange partners" screen showing each selected company's industries and which of A's pages to offer).
6. **Disputes/refunds**: link removed or noindexed within a set period triggers a recheck and refund of the held or released amount per the rule chosen in D6.

### Phase D · Launch readiness
1. Limits and plans (D6): free analyses per user, daily send cap, credits or subscription; payment later.
2. Legal pages and branding (D7): Privacy Policy, Terms, "Linktuno by Appic Softwares", contact address; a visible way for recipients to report abuse.
3. Custom domain on Vercel; update `PUBLIC_URL` on the API.
4. Move off free tiers: Render paid plan with a separate worker (switch `JOB_MODE` back to queue), paid Postgres with backups, persistent Redis.
5. Monitoring: dashboards and alerts (bounce/complaint rate, queue depth, vendor spend, errors).
6. Hardening: mobile and accessibility pass, security review, load test, Google login verified with real credentials, KMS verified on real AWS (or keep the local key and document it).

### Phase E · Private beta → public
Invite-only beta (cap 10 emails/day per user), watch bounces/complaints and vendor cost per analysis, tune thresholds, then open signups.

## 5. Order and dependencies

```
now ─ A (data) ─ B (contacts) ─ M (ledger, orders, quotes) ─ C (platform sending + inbound) ─ D ─ E
                                                              └─ (B can start before A is done)
```
Work that needs no decision and can start immediately: the contact finder (B1), live kill switch and provider-checked reaper (C3), per-user limits (D1), legal page scaffolding, monitoring.

## 6. Rough cost drivers (confirm on vendors' pricing pages before relying on them)
- DataForSEO: pay per request (ranked keywords, SERP); grows with analyses, bounded by the global spend limit.
- Moz API: free tier is 50 rows/month (testing only); paid plans start around $20/month for 3,000 rows. The shared 30-day cache keeps this small.
- Hosting: Vercel + Render + Neon + Upstash are free today; Render worker and a paid database are the first costs.
- Email provider or mailbox OAuth: depends on D5.

## 7. Risks
| Risk | Mitigation |
|---|---|
| Strict DA/PA/SS filters leave very few sites for small niches | Fetch more candidates, show how many were filtered out, let the user relax the filter |
| Cold-email account bans / sender reputation | Option B, caps, cooldowns, suppression, auto-suspend, warm-up |
| Vendor cost grows with users | Shared cache, per-user limits, global daily spend limit |
| Free hosting limits (sleep, DB expiry) | Phase D move to paid before real users |
| Moz or DataForSEO terms or data format change | Adapters behind interfaces, recorded-response tests |

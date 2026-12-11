# 14 · Plan from here: demo → public product

Status date: 2026-12-11. Linktuno is a public tool launched by Appic Softwares for any website owner in any niche. It is not built around appicsoftwares.com (that was only the test site).

## 1. Where we are

| Area | State |
|---|---|
| App code, phases 1–4 (analysis, auth, claim, targets, campaigns, sending, unsubscribe, webhooks, status page) | Built; 224 tests + 1 Playwright flow pass |
| Live demo | Vercel (web) + Render free API (jobs inline) + Neon Postgres + Upstash Redis. Analysis completes (verified 2026-12-11) |
| Demo limits | Results are demo data (`PROVIDER_MODE=mock`); outreach is off (`EMAIL_PROVIDER=none`, `SENDING_ENABLED=false`); no emails are sent at all, verification links only appear in API logs |
| Real data | Not built: no real site discovery, no DA/PA/Spam Score, no contact finder, no real email provider |

### Built since (not wired into the analysis pipeline yet)
- `SiteContactProvider` (Phase B): reads a site's own contact pages (robots.txt respected, Cloudflare-protected and "[at]" addresses decoded, MX check, role-mailbox ranking). Tested; becomes the live `ContactProvider`.
- `LlmProvider` with Claude (official SDK, `claude-opus-5-5` by default, `LLM_MODEL` to change, refusal fallbacks on) and Gemini (REST). Tasks: `extractKeywords`, `classifySites`. Model output is always validated; scraped text is fenced as untrusted data. Enabled with `LLM_PROVIDER` + key; absent = heuristics.
- `OpenSeoClient` + `OpenSeoSerpProvider` + `rankCandidates` (drops own site and big platforms, counts keywords where a site ranks above you). Wired into the analysis pipeline: keywords (model, else heuristics) are derived only when the SERP source needs them. Select with `SERP_PROVIDER=openseo`, `CONTACT_PROVIDER=site`.
- Phase M core (pure, tested): double-entry ledger (`ledger.ts`: top-up, hold, release, refunds, payout; idempotent; customer accounts never negative) and the order state machine (`orders.ts`: money is released only from `verified`).
- Phase M on Postgres (migrations 0002, 0003): `ledger_*` tables (locked per-account balances, CHECK against overdrawn customers, idempotent), `orders` + `order_events`, `PgLedgerRepo`, `OrderService` (every status change + its money move in one transaction; release only after our own link check). Tested on real Postgres incl. concurrent holds/approvals.
- Built on top (this pass): authority metrics + 30-day shared cache + quality filter (`METRICS_PROVIDER=openseo`); order/wallet API; operator API; link verification (followed link, indexable page); outreach email on behalf of the customer with per-order reply address, opt-out, cooldown and kill switch; signed inbound-reply webhook (`/api/webhooks/inbound-email`); frontend: exchange confirm popup, Review screen (industries, page to link), Orders + order detail (approve/hold), Operator queue; Playwright e2e of the whole journey.
- Still to build for Phase A: the DataForSEO adapter, metrics provider (Moz or DataForSEO), the cache + filter + ranking step, and the pipeline/UI changes that use all of this.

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

### Phase C · Real sending (needs D5)
1. Option B (recommended): "Connect Gmail/Outlook" with OAuth, send from the user's mailbox, replies land in their inbox; token storage encrypted; per-mailbox daily limits. Option A: provider with a policy that allows cold outreach plus an authenticated sending subdomain (SPF, DKIM, DMARC) and slow warm-up.
2. Provider adapter honours the idempotency key; webhook mapping into `/api/webhooks/email` (signature scheme per provider).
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

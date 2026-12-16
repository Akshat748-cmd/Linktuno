# Linktuno

Managed guest-post and link-exchange platform by Appic Softwares: paste your site, discover niche-matched websites ranking above you on Google, inspect public contacts without exposing raw addresses, and launch paid placements (escrow-protected), peer link exchanges, free editorial pitches, or direct outreach campaigns.

**Start here: [docs/README.md](docs/README.md)** (PRD, requirements, architecture, API, DB, security, test plan, DevOps, runbooks, UX, roadmap, decisions, deploy, next-plan). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

```
frontend/               Next.js App Router (UI only, calls the API via same-origin /api rewrite)
backend/                Fastify REST API + BullMQ worker entrypoint
packages/core           pure domain logic (URL rules, pricing, template, ledger, industries, state machines)
packages/net            safeFetch: the only allowed outbound HTTP gate (SSRF-safe)
packages/providers      SERP (OpenSEO, SerpApi), SiteContact, LlmProvider (Gemini/Claude), Email + mocks
packages/shared-types   API contracts shared by frontend and backend
packages/db             Drizzle schema (25 tables) + SQL migrations (0000–0012, Postgres)
docs/                   architecture & reference documentation
```

## Run

```bash
npm install
cp .env.example .env     # optional, defaults work for local dev
npm run dev              # api on :4000 (+ worker), web on :3000
```

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

## Status (2026-12-16)

| Area | State |
|---|---|
| Test suite & checks | **42 test files / 389 unit & integration tests passing** (`npm test`), plus Playwright E2E (`npm run e2e`) |
| Discovery & AI (`OpenSEO` / `SerpApi` + `Gemini 3.5 Flash Lite` / `Claude`) | Working end to end: live organic Google SERP, keyword extraction, brand/educational/docs noise filtering, `SiteProfiler`, `classifySitesDetailed` (site type + primary industries), `CheckedKeywordsBar`, `fresh: true` cache bypass, `DISCOVERY_FINGERPRINT` cache scoping |
| Contact finder & Privacy (ADR-006 Closed) | `SiteContactProvider` (ReDoS-safe `robots.txt`, Cloudflare/`[at]` decoding, MX check, masked preview `ed***@domain.com`); AES-256-GCM envelope encryption; API handlers pass `{ decryptContacts: false }` |
| `safeFetch` & Domain Verification | SSRF-safe DNS pinning, redirect re-validation, size/time/gzip caps; meta tag, `.well-known` file, and DNS TXT (`_linktuno-verify.<domain>`) |
| Persistence & Auth | Postgres (25 tables, migrations `0000`–`0012`) + Redis + `better-auth` (email/password, verification, reset, optional Google OAuth), `/dashboard` history, atomic claim, Redis rate limits & spend guard |
| 3-Mode Marketplace, Payments & Payouts | Paid (`FEE_BPS=2000` / min ₹200, double-entry `INR`/`USD` escrow ledger, Razorpay Payment Links + mock checkout), Peer Link Exchange (Peer-Rank gap ≤ 25 & competitor gate), Free Editorial Guest Post (AI topic ideas + sample URLs), Anchor/Brief + `safeFetch` live-link verification, 1-click Publisher Reply Card (`/p/:orderId/:sig`) + `publisher_catalog`, encrypted `publisher_payout_details` + `/operator` queue |
| Email Templates, Brevo & Compliance | XSS-escaped multipart HTML + plain-text emails, Brevo SMTP, Gmail `+order-<uuid>` `REPLY_TO_EMAIL`, `/api/webhooks/brevo/events` & `/api/webhooks/brevo/inbound`, `/u/:token` & outreach opt-out, global suppression, `/terms`, `/privacy`, `/refunds`, optional Sentry |
| Remaining for public launch | Dedicated authenticated sending domain + Brevo AUP confirmation, live Razorpay KYC + checkout smoke test, counsel review on draft legal pages, production Render paid worker + KMS + Turnstile widget ([14-NEXT-PLAN.md](docs/14-NEXT-PLAN.md)) |

Mock results use the reserved `.example` TLD and are labelled `"Demo data"` in the UI.

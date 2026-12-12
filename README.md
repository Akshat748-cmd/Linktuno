# Linktuno

Guest-post outreach platform: paste your site, find niche-matched sites that publish sponsored posts, and reach out with an offer.
**Start here: [docs/README.md](docs/README.md)** (PRD, requirements, architecture, API, DB, security, test plan, DevOps, runbooks, UX, roadmap, decisions). Product spec: `guest-post-outreach.md` (v0.2). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

```
frontend/            Next.js (UI only, calls the API through a same-origin /api rewrite)
backend/             Fastify REST API
packages/core        pure domain logic (URL rules, pricing, template, categories, state machines, quota)
packages/net         safeFetch: the only allowed outbound HTTP gate (SSRF-safe)
packages/providers   SERP / contacts / captcha / email interfaces + mocks
packages/shared-types  API contracts shared by frontend and backend
packages/db          Drizzle schema + SQL migrations (Postgres)
docs/                architecture
```

## Run

```bash
npm install
cp .env.example .env     # optional, defaults work for local dev
npm run dev              # api on :4000, web on :3000
```

```bash
npm run lint && npm test && npm run build
```

## Status

| Area | State |
|---|---|
| Screens 1–3 (URL input, analysing, results preview with masked contact hints & site types) | Working end to end |
| Category fallback, 24 h cache, redirect handling, JS-only / bot-blocked / unreachable errors | Working, tested |
| safeFetch (DNS pinning, per-hop re-validation, size/time caps, bomb protection) | Working, tested |
| Core rules (URL normaliser, pricing, template + footer, quota, email HMAC, double-entry ledger) | Working, tested |
| DB schema + migrations (Postgres + Drizzle) | Connected (`PgAnalysisStore`, `PgAccountStore`, `PgCampaignStore`, `PgLedgerRepo`, `PgMetricsCache`, `PublisherCatalogRepo`); API reads never decrypt `contact_email_enc` (ADR-006) |
| Email/password auth + claim flow + profile + domain verification | Working (`better-auth`, email verification, reset, optional Google OAuth, atomic claim, SSRF-safe domain verification) |
| 3-mode Marketplace & Outreach (`Paid placement`, `Peer link exchange` with rank/competitor gate, `Free editorial pitch` with topic ideas) | Working end to end (`/analyse/[id]/targets` → `/review` grouped by industry → `/orders`, wallet escrow hold, `safeFetch` live-link verification, 1-click Publisher Reply Card `/p/[orderId]/[sig]` + `publisher_catalog` auto-quoting) |
| Worker (BullMQ), outbox relay, Redis rate limits & spend tracker | Working (`analysis`, `contacts`, `maintenance`, `send` queues + inline mode for free single-service deploys) |
| Live SERP / metrics / contact / LLM adapters | `OpenSeoSerpProvider`, `OpenSeoMetricsProvider` (30d shared cache), `SiteContactProvider` (ReDoS-safe `robots.txt` + MX check), and `LlmProvider` (`claude-haiku-5-5` / `gemini-2.5-flash`) wired; production cold-outreach ESP selection remains gated by ADR-003 |

Mock results use the reserved `.example` TLD and are labelled "Demo data" in the UI.

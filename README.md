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
| Screens 1–3 (URL input, analysing, results preview) | Working end to end against the mock providers |
| Category fallback, 24 h cache, redirect handling, JS-only / bot-blocked / unreachable errors | Working, tested |
| safeFetch (DNS pinning, per-hop re-validation, size/time caps, bomb protection) | Working, tested |
| Core rules (URL normaliser, pricing, template + footer, quota, email HMAC) | Working, tested |
| DB schema + migration | Written and generated; **not yet connected** (backend uses an in-memory store) |
| Email/password auth + claim flow | Phase 2 done: Postgres + Redis, better-auth (verification, reset, Google when configured), atomic claim, encrypted contacts. Run `docker compose up -d`, copy `.env.example` to `.env` |
| Profile, domains | Next phase |
| Screens 5–7, campaigns, sending, webhooks, unsubscribe | Next phases (see docs/11-ROADMAP.md) |
| Worker (BullMQ), outbox relay, Redis rate limits | Next phase (analysis currently runs in-process) |
| Live SERP / contact / email providers | Not implemented; `PROVIDER_MODE=live` refuses to start |

Mock results use the reserved `.example` TLD and are labelled "Demo data" in the UI.

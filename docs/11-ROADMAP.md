# 11 · Roadmap and build plan

## 1. Where we are (honest snapshot, 2026-12-10)
| Area | State |
|---|---|
| Monorepo, lint, typecheck, build; 217 unit/integration tests (in-memory **and** real Postgres/Redis) + 1 Playwright end-to-end test | Done |
| `core`, `net` safeFetch, `providers` interfaces + mocks | Done (mock); real SERP/contacts/email providers Todo |
| Persistence, better-auth, claim, limits (Phase 2) | Done |
| Worker (BullMQ), outbox relay, scheduler, enrichment, KMS envelope encryption, profile, domains, screens 5–6 (Phase 3) | Done; KMS adapter tested with a fake client only |
| Sending (Phase 4): `/send` transaction + quota ledger, send worker, suppression/cooldowns, unsubscribe, webhook, auto-suspend, reaper, screen 7 | Done against mock + SMTP (Mailpit); no production email provider (ADR-003) |
| Full browser flow URL → send → unsubscribe | Done (`npm run e2e`) |
| Not verified anywhere | Google OAuth against Google, KMS against real AWS, a real email provider and its webhook signatures, load test |

## 2. Phases
Each phase ends in a demoable, tested increment. Estimates are for 2–3 engineers.

### Phase 2 — Persistence, real auth, claim (≈2 weeks)
Goal: nothing important lives in memory.
1. docker-compose (Postgres 16, Redis 7, Mailpit); `DATABASE_URL`/`REDIS_URL` config.
2. Postgres repositories (every function takes a user context): analyses, targets, users, sessions, domain_cache. Replace in-memory stores behind the existing interfaces.
3. Decide and finish auth (ADR-009): email verification, password reset, CSRF/Origin check, login limit per IP+email, Google OAuth; password hash params.
4. Atomic claim against Postgres; cleanup job (7-day anonymous purge).
5. Redis-backed rate limiting; global provider spend counter.
6. Integration test harness (real Postgres/Redis in CI); authz matrix; migration CI + drift check.
**Exit:** requirements FR-C1–C7, FR-A7, FR-A10, FR-R1–R2, SEC-3 Done; CI green with integration suite.

### Phase 3 — Worker, domains, profile, targets, composition (≈3 weeks)
**Status:** Done, including the Playwright happy path. **Remaining:** verify the KMS adapter against real AWS.
1. `worker` app: BullMQ queues, analysis pipeline moved out of the API process (checkpointed steps, retries), outbox relay + scheduler skeleton.
2. Post-claim contact enrichment job and `contact_status`; envelope encryption of contact emails.
3. Profile (`/api/me`), domains (add/verify/re-verify) via safeFetch.
4. `GET /analyses/:id/targets` (20/page, owner only), screen 5 (selection, prices, currency, link exchange).
5. Screen 6: category defaults, template editor with merge fields, preview with footer, inline prompts; `POST /campaigns` with the full validation order (04 §Flows).
**Exit:** FR-D*, FR-T*, FR-K1–K4, FR-A6, SEC-4 Done; Playwright happy path up to the confirm dialog.

### Phase 4 — Sending, webhooks, unsubscribe, status (≈3 weeks)
**Status:** items 1–4 built and tested with mock + SMTP providers; item 5 built except dashboards/alerts. **Remaining:** choose and integrate the real provider (ADR-003) incl. its webhook signature, a live (no-restart) kill switch, provider-checked reaper, dashboards/alerts, load test.
1. Quota ledger; `/send` transaction (lock → reserve → draft→sending → outbox); idempotency.
2. Send worker: atomic `queued→sending`, pre-send checks (suppression, 30 d, 7 d with advisory lock), provider call with idempotency key + deterministic Message-ID, retries/backoff, reaper.
3. Email provider adapter (chosen per ADR-003), headers, footer, Reply-To; webhook with signature verification, event table, suppression updates.
4. Unsubscribe pages (`GET` confirm / `POST` one-click); campaign completion; screen 7.
5. Kill switches (global/user), complaint/bounce auto-suspend, dashboards and alerts.
**Exit:** FR-S*, FR-K5–K6, FR-R3 Done; full test plan §3 Phase 4 green; load test passed.

### Phase 5 — Hardening and launch (≈2 weeks, partly parallel with 4)
Accessibility audit, mobile pass, security review/pen-test, backup restore drill, runbook rehearsal, observability complete, compliance gate signed (06 §4), warm-up of sending domain, **private beta** (invite-only, cap 10/day) then public v1.

### Post-v1 backlog (not committed)
Reply tracking, follow-ups, headless rendering for JS-only sites, LLM-based niche/category detection, richer ranking and metrics, robots.txt (recommended earlier), teams, billing, admin UI, partitioning of `campaign_targets`, additional languages.

## 3. Critical path and parallel tracks
Critical path: Phase 2 → 3 → 4. **Parallel from day 1 (non-engineering):** email-provider selection and terms confirmation (ADR-003), legal review (06 §4), sending-domain purchase + SPF/DKIM/DMARC and warm-up (needs ~4 weeks), vendor accounts for SERP and contact finder, brand/legal pages (privacy policy, terms, footer address).

## 4. Definition of done (every change)
- Requirement IDs referenced in the PR; docs updated if behaviour changed.
- `npm run lint`, typecheck, `npm test`, `npm run build` green; new logic has tests (see 07).
- No new outbound HTTP outside `safeFetch`; no email address in any response or log.
- Migrations backward compatible (expand/contract); reviewed for locks.
- UI changes meet 10 §6; observability added for new background work (metrics + alert if it can stall).
- Reviewed by one other engineer; security-sensitive changes (auth, safeFetch, sending, crypto) by two.

## 5. Quality gates before real sending
Compliance gate signed · provider terms confirmed · Phase 4 tests green · load test passed · runbooks rehearsed (R-1, R-4, R-8 at minimum) · kill switch verified in staging · private beta metrics healthy (bounce < 5%, complaints < 0.1%).

## 6. Open decisions
| # | Decision | Owner | Default if undecided | Needed by |
|---|---|---|---|---|
| D1 | Email provider that permits cold B2B | Product + legal | Block real sending; stay on mock | Phase 4 start |
| D2 | EU/UK recipient policy | Legal | Exclude EU/UK targets | Phase 4 start |
| D3 | Auth: finish custom vs migrate to better-auth (ADR-009) | Eng lead | Migrate to better-auth in Phase 2 | Phase 2 start |
| D4 | SERP vendor + contact-finder vendor, daily spend limit | Product + finance | Pick cheapest with usable API; limit = small fixed daily amount | Phase 3 |
| D5 | Can users cancel a `sending` campaign? | Product | No (v1); add `cancelled` status later | Phase 4 |
| D6 | New-account daily cap ramp (10→25→50) | Product | Ramp over 14 days | Phase 4 |
| D7 | Hosting platform and region | Eng lead | Container platform with managed Postgres/Redis in an India-or-nearest region | Phase 2 |
| D8 | Honour robots.txt in the scraper | Product + legal | Yes (recommended) | Phase 3 |
| D9 | Backend language (Node/Fastify vs Python/FastAPI) | Product + eng | Node/Fastify (ADR-001) | Phase 2 start |

## 7. Risks to the plan
Provider/legal blockers slipping (mitigated by parallel track); SERP/contact vendor quality or cost (mitigated by interfaces + spend cap); underestimating the send worker's concurrency edge cases (mitigated by testing against real Postgres early, Phase 4 test list written now); auth scope creep (decide ADR-009 first).

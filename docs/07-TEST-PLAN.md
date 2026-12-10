# 07 · Test plan

## 1. Strategy
Test pyramid, with the safety-critical logic pushed down into pure, fast unit tests (`packages/core`, `packages/net`) and the state-machine/concurrency guarantees proven against **real Postgres and Redis** (containers), never mocks.

| Level | Tooling | Scope | Runs |
|---|---|---|---|
| Unit | Vitest | Pure logic: URL rules, pricing, template, quota, hashing, state machines, `safeFetch` (local test server + injected DNS) | every commit |
| API / integration | Vitest + Fastify `inject`, real Postgres + Redis (CI services) | Authz matrix, claim, campaign creation rules, send, cap concurrency, outbox, webhook, unsubscribe | every PR |
| Contract | OpenAPI lint + response schema checks | `docs/openapi.yaml` ↔ implementation; "no email in any response" scan | every PR |
| E2E | Playwright (desktop + mobile viewports), mock providers | Full happy path, error states, auth + claim | every PR (smoke) / nightly (full) |
| Security | Fuzz + targeted tests | safeFetch bypass attempts, header injection, IDOR, rate limits | every PR (targeted) / weekly (fuzz) |
| Non-functional | k6 / autocannon, axe | Load, accessibility | before launch, then nightly a11y |

Commands that must pass (spec): `npm run lint`, `npm test`, `npm run build`.

## 2. Current coverage (71 tests passing)
| Area | Tests | File |
|---|---|---|
| URL normaliser (valid, invalid, IDN, ports, credentials, PSL private section, www, IP, localhost) | 7 | `packages/core/src/url.test.ts` |
| Pricing + effective price | 5 | `packages/core/src/pricing.test.ts` |
| Template rendering, CR/LF stripping, limits, no re-expansion | 5 | `packages/core/src/template.test.ts` |
| Categories, sanitiser, state machines, quota, email hashing | 7 | `packages/core/src/misc.test.ts` |
| `safeFetch` + IP policy (private/mixed/redirect/pinning/size/bomb/timeout/ports) | 35 | `packages/net/src/safe-fetch.test.ts` |
| Backend: validate-url, anon analysis (≤3, no email, self-exclusion), token auth, cross-analysis token, needs_category, failures, redirect, cache, auth/claim | 12 | `backend/src/app.test.ts` |

## 3. Required tests not yet written (by phase)
**Phase 2 (Postgres + auth + claim)**
- Claim atomic with real DB: concurrent double-claim → exactly one 200, one 409; expired → 403; wrong token → 403.
- User A cannot read B's analysis/targets (403) with DB-backed sessions.
- Login rate limit per IP+email; signup duplicate → 409; Google link rule (unverified password account → `password_hash` NULL).
- Session fixation/rotation on login; logout invalidates server-side.

**Phase 3 (screens 5–6, domains, campaigns)**
- `POST /campaigns` rejects a `targetId` from another user's analysis; rejects without verified domain / profile / verified email.
- Price boundaries (0, 1,000,000, 1,000,000.01, 3 decimals); effective price missing blocks create.
- Link-exchange URLs must be on the verified domain and pass URL rules; >3 rejected.
- Template: >3 URLs, >3000 chars, unknown merge field, CR/LF subject.
- Domain verification via meta and well-known (local server), 422 on missing token, SSRF attempt on verify URL.

**Phase 4 (sending)**
- `/send` idempotency: second call → 409; double-click safe.
- **Concurrent `/send` ×N never exceeds 50/day** (real Postgres, parallel transactions).
- Outbox: kill relay mid-run → every campaign_target enqueued exactly once.
- Crash recovery: kill worker between `sending` and provider response → reaper re-queues only when provider has no record; never two distinct emails.
- Per-recipient advisory lock: two campaigns, same recipient, simultaneous workers → exactly one `sent`, other `skipped_recent`.
- Suppression hit → `skipped_suppressed`; 30-day same-user and 7-day cross-user → `skipped_recent`; duplicate recipient in campaign → `skipped_duplicate`.
- Provider errors: retry 3× with backoff then `failed`; soft bounce → `failed` not suppressed; hard bounce/complaint → suppressed.
- Webhook: bad signature 401; replay no-op; out-of-order (bounce before sent) handled; unknown message id → 200.
- Unsubscribe: GET changes nothing; POST suppresses and cancels queued; repeat POST idempotent; unknown token 404.
- Headers: `List-Unsubscribe`, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, Reply-To, footer present in provider payload.
- Quota refunds on skips; UTC day rollover.

**Cross-cutting**
- Response scan: no string matching an email pattern appears in any API response (analysis, targets, campaign).
- Property tests: URL normaliser idempotence (`normalize(normalize(x)) == normalize(x)`), effective price.
- Migrations: apply from empty DB; drift check against `schema.ts`.

## 4. E2E scenarios (Playwright, mock providers)
1. Happy path: URL → analysing → 3 results → Show more → sign up → claim → all targets → select + prices → template → confirm → status page.
2. Refresh during analysing resumes; token expiry message.
3. Needs-category path.
4. Failed analysis → Retry creates a new analysis.
5. 90 s "still working" and 5 min failure (fake timers / short env override).
6. Login as existing user; Google (mocked IdP).
7. Send blocked: unverified domain, incomplete profile, missing price, over daily cap (UI messages).
8. Unsubscribe page flow.
9. Mobile viewport (iPhone 12) for all 7 screens; keyboard-only navigation; axe checks (no serious violations).

## 5. Performance and load
- Analysis: 50 concurrent analyses with mock providers → p95 < 90 s, no worker starvation of the send queue.
- API: 200 rps mixed read load on `GET /analyses/:id` → p95 < 300 ms.
- Send: 5,000 queued campaign_targets drain at the provider rate limit with no duplicates (idempotency keys asserted).

## 6. Release gates
| Gate | Criteria |
|---|---|
| PR merge | lint, typecheck, unit + integration + contract green; coverage on `core` and `net` ≥ 90% lines; E2E smoke green |
| Staging promote | Full E2E + a11y + security targeted suite green; migration applied on a prod-sized copy |
| Production (real sending) | Test plan §3 complete; compliance gate (06 §4) signed; load test passed; runbooks rehearsed; provider terms confirmed |

## 7. Test data and environments
- Mock providers are first-class (`PROVIDER_MODE=mock`), deterministic by seed; demo domains use the reserved `.example` TLD.
- Integration DB per test file (schema-per-worker) and truncated between tests; never touches real vendors.
- Staging uses vendor sandboxes and a throwaway sending domain with seed inboxes.

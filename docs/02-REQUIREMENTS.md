# 02 · Requirements (SRS)

Status reflects the repository as of this document. **Done** = implemented and covered by a test. **Partial** = exists but incomplete or not production-grade. **Todo** = not started.
"Test" names the test file (or planned level) that proves it.

## Functional requirements

### URL handling
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-U1 | Parse input with the WHATWG URL parser; add `https://` if scheme missing; punycode host; lowercase; strip trailing dot and `www.` | Done | `core/url.test.ts` |
| FR-U2 | Reject non-http(s), credentials, ports other than 80/443, IP-literal hosts, localhost, hosts without a public suffix, length > 2048 | Done | `core/url.test.ts` |
| FR-U3 | Analysed domain = registrable domain per PSL **including the private section** (`foo.blogspot.com`, `x.github.io` stay as-is) | Done | `core/url.test.ts` |
| FR-U4 | If the site redirects to another registrable domain, analyse the final host and show it | Done | `backend/app.test.ts` |
| FR-U5 | Validation runs on client and server with the same function; "Analyse" disabled until valid | Done | `core` + UI manual |
| FR-U6 | Self-exclusion and dedupe use "same registrable domain" | Done | `core/url.test.ts`, `backend/app.test.ts` |

### Analysis
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-A1 | Anonymous users can start an analysis; CAPTCHA (Turnstile) required for anonymous in live mode | Partial (interface + Turnstile adapter; widget not wired) | planned E2E |
| FR-A2 | Job exposes status (`queued/running/needs_category/done/failed`) and step (fetching site, detecting niche, finding competitors, finding contacts); client polls | Done (in-process runner) | `backend/app.test.ts` |
| FR-A3 | After 90 s UI shows "still working" and keeps polling to 5 min, then shows failure + Retry; Retry re-polls same id unless `failed` (then new analysis, cache-served) | Done (UI) | manual / planned E2E |
| FR-A4 | If category can't be detected: `needs_category`; user picks; job resumes (`POST /analyses/:id/category`, 409 if not awaiting) | Done | `backend/app.test.ts` |
| FR-A5 | Competitors: relevance-ranked, deduped by registrable domain, own domain excluded, one category each | Done (mock SERP) | `backend/app.test.ts` |
| FR-A6 | Contacts looked up only for the 3 shown targets before claim; the rest after claim | Done (claim enqueues a contact-enrichment job; failures end as `error`, never stuck on pending) | `backend/app.test.ts` |
| FR-A7 | 24 h cache per analysed domain | Partial (in-memory) | `backend/app.test.ts` |
| FR-A8 | Unreachable / bot-blocked / JS-only → `failed` with clear message | Done | `backend/app.test.ts` |
| FR-A9 | Anonymous view returns max 3 targets; <3 shows what exists; 0 shows empty state with retry | Done | `backend/app.test.ts` |
| FR-A10 | Global daily provider-spend limit; when hit, new analyses return 429 with a message | Todo | planned integration |
| FR-A11 | Scraped fields: strip control chars, cap 200 chars; React escaping only | Done | `core/misc.test.ts` |

### Accounts
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-C1 | Email + password signup/login; existing email → 409 | Done (better-auth, Postgres sessions) | `backend/app.test.ts` |
| FR-C2 | Google OAuth; matching email links the account, sets `email_verified_at`; if existing account unverified, `password_hash = NULL` | Partial (implemented, stricter linking rule, untested with real Google credentials) | planned integration |
| FR-C3 | Email verification required to send | Partial (verification mail sent + `emailVerified` exposed; send-gate enforced in Phase 4) | planned integration |
| FR-C4 | Password reset by email link | Done | planned integration |
| FR-C5 | Claim: after **any** successful auth the client calls `/claim` with the localStorage token then clears it; atomic `UPDATE … WHERE user_id IS NULL AND hash matches AND not expired`; 403 bad/expired, 409 already claimed | Done (atomic SQL claim, concurrency-tested) | `backend/app.test.ts` |
| FR-C6 | Cookies HttpOnly, Secure (prod), SameSite=Lax; CSRF protection on state-changing routes | Done (HttpOnly/Secure/Lax + Origin check) | planned |
| FR-C7 | Login limit 10 attempts / 15 min per IP+email | Done (Redis limiter, 10/15 min per IP+email) | `backend/app.test.ts` |
| FR-C8 | Profile: sender name and address (`GET/PATCH /api/me`) | Todo | planned |

### Domains
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-D1 | Add domain → verify token + methods (meta tag, well-known file) | Done | planned |
| FR-D2 | Verify fetches via `safeFetch` and checks the token; 422 if not found | Done (meta tag + well-known file, apex then www, 422 on miss, inconclusive when unreachable) | planned |
| FR-D3 | Re-verify if older than 30 days before creating a campaign; nightly recheck | Done (30-day staleness re-check at campaign creation + nightly recheck job; unreachable sites never un-verify) | planned |

### Targets and campaign composition (screens 5–6)
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-T1 | Full list paginated (20/page) for the analysis owner; **no emails in any payload** | Done (owner-only; claim token insufficient; no emails) | planned integration |
| FR-T2 | Include checkbox (disabled without contact), per-target price (empty = category default), currency selector (INR/USD) | Partial (UI built, E2E Todo) | planned E2E |
| FR-T3 | Open link exchange (default off): up to 3 URLs on the user's verified domain | Partial (UI + verified-domain check client-side; server-side validation arrives with POST /campaigns) | planned |
| FR-K1 | Effective price = target price else category default; send blocked if any selected target has none; 0 ≤ price ≤ 1,000,000, 2 decimals | Done (logic + enforced by POST /campaigns) | `core/pricing.test.ts` |
| FR-K2 | One editable plain-text template; merge fields `{{target_domain}} {{user_site}} {{price}} {{currency}} {{exchange_links}} {{sender_name}}`; subject ≤150 (CR/LF stripped), body ≤3000, ≤3 URLs; values inserted as plain text | Done (logic + editor UI + server validation) | `core/template.test.ts` |
| FR-K3 | Preview shows plain text including the fixed, non-editable footer | Done (live preview on screen 6, server-rendered sample) | `core/template.test.ts` |
| FR-K4 | `POST /campaigns` rejects unless analysis owned by user **and every targetId belongs to that analysis**; also unverified domain / incomplete profile → 403 | Done (validation order tested against memory and Postgres) | planned integration |
| FR-K5 | Send confirm dialog shows count, total offered value, remaining daily quota | Done | `e2e/full-flow.spec.ts` |
| FR-K6 | Campaign status page: per-target status and counts | Done (screen 7 polls every 3 s until completed) | `e2e/full-flow.spec.ts` |

### Sending
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-S1 | Send blocked unless email verified, profile complete, analysed domain verified | Done (same gates at create and at send) | `campaigns.test.ts`, e2e |
| FR-S2 | Daily cap 50/user/UTC day; whole send rejected with 429 `{remaining}`; enforced under `SELECT … FOR UPDATE` on the user row; reservation ledger | Done | `sending.test.ts` (concurrent sends cannot overshoot) |
| FR-S3 | `/send` is atomic and idempotent: `UPDATE … WHERE status='draft'`; 0 rows → 409 | Done | `sending.test.ts` (double click) |
| FR-S4 | One job per campaign_target (`jobId = campaign_target.id`); worker atomically `queued→sending`; pre-send checks: suppression → `skipped_suppressed`; same user in 30 d → `skipped_recent`; any user in 7 d (configurable) → `skipped_recent` | Done (checks run under a per-recipient advisory lock) | `sending.test.ts` |
| FR-S5 | Dedupe by `recipient_email_hash` at creation (later → `skipped_duplicate`) | Done | `sending.test.ts` (duplicate addresses) |
| FR-S6 | Provider error: retry 3× with backoff then `failed`; soft bounce → `failed`; hard bounce/complaint/unsubscribe → suppression list | Done | `sending.test.ts` |
| FR-S7 | Headers `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`; Reply-To = user's verified email | Done | `sending.test.ts`, e2e (checked in the delivered Mailpit message) |
| FR-S8 | Webhook verifies provider signature (SNS signature + subscription confirmation if SES); idempotent; monotonic state | Partial (own HMAC scheme, idempotent, monotonic; the real provider's signature format waits for ADR-003) | `sending.test.ts` |
| FR-S9 | Unsubscribe: `GET /u/:token` = confirm page, no state change; `POST` = suppress (idempotent) | Done | `sending.test.ts`, e2e |
| FR-S10 | Campaign → `completed` when no targets remain queued/sending | Done | `sending.test.ts`, e2e |
| FR-S11 | Outbox + reaper so no commit is lost between Postgres and the queue and no row is stuck in `sending` | Done (reaper every 2 min requeues rows stuck > 5 min; duplicate safety relies on the provider idempotency key, see R-4) | `sending.test.ts`, `queue/worker.test.ts` |

### Abuse and retention
| ID | Requirement | Status | Test |
|---|---|---|---|
| FR-R1 | Anonymous: 5 analyses/hour/IP; logged-in: 30/day | Partial (anon per-IP, in-memory; logged-in Todo) | `backend/app.test.ts` |
| FR-R2 | Unclaimed anonymous analyses deleted after 7 days; abandoned drafts after 7 days | Todo | planned |
| FR-R3 | Suppression list is global, stores only HMAC hashes, never exposed | Done | `sending.test.ts` (unsubscribed recipient never emailed again by anyone) |

## Security requirements
| ID | Requirement | Status | Test |
|---|---|---|---|
| SEC-1 | All outbound HTTP to user-influenced hosts goes through one `safeFetch`: DNS resolve + block private/reserved (v4+v6), connect to the validated IP, re-validate each redirect (max 5), 10 s timeout, 2 MB decoded limit, identifying User-Agent | Done | `net/safe-fetch.test.ts` |
| SEC-2 | Lint rule forbids direct `fetch/http/axios` outside `packages/net` and `packages/providers` | Done | `npm run lint` |
| SEC-3 | Every analysis/target/campaign/domain query filtered by session user (or valid claim token for an unclaimed analysis); no endpoint accepts `user_id` from the client | Partial (analysis done; rest Todo) | `backend/app.test.ts` + planned |
| SEC-4 | Contact emails never returned by any endpoint; encrypted at rest | Done (envelope encryption: per-record data keys wrapped by KMS; AWS KMS adapter verified only against a fake client, not real AWS) | `backend/app.test.ts` |
| SEC-5 | Emails hashed with HMAC-SHA256 after normalisation, with a key id | Done (helper) | `core/misc.test.ts` |
| SEC-6 | Security headers and CSP on the web origin | Done | manual |
| SEC-7 | Claim token and session token stored only as hashes server-side; constant-time compare | Done | `backend/app.test.ts` |
| SEC-8 | Production refuses to start with a default `HASH_SECRET` | Done | config |

## Non-functional requirements
| ID | Requirement | Target |
|---|---|---|
| NFR-1 Performance | Analysis p95 < 90 s; API p95 < 300 ms (excluding `/send` < 1 s); status page freshness ≤ 10 s |
| NFR-2 Availability | 99.5% monthly for web/API in v1; sending may degrade (queue) without data loss |
| NFR-3 Scalability | 10k users, ~500k emails/day (≈6/s sustained) with horizontal web/worker scaling |
| NFR-4 Durability | Postgres PITR; RPO ≤ 5 min, RTO ≤ 1 h; Redis loss recoverable from Postgres |
| NFR-5 Accessibility | WCAG 2.1 AA for all 7 screens (keyboard, contrast, focus, reduced motion, labels) |
| NFR-6 Compatibility | Latest 2 versions of Chrome, Safari, Firefox, Edge; iOS Safari and Android Chrome; 360 px minimum width |
| NFR-7 Observability | Structured logs, traces across web→outbox→job→provider, RED + business metrics, alerts (see 08) |
| NFR-8 Maintainability | TypeScript strict; lint, typecheck, tests, build green in CI; packages have no circular imports |
| NFR-9 Privacy | Data minimisation, retention schedule, erasure path, log redaction (see 06) |
| NFR-10 i18n | English only; strings centralised enough to extract later |

# 04 · API reference

Machine-readable contract: [openapi.yaml](openapi.yaml). This page covers conventions and behaviour that a schema cannot express.

## Conventions
- Base path `/api`, JSON in/out, UTF-8. The browser calls the same origin (`/api/*` is proxied to the backend), so there is no CORS.
- **Auth** is one of: session cookie `linktuno_session` (HttpOnly, SameSite=Lax, Secure in prod); `X-Claim-Token` header (anonymous owner of one unclaimed analysis); or none (public).
- **Errors** always `{ "error": { "code": "UPPER_SNAKE", "message": "human text", "reason"?: "..." } }`. `message` is safe to show to users.
- **Status codes**: 400 invalid input, 401 not logged in, 403 not allowed (including "not yours"), 404 not found, 409 state conflict, 422 semantically invalid, 429 rate/quota limited.
- **404 vs 403**: an id that exists but belongs to someone else returns 403 with the same body as a bad token, so ids cannot be probed for ownership. (Unknown ids return 404.)
- **Contact emails never appear in any response.** Only `contactAvailable` and `contactSource`.
- **Money**: prices are decimal strings or numbers with ≤2 decimals in requests; stored as `numeric(12,2)`. One currency per campaign.
- **Idempotency**: `POST /campaigns/:id/send` and `POST /u/:token` are idempotent; repeated calls never double-act.
- **Caching**: authenticated/stateful responses send `Cache-Control: no-store`.

## Rate limits (defaults)
| Scope | Limit |
|---|---|
| Global per IP | 120 / min |
| `POST /validate-url` | 60 / min / IP |
| `POST /analyses` anonymous | 5 / hour / IP (+ CAPTCHA) |
| `POST /analyses` logged in | 30 / day / user |
| `POST /auth/login`, `/auth/signup` | 10 / 15 min / IP+email (target; today 15 / 15 min / IP) |
| `POST /campaigns/:id/send` | daily cap 50 emails / user / UTC day → 429 `{remaining}` |
| Global provider spend | env limit → 429 on new analyses |

## Endpoint catalogue
Legend: **Impl** D = done, P = partial, T = todo.

| Method | Path | Auth | Purpose | Key errors | Impl |
|---|---|---|---|---|---|
| GET | `/api/health` | none | Liveness + provider mode | – | D |
| POST | `/api/validate-url` | none | Normalise/validate a URL | 400, 429 | D |
| POST | `/api/analyses` | none (CAPTCHA) / session | Start analysis → `{analysisId, claimToken}` (token only for anonymous) | 400 `INVALID_URL`, 403 `CAPTCHA_FAILED`, 429 | D |
| GET | `/api/analyses/:id` | claim token or session | Status, step, niche, category, `needsCategory`, competitors (≤3 anon), `unlocked` | 403, 404 | D |
| POST | `/api/analyses/:id/category` | claim token or session | Choose category when `needsCategory` | 400, 403, 404, 409 `NOT_AWAITING` | D |
| POST | `/api/analyses/:id/claim` | session + `{claimToken}` | Attach anonymous analysis to the user (atomic) | 401, 403, 409 | P |
| GET | `/api/analyses/:id/targets?page=` | session (owner) | Paginated targets, 20/page, no emails | 401, 403, 404 | T |
| POST | `/api/auth/signup` | none | Create account + session | 400, 409 `EMAIL_TAKEN`, 429 | P |
| POST | `/api/auth/login` | none | Session | 400, 401, 429 | P |
| POST | `/api/auth/logout` | session | End session | – | P |
| GET | `/api/auth/me` | cookie (optional) | `{user \| null}` | – | P |
| – | `/api/auth/google*`, `/verify-email`, `/reset-password*` | – | OAuth, verification, reset | – | T |
| GET / PATCH | `/api/me` | session | Profile `{senderName, senderAddress}` | 400, 401 | T |
| POST | `/api/domains` | session | Register domain → `{domainId, verifyToken, methods}` | 400, 401, 409 | T |
| POST | `/api/domains/:id/verify` | session | Check token via safeFetch → `{verified}` | 401, 403, 422 | T |
| POST | `/api/campaigns` | session | Create draft campaign + preview | 400, 401, 403, 422 | T |
| POST | `/api/campaigns/:id/send` | session | Reserve quota, enqueue (atomic, idempotent) | 401, 403, 409, 429 `{remaining}` | T |
| GET | `/api/campaigns/:id` | session (owner) | Campaign, counts per status, per-target status | 401, 403, 404 | T |
| GET | `/u/:token` | none | Unsubscribe confirm page; **no state change** | 404 | T |
| POST | `/u/:token` | none | One-click unsubscribe (idempotent) | 404 | T |
| POST | `/api/webhooks/email` | provider signature | Bounce/complaint/delivery events | 401 bad signature | T |

## Flows worth knowing
**Anonymous → claim.** `POST /analyses` returns `claimToken` once. The client stores it in `localStorage` and sends it as `X-Claim-Token`. After any successful auth the client calls `POST /analyses/:id/claim`, then clears the token. Tokens expire after 24 h and work once; the server stores only a SHA-256 hash.

**Polling.** `GET /analyses/:id` every ~1.1 s (3 s after 30 s). `status=needs_category` stops polling until the user answers. Responses are `no-store`.

**Campaign creation validation order** (fail fast, first failure wins): authenticated → analysis owned → every `targetId` belongs to that analysis → email verified → profile complete → analysed domain verified (re-verified if stale) → template valid → prices valid and every selected target has an effective price → link-exchange URLs on the verified domain.

**Send.** One transaction: lock user row → compute remaining quota → `UPDATE campaigns SET status='sending' WHERE id AND user_id AND status='draft'` (0 rows → 409) → reserve quota → insert outbox rows → commit. Workers do the rest (see ARCHITECTURE §6.3).

## Versioning and change policy
Single unversioned `/api` for v1 (first-party client only). Breaking changes require a new path prefix (`/api/v2`) and a deprecation window. Additive changes (new optional fields) are allowed at any time; clients must ignore unknown fields.

## Phase 2 auth endpoints (better-auth, `/api/auth/*`)
`POST sign-up/email`, `sign-in/email`, `sign-out`, `request-password-reset`, `reset-password`, `send-verification-email`, `sign-in/social` (Google), plus custom `GET /api/auth/me` and `GET /api/auth/providers`. Errors are normalised to `{error:{code,message}}`; throttled calls return 429 with `Retry-After`. `POST /analyses/:id/claim`: 401 no session, 403 bad/expired/other owner, 200 idempotent for the owner, 409 `ALREADY_CLAIMED` on a lost race.

## Phase 3 (slices 1–2)
- `GET/PATCH /api/me` → `{email, emailVerified, senderName, senderAddress, profileComplete}`; PATCH is strict (unknown keys → 400), name ≤ 80 without line breaks, address ≤ 300.
- `GET /api/domains`, `POST /api/domains {domain}` (idempotent; 409 `DOMAIN_TAKEN` if another account already verified it), `POST /api/domains/:id/verify` (meta tag `linktuno-verify` or `/.well-known/linktuno-verify.txt`; 403 not yours, 422 `TOKEN_NOT_FOUND` / `UNREACHABLE`, 429 after 10 attempts / 10 min). An unreachable site never un-verifies a domain; a reachable site without the token does.
- `GET /api/analyses/:id/targets?page=n` → `{items, page, pageSize:20, total, totalPages, selectable}`; owner session only (403 for claim-token holders), items carry `contactStatus` and never an email.

## Phase 3 (slice 3): campaigns
`POST /api/campaigns` `{analysisId, currency, targets:[{targetId, price?}], categoryDefaults, subject, body, linkExchange:{enabled, urls}}` → 201 `{campaign, sample:{subject,text}, quota:{cap,remaining}, duplicates}`. Validation order and codes: 401 → 404/403 analysis → 403 `FORBIDDEN_TARGET` → 422 `NO_CONTACT` → 403 `EMAIL_NOT_VERIFIED` → 403 `PROFILE_INCOMPLETE` → 403 `DOMAIN_NOT_VERIFIED` (re-verifies when older than 30 days) → 422 `TEMPLATE_INVALID` → 422 `PRICE_INVALID` / `PRICE_MISSING` → 422 `EXCHANGE_INVALID`. Creates a **draft** only; nothing is sent. `GET /api/campaigns/:id` is owner-only.

## Phase 4: sending, unsubscribe, webhook
- `POST /api/campaigns/:id/send` (owner session, Origin-checked) → 202 `{campaign, quota:{cap,remaining}}`. One transaction: lock the user row → check the daily quota ledger → `draft→sending` → reserve quota → write one outbox row per queued target. Errors: 401, 403/404 not yours, 409 `ALREADY_SENT` (second click), 429 `DAILY_QUOTA` `{remaining}` (whole send rejected), 503 `SENDING_PAUSED` (global kill switch), 403 `SENDING_SUSPENDED`, plus the create-time gates (`EMAIL_NOT_VERIFIED`, `PROFILE_INCOMPLETE`, `DOMAIN_NOT_VERIFIED`).
- Target statuses: `queued → sending → sent | failed | skipped_suppressed | skipped_recent | skipped_duplicate`, and `sent → bounced | failed` from webhooks only. Skips and failures refund quota. Campaign `sending → completed` when nothing is queued/sending.
- Each email: plain text, fixed footer (sender name + postal address + unsubscribe link), `Reply-To` = the user's email, `Message-ID: <campaign_target_id@SENDING_DOMAIN>`, `List-Unsubscribe: <PUBLIC_URL/api/unsubscribe/:token>`, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, provider idempotency key = campaign_target id.
- `GET /api/unsubscribe/:token` (public) → `{domain, unsubscribed}`; never changes state. `POST /api/unsubscribe/:token` (public, JSON or form one-click body, no cookie/Origin needed) → suppresses the recipient globally; idempotent. Human page: `/u/:token`.
- `POST /api/webhooks/email` → header `x-linktuno-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(WEBHOOK_SECRET, "<t>.<raw body>")>`, 300 s tolerance, otherwise 401. Body `{events:[{id, type: delivered|bounce_hard|bounce_soft|complaint, messageId|campaignTargetId, at}]}`. Idempotent by event id; hard bounce and complaint suppress the address; senders with ≥ 20 sent and complaints > 0.3 % or hard bounces > 5 % are suspended automatically. This is our own envelope: the adapter for the chosen provider (ADR-003) translates into it.

# Linktuno – Guest-Post Outreach: Production Architecture (v1)

Source: `guest-post-outreach.md` v0.2. This document (1) reviews the spec, (2) defines the target architecture, (3) gives end-to-end workflows, and (4) covers security, ops, rollout and risks.
Diagrams are Mermaid (render in VS Code with a Mermaid preview extension, or on GitHub).

---

## 0. Executive summary

- It is a **three-tier async system**: Next.js web/API (stateless) → Postgres (source of truth) → Redis/BullMQ workers (analysis, enrichment, sending). External providers (SERP, contacts, email) sit behind adapter interfaces.
- The two hard problems are **(a) safe outbound fetching of untrusted URLs (SSRF)** and **(b) sending cold email without double-sending, exceeding caps, or destroying sender reputation**. Most of the architecture below exists to make those two correct.
- The spec is strong on isolation and API shape. It has **~14 gaps** that would bite in production (section 1). The most important: no transactional outbox between Postgres and Redis, no quota ledger, no stuck-`sending` recovery, no contact-enrichment state after claim, plaintext contact emails at rest, and a never-rotated HMAC key with no key id.
- **Legal go-live blocker**: cold B2B email to scraped addresses (CAN-SPAM, GDPR/PECR for EU targets, India DPDP) and email-provider AUP. Treat as a release gate, not a footnote.

---

## 1. Spec review – gaps and decisions

Severity: **H** = fix before build, **M** = fix before launch, **L** = nice to have.

| # | Sev | Finding | Decision in this architecture |
|---|---|---|---|
| 1 | H | `/send` commits `status='sending'` in Postgres, then enqueues to Redis. A crash in between leaves a campaign stuck forever. Two stores, no atomicity. | **Transactional outbox**: `/send` inserts `outbox` rows in the same transaction; a relay publishes to BullMQ with `jobId = campaign_target.id` (idempotent). Plus a reconciler sweep. |
| 2 | H | Worker moves `queued→sending`, then calls the provider. Crash after provider accepted but before DB write → retry → **duplicate email**. Crash before → row stuck in `sending`. | Add `sending_started_at`, `attempts`. Deterministic `Message-ID` + provider idempotency key = `campaign_target.id`. A **reaper** requeues `sending` rows older than 10 min *only after* checking provider/webhook by Message-ID. |
| 3 | H | Daily cap = "FOR UPDATE on user row" but never says what is *counted*. Skipped/failed sends: do they consume quota? | Add **`send_quota_ledger`** (user_id, day_utc, reserved, consumed). `/send` reserves N under the user-row lock. Skips (`suppressed`, `recent`, `duplicate`) **refund** the reservation; `sent` and `failed after provider accept` consume. |
| 4 | H | After claim, contacts for targets 4..N are looked up lazily, but screen 5 assumes contacts exist (checkbox disabled "when no contact"). Undefined state while lookup is running. | Add `targets.contact_status` enum `pending / found / none / error`. Claim enqueues an `enrich_contacts` job; screen 5 polls and shows "finding contacts…" per row. |
| 5 | H | `contact_email` stored plaintext; only the hash is protected. A DB leak = a harvested email list. | App-level **envelope encryption** (KMS data key) for `contact_email`; decrypt only in the send worker. `contact_email_hash` stays for dedupe. |
| 6 | H | HMAC secret "never rotated" and no key id. A leak is permanent and unfixable. | Store `hash_kid` next to each hash. Support dual-verify during rotation. "Never rotated" becomes "rotated only by explicit migration". |
| 7 | M | Legal/compliance is one checkbox at the bottom. | Compliance gate (section 12): lawful-basis note, EU-target policy (skip or require opt-in), DPDP/GDPR erasure endpoint, provider AUP sign-off, physical address in footer (already in spec). |
| 8 | M | Sender reputation: all users share one From domain. One abusive user burns everyone. | Dedicated sending subdomain (`mail.<brand>`), SPF/DKIM/DMARC, per-user complaint/bounce **auto-suspend** thresholds, gradual daily-cap ramp for new accounts (e.g. 10→25→50 over 2 weeks). |
| 9 | M | Domain verification is one-time. Domain can change hands. | Re-verify before each `POST /campaigns` if `verified_at` > 30 days; nightly job re-checks active domains. |
| 10 | M | `skipped_recent` for "any user emailed in 7 days" leaks that another tenant contacted that recipient. | Display a generic "Skipped – recently contacted" for both reasons. Keep distinct reasons internally only. |
| 11 | M | Abandoned `draft` campaigns accumulate (campaign created, never sent). | TTL job: delete drafts older than 7 days. |
| 12 | M | Webhook ordering/replay: bounce can arrive before `sent` is written, or twice. | Webhook handler is idempotent, keyed on `(provider_message_id, event_type, event_id)`; state transitions are monotonic (never `bounced → sent`). Store raw events in `email_events`. |
| 13 | M | No kill switch. A runaway campaign cannot be stopped (no admin UI in v1). | Ops-level switches in config: global send pause, per-user suspend flag (`users.sending_suspended_at`), checked by the worker before every send. CLI/runbook, no UI. |
| 14 | L | Next.js "API routes" + BullMQ: workers cannot run in serverless. | Separate worker deployment (section 3). Do not host on a pure-serverless runtime. |
| 15 | L | Claim token in localStorage is XSS-readable. | Accepted (24 h, scoped to one analysis, single use). Mitigate with strict CSP, no third-party scripts on screens 2–4. |
| 16 | L | Anonymous IP rate limit needs correct client IP. | Trust only the edge proxy's `X-Forwarded-For` hop; `ip_hash = HMAC(ip, daily-salted key)`. |

Other spec items verified as sound and kept as-is: opaque GET confirm + POST one-click unsubscribe (survives link scanners), atomic claim `UPDATE`, atomic `draft→sending` `UPDATE`, rejecting cross-analysis `targetId`s, effective price stored at creation, PSL private-section registrable-domain rule.

---

## 2. System context

```mermaid
flowchart LR
  subgraph Users
    A[Anonymous visitor]
    U[Registered site owner]
    R[Outreach recipient<br/>target site's editor]
  end

  subgraph Linktuno["Linktuno platform"]
    WEB[Web + API<br/>Next.js]
    WRK[Workers<br/>BullMQ]
    DB[(PostgreSQL)]
    RD[(Redis)]
  end

  subgraph External
    TS[Cloudflare Turnstile]
    SERP[SERP / keyword API]
    HUN[Contact finder API]
    ESP[Email provider]
    GO[Google OAuth]
    WEBSITES[(Arbitrary websites<br/>untrusted internet)]
  end

  A -->|enter URL| WEB
  U -->|manage campaigns| WEB
  WEB --> DB
  WEB --> RD
  WRK --> DB
  WRK --> RD
  WEB --> TS
  WEB --> GO
  WRK -->|safeFetch only| WEBSITES
  WRK --> SERP
  WRK --> HUN
  WRK --> ESP
  ESP -->|bounce / complaint webhook| WEB
  ESP -->|cold email| R
  R -->|unsubscribe| WEB
  R -->|reply| U
```

---

## 3. Container / deployment architecture

Monorepo, one codebase, three runtime roles.

```
linktuno/
  apps/web        Next.js: pages + route handlers (stateless)
  apps/worker     Node process: BullMQ workers + schedulers + outbox relay
  packages/core   domain logic: url rules, pricing, template, quota, state machines
  packages/net    safeFetch + egress policy
  packages/providers  SerpProvider, ContactProvider, EmailProvider, CaptchaProvider (+ mocks)
  packages/db     schema, migrations, tenant-scoped repositories
```

```mermaid
flowchart TB
  CDN[CDN / WAF<br/>Cloudflare] --> LB[Load balancer]

  subgraph AppTier["App tier (autoscaled containers)"]
    WEB1[web #1]
    WEB2[web #n]
  end

  subgraph WorkTier["Worker tier (containers, separate scaling)"]
    WA[worker: analysis + enrich]
    WS[worker: send<br/>concurrency-limited]
    WC[scheduler: outbox relay,<br/>reaper, cleanup, reverify]
  end

  subgraph Data["Managed data"]
    PG[(Postgres primary<br/>+ read replica + PITR)]
    RD[(Redis<br/>persistence on, noeviction)]
    KMS[KMS / Secrets Manager]
  end

  subgraph Egress["Isolated egress"]
    PX[Egress proxy<br/>Smokescreen-style<br/>deny private CIDRs]
  end

  LB --> WEB1 & WEB2
  WEB1 & WEB2 --> PG
  WEB1 & WEB2 --> RD
  WA & WS & WC --> PG
  WA & WS & WC --> RD
  WA -->|all scraping| PX --> NET[(Internet)]
  WS --> ESP[Email provider API]
  WEB1 & WEB2 & WA & WS --> KMS
  ESP -. webhook .-> LB
```

Key choices:

- **Web stays stateless**; sessions in Postgres via the auth library (or signed cookie), rate-limit counters in Redis.
- **Redis**: `appendonly yes`, `maxmemory-policy noeviction` (BullMQ requires it). Redis is *not* the source of truth: any job can be rebuilt from Postgres rows (outbox + reconciler).
- **Worker pools separated**: a slow scrape can never starve sending. Send worker has a low global concurrency and a per-provider rate limiter (BullMQ limiter).
- **Egress proxy as defense in depth** behind `safeFetch`: the worker's network policy only allows outbound to the proxy (and named providers), so an SSRF bug in app code still cannot reach `169.254.169.254` or the VPC.
- Environments: `local` (docker-compose with mock providers), `staging` (real providers in sandbox, test sending domain), `prod`.

---

## 4. End-to-end user journey

```mermaid
flowchart TD
  S1[1 URL input<br/>client + server validation<br/>Turnstile if anon] -->|POST /api/analyses| S2
  S2[2 Analysing<br/>poll status] -->|done| S3
  S2 -->|needs_category| PICK[User picks category<br/>POST /category] --> S2
  S2 -->|failed| FAIL[Failure + Retry] --> S1
  S3[3 Results preview<br/>top 3, no emails] -->|Show more| AUTH{Logged in?}
  AUTH -->|no| LOGIN[Login / Signup / Google] -->|success| CLAIM[POST /claim<br/>clear localStorage token] --> S5
  AUTH -->|yes| S5
  S5[5 All targets<br/>20/page, select, price, link exchange] --> S6
  S6[6 Categories, default price,<br/>template, preview] --> PRE{Profile + domain<br/>verified?}
  PRE -->|no| FIX[Inline: complete profile /<br/>verify domain] --> PRE
  PRE -->|yes| CONF[Confirm dialog<br/>count, total value, remaining quota]
  CONF -->|POST /campaigns then /send| S7[7 Campaign status<br/>per-target statuses]
  CONF -->|429 remaining| S6
```

---

## 5. Domain model

```mermaid
erDiagram
  users ||--o{ user_domains : owns
  users ||--o{ analyses : owns
  users ||--o{ campaigns : creates
  users ||--o{ send_quota_ledger : consumes
  analyses ||--o{ targets : discovers
  analyses ||--o{ campaigns : "basis for"
  campaigns ||--o{ campaign_targets : contains
  campaigns ||--o{ category_defaults : has
  targets ||--o{ campaign_targets : "sent via"
  campaign_targets ||--o{ email_events : "receives"
  campaign_targets ||--o{ outbox : "enqueued by"

  users {
    uuid id PK
    text email UK
    text password_hash "null if google-only"
    text google_id UK
    timestamptz email_verified_at
    text sender_name
    text sender_address
    timestamptz sending_suspended_at "NEW kill switch"
  }
  analyses {
    uuid id PK
    uuid user_id "null while anonymous"
    bytea claim_token_hash
    timestamptz claim_expires_at
    text analysed_domain
    text category
    enum status "queued running needs_category done failed"
    text step
    text ip_hash
    int attempt "NEW"
  }
  targets {
    uuid id PK
    uuid analysis_id FK
    text domain
    text category
    jsonb metrics
    bytea contact_email_enc "NEW encrypted"
    bytea contact_email_hash
    smallint hash_kid "NEW"
    enum contact_status "NEW pending found none error"
    bool accepts_guest_posts
  }
  campaigns {
    uuid id PK
    uuid user_id FK
    uuid analysis_id FK
    enum currency "INR USD"
    enum status "draft sending completed"
  }
  campaign_targets {
    uuid id PK
    uuid campaign_id FK
    uuid target_id FK
    numeric price
    bytea recipient_email_hash
    text unsubscribe_token UK
    enum status "8 states"
    text message_id "NEW deterministic"
    timestamptz sending_started_at "NEW"
    int attempts "NEW"
  }
  send_quota_ledger {
    uuid user_id PK
    date day_utc PK
    int reserved
    int consumed
  }
  outbox {
    uuid id PK
    text topic
    jsonb payload
    timestamptz published_at
  }
  email_events {
    text provider_event_id PK
    uuid campaign_target_id FK
    text type
    jsonb raw
  }
  suppression_list {
    bytea email_hash UK
    smallint hash_kid
    enum reason
  }
```

Additions beyond the spec: `send_quota_ledger`, `outbox`, `email_events`, `targets.contact_status`, `*_kid`, `message_id`, `sending_started_at`, `attempts`, `users.sending_suspended_at`.
Extra indexes: `campaign_targets(status, sending_started_at) WHERE status IN ('queued','sending')` (reaper), `outbox(published_at) WHERE published_at IS NULL`, `targets(analysis_id, contact_status)`.

---

## 6. Workflows

### 6.1 Anonymous analysis → preview → claim

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor
  participant W as Web/API
  participant R as Redis
  participant PG as Postgres
  participant Q as BullMQ
  participant K as Analysis worker
  participant X as safeFetch / providers

  V->>W: POST /api/validate-url
  W-->>V: normalizedUrl, analysedDomain
  V->>W: POST /api/analyses {url, captchaToken}
  W->>W: verify Turnstile (server side, with remote IP)
  W->>R: rate limit 5/h per ip_hash, global spend counter
  W->>PG: check domain_cache (24h)
  alt cache hit
    W->>PG: insert analysis (done) + copy top targets
  else cache miss
    W->>PG: insert analysis(queued) + claim_token_hash + outbox row (one tx)
  end
  W-->>V: analysisId, claimToken
  V->>V: store claimToken in localStorage
  loop poll every 2s (backoff to 5s)
    V->>W: GET /api/analyses/:id  (X-Claim-Token)
    W->>PG: read, filtered by token hash or user
    W-->>V: status, step, competitors (max 3)
  end
  K->>Q: job picked up (jobId = analysisId)
  K->>X: 1 fetch site (safeFetch, follow redirects, final host)
  K->>X: 2 detect niche + category
  alt category not detected
    K->>PG: status=needs_category
    V->>W: POST /category
    W->>PG: UPDATE ... WHERE status='needs_category'
    W->>PG: outbox: resume job
  end
  K->>X: 3 SERP: find competitors, dedupe, exclude own registrable domain
  K->>X: 4 contacts for TOP 3 ONLY
  K->>PG: persist targets, status=done, write domain_cache
  V->>W: Show more -> login/signup
  V->>W: POST /api/analyses/:id/claim {claimToken}
  W->>PG: atomic UPDATE (user_id, claim hash NULL) WHERE unclaimed AND hash matches AND not expired
  W->>PG: outbox: enrich_contacts(analysisId)
  W-->>V: ok (client clears localStorage)
```

Worker design rules:
- Each step is **idempotent** and writes `step` to the row. A retry resumes from the last completed step (checkpointing in `analyses.state jsonb`).
- Job `attempts: 3`, exponential backoff; on final failure → `status='failed'`, user-safe `error` code (`UNREACHABLE`, `BOT_BLOCKED`, `JS_ONLY`, `NO_RESULTS`, `PROVIDER_BUDGET`).
- Spend guard: each provider call increments a Redis counter `spend:{yyyymmdd}`; over the limit → new analyses return 429 with a message. In-flight jobs finish.
- "Retry" semantics from the spec: re-poll same id unless `failed`; if failed, create a new analysis (cache-served where possible).

### 6.2 Contact enrichment after claim

```mermaid
flowchart LR
  C[claim success] --> O[outbox: enrich_contacts]
  O --> J[job per analysis]
  J --> F[fan-out: one sub-job per target<br/>contact_status = pending]
  F --> P{Hunter API<br/>has email?}
  P -->|yes| E[encrypt + hash, status=found]
  P -->|no| S[scrape contact page<br/>safeFetch, identifying UA]
  S -->|email found| E
  S -->|none| N[status=none]
  E --> D[screen 5 polling enables checkbox]
  N --> D
```

Per-target sub-jobs give partial progress, independent retries and provider rate limiting. Screen 5 polls `GET /targets?page=` while any row on the page is `pending`.

### 6.3 Campaign create → send

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant W as Web/API
  participant PG as Postgres
  participant O as Outbox relay
  participant Q as BullMQ
  participant S as Send worker
  participant E as Email provider

  U->>W: POST /api/campaigns {analysisId, targets, prices, defaults, template}
  W->>PG: authz: analysis owned? every targetId in that analysis? profile complete? email verified? domain verified (re-verify if stale)?
  W->>W: validate template (subject, body, <=3 URLs, price range) and compute effective prices
  W->>PG: tx: insert campaign(draft), campaign_targets (dedupe by recipient hash -> skipped_duplicate), category_defaults
  W-->>U: campaignId, preview (plain text + footer)
  U->>W: POST /api/campaigns/:id/send
  W->>PG: BEGIN
  W->>PG: SELECT user FOR UPDATE
  W->>PG: remaining = 50 - ledger(today).reserved
  alt selection > remaining
    W-->>U: 429 {remaining}
  else ok
    W->>PG: UPDATE campaigns SET status='sending' WHERE id AND user_id AND status='draft'
    Note over W,PG: 0 rows => 409 (idempotent double-click)
    W->>PG: ledger.reserved += N
    W->>PG: insert outbox rows (one per queued campaign_target)
    W->>PG: COMMIT
    W-->>U: {queued, skipped}
  end
  loop every 1s
    O->>PG: SELECT outbox WHERE published_at IS NULL FOR UPDATE SKIP LOCKED
    O->>Q: add(job, jobId = campaign_target.id)
    O->>PG: mark published
  end
  Q->>S: job
  S->>PG: UPDATE ct SET status='sending', sending_started_at=now() WHERE id AND status='queued'
  Note over S,PG: 0 rows => another worker owns it, ack and exit
  S->>PG: pre-send checks (below)
  S->>E: send(plain text, headers, Idempotency-Key = ct.id, Message-ID)
  alt accepted
    S->>PG: status=sent, provider_message_id, ledger.consumed += 1
  else transient error
    S-->>Q: throw (retry x3, backoff) then status=failed
  end
  S->>PG: if no queued/sending left in campaign -> status=completed
```

Pre-send checks, in order (a single transaction-free sequence, each short-circuits):

```mermaid
flowchart TD
  A[Job starts] --> B{Global pause or<br/>user suspended?}
  B -->|yes| Z[requeue with delay, do not fail]
  B -->|no| C{Hash in suppression_list?}
  C -->|yes| D1[skipped_suppressed, refund quota]
  C -->|no| E{Same user emailed this recipient<br/>queued/sent in 30 days?}
  E -->|yes| D2[skipped_recent, refund quota]
  E -->|no| F{Any user emailed in last 7 days<br/>configurable?}
  F -->|yes| D2
  F -->|no| G[Decrypt email, render template,<br/>append fixed footer + headers]
  G --> H[Call provider]
```

Concurrency note: the 7-day/30-day checks race between two workers sending to the same recipient at once. Fix: take a **Postgres advisory lock on `hash(recipient_email_hash)`** for the duration of check + `queued→sent` write (short, per-recipient). Duplicates within one campaign are already removed at creation.

### 6.4 State machines

```mermaid
stateDiagram-v2
  direction LR
  [*] --> queued
  queued --> sending: worker claims (atomic UPDATE)
  sending --> sent: provider accepted
  sending --> failed: 3 retries exhausted / soft bounce
  sending --> skipped_suppressed
  sending --> skipped_recent
  sent --> bounced: hard bounce webhook
  sent --> failed: soft bounce webhook
  [*] --> skipped_duplicate: at creation
  sending --> queued: reaper (stale, provider has no record)
```

```mermaid
stateDiagram-v2
  direction LR
  [*] --> queued
  queued --> running
  running --> needs_category: category undetected
  needs_category --> running: POST /category
  running --> done
  running --> failed
  failed --> [*]
  done --> [*]
```

```mermaid
stateDiagram-v2
  direction LR
  [*] --> draft: POST /campaigns
  draft --> sending: POST /send (atomic)
  sending --> completed: no queued/sending targets
  draft --> [*]: TTL cleanup 7d
```

### 6.5 Bounce / complaint webhook

```mermaid
sequenceDiagram
  participant E as Email provider
  participant W as Web /api/webhooks/email
  participant PG as Postgres
  E->>W: POST event (SNS or signed payload)
  W->>W: verify signature (SNS: cert host allowlisted, https, cached) + handle SubscriptionConfirmation
  alt bad signature
    W-->>E: 401
  else valid
    W->>PG: INSERT email_events ON CONFLICT DO NOTHING
    alt duplicate event
      W-->>E: 200 (no-op)
    else new
      W->>PG: lookup campaign_target by provider_message_id
      alt hard bounce / complaint
        W->>PG: status=bounced (or note), INSERT suppression_list(hash, reason)
      else soft bounce
        W->>PG: status=failed (no suppression)
      end
      W-->>E: 200
    end
  end
```

Always return 200 for unknown message ids (avoid provider retry storms). Alert if complaint rate > 0.1% or bounce rate > 5% per user over a rolling window → set `sending_suspended_at`.

### 6.6 Unsubscribe

```mermaid
sequenceDiagram
  actor R as Recipient / mail client
  participant W as Web
  participant PG as Postgres
  R->>W: GET /u/:token
  W->>PG: lookup token (read only)
  W-->>R: confirm page, no state change
  R->>W: POST /u/:token (button, or mail client One-Click)
  W->>PG: INSERT suppression_list ON CONFLICT DO NOTHING
  W->>PG: cancel any queued rows for this hash (-> skipped_suppressed)
  W-->>R: ok (idempotent)
```

POST is exempt from CSRF cookies (no session) but rate-limited per IP; token entropy ≥128 bits; same 404 for unknown tokens.

### 6.7 Domain verification

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web
  participant PG as Postgres
  participant X as safeFetch
  U->>W: POST /api/domains {domain}
  W->>PG: insert user_domains (verify_token), unique(user_id, domain)
  W-->>U: token + methods (meta tag / /.well-known/linktuno-<token>.txt)
  U->>U: places meta tag or file on own site
  U->>W: POST /api/domains/:id/verify
  W->>X: GET https://domain/ (and well-known path)
  X-->>W: body (<= 2MB, SSRF-safe)
  alt token found
    W->>PG: verified_at = now()
  else
    W-->>U: 422 token not found
  end
```

A domain already verified by user A can still be verified by user B if B can place the token: that is correct (control proof is the point). Uniqueness is per `(user_id, domain)`.

---

## 7. `safeFetch` design (single outbound gate)

```mermaid
flowchart TD
  A[safeFetch url] --> B[Parse with WHATWG URL<br/>scheme http/https, ports 80/443 only,<br/>no credentials]
  B --> C[Resolve DNS: A and AAAA]
  C --> D{Any IP in blocklist?<br/>RFC1918, loopback, link-local,<br/>CGNAT 100.64/10, 169.254.169.254,<br/>multicast, reserved, ULA fc00::/7,<br/>IPv4-mapped IPv6, 0.0.0.0/8}
  D -->|yes| X[reject SSRF_BLOCKED]
  D -->|no| E[Connect to the checked IP<br/>custom undici lookup, pinned<br/>keep Host header + TLS SNI = hostname]
  E --> F[Stream response with caps:<br/>10s total timeout, 2MB decoded,<br/>gzip-bomb safe, content-type allowlist]
  F --> G{3xx?}
  G -->|yes, hop < 5| B
  G -->|too many| X2[reject TOO_MANY_REDIRECTS]
  G -->|no| H[return body + final URL]
```

Rules and tests beyond the spec:
- Validate the IP **at connect time** (inside the socket lookup callback), not only before, to close rebinding.
- Block decimal/octal/hex IP forms and `0x7f.1` (WHATWG parser normalises these, then the IP check catches them).
- Count bytes after decompression; abort stream on limit.
- Do not forward cookies/auth across hops; strip on cross-origin redirect.
- One shared per-host politeness limiter in Redis (max 1 req/s/host) so we are not an accidental DoS source.
- Single exported function; lint rule (`no-restricted-imports` for `node:http(s)`, `axios`, `fetch` globals) so nothing bypasses it.

---

## 8. Security architecture

| Area | Control |
|---|---|
| AuthN | Auth.js or better-auth; Argon2id; email verification; HttpOnly+Secure+SameSite=Lax cookies; login limit 10/15 min per IP+email; Google link rule from spec (unverified password account → `password_hash = NULL`). |
| AuthZ | Repository layer **requires a `Ctx{userId}` argument**; no query helper exists without it. Optional Postgres RLS (`SET LOCAL app.user_id`) as second wall. Anonymous access only via `claim_token_hash` match. Integration tests assert 403 across users. |
| Input | Zod schemas on every route; price `numeric(12,2)` range check; template limits; scraped fields stripped of control chars and capped at 200 chars; React escaping only; CSP `default-src 'self'` with Turnstile allowlist. |
| Email injection | Subject CR/LF stripped; merge values inserted as plain text; headers built by the provider SDK, never by string concat. |
| Secrets/PII | KMS-wrapped data key for contact emails; HMAC key in Secrets Manager with `kid`; logs redact emails, tokens, IPs (log `ip_hash`). |
| Abuse | Turnstile; Redis sliding-window limits (anon 5/h/IP, user 30 analyses/day, validate-url, login, unsubscribe POST, webhook); global spend limit; per-user suspension. |
| Supply chain | Lockfile, `npm audit`/Dependabot, minimal Docker images, non-root. |
| Webhooks | SNS: verify signature, `SigningCertURL` host must match `sns.<region>.amazonaws.com`, cache certs, check `TopicArn`. Others: HMAC with timestamp tolerance. |
| Retention | Unclaimed anon analyses deleted after 7 days (cron now, not "after MVP", because it also removes stored scraped data); drafts after 7 days; raw `email_events` 90 days. |

---

## 9. Provider abstraction

```ts
interface SerpProvider   { findCompetitors(niche: NicheQuery): Promise<Candidate[]> }
interface ContactProvider{ findContact(domain: string): Promise<Contact | null> }
interface EmailProvider  {
  send(msg: OutboundEmail, opts: { idempotencyKey: string }): Promise<{ messageId: string }>
  verifyWebhook(req: RawRequest): Promise<ProviderEvent[]>   // throws on bad signature
}
interface CaptchaProvider{ verify(token: string, ip: string): Promise<boolean> }
```

- Chosen by env (`SERP_PROVIDER=dataforseo|serpapi|mock`, etc.). Mocks are first-class and used by E2E.
- Each wrapper adds: timeout, circuit breaker (open after N failures), retry with jitter, spend accounting, typed errors (`RATE_LIMITED`, `AUTH`, `TRANSIENT`, `PERMANENT`).
- **Email provider choice** is a decision gate: SES AUP prohibits unsolicited bulk; pick a provider whose terms permit B2B cold outreach with compliance (e.g. a dedicated outreach-friendly ESP) or accept lower volume via a mailbox-based approach later. Record as ADR-003.

---

## 10. Observability & operations

- **Tracing/logging**: OpenTelemetry; trace id propagated web → outbox → job → provider. Structured JSON logs.
- **Metrics (RED + business)**:
  - Analysis: duration p50/p95, failure rate by error code, cache hit rate, spend per analysis.
  - Sending: queue depth/age, time queued→sent, status distribution, per-user bounce and complaint rate, provider error rate.
  - Safety: SSRF blocks/hour, suppression list growth, quota rejections.
- **Alerts**: outbox unpublished > 60 s; any `sending` row > 15 min; complaint rate > 0.1%; DLQ > 0; spend > 80% of daily limit; webhook 401 spike; DB replication lag.
- **SLOs (suggested)**: analyses complete < 90 s for 95%; `/send` API p95 < 1 s; unsubscribe processed < 5 s; campaign status page accurate within 10 s.
- **Runbooks** (write before launch): pause all sending; suspend a user; reconcile stuck `sending` rows; rotate HMAC key; handle provider outage (jobs back off, nothing lost); erase a recipient (suppress + delete encrypted email).
- **Backups**: Postgres PITR, restore drill each quarter. Redis loss is survivable (outbox + reconciler rebuild).

---

## 11. Quality gates / delivery

**CI pipeline**: `lint` → typecheck → `test` (unit + integration with real Postgres/Redis containers) → `build` → Playwright E2E with mock providers → image build → deploy staging → smoke → manual promote.

Test additions beyond the spec's list:
- Outbox: kill the relay mid-run; every campaign_target still sent exactly once.
- Crash recovery: kill the worker between `sending` and provider response; assert reaper behaviour and no duplicate on retry.
- Quota ledger: skip → refund; concurrent `/send` ×10 never exceeds 50.
- Per-recipient advisory lock: two campaigns, same recipient, simultaneous workers → exactly one sent.
- safeFetch fuzz: IP encodings, IPv6-mapped, redirect chains, rebinding fake DNS, gzip bomb, slow-loris.
- Webhook replay and out-of-order events.
- Property tests for URL normaliser and effective price.
- Migrations: expand/contract, tested forward on a prod-sized copy.

**Rollout plan**

```mermaid
gantt
  dateFormat  YYYY-MM-DD
  axisFormat  %d %b
  section Foundation
  Monorepo, CI, DB schema, auth           :a1, 2026-12-14, 10d
  URL rules + safeFetch + tests           :a2, after a1, 7d
  section Core
  Analysis pipeline + preview + claim     :b1, after a2, 12d
  Contacts + enrichment + screens 5-6     :b2, after b1, 10d
  Sending: outbox, workers, quota, webhooks, unsubscribe :b3, after b2, 12d
  Campaign status + E2E + hardening       :b4, after b3, 8d
  section Launch
  Legal + provider terms + domain warm-up :c1, after a1, 40d
  Private beta (invite, cap 10/day)       :c2, after b4, 14d
  Public v1                               :milestone, after c2, 0d
```

(Dates are indicative for a 2–3 engineer team; adjust to actual capacity. Domain warm-up and legal review run in parallel and are the real critical path.)

---

## 12. Compliance gate (blocks real sending, not build)

- Email provider terms explicitly allow B2B cold outreach (written confirmation saved).
- Footer: sender identity + postal address + reason received + working unsubscribe (CAN-SPAM). Honour unsubscribe within 10 days (we do it instantly).
- EU/UK recipients: legitimate-interest assessment (GDPR/PECR; corporate subscribers are treated more leniently in the UK, individuals and sole traders are not). Default policy proposal: **skip targets whose domain TLD/hosting indicates EU/UK until counsel approves.**
- India DPDP Act: privacy notice, erasure and grievance contact; data retention schedule above.
- Contact-scraper: identifying User-Agent with contact URL (in spec). `robots.txt` is out of scope for v1 per spec, but I recommend honouring it anyway: it is cheap and reduces legal exposure.
- Sponsored-content disclosure language in template (already `rel="sponsored"` framing).

---

## 13. Architecture decision records (summary)

| ADR | Decision | Why | Alternatives rejected |
|---|---|---|---|
| 001 | Postgres as source of truth, Redis only transport | Rebuildable queue, strong constraints for caps/dedupe | Redis-only state (lost-job risk) |
| 002 | Transactional outbox for DB→queue | Closes the commit/enqueue gap | Enqueue after commit (crash window), 2PC |
| 003 | Email provider chosen by AUP, not price | Account termination kills the product | SES by default |
| 004 | Separate worker deployment | BullMQ needs long-lived processes | Serverless functions |
| 005 | Per-recipient advisory lock for cross-user caps | Exactness without a global lock | Optimistic check only (race) |
| 006 | App-level encryption of contact emails | Limits blast radius of a DB leak | Disk encryption only |
| 007 | Quota ledger with reserve/refund | Auditable, exact, UTC-day semantics | Counting `campaign_targets` rows ad hoc |
| 008 | Egress proxy + `safeFetch` | Defense in depth for SSRF | App-level check only |

---

## 14. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Provider bans account for cold email | High | Critical | ADR-003, own domain, complaint thresholds, ramped caps |
| Spam/abuse by registered users (e.g. fake "guest post" scams) | Medium | High | Verified domain required, email verified, suspension, cross-user 7-day cap |
| SSRF via analysed URL | Medium | Critical | safeFetch + egress proxy + tests |
| Data leak of scraped emails | Low | High | Encryption, no endpoint returns emails, log redaction |
| Provider cost blow-up | Medium | Medium | Cache, Turnstile, spend limit, contacts for 3 targets only until claim |
| Poor target quality (SERP-based niche detection) | Medium | Medium | Metrics, `accepts_guest_posts` signal, manual category fallback, feedback loop post-v1 |
| Duplicate or lost sends | Low (with fixes) | High | Outbox, idempotency keys, reaper, advisory lock |
| JS-only sites fail analysis | High | Low | Clear message in v1; headless rendering post-MVP |

---

## 15. Open questions for the product owner

1. Which email provider, and have they confirmed cold B2B is allowed? Drives the webhook adapter and warm-up plan.
2. Policy for EU/UK targets in v1 (skip vs. allow)?
3. Should an unsent `draft` campaign be editable later (spec says no) and should users be able to **cancel** a `sending` campaign? Cheap to add (`cancelled` status; worker checks it), expensive to retrofit.
4. Is the per-user 50/day cap the same for new accounts, or ramped?
5. Which SERP and contact vendors for v1, and what is the daily spend ceiling?
6. Do we show recipients' replies anywhere? (Out of scope; Reply-To goes straight to the user's inbox. Confirm that is acceptable for support burden.)

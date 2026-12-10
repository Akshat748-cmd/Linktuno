# 12 · Decision log (ADRs)

Format: Context → Decision → Consequences. Status: Accepted, Proposed, Superseded. New decisions get the next number; never rewrite history, supersede instead.

## ADR-001 · Language and framework: TypeScript, Fastify (API), Next.js (web)
**Status:** Accepted (confirm D9). **Context:** Spec assumes Next.js + BullMQ, both Node. We want shared validation (same URL rules in browser and server), shared API types, one language for web/api/worker. **Decision:** TypeScript everywhere; Fastify for the API; Next.js for the UI; npm workspaces monorepo. **Consequences:** + shared `core`/`shared-types`, one toolchain; − Python ML/NLP would need a separate service later. Switching to FastAPI would mean rewriting `core`, `net`, `providers` and generating client types from OpenAPI.

## ADR-002 · PostgreSQL as source of truth; Redis only as transport and counters
**Status:** Accepted. **Decision:** All durable state (and the exact guarantees: uniqueness, caps, dedupe) lives in Postgres. Redis holds BullMQ queues and rate-limit counters and must be rebuildable. **Consequences:** + queue loss is recoverable; − need an outbox (ADR-004).

## ADR-003 · Email provider chosen by acceptable-use policy, not price
**Status:** Proposed (D1, blocks go-live). **Context:** SES AUP likely forbids unsolicited cold outreach; account termination would end the product. **Decision:** Choose a provider whose written terms allow B2B cold outreach with compliance, behind the `EmailProvider` interface; dedicated sending subdomain with SPF/DKIM/DMARC; ramped caps. **Consequences:** + replaceable adapter; − possible higher cost and slower start. **Update 2026-12-10:** the `EmailProvider` interface is in use with a mock adapter (tests) and an SMTP adapter (Mailpit in dev/e2e); production refuses both. The chosen adapter must honour the idempotency key and map its webhook into `/api/webhooks/email` (04 §Phase 4).

## ADR-004 · Transactional outbox between Postgres and BullMQ
**Status:** Accepted. **Context:** Committing `status='sending'` then enqueuing leaves a crash window. **Decision:** Write outbox rows in the same transaction; a relay publishes with `jobId = dedupe_key` (idempotent); a reaper handles stuck `sending`. **Consequences:** + no lost or double-enqueued jobs; − one more scheduler to operate.

## ADR-005 · Cross-user recipient caps enforced per recipient with a Postgres advisory lock
**Status:** Accepted. **Decision:** Hold an advisory lock on `hash(recipient_email_hash)` while checking last-sent and marking sent. **Consequences:** + exact 7/30-day rules under concurrency; − tiny per-recipient serialisation (acceptable).

## ADR-006 · Envelope encryption for harvested contact emails
**Status:** Accepted. **Decision:** `contact_email_enc` encrypted with KMS-wrapped data keys; decrypted only in the send worker; API repositories never select it. **Consequences:** + limits blast radius of a DB leak; − key management and slightly more complex enrichment/send paths. **Implemented (Phase 3):** format v2 = wrapped DEK + AES-256-GCM, DEK reused up to 5000 records / 5 min, unwrapped-key cache, legacy v1 rows stay readable. **Known gap:** the API process still decrypts contact emails inside `store.get` (to compute availability and hash recipients), so the stricter "only the send worker decrypts" goal is not met yet; tighten when the send worker lands (Phase 4) by exposing only `hasContact`/hash to the API.

## ADR-007 · Quota ledger with reserve / refund / consume
**Status:** Accepted. **Decision:** `send_quota_ledger(user_id, day_utc, reserved, consumed)`; `/send` reserves under the user-row lock; skips refund. **Consequences:** + auditable, exact daily cap; − ledger must be kept in step with status transitions (tested).

## ADR-008 · `safeFetch` is the only outbound HTTP gate, plus egress proxy
**Status:** Accepted, implemented. **Decision:** One helper with DNS validation, IP pinning, per-hop checks, size/time caps; lint forbids other clients outside `net`/`providers`; production network policy allows egress only via a proxy that denies private CIDRs. **Consequences:** + SSRF defence in depth; − vendor SDKs that bring their own HTTP need an explicit allowlist entry (providers package only, fixed hosts).

## ADR-009 · Authentication approach
**Status:** Accepted (Phase 2, better-auth 1.7). Implemented: email/password, verification mail, reset, Google (only when configured), DB sessions, custom scrypt N=2^17 hasher, per-IP+email limits and an own Origin/CSRF hook on all non-GET `/api/*` (better-auth disables its check under NODE_ENV=test). **Deviation from spec FR-C2:** Google linking requires the local account's email to be verified (`requireLocalEmailVerified`); an unverified local account is not linked, rather than having its password nulled. **Original context:** **Context:** The spec says "auth library, not hand-rolled" (Auth.js or better-auth). The repo currently has a hand-rolled implementation (scrypt hashing, in-memory sessions, cookie flags, per-IP rate limit) that is functional for development but lacks email verification, password reset, Google OAuth, explicit CSRF/Origin checks, per-account throttling, and DB persistence. **Options:** (a) migrate to better-auth now; (b) keep custom and finish it; (c) keep custom for dev only. **Recommendation:** (a) in Phase 2 before any more features depend on the current shape; keep the existing `AuthStore`-style seam so the claim flow (`resolveSessionUser`) stays unchanged. Raise scrypt cost to ≥ N=2^17 (or Argon2id) in any case. **Consequences:** + battle-tested flows (reset, OAuth, verification); − migration work and a dependency to track.

## ADR-010 · Same-origin API via reverse proxy
**Status:** Accepted. **Decision:** Browser calls `/api/*` on the web origin, proxied to the API (Next rewrite locally, ingress route in prod). **Consequences:** + no CORS, simple SameSite=Lax cookies and CSRF model; − web and API must be routable under one host.

## ADR-011 · Glass/aurora design system with plain CSS variables
**Status:** Accepted. **Decision:** No CSS framework; tokens and utilities in `globals.css`; light/dark via `prefers-color-scheme`. **Consequences:** + full control of the glass look, tiny bundle; − discipline needed to reuse tokens (see 10 §6).

## ADR-012 · Mock providers are first-class and results are labelled "Demo data"
**Status:** Accepted. **Decision:** Mock SERP/contacts use reserved `.example` domains; `PROVIDER_MODE=live` refuses to start until real adapters exist. **Consequences:** + no fabricated claims about real sites, deterministic tests; − real-quality evaluation waits for vendors.

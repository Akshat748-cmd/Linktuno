# 05 · Database design

PostgreSQL 16, UUID primary keys, `timestamptz` everywhere (UTC). Schema source: `packages/db/src/schema.ts` (Drizzle). Generated SQL: `packages/db/drizzle/`. ER diagram: [ARCHITECTURE §5](ARCHITECTURE.md).

**Current state:** schema and first migration exist; the backend does not use them yet (in-memory stores). Wiring is Phase 2.

## 1. Tables (data dictionary)
| Table | Purpose | Notes |
|---|---|---|
| `users` | Accounts | `email` unique; `password_hash` null for Google-only; `sender_name/address`; `sending_suspended_at` ops kill switch. Auth-library tables (or our own `sessions`, see ADR-009) live alongside |
| `user_domains` | Domains a user proved they own | unique `(user_id, domain)`; `verify_token`; `verified_at`; `last_checked_at` |
| `analyses` | One analysis run | `user_id` null while anonymous; `claim_token_hash`, `claim_expires_at`; `status`, `step`, `state jsonb` (checkpoint), `attempt`, `ip_hash` |
| `targets` | Discovered sites for an analysis | unique `(analysis_id, domain)`; `contact_email_enc` (encrypted), `contact_email_hash`, `hash_kid`, `contact_status`, `contact_source`, `accepts_guest_posts`, `metrics jsonb` |
| `campaigns` | A send batch | `currency`, `link_exchange_*`, `subject`, `body`, `status` draft→sending→completed |
| `campaign_targets` | One email to one target | unique `(campaign_id, target_id)`; `price numeric(12,2)` (effective price frozen at creation); `recipient_email_hash`; `unsubscribe_token` unique; `status`; `message_id` (deterministic), `provider_message_id`, `sending_started_at`, `attempts`, `error`, `sent_at` |
| `category_defaults` | Default price per category per campaign | PK `(campaign_id, category)` |
| `suppression_list` | Global do-not-contact | PK `email_hash`; reason `unsubscribed/hard_bounce/complaint`; **hashes only** |
| `domain_cache` | 24 h cache of analysis results | PK `domain`; `expires_at` |
| `send_quota_ledger` | Daily quota | PK `(user_id, day_utc)`; `reserved`, `consumed` |
| `outbox` | Transactional outbox | unique `dedupe_key` (= BullMQ jobId); `published_at` |
| `email_events` | Raw provider events | PK `provider_event_id` (replay = no-op) |

## 2. Enums
`analysis_status`: queued, running, needs_category, done, failed · `currency`: INR, USD · `campaign_status`: draft, sending, completed · `campaign_target_status`: queued, sending, sent, bounced, failed, skipped_suppressed, skipped_recent, skipped_duplicate · `contact_status`: pending, found, none, error · `suppression_reason`: unsubscribed, hard_bounce, complaint.
Adding an enum value is an expand-only migration; removing/renaming needs the multi-step process in §6.

## 3. Integrity rules the database enforces
- Uniqueness: user email; `(user_id, domain)`; `(analysis_id, domain)`; `(campaign_id, target_id)`; `unsubscribe_token`; outbox `dedupe_key`; `email_events` primary key.
- Foreign keys: users cascade to domains/analyses/campaigns/ledger; analysis cascades to targets; campaign cascades to campaign_targets and defaults. `campaign_targets.target_id → targets` has **no cascade** (a target in a sent campaign must not silently vanish; deletion goes through the erasure procedure).
- Monotonic status changes are enforced in application code with conditional `UPDATE … WHERE status = <expected>`; the number of affected rows is always checked.
- Money is `numeric`, never float. Application code converts via integer minor units.

## 4. Indexes
| Index | Serves |
|---|---|
| `analyses(user_id)` | list my analyses |
| `analyses(ip_hash, created_at)` | anonymous rate limiting |
| `campaigns(user_id)` | list my campaigns |
| `campaign_targets(campaign_id)` | status page |
| `campaign_targets(target_id)` | joins |
| `campaign_targets(recipient_email_hash, sent_at)` | 7 d / 30 d recipient checks |
| partial `campaign_targets(status, sending_started_at) WHERE status IN ('queued','sending')` | reaper |
| partial `outbox(created_at) WHERE published_at IS NULL` | relay |
| `targets(analysis_id, contact_status)` | enrichment progress |

Rule: every new query on a table over 100k rows needs an `EXPLAIN` in the PR description.

## 5. Sensitive data and keys
| Data | Protection |
|---|---|
| `targets.contact_email_enc` | Envelope encryption: random data key per row (or per analysis) wrapped by a KMS key; decrypted only inside the send worker; never selected by API queries (repository returns a type without this column) |
| Email hashes (`*_email_hash`) | HMAC-SHA256 of `trim+lowercase(email)` with `HASH_SECRET`; `hash_kid` identifies the key; rotation = dual-verify window + explicit migration (runbook R-9) |
| Passwords | Memory-hard hash (scrypt params ≥ N=2^17, or Argon2id via library); never logged |
| Claim and session tokens | Only SHA-256 hashes stored |
| IPs | Only a daily-salted HMAC (`ip_hash`), never raw |

## 6. Migrations
- Tool: `drizzle-kit generate` (SQL files committed), applied by a one-off release job **before** new app version rolls out.
- **Expand → migrate → contract.** Release N adds nullable/new objects (backward compatible); release N+1 backfills and switches code; release N+2 removes the old. Never rename or drop in a single step.
- Every migration is reviewed for lock level (`CREATE INDEX CONCURRENTLY`, `NOT VALID` constraints then `VALIDATE`).
- CI applies all migrations to an empty database and runs the integration suite against it; a second job diffs schema.ts against the migrated database (drift check).
- Rollback = roll forward with a fix (data-changing down-migrations are not used); the PITR backup is the safety net.

## 7. Retention and deletion
| Data | Retention | Mechanism |
|---|---|---|
| Unclaimed anonymous analyses (+targets) | 7 days | nightly cleanup job |
| Draft campaigns | 7 days | nightly cleanup job |
| Expired `domain_cache` rows | on read + nightly | cleanup job |
| `email_events` raw payloads | 90 days | nightly purge |
| Outbox published rows | 7 days | nightly purge |
| Suppression list | indefinite (it protects recipients) | – |
| Claimed analyses, campaigns, campaign_targets | life of account + 12 months for audit | on account deletion: anonymise, keep suppression hashes |
| Target contact emails | deleted when the analysis is deleted, or on a recipient erasure request (runbook R-8) | procedure |

## 8. Capacity notes
At 10k users × 50 emails/day ≈ 500k `campaign_targets` rows/day → ~180M/year. Plan monthly partitioning of `campaign_targets` (by `sent_at`/created) and archival of rows older than 12 months once the table passes ~50M rows. Not needed at launch.

## 9. Backups
Continuous WAL archiving + daily base backup, 14-day PITR window, quarterly restore drill (08-DEVOPS §7).

## Phase 2 changes
- Auth tables follow better-auth: `users` (+`email_verified`, `name`, `image`, sender fields), `sessions`, `accounts` (password hash `scrypt$N$r$p$salt$hash` lives here), `verifications`, `rate_limits`.
- `analyses`: `redirected_from`, `error jsonb`, partial index on unclaimed rows. `targets`: `position`, `contact_email_enc` (AES-256-GCM, key from `DATA_ENCRYPTION_KEY`; KMS envelope in Phase 3), `contact_email_hash`, `hash_kid`.
- Retention purge runs under `pg_try_advisory_xact_lock(727001)`. Migrations: `npm run migrate -w @linktuno/db`; CI checks drift.

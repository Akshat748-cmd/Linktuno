# 09 · Runbooks

Format: **Trigger → Impact → Steps → Verify → Follow-up.** SQL is illustrative; run read-only checks first, wrap changes in a transaction, and record what you did in the incident channel.

## 1. Incident process
| Sev | Definition | Response |
|---|---|---|
| **Sev-1** | Data exposure, wrong/duplicate mass sends, provider suspension, full outage | Page immediately; stop sending (R-1); incident lead + comms; post-mortem ≤ 5 working days |
| **Sev-2** | Major feature down (analysis or sending), SLO burn | Respond in 30 min; fix or mitigate same day |
| **Sev-3** | Degraded, workaround exists | Next working day |

Roles: incident lead (decides), operator (executes), scribe (timeline). Post-mortems are blameless and end with owned action items.

## R-1 · Pause all sending (kill switch)
**Trigger:** suspected abuse, bad template bug, complaint spike, provider warning, any Sev-1 involving email.
1. Set `SENDING_ENABLED=false` on the API **and** worker and restart them. New `/send` calls get 503 `SENDING_PAUSED`; the worker marks remaining queued rows `failed` ("Sending is currently paused") and refunds their quota, so users can resend later. (Not a requeue: a live runtime flag that holds rows is still to be built.)
2. Confirm in dashboard: provider calls/min → 0.
3. Investigate (R-2/R-3). **Verify:** no new `sent` rows after the restart.
4. Resume with `SENDING_ENABLED=true` + restart; watch bounce/complaint rates for 30 min.

## R-2 · Suspend a user
**Trigger:** user flagged for abuse or high complaint/bounce rate.
1. `UPDATE users SET sending_suspended_at = now() WHERE id = :id;` — workers check this before every send.
2. New sends get 403 `SENDING_SUSPENDED`; rows already queued are failed by the worker with quota refunded. The same column is set automatically when complaint/bounce thresholds trip (04 §Phase 4). Un-suspend: `sending_suspended_at = NULL`.
3. Notify the user with the reason and appeal path. Log the action (audit).

## R-3 · Complaint or bounce rate alert
1. Identify scope: global vs one user (`email_events` grouped by user over 24 h).
2. One user → R-2. Global → R-1, then check template/footer/sending-domain DNS (SPF, DKIM, DMARC alignment) and provider dashboard.
3. Confirm suppression is working (hard bounces and complaints present in `suppression_list`).
4. Resume gradually (cap to 10/day per user for 24 h).

## R-4 · Stuck `sending` rows / outbox not draining
**Trigger:** alert "sending > 15 min" or "outbox unpublished > 60 s".
1. Outbox: check relay process health and Redis connectivity; restart the scheduler. The relay is idempotent (`jobId` dedupe) so restarting is safe.
2. Stuck rows: list `campaign_targets WHERE status='sending' AND sending_started_at < now() - interval '15 min'`.
3. Built today: the reaper (every 2 min) requeues rows in `sending` for > 5 min **without** asking the provider; duplicates are prevented only by the provider idempotency key (= campaign_target id). The SMTP/Mailpit adapter has no such key, so the reaper can duplicate there. Before go-live the real adapter must honour the key or the reaper must look the Message-ID up first (ADR-003). To do it manually, query the provider by Message-ID first. If the provider has it → mark `sent` with the provider id; if not → set back to `queued`.
4. **Never** blindly reset to `queued` without the provider check: that is how duplicates happen.

## R-5 · Provider outage or rate-limiting (email / SERP / contacts)
1. Circuit breaker opens automatically; jobs back off, nothing fails permanently within the retry window.
2. Check provider status page; if > 2 h, communicate on the status page and keep queue (data is safe in Postgres).
3. After recovery, watch queue drain; confirm no duplicates (idempotency keys).

## R-6 · Provider suspends our account (Sev-1)
1. R-1 immediately. 2. Gather evidence: complaint stats, sample messages, footer/unsubscribe proof, compliance doc. 3. Open the appeal with the provider. 4. Switch to the standby provider only if its terms allow cold B2B (ADR-003) and the sending domain is warmed.

## R-7 · Provider spend limit hit
New analyses return 429 with a friendly message (by design). Decide: raise the limit (finance approval) or wait for the daily reset. Check for abuse first (analyses per IP/user in the last hour).

## R-8 · Recipient erasure / "how did you get my email" request
SLA ≤ 30 days (aim 3).
1. Verify the requester controls the address (reply from it).
2. Add to suppression: `INSERT INTO suppression_list (email_hash, hash_kid, reason) VALUES (hmac(email), kid, 'unsubscribed') ON CONFLICT DO NOTHING;`
3. Null the encrypted contact: `UPDATE targets SET contact_email_enc = NULL, contact_status = 'none' WHERE contact_email_hash = :hash;`
4. Reply with source and confirmation. Log in the compliance register.

## R-9 · Rotate `HASH_SECRET`
1. Generate new secret; deploy with both keys (`kid` N old, N+1 new): reads check both, writes use new.
2. Backfill: recompute hashes for `suppression_list`, `targets`, `campaign_targets` in batches (needs plaintext → only possible for targets we still hold encrypted; suppression entries cannot be recomputed). **Therefore keep the old key readable for suppression indefinitely**, or never remove it.
3. Verify counts per `kid`; keep old key as read-only fallback. Rotation is rare and planned.

## R-10 · Database
- **Failover / restore (PITR):** restore to a new instance at timestamp T, validate row counts and latest campaign statuses, point services via config, run reconciler (outbox + reaper) to repair queue state.
- **Long locks / slow queries:** identify with `pg_stat_activity`, cancel blocker, add missing index concurrently.
- **Connection exhaustion:** check pool sizes per service × replicas; scale PgBouncer or reduce concurrency.

## R-11 · Redis
Loss or flush: queues are rebuilt by the outbox relay (re-publishes rows without `published_at` — clear that column for rows whose campaign_target is still `queued`) and the reaper. Rate-limit counters reset (acceptable). Memory full: find large keys, never switch to an evicting policy.

## R-12 · Bad deploy
Roll back the image to the previous tag (schema is backward compatible). If a migration is the cause, **roll forward** with a fix; restore from PITR only as a last resort.

## R-13 · Domain-verification or SSRF abuse spike
Look at `safeFetch` blocked counts by user/IP; block IP at WAF; suspend user if deliberate. Confirm no internal host was ever reached (egress proxy logs).

## R-14 · Routine operations
| Task | Frequency |
|---|---|
| Review bounce/complaint dashboard | daily |
| Dependency and image updates | weekly |
| Restore drill | quarterly |
| Provider key rotation | quarterly |
| Review suppression growth and erasure register | monthly |
| Re-run load test before major changes | as needed |

## Analyses stuck in `queued` / contacts stuck on "finding…"
1. Is a worker running? (`npm run dev:worker` / the `start:worker` process). No worker ⇒ jobs wait safely in Redis and run when one starts.
2. Check the queue: `bull` jobs under the `QUEUE_PREFIX` keys in Redis; failed jobs are kept 7 days with their error.
3. Contact lookups that fail all 3 attempts end as `error` (the UI stops polling); re-claiming is not needed, a fresh analysis re-runs them.
4. Unknown outbox topics are dead-lettered (marked published, logged as `unknown outbox topic`): grep the worker log.

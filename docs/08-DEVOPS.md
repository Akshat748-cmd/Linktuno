# 08 · DevOps, environments and operations

## 1. Environments
| Env | Purpose | Data | Providers | Deploy |
|---|---|---|---|---|
| **local** | Development | in-memory now; Postgres + Redis via docker-compose after Phase 2 | mock | `npm run dev` |
| **ci** | Automated checks | ephemeral Postgres + Redis service containers | mock | per PR |
| **staging** | Pre-prod, mirrors prod topology | synthetic data | vendor sandboxes; throwaway sending domain + seed inboxes | on merge to `main` |
| **production** | Real users | real | live | manual promote of a staging-verified image |

Prod and staging never share databases, Redis, keys, or sending domains.

## 2. Configuration reference
All config is environment variables, validated at boot (`backend/src/config.ts`); the process refuses to start on invalid or unsafe values.

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NODE_ENV` | yes | development | `production` enables Secure cookies, trust proxy, stricter checks |
| `PORT`, `HOST` | no | 4000, 127.0.0.1 | bind `0.0.0.0` in containers |
| `LOG_LEVEL` | no | info | |
| `PROVIDER_MODE` | yes | mock | `live` refuses to start until real adapters exist |
| `HASH_SECRET` | **prod** | dev value | ≥16 chars; HMAC for emails/IPs; rotation = runbook R-9 |
| `STEP_DELAY_MS` | no | 900 | dev pacing only; **0 in prod** |
| `ANALYSES_PER_HOUR` | no | 5 | anonymous limit per IP |
| `BOT_CONTACT_URL` | yes | placeholder | goes into the User-Agent of every fetch |
| `TURNSTILE_SECRET` | live | – | CAPTCHA verification |
| `DATABASE_URL` | Phase 2 | – | Postgres connection string |
| `REDIS_URL` | Phase 2 | – | BullMQ + rate limits |
| `KMS_KEY_ID` / `DATA_KEY_*` | Phase 3 | – | envelope encryption of contact emails |
| `SERP_PROVIDER`, `CONTACT_PROVIDER`, `EMAIL_PROVIDER` + vendor keys | live | mock | adapters selected by env |
| `GLOBAL_DAILY_SPEND_LIMIT` | live | – | provider spend cap (currency units) |
| `RECIPIENT_COOLDOWN_DAYS` | no | 7 | cross-user recipient cooldown |
| `SENDING_PAUSED` | no | false | global send kill switch (also toggleable at runtime) |
| `BACKEND_URL` (frontend) | yes | http://127.0.0.1:4000 | target of the `/api` rewrite |

Secrets live in the platform secret manager, injected at deploy; never in git or images.

## 3. Runtime topology
Containers: `web` (Next.js), `api` (Fastify), `worker` (BullMQ: analysis, enrichment, send queues + schedulers). Managed Postgres (primary + PITR, later read replica), managed Redis (persistence on, `noeviction`), an egress proxy for worker traffic, a CDN/WAF in front. Diagram: [ARCHITECTURE §3](ARCHITECTURE.md).

Sizing starting point: web ×2, api ×2, worker-analysis ×2 (concurrency ~10), worker-send ×1–2 (concurrency low, provider-rate-limited). Autoscale web/api on CPU+latency; workers on queue depth/age.

Health: `GET /api/health` (liveness); readiness additionally checks Postgres and Redis connectivity. Graceful shutdown: stop accepting, finish in-flight jobs (SIGTERM, 30 s), then exit.

## 4. CI/CD
```
PR → lint → typecheck → unit → integration (Postgres+Redis) → contract → build → E2E smoke → security scan
main → all of the above + image build (api, web, worker) → push (immutable tag = git sha) → deploy staging → migrate → smoke → full E2E
promote → run migrations (release job) → rolling deploy → post-deploy smoke → auto-rollback on failed health
```
- Migrations run as a **separate release step before** the new version serves traffic; they are backward compatible with the previous version (expand/contract).
- Rollback = redeploy the previous image tag; schema stays (compatible by rule).
- Feature flags for risky paths (real sending, EU recipients, new providers) via env/DB flags; default off.
- Required checks and one reviewer on `main`; no direct pushes.
- Supply chain: lockfile install (`npm ci`), `npm audit` and secret scanning gate, SBOM + image scan, non-root distroless/slim images.

## 5. Observability
**Logs:** structured JSON, request id + trace id, redaction (06 §5), shipped to a central store (14-day hot, 90-day cold).
**Tracing:** OpenTelemetry across web → api → outbox → worker → provider; job spans carry `campaign_target_id`.
**Metrics and dashboards**
- API: request rate, errors, latency p50/p95/p99 per route.
- Analysis: duration by step, failure rate by `error.code`, cache hit rate, spend per analysis.
- Queues: depth, oldest job age, retries, DLQ size.
- Sending: status distribution, queued→sent latency, provider error rate, per-user bounce and complaint rates, quota rejections.
- Safety: SSRF blocks/hour, suppression list growth, webhook 401 rate.
- Infra: DB connections/replication lag/locks, Redis memory, container restarts.

**Alerts**
| Alert | Condition | Severity |
|---|---|---|
| Outbox stuck | oldest unpublished row > 60 s | page |
| Stuck sends | any `sending` row > 15 min | page |
| Complaint rate | > 0.1% rolling (global or per user) | page |
| Hard-bounce rate | > 5% per user | ticket + auto-suspend |
| DLQ not empty | > 0 for 10 min | ticket |
| Spend | > 80% of daily limit | ticket; 100% = automatic 429 |
| Error budget | 5xx > 2% for 5 min | page |
| Webhook 401 spike | > 20/min | ticket (possible forgery) |
| DB | replication lag > 30 s; connections > 80% | ticket |

**SLOs:** analysis < 90 s for 95%; API availability 99.5% (30 d); unsubscribe processed < 5 s; status page ≤ 10 s stale.

## 6. Secrets and keys
Managed by the cloud secret manager + KMS. Rotation: provider API keys quarterly; `HASH_SECRET` only via the migration runbook (R-9); data keys re-wrapped on KMS key rotation. Access is role-based and audited; nobody reads prod secrets from a laptop.

## 7. Backup and disaster recovery
| Item | Mechanism | Target |
|---|---|---|
| Postgres | WAL archiving + daily base backup, 14-day PITR | RPO ≤ 5 min, RTO ≤ 1 h |
| Redis | AOF persistence; **rebuildable** from Postgres (outbox + reconciler) | RTO ≤ 30 min |
| Secrets/KMS | Provider-managed, multi-AZ | – |
| Config/IaC | In git | – |
Quarterly restore drill into an isolated environment, with a checklist and recorded timing.

## 8. Cost controls
Global daily provider spend cap; 24 h analysis cache; contacts for 3 targets only before claim; CAPTCHA; per-user quotas; budget alerts at 50/80/100% of monthly cloud and vendor spend.

## 9. Release process
1. Merge to `main` → staging auto-deploy → verify. 2. Create release notes (user-visible changes, migrations, flags). 3. Promote in a low-traffic window. 4. Watch dashboards 30 min. 5. If SLO burn or Sev-1 → rollback and open an incident (runbooks §1).

## Phase 2 environment variables
`PUBLIC_URL`, `DATABASE_URL`, `REDIS_URL`, `AUTH_SECRET`, `DATA_ENCRYPTION_KEY` (base64, 32 bytes), `SMTP_URL`, `MAIL_FROM`, `GOOGLE_CLIENT_ID/SECRET`, `GLOBAL_DAILY_SPEND_LIMIT`, `LOGGED_IN_ANALYSES_PER_DAY`, `LOGIN_ATTEMPTS_PER_15_MIN`, `CLEANUP_INTERVAL_MINUTES`, `AUTO_MIGRATE` (dev only). Production refuses to start with dev secrets, missing DB/Redis, spend limit ≤ 0, or non-https `PUBLIC_URL`. Local infra: `docker compose up -d` (Postgres, Redis, Mailpit :8025). See `.env.example`.

## Worker process (Phase 3)
Two processes share Postgres and Redis: the **API** (`npm run start`) and the **worker** (`npm run start:worker`, dev: `npm run dev:worker`; `npm run dev` runs both). With Redis + Postgres configured the API only enqueues (`JOB_MODE=queue`); if no worker runs, analyses stay `queued`. The worker runs: the analysis pipeline (3 attempts, exponential backoff, checkpointed so a retry doesn't refetch the site), post-claim contact enrichment, the outbox relay (Postgres → BullMQ, `FOR UPDATE SKIP LOCKED`, jobId = dedupe key), hourly retention purge and the nightly (02:00 UTC) domain recheck. Recurring jobs are registered idempotently by id, so scaling workers out is safe. Shut down with SIGTERM: in-flight jobs finish first. BullMQ jobIds must not contain `:` (use `-`).
Env: `JOB_MODE`, `QUEUE_PREFIX`, `QUEUE_BACKOFF_MS`, `WORKER_CONCURRENCY`, `KMS_KEY_ID`, `AWS_REGION`, `ALLOW_LOCAL_KEK`.

## Sending (Phase 4)
The worker also runs the **send queue** (rate-limited to `SEND_RATE_PER_SECOND`) and the `reap-sending` job (every 2 min, requeues rows stuck in `sending` > 5 min). Env: `SENDING_ENABLED` (kill switch), `SENDING_DOMAIN`, `EMAIL_PROVIDER` (`mock` | `smtp`), `DAILY_SEND_CAP`, `RECIPIENT_COOLDOWN_DAYS`, `SEND_RATE_PER_SECOND`, `WEBHOOK_SECRET`. Dev: `EMAIL_PROVIDER=smtp` + `SMTP_URL=smtp://127.0.0.1:1025` delivers to Mailpit (inbox at http://localhost:8025). Production refuses `EMAIL_PROVIDER=mock`, the dev `WEBHOOK_SECRET` and `FETCH_FIXTURES=true`; there is no production provider yet (ADR-003).

## End-to-end tests (Playwright)
`npm run e2e` boots an isolated stack: Mailpit (:1025/:8025), API (:4100) + worker, and a production build of the web app (:3100, `.next-e2e`), against a fresh `linktuno_e2e` database, Redis db 14 and queue prefix `lt-e2e`, so it never touches `npm run dev`. `FETCH_FIXTURES=true` replaces outbound HTTP with a canned tech page and serves each domain's verification token. The single happy-path test drives the browser through URL → analysing → results → sign-up → choose sites → verify email (link read from Mailpit) → sender details → domain proof → review → send → screen 7 "finished", then checks the delivered messages' headers and footer and unsubscribes through `/u/:token`. One-time setup: `npx playwright install chromium`; needs local Postgres, Redis and `mailpit` on PATH.

## Hosting
Vercel (web) + Render (API, worker, Postgres, Key Value) via `render.yaml`; step-by-step in [13-DEPLOY](13-DEPLOY.md). `TRUST_PROXY_HOPS` (production only, default 1) = number of proxies in front of the API whose `X-Forwarded-For` is trusted; Vercel → Render is 2.

## AI model (optional)
`LLM_PROVIDER=none|claude|gemini`, `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`, optional `LLM_MODEL`. Used only for keyword extraction and site labelling; it never produces sites or email addresses, and every answer is validated before use. Without it the built-in keyword heuristics run. Keys live in the environment (Render → Environment), never in git.

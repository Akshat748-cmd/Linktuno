# 13 · Deploy: Vercel (web) + Render (API, worker, Postgres, Redis)

The web app runs on **Vercel**. Everything else runs on **Render**, because the worker is a long-running process and Vercel only runs short functions. The browser only talks to the Vercel domain: Next rewrites `/api/*` to the Render API, so cookies stay first-party and no CORS is needed.

```
Browser ──> Vercel (Next.js) ──/api/*──> Render: linktuno-api ──> Postgres (Render)
                                                  │                Key Value / Redis (Render)
                                                  └── jobs ──> Render: linktuno-worker
```

The default settings deploy a **demo** with **no email setup at all**: results are labelled demo data (`PROVIDER_MODE=mock`), outreach is off (`SENDING_ENABLED=false`, `EMAIL_PROVIDER=none`), and verification / password-reset emails are not sent. Their links are written to the API logs instead (Render → linktuno-api → Logs, search "transactional email"). Signup, login, analysis of the real site, claim, target selection and campaign drafts all work. Email verification is only needed to send, which is off.

## Before you start
- A GitHub repo with this code (Render and Vercel deploy on every push to `main`).
- Nothing else for the demo. (Later, for real emails: an SMTP account such as Brevo. See "Going from demo to real".)

## Step 1 · Render (backend first)
1. Render dashboard → **New → Blueprint** → connect GitHub → choose the repo. Render reads `render.yaml` and proposes 4 resources: `linktuno-api` (web), `linktuno-worker` (background worker), `linktuno-db` (Postgres) and `linktuno-redis` (Key Value), all in Singapore.
2. Render asks for `PUBLIC_URL` for **both** the API and the worker. You don't have the Vercel URL yet, so enter `https://linktuno.vercel.app` in both for now and fix it in Step 3.
3. Apply. The build runs `npm ci` + `tsup`, the pre-deploy step runs the migrations, and then the API starts. Check `https://linktuno-api.onrender.com/api/health` (use your service URL). It should return `{"ok":true,"mode":"mock"}`.
4. If a service refuses to start, its log lists every bad setting (`Unsafe production config: …`). If the problem is `DATA_ENCRYPTION_KEY`, replace it in the `linktuno-shared` env group with the output of `openssl rand -base64 32`, then redeploy both services.

Plans: the API and worker use `starter`, because background workers are paid-only and free web services sleep. The free Postgres and Key Value are fine for a demo. Upgrade them before real users: free Postgres expires, and free Key Value is not persistent. Check Render's pricing page for current limits.

## Step 2 · Vercel (frontend)
1. Vercel → **Add New → Project** → import the repo.
2. **Root Directory:** `frontend`. Framework is detected as Next.js. Leave the build and install commands at their defaults.
3. **Environment variable:** `BACKEND_URL` = your Render API URL, e.g. `https://linktuno-api.onrender.com`, with no trailing slash and no `/api`.
4. Deploy and note the URL, e.g. `https://linktuno.vercel.app`, or add your own domain under Settings → Domains.

If the install fails because the workspace packages (`@linktuno/core`, `@linktuno/shared-types`) are not found, set Install Command to `cd .. && npm ci`.

## Step 3 · Connect them
1. In Render, set `PUBLIC_URL` to the exact final Vercel URL (https, no trailing slash) on **both** the API and the worker. Render redeploys them. This value is the only allowed Origin for writes, and it is used in email links. If it is wrong, signup fails with 403.
2. If you add a custom domain later, update `PUBLIC_URL` again.
3. Optional Google sign-in: set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the API, with redirect URI `<PUBLIC_URL>/api/auth/callback/google`.

## Step 4 · Smoke test
- Open the site, analyse a real domain, and watch the result come in. Requests stuck on "queued" mean the worker is down or `REDIS_URL` differs between API and worker.
- Sign up and log in. No email arrives in demo mode; the verification link is in the API logs.
- Choose sites, write a message and press Review. The campaign is created; sending is off in demo mode.

## Client IP and rate limits
The chain is browser → Vercel → Render load balancer → API, so the API trusts **2** proxy hops (`TRUST_PROXY_HOPS=2` in `render.yaml`). The IP rate limits ("5 analyses per hour") then apply per real visitor. With a different chain, set the hop count to match: too low and all users share one IP; too high and clients can fake theirs.

## Going from demo to real
Each step below needs a decision or vendor first (11-ROADMAP §6, ADR-003):
0. Real verification/reset emails: on both services set `EMAIL_PROVIDER=smtp`, `SMTP_URL=smtp://LOGIN:PASSWORD@HOST:587` (e.g. Brevo) and `MAIL_FROM` (a sender that SMTP allows). Keep `SENDING_ENABLED=false` until step 2.
1. Real SEO data and contacts: adapters, plus keys such as `DATAFORSEO_LOGIN`/`DATAFORSEO_PASSWORD`, then `PROVIDER_MODE=live`. Live mode also needs Turnstile keys.
2. Real outreach sending: a provider whose terms allow cold B2B outreach (or user-connected mailboxes), an authenticated sending domain (SPF, DKIM, DMARC), then `SENDING_DOMAIN` and `SENDING_ENABLED=true`.
3. Paid Postgres with backups, paid Key Value, and alerts.

## Rotating secrets
`AUTH_SECRET` and `WEBHOOK_SECRET` can be rotated by editing the env group: users are logged out. **Never** change `DATA_ENCRYPTION_KEY` or `HASH_SECRET` once real data exists. Encrypted contacts become unreadable and suppression hashes stop matching (09-RUNBOOKS R-9).

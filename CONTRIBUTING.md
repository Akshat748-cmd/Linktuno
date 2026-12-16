# Contributing

Docs index: [docs/README.md](docs/README.md). Read [docs/11-ROADMAP.md](docs/11-ROADMAP.md) §4 (Definition of Done) before opening a PR.

## Setup
```bash
npm install
cp .env.example .env
docker compose up -d     # Postgres (:5432), Redis (:6379), Mailpit (:8025)
npm run dev              # api :4000 (+ worker in JOB_MODE=queue), web :3000
npm run lint && npm run typecheck && npm test && npm run build
```
Node ≥ 20. If `DATABASE_URL` / `REDIS_URL` are omitted locally, `backend` falls back to in-memory stores for fast UI dev (`JOB_MODE=inline`).

## Repository rules
| Rule | Why |
|---|---|
| `frontend` imports only `@linktuno/core` (pure) and `@linktuno/shared-types`; never db/net/providers | keeps secrets and server code out of the browser |
| `backend` and `worker` never import each other; both use `packages/*` | clean boundaries |
| All outbound HTTP to user-influenced hosts goes through `@linktuno/net` `safeFetch` (lint-enforced) | SSRF defence |
| Repository/DB functions take a user context; no endpoint reads `user_id` from the client | tenant isolation |
| Never serialise a contact email: build response DTOs field by field | privacy |
| Money is integer minor units in code, `numeric(12,2)` in DB; no floats | correctness |
| State changes use conditional `UPDATE … WHERE status = <expected>` and check affected rows | races and idempotency |
| New config = new validated env var in `backend/src/config.ts` + `.env.example` + docs/08 | operability |
| No secrets, tokens, emails or raw IPs in logs | privacy |

## Code style
TypeScript strict (`noUncheckedIndexedAccess`). Small modules, pure functions in `core`. Prefer explicit types at module boundaries. Comments explain *why*, not *what*. No `any` without a justification comment. Tests live next to the code as `*.test.ts`.

## Git workflow
- Branch from `main`: `feat/…`, `fix/…`, `docs/…`.
- Conventional commits: `feat(analysis): …`, `fix(net): …`.
- One logical change per PR; link requirement IDs (e.g. `FR-S4`).
- PR checklist: tests added/updated · docs updated · lint/typecheck/test/build green · migration is expand-only · UI states + a11y checked (screenshots at 360 and 1280 px) · security-sensitive change flagged for a second reviewer.
- Squash-merge; `main` is always deployable.

## Adding things
- **Endpoint:** schema in `shared-types` → route in `backend` → update `docs/openapi.yaml` + `docs/04-API.md` → tests (authz + validation + error cases).
- **Provider:** implement the interface in `packages/providers`, select via env, add a mock-parity test, document env vars.
- **Table/column:** edit `packages/db/src/schema.ts`, `drizzle-kit generate`, review SQL for locks, update `docs/05-DATABASE.md`.
- **Screen:** follow `docs/10-UX-DESIGN.md` states and DoD.

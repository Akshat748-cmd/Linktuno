# Linktuno documentation

Single source of truth for building and running Linktuno. Read in this order.

| # | Document | Answers | Status |
|---|---|---|---|
| 01 | [Product Requirements (PRD)](01-PRD.md) | Who is it for, what problem, what is in/out of v1, how do we measure success | Ready |
| 02 | [Requirements (SRS)](02-REQUIREMENTS.md) | Every functional / non-functional requirement with an ID, status and test | Ready |
| 03 | [Architecture](ARCHITECTURE.md) | Components, data flow, sequence diagrams, state machines | Ready (design); see 11 for build status |
| 04 | [API reference](04-API.md) + [openapi.yaml](openapi.yaml) | Every endpoint, auth, errors, limits | Ready |
| 05 | [Database design](05-DATABASE.md) | Tables, constraints, indexes, retention, migrations, key management | Ready |
| 06 | [Security & privacy](06-SECURITY-PRIVACY.md) | Threat model, controls, compliance gate | Ready |
| 07 | [Test plan](07-TEST-PLAN.md) | What is tested at which level, traceability, release gates | Ready |
| 08 | [DevOps](08-DEVOPS.md) | Environments, config, CI/CD, deploy, observability, backup/DR | Ready |
| 09 | [Runbooks](09-RUNBOOKS.md) | What to do when X breaks or a lever must be pulled | Ready |
| 10 | [UX & design system](10-UX-DESIGN.md) | Visual language, screen states, copy, accessibility | Ready |
| 11 | [Roadmap & build plan](11-ROADMAP.md) | Phases, work breakdown, definition of done, open decisions | Ready |
| 12 | [Decision log (ADRs)](12-DECISIONS.md) | Why we chose what we chose | Ready |
| 13 | [Deploy (Vercel + Render)](13-DEPLOY.md) | Step-by-step hosting setup and going from demo to real | Ready |
| – | [Contributing](../CONTRIBUTING.md) | Code standards, PR checklist | Ready |
| – | Product spec: `../guest-post-outreach.md` (v0.2) | Original input | Frozen |

Conventions: requirement IDs (`FR-*`, `NFR-*`, `SEC-*`) are stable and referenced from tests and PRs. Status values: **Done**, **Partial**, **Todo**.

If the code and these docs disagree, the docs are wrong: fix them in the same PR.

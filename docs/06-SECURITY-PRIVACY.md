# 06 · Security & privacy

## 1. Assets and trust boundaries
**Assets (most to least sensitive):** harvested contact emails; user credentials/sessions; the suppression list; sender reputation (our sending domain); provider API keys and spend; user campaign content.

**Boundaries:** browser ⇄ web/API (untrusted client) · API/worker ⇄ **arbitrary internet hosts** (hostile) · worker ⇄ vendors (trusted, fixed hosts) · email provider ⇄ webhook (signed) · recipients (public, unauthenticated unsubscribe).

## 2. Threat model (STRIDE, top threats)
| # | Threat | Vector | Controls | Req |
|---|---|---|---|---|
| T1 | **SSRF** | User supplies URL pointing at internal services / cloud metadata; DNS rebinding; redirect to private IP | `safeFetch`: resolve + block private/reserved v4/v6, pin validated IP, re-check every redirect, port allowlist 80/443, IP-literal ban, 10 s / 2 MB caps incl. decompression; lint bans other HTTP clients; egress proxy + network policy denying private CIDRs (defence in depth) | SEC-1/2 |
| T2 | **Cross-tenant data access** (IDOR) | Guess/replace analysis, target, campaign ids | Every query scoped by session user or valid claim token; repositories require a user context; 403 for "not yours"; test matrix user A vs B; `targetId` must belong to the supplied analysis | SEC-3 |
| T3 | **Contact email harvesting** | API/XSS/DB leak exposes scraped emails | Never serialised to clients (view layer builds DTOs field by field); encrypted at rest; decrypt only in send worker; logs redact emails | SEC-4 |
| T4 | **Abuse of platform to spam** | Verified user sends junk/scams, burns shared reputation | Verified email + verified domain + profile; 50/day cap; per-recipient 7/30-day caps; suppression; template restrictions (plain text, ≤3 links, fixed footer); complaint/bounce thresholds auto-suspend; ops kill switch | FR-S* |
| T5 | **Email header / content injection** | CR/LF in subject or merge values | Strip CR/LF; merge values inserted as plain text in one pass (no re-expansion); headers set via provider SDK | FR-K2 |
| T6 | **Account takeover** | Credential stuffing, pre-registration takeover via Google link, session theft | Rate limit + constant-time login, scrypt/Argon2id, HttpOnly+Secure+SameSite cookies, session tokens hashed server-side, unverified-account password nulled on Google link, email verification, reset links single-use + short-lived | FR-C* |
| T7 | **CSRF** | Cross-site POST using the cookie | SameSite=Lax + Origin/Sec-Fetch-Site check on every state-changing route (or library CSRF); JSON-only bodies | FR-C6 |
| T8 | **XSS** | Scraped titles/domains rendered in UI | React escaping only (no `dangerouslySetInnerHTML`); scraped fields sanitised and length-capped; CSP `default-src 'self'` | FR-A11, SEC-6 |
| T9 | **Resource exhaustion / cost abuse** | Mass anonymous analyses, huge pages, zip bombs | Turnstile; 5/h/IP; 24 h cache; global spend cap; response caps; BullMQ concurrency limits; per-host politeness limiter | FR-R1, FR-A10 |
| T10 | **Webhook forgery / replay** | Fake bounce events to suppress or to mask abuse | Signature verification (SNS cert host allowlisted, TopicArn check), replay-safe event table, monotonic state | FR-S8 |
| T11 | **Unsubscribe abuse** | Link scanners trigger opt-out; attacker guesses tokens | GET never mutates; POST required; ≥128-bit random tokens; uniform 404 | FR-S9 |
| T12 | **Secrets leakage** | Keys in repo/logs | Secrets Manager/KMS; `.env` git-ignored; production refuses default `HASH_SECRET`; log redaction list; secret scanning in CI | SEC-8 |
| T13 | **Supply chain** | Malicious/vulnerable dependency | Lockfile, `npm audit` + Dependabot in CI, minimal non-root images, pinned base images | – |
| T14 | **Info leakage via skip reasons** | `skipped_recent` reveals another tenant emailed the recipient | UI shows one generic "skipped: recently contacted"; distinct reasons only internally | ARCH #10 |

## 3. Security controls checklist (release gate)
- [ ] All outbound fetches use `safeFetch` (lint green); egress proxy and network policy active in prod.
- [ ] Authorisation matrix test passes (user A cannot read/modify B's analysis, targets, campaigns, domains).
- [ ] No endpoint response contains an email address of a target (automated scan of API responses in integration tests).
- [ ] Contact emails encrypted at rest; key access audited.
- [ ] Rate limits backed by Redis (not in-memory) so they hold across instances.
- [ ] CSRF/Origin protection on all mutating routes.
- [ ] Session and claim tokens hashed; cookie flags verified in prod.
- [ ] Webhook signature, replay and ordering tests pass.
- [ ] HTTP security headers + CSP verified (securityheaders-style scan).
- [ ] Dependency audit: no unaddressed high/critical in production deps.
- [ ] Pen-test / external review of SSRF and authz before public launch.

## 4. Privacy and compliance gate (blocks real sending)
| Area | Requirement |
|---|---|
| **Email provider terms** | Written confirmation that cold B2B outreach is allowed under the AUP (SES generally forbids it). Recorded in ADR-003 |
| **CAN-SPAM (US)** | Accurate From/Reply-To, non-deceptive subject, physical postal address in footer, working opt-out honoured promptly (ours is immediate) |
| **GDPR / UK PECR (EU/UK recipients)** | Lawful-basis assessment (legitimate interest) for corporate addresses; individuals/sole traders are stricter. Default policy until counsel signs off: **do not contact EU/UK-based targets** |
| **India DPDP Act** | Privacy notice, purpose limitation, retention schedule (05 §7), grievance contact, erasure on request |
| **Recipient rights** | Unsubscribe link in every email; erasure/"how did you get my address" request process (runbook R-8) with SLA ≤ 30 days |
| **Data minimisation** | Store only what's needed: domain, public title, one contact email + source; no personal data beyond that |
| **Scraper conduct** | Identifying User-Agent with contact URL; per-host rate limit; honour robots.txt (recommended even though v1-optional) |
| **Content** | Template language says "sponsored post"; links carry `rel="sponsored"` expectations; no promise of ranking outcomes |
| **Records** | Keep proof of unsubscribe/suppression events and provider terms confirmation |

## 5. Logging and audit
- Structured JSON logs; redact `Authorization`, `Cookie`, `X-Claim-Token`, request bodies on auth routes, any email address.
- Audit events (append-only table or log stream, 12-month retention): login/logout, password change, domain verified, campaign created/sent, suspension applied, suppression added, operator actions.

## 6. Incident handling
Severity matrix, on-call, and communication templates in [09-RUNBOOKS](09-RUNBOOKS.md) §1. Any suspected exposure of contact emails or credentials is **Sev-1**: contain (rotate keys, disable affected path), assess, notify per law (GDPR 72 h where applicable), post-mortem blameless.

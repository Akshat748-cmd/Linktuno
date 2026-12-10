# 01 · Product Requirements Document

## 1. Summary
Linktuno helps a website owner get sponsored guest posts (and link exchanges) published on relevant sites. The owner pastes their URL; the system detects their niche, finds niche-matched sites that may publish sponsored content, finds contacts, and lets the owner send a compliant outreach email to each site with an offered price.

## 2. Problem
Guest-post outreach is slow and manual: finding relevant sites, finding an editor's email, writing a pitch, tracking who was already contacted, and staying on the right side of spam rules. Owners either pay agencies or give up.

## 3. Users
| Persona | Description | Needs |
|---|---|---|
| **Site owner (primary)** | Runs a blog / small business site, wants backlinks and traffic | Quick, trustworthy list of relevant sites; simple offer + send; not be treated as a spammer |
| **Outreach recipient (secondary)** | Editor / webmaster of a target site | Relevant, honest, low-volume email; one-click unsubscribe; never contacted again after opting out |
| **Operator (internal)** | Us | Levers to pause sending, suspend abusers, monitor deliverability and spend |

## 4. Goals and non-goals (v1)
**Goals**
1. Time from pasting a URL to seeing first matches < 90 s (p95).
2. Anonymous try-before-signup: 3 free matches, no account.
3. A user can go from signup to first sent campaign in < 15 minutes (including domain verification).
4. Zero cross-tenant data exposure; contact emails never reach the browser.
5. Sending that protects sender reputation and complies with unsubscribe/identity rules.

**Non-goals (v1):** reply tracking/inbox, follow-up sequences, payments/escrow, a publisher marketplace, sending from the user's own mailbox, teams/roles, admin UI, billing, multi-language, streaming partial results, robots.txt handling in the contact scraper.

## 5. Scope
In scope: URL validation; analysis job; competitor and contact discovery; anonymous preview + claim; email/password + Google auth; profile; domain verification; per-target price + category defaults; link exchange; one editable plain-text template; sending via platform provider (Reply-To = user); unsubscribe; bounce/complaint webhook; campaign status. Full list: see the spec "In scope".

## 6. Key product decisions (fixed for v1)
- "Price" = what the user offers the target site for a sponsored post; `0` renders as "no fee / link exchange".
- "Competitors" = same-niche sites ranked by relevance (not necessarily business competitors).
- Contact emails are never returned by any endpoint; UI shows "contact available" and source only.
- Currency per campaign (INR or USD), no FX.
- Plain-text emails only; the platform appends a fixed footer.
- English only. v1 is free.

## 7. User journey (7 screens)
1 URL input → 2 Analysing → 3 Results preview (3 free) → 4 Show more (auth + claim) → 5 All targets (select, price, link exchange) → 6 Categories, default price, template, confirm → 7 Campaign status. Diagram: [ARCHITECTURE §4](ARCHITECTURE.md).

## 8. User stories (acceptance summarised; detailed rules in 02)
| ID | Story | Acceptance |
|---|---|---|
| US-1 | As a visitor I paste my URL and see my niche and 3 matches without signing up | Valid URL → analysis → ≤3 targets, no emails, within 90 s typical |
| US-2 | As a visitor I can refresh the page mid-analysis without losing it | Resumes via analysisId + claim token |
| US-3 | As a visitor I sign up and keep my analysis | After any auth, claim succeeds once and unlocks full list |
| US-4 | As a user I browse all targets and choose whom to contact | 20/page, checkbox disabled when no contact, per-target price |
| US-5 | As a user I set default prices per category | Effective price rule enforced; send blocked if any selected target has none |
| US-6 | As a user I offer reciprocal links | ≤3 URLs on my verified domain |
| US-7 | As a user I edit the email and see exactly what will be sent | Preview includes the fixed footer |
| US-8 | As a user I send and watch statuses | Counts per status; skipped reasons visible (generic wording) |
| US-9 | As a recipient I can opt out in one click | GET shows confirm page, POST suppresses globally |
| US-10 | As an operator I can stop sending instantly | Global pause and per-user suspend switches |

## 9. Success metrics
| Metric | Target (first 90 days after launch) |
|---|---|
| Analysis success rate (not failed) | ≥ 85% |
| Visitor → signup conversion after seeing preview | ≥ 15% |
| Signup → first campaign sent | ≥ 30% |
| Hard-bounce rate / complaint rate (per user, rolling) | < 5% / < 0.1% |
| p95 analysis time | < 90 s |
| Cross-tenant data incidents | 0 |

## 10. Constraints and assumptions
- Email provider must contractually allow cold B2B outreach (**go-live blocker**).
- Legal review for CAN-SPAM, GDPR/PECR (EU/UK targets), India DPDP before real sending.
- Provider costs (SERP, contact finder) are bounded by a global daily spend limit.
- Assumed team: 2–3 engineers; stack in [ADR-001](12-DECISIONS.md).

## 11. Risks (top)
Provider bans for cold email; abuse by users; SSRF via analysed URLs; legal exposure on scraped contacts; poor target quality. Full register: [ARCHITECTURE §14](ARCHITECTURE.md) and [06](06-SECURITY-PRIVACY.md).

## 12. Open product questions
Tracked in [11-ROADMAP §6](11-ROADMAP.md) with owner and default.

# 10 · UX and design system

**Principles:** simple (one primary action per screen), premium (calm glass surfaces, generous space), honest (demo data is labelled, limits are explained), safe (confirm dialogs show exactly what will happen). Reference feel: ChatGPT's single-input simplicity.

## 1. Visual language
**Glass + aurora.** A fixed, slowly drifting aurora of four blurred colour fields sits behind translucent glass surfaces (backdrop blur, 1 px light stroke, soft inner sheen, deep shadow).

| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#0a0813` | `#f7f2fb` | page base |
| `--fg` / `--muted` / `--faint` | `#f6f3ff` / 64% / 40% | `#1b1530` / 66% / 42% | text hierarchy |
| `--glass` / `--glass-strong` | white 5.5% / 9.5% | white 55% / 78% | surfaces |
| `--stroke` | white 13% | white 90% | borders |
| `--apricot` `--rose` `--violet` | `#ffb066` `#ff5c93` `#8a6bff` | same | brand gradient (115°, apricot → rose → violet) |
| `--lagoon` | `#34d8c5` | same | success / "contact available" |
| `--danger` | `#ff7a8a` | same | errors |

Rules: the brand gradient is for **one primary action and key emphasis per screen** (send button, headline phrase, active step); everything else is glass. Never use default blue/purple UI colours. Light theme follows `prefers-color-scheme`.

**Type:** system UI stack (SF Pro / Segoe UI Variable / Inter fallback), tight tracking on headings (−0.03em), H1 `clamp(2.4rem, 6.2vw, 4.3rem)`, body 16 px, secondary 14 px.
**Shape:** radii 14 / 20 / 28 px; pills for chips, inputs and buttons.
**Motion:** 180–250 ms ease for hover/press, 500–700 ms fade-up on enter, aurora drift 28–38 s; everything stops under `prefers-reduced-motion`.
**Iconography:** 2 px stroke line icons (inline SVG), no icon fonts.

Implementation: CSS variables and utilities in `frontend/app/globals.css`; components in `frontend/components/`. New screens must reuse `.glass`, `.btn`, `.chip`, `.card`, never ad-hoc colours.

## 2. Screens, states and copy
| # | Screen | Key elements | States to design and test |
|---|---|---|---|
| 1 | **URL input** | Eyebrow chip, headline with gradient phrase, single composer (globe icon, input, circular send button), live hint, trust chips | empty · typing invalid (inline reason) · valid ("Ready to analyse **domain**") · submitting · server error · rate-limited |
| 2 | **Analysing** | Domain pill, progress bar, 4-step list (done ✓ / active spinner / pending) | normal · slow (>90 s note) · timeout (>5 min, "Check again") · failed (reason + Try again) |
| 2b | **Pick category** | Category pills (25), Continue | none selected (disabled) · saving · error · 409 (already set → refresh) |
| 3 | **Results preview** | Category + domain chips, "N sites in your niche", 3 target cards, blurred locked list with "Show N more", demo-data note | 0 results (empty + retry) · 1–3 results (no locked list, "Sign up to reach out") · redirected-from chip · demo data |
| 4 | **Auth modal** | Sign up / Log in tabs, email, password, (Google), error line | idle · submitting · invalid · email taken · rate-limited · success → claim → screen 5 |
| 5 | **All targets** | List 20/page, per-row: domain, title, niche label, category, metrics, accepts-guest-post, contact chip, include checkbox, price input, currency; link-exchange toggle with ≤3 URL fields; sticky Next | loading contacts ("finding contacts…" per row) · no contact (checkbox disabled, hint) · price invalid · >3 exchange URLs · domain not verified |
| 6 | **Compose & confirm** | Selected targets grouped by category with default price per group, subject + body editor with merge-field chips, live plain-text preview with fixed footer, inline "complete profile / verify domain" prompts, Send | missing price (blocked, names the rows) · template errors · profile missing · confirm dialog: count, total offered value, remaining quota · 429 over quota (shows remaining) |
| 7 | **Campaign status** | Counts per status, per-target list with status chip | live-updating (≤10 s) · all done · partial failures · skipped (generic "recently contacted") |

**Tone:** plain, friendly, specific. Errors say what happened and what to do next ("We couldn't reach that website. Check the address and try again."). No jargon (e.g. "SSRF"), no blame.
**Empty and demo states:** results from mock providers always carry the "Demo data" note.

## 3. Accessibility (WCAG 2.1 AA)
- Every control keyboard reachable with visible focus ring (2 px violet).
- Contrast ≥ 4.5:1 for text on glass in both themes; verify muted/faint text and chips against the aurora (blur and opacity can lower contrast: test over the brightest blob).
- Inputs have labels (visually hidden where the design omits them); errors announced via `aria-live`; progress exposes `role="progressbar"`.
- Modal: focus moved in, trapped, Escape closes, scroll locked, focus returned on close.
- Touch targets ≥ 44 px; layouts verified at 360, 768, 1280 px; no horizontal scroll.
- Reduced motion and no-JS-blocking: content never depends on animation.
- `backdrop-filter` fallback: when unsupported, glass uses a more opaque solid background so text stays legible.

## 4. Responsive behaviour
Single centred column (max 760 px) for screens 1–3, 7; screens 5–6 use a wider container (max 1100 px) with a sticky action bar. Below 560 px: nav hides secondary actions, composer padding shrinks, tables become stacked cards.

## 5. Trust and compliance in the UI
- Before sending, the user sees the exact email including the fixed footer and the total offered value.
- Domain verification and profile prompts explain *why* ("so recipients know who is writing to them").
- No claims of guaranteed publication or ranking.
- Never show target contact emails, anywhere.

## 6. Definition of done for a screen
Matches tokens; all states above implemented; keyboard + screen-reader pass (axe: zero serious); tested at 360/768/1280; light and dark checked; reduced-motion checked; copy reviewed; Playwright scenario added.

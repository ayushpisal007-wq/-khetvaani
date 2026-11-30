# KhetVaani — Build Phases for Claude Code

Read this after `README.md`. Each phase lists what's already done, what to
build, and how to know it's actually done — not just "looks right."

**If time runs out, cut in this order** (last item cut first):
Fertiliser guide (S9) → PMFBY/PM-KISAN scheme pages (keep KCC only,
since it's the one in the golden scenario) → language toggle (ship
Hindi-only) → polish/accessibility pass. Never cut: Phase 0, the
Welcome→Profile→Land→Results chain, or the golden-scenario re-test in
Phase 12 — those are what prove "one core flow works end to end," which
is the hackathon's hard requirement (PRD section 5).

---

## Phase 0 — Prove the foundation actually runs (blocking everything else)

- [x] ~~Get a real `WISPR_API_KEY`~~ — the team has no Wispr Flow key.
      Decision: OpenAI is the STT provider (`STT_PROVIDER=openai`); the
      Wispr integration stays in the code behind `STT_PROVIDER=wispr`.
- [x] Put `OPENAI_API_KEY` in `.env` and confirm a real recording returns
      a real transcript. Done: the spoken golden sentence -> OpenAI -> exact
      golden plots/loan/eligibility/₹4,534. OpenAI writes numbers as words
      ("two acres"), so the parser now reads number words in en/hi/mr
      (`keywords.json` -> `number_words`).
- [ ] `docker compose up --build`. Fix whatever breaks — the Dockerfiles
      and compose file here were syntax-checked but the images were
      never actually built (no Docker daemon in the sandbox that wrote
      this). This is genuinely unverified, not just "should be fine."
- [ ] Hit `http://localhost:8080/healthz` — expect `{"status":"ok"}`.
- [ ] Open `http://localhost:8080`, record a real sentence in Hindi, and
      confirm `/api/stt` returns a real transcript from Wispr (not the
      502 `wispr_unreachable` you'd see without a key/network — that's
      expected in a sandbox, not here).
- [x] Run `node test/goldenScenario.test.mjs` — expect `ALL CHECKS PASSED`
      (28+ checks). If anything fails here, stop and fix it before
      building UI on top of it — this is the logic a farmer's eligibility
      result depends on.

**Done when:** a real voice recording produces a real transcript, and the
test suite is green.

## Phase 1 — Shared voice question engine (F2)

> **Done (with addendum):** `web/src/js/voice.js` + `questionView()` in `app.js`.
> Hands-free: asks aloud, listens, stops on silence, reads the answer back
> once, shows "✓ got it", auto-advances after 1.5s. No Next button. A
> header "Read aloud / बोलकर सुनाएं" switch mutes every prompt app-wide.

The one component every other screen reuses. Build it once, well.

- Progress indicator ("n/N"), mic button that toggles recording, a text
  box that always shows (and can be hand-edited) regardless of whether
  voice was used, tappable option buttons for choice questions that also
  accept the matching spoken keyword.
- On mic stop: send to `/api/stt`, fill the text box with the transcript.
- Failure handling (PRD F2 — implement all of these, each is an explicit
  acceptance-test line in section 14):
  - Mic permission denied → show a message, keep the text box usable.
  - `/api/stt` returns `nothing_heard` (< 1s audio) → "didn't catch that,
    try again," don't advance.
  - `/api/stt` unreachable / 502 → show a message, keep whatever's typed,
    never block the step.
  - Tapping the mic again while TTS is speaking stops the speech.
- Text-to-speech: browser `speechSynthesis`, voice matched to the current
  language (`hi-IN` / `en-IN`). If the device has no Hindi voice, show
  the text prominently with a small notice instead of silently failing.

**Done when:** every later screen just calls this component with a
question + type (text/choice) and gets a value back; none of them
reimplement mic handling.

## Phase 2 — S0 Welcome + S1 Profile (F3)

> **Done (updated brief):** the team's own logo (`assets/logo.webp`
> on Welcome, `logo-icon.webp` in the header, `favicon.png`), white + green app
> design, and a header language selector — Hindi, English, Marathi — from
> the first screen. Picking a language on Welcome starts the profile
> questions directly. Marathi shows scheme/fertiliser data-file text in
> Hindi with an on-screen beta note.

- Welcome: `web/src/assets/logo.webp` (large, ~160px tall per PRD),
  language toggle, Start button. Use `logo-icon.webp` / `favicon.png` for the favicon
  and the compact header on every other screen.
- Profile: name, village, district, mobile — one question at a time via
  the Phase 1 engine. Mobile validated live with
  `web/src/js/validators.js::validateMobile` (already built and tested —
  10 digits, starts 6-9).
- Skip any question already answered earlier in the same session (PRD
  F3: re-visits don't re-ask).

## Phase 3 — S2 Land capture (F4)

> **Done.** Spoken/typed sentence -> editable plot cards (area, crop, tenure,
> ✕ delete), loan + moneylender pre-filled, Continue disabled until a plot
> has area > 0, speaking again appends. Golden sentence verified through the
> UI in English, Hindi and Marathi (`test/e2e.chrome.mjs`).

The hard part (parsing) is already built and tested — this phase is UI
only.

- One free-text box with a mic button and a "Sample" button (PRD screens
  table S2) that accepts one long utterance.
- Call `web/src/js/landParser.js::parseLandUtterance(transcript, keywords,
  crops)` (load the three rule JSON files from `/rules/*.json` first).
- Render the result as editable plot cards: area (acres, decimal), crop
  (dropdown from `crops.json`), tenure (Own/Rented), each with a delete
  button. Plus loan-needed (₹) and "borrowing from a moneylender?"
  (Yes/No) fields, pre-filled from the parse but editable.
- Block Continue until at least one plot has `area_acres > 0` (F4).
- "Add more plots by speaking again" — re-running the parser should
  append new plots, not replace existing ones.

**Done when:** speaking the PRD's golden-scenario sentence produces the
exact plot cards in section 14 — you can literally copy-paste that
sentence into the mic/text box during a demo and get the right cards.

## Phase 4 — S3 Results (F6)

> **Done**, plus Maharashtra cards wired to `forms.json` →
> `govt_integration_maharashtra` (Farmer ID yes/no question at the top,
> pesticide prescription with a requirement note to carry — no booking
> action, by design — and MahaDBT). Data added with sources. Expected shape:
> `farmer_id.{why_it_matters, if_no_next_steps, official_document.url}`,
> `pesticide_prescription.{explanation, carry_to}`,
> `maha_dbt_portal.official_document.url` (text as `{en, hi}`).

- Call `web/src/js/eligibilityEngine.js::evaluateEligibility(plots,
  eligibilityData, lang)` for the scheme cards, and
  `calculateMoneylenderSaving(...)` for the saving banner (only shown
  when `moneylender === true` and a loan amount exists).
- Farmer summary card (name, village, district, plots, total acres —
  `totalLandAcres(plots)` is already exported from `landParser.js`).
- One card per scheme: eligible → short benefit line + "Open guide and
  apply" button; ineligible → the `reason` field in plain words, already
  provided by `evaluateEligibility`.
- Fertiliser guide entry card (links to Phase 8's screen — optional, cut
  first if short on time).
- Speak the result text aloud on arrival (TTS from Phase 1's engine).

## Phase 5 — S4 Scheme page (F7) + S5 Form skim (F8)

> **Done.** Scheme text (en/hi/mr) lives in `web/src/js/i18n.js` → `SCHEME_TEXT`.
> Skim counts a field as missing whenever it has no value — including
> profile/land ones never given (e.g. no loan amount) — and asks them.

- Scheme page: "what it is / how to get it" text (write 2-3 plain
  sentences per scheme — not in any data file yet, write them now),
  Listen button, and a link to the `official_document` URL from
  `eligibility.json` (opens in a new tab, label it clearly as "long and
  mostly in English" per PRD wording).
- Form skim: before asking anything, show how many fields the scheme's
  form needs (`forms.json` → `schemes.<id>.fields.length`), how many are
  already known (`derived: true` fields the farmer already answered), and
  list what's still missing. Wording per PRD: "I went through the form."

## Phase 6 — S6 missing-field questions + S7 Review (F9)

> **Done.** Missing fields use the hands-free engine; Review has per-field
> mics and live validation. The ₹5 lakh warning is a page banner (shown even
> when the loan is read-only) and never blocks "Make draft". Every Listen /
> Read-back button respects the Read aloud switch.

- S6 reuses the Phase 1 engine for whichever fields in
  `forms.json`'s field list aren't already answered.
- Review: list every field for the scheme (derived ones read-only), each
  editable field gets its own mic button for a spoken correction, live
  validation via `web/src/js/validators.js::validateSchemeFields` (already
  built), "Make draft" stays disabled until `allValid`. "Read it back"
  speaks every field aloud.
- The ₹5 lakh loan-amount warning (F9) is already returned by
  `validateLoanAmount` as `warning_key` — just render it, it's not a
  blocking error.

## Phase 7 — S8 Draft & next steps (F10)

> **Done.** Copy falls back to selecting the draft when the clipboard API is
> unavailable (plain-http demo on a phone). Phase 4's Maharashtra block is
> deferred by the team — cards stay hidden until it's added.

- Plain-text draft: scheme name, every field, the documents to bring
  (`forms.json` → `schemes.<id>.documents_checklist`, resolved against
  which plots are Own vs Rented).
- State clearly, in the UI copy itself, that nothing has been submitted
  anywhere (PRD is explicit about this — it's a trust/safety point, not
  just a nice-to-have).
- Buttons: WhatsApp share (`https://wa.me/?text=<url-encoded draft>`),
  Copy, Listen, "other schemes" (back to Results).
- Next steps + links per scheme already in `forms.json` → `next_steps`
  and `links`.

## Phase 8 — S9 Fertiliser guide (F11) — cut first if short on time

> **Done.** Totals, per-plot bags, cost (urea + DAP only) and the Soil Health
> link are checked through the UI in `test/e2e.chrome.mjs`.

- Call `web/src/js/fertiliserCalculator.js::calculateFertiliserPlan(plots,
  crops, prices)` — already verified bag-for-bag against the golden
  scenario.
- Per-plot cards + a total shopping list + estimated cost, the
  shop-counter checklist and pesticide note (both already written, in
  `rules/fertiliser_prices.json` → `facts_for_farmer`), Listen button, and
  a link to the Soil Health Card portal.

## Phase 9 — Language toggle (F1)

> **Done in Phase 2.** Verified: every screen renders differently in en/hi/mr
> (`test/e2e.chrome.mjs`); no hardcoded UI text outside `i18n.js`.

- Build the translation table (every bilingual string used by every
  screen above — most scheme/fertiliser text already has `en`/`hi` pairs
  in the rule files; the remaining screen chrome strings need a table
  too).
- Toggle re-renders the current screen in place without losing entered
  data, and switches TTS voice/recognition language.

## Phase 10 — Data control (F13)

> **Done.** "Start over" resets all state and returns to Welcome. Only
> `sessionStorage` is used (Phase 13.3 later adds a device-only profile in
> localStorage, also cleared by "Start over"); the api keeps audio in a
> temp dir deleted per request and logs only language + engine.

- "Start over" clears all stored answers. Per PRD section 9.4, keep
  everything in memory or `sessionStorage` — nothing written to a server
  database in v1 (the `api` service already stores nothing; it's a pure
  proxy).

## Phase 11 — Golden scenario + "Also test" pass, through the real UI

Automated through the real UI in headless Chrome (app running on :8080):
`node test/e2e.chrome.mjs` (golden flow en/hi/mr, no mic = typing path) and
`node test/e2e.phase11.chrome.mjs` (fake mic: speech server down mid-flow,
mobile 12345 at Review, yes/no voice words). Still needs a human at a real
mic: one spoken run per language.

Re-run PRD section 14 by hand through the actual running app, not just
the logic test from Phase 0:

- [x] The full golden scenario, English, start to finish.
- [x] The same sentence in Hindi — same result (parser already verified
      for this; confirm the UI shows it identically).
- [x] Mobile `12345` rejected, Make-draft button stays disabled.
- [x] Mic permission denied — typing still completes the whole flow.
- [x] Wispr backend unreachable (stop the `api` container) — fallback
      message shown, app doesn't hard-crash.
- [x] Tenant-only farmer (all land Rented) — PM-KISAN shows not eligible,
      with a reason.
- [x] A second scheme application for the same farmer reuses earlier
      answers (fewer questions asked the second time).
- [x] Switching language mid-screen keeps all entered data.
- [x] Farmer ID "no" -> enrolment steps + link; "yes" -> none (tap path in
      `e2e.chrome.mjs`; spoken yes/no words in `e2e.phase11.chrome.mjs`).

## Phase 12 — Polish pass (section 12, non-functional)

> **Done.** `node test/polish.chrome.mjs` audits every screen in en/hi/mr at
> 360px: tap targets >= 48px, text >= 16px (questions >= 20px), contrast
> >= 4.5:1 (3:1 large text) — all pass. First screen interactive in ~1.8s
> on throttled slow-4G + 4x CPU, cold cache (logo assets are ~27KB WebP).
> **Dark mode:** the team asked for a white + green UI, so the app is
> light-only (`color-scheme: light`, so OS dark mode doesn't invert it); the
> logo is never recoloured — it always sits on its own green tile.

Tap targets ≥48px, body text ≥16px (questions ≥20px), contrast in both
light and dark mode, dark mode puts the logo on a white rounded card
rather than recoloring it (PRD section 4), first screen interactive
under 3s on a typical 4G phone.

## Before launch (not Claude Code's job alone — flag, don't silently skip)

PRD section 16 lists numbers that need a human domain check before this
goes anywhere near a real farmer: the KCC interest benefit and PMFBY
premium groups for the current season, the DAP/urea prices for the
season actually being demoed in, and the fertiliser dose table against
an agronomist or the local KVK. For the hackathon demo this is fine as
labeled "Kharif 2026 figures" (already done in `fertiliser_prices.json`
and `eligibility.json`) — just don't quietly drop that labeling when
extending the data files.

## Phase 13 — PWA, swappable STT, farmer profile, "Coming soon" tabs

> **Built; browser tests written but not yet run** (`test/e2e.phase13.chrome.mjs`
> — the machine was out of memory).
> - 13.1 STT: `STT_PROVIDER=openai` (default — the team confirmed no Wispr
>   key) or `wispr`; `GET /api/stt-provider`; engine logged per request;
>   Welcome shows "Speech engine: OpenAI". **Still to do by the team:** check
>   the hackathon channels for Wispr Flow credits.
> - 13.2 PWA: `web/src/manifest.json`, `assets/icon-192.png` / `icon-512.png`
>   (from the team logo), `web/src/sw.js` caches the app shell + all rules so
>   the app opens offline; `/api/*` is never cached. Test "Add to Home
>   Screen" on a real Android phone over https.
> - 13.3 Profile: `localStorage["khetvaani_profile_v1"]` holds name, village,
>   district, mobile, farmer-ID answer, plots, loan, moneylender, language.
>   Reopening offers "Welcome back"; Start over and "Start fresh" clear it.
>   Aadhaar / bank account / IFSC / PAN are never collected or stored.
> - 13.4 Bottom nav: replaced in Phase 14 by the Home tiles (Animal
>   Husbandry cut).

## Phase 14 — Home tiles, Weather, New Farmer, hackathon framing

> **Built and tested (Phase 15):** every browser test passes — `e2e.chrome`,
> `e2e.phase11`, `e2e.phase13` (incl. 14), `polish` — plus logic + weather
> unit tests. Live OpenWeatherMap verified (coords + village, en/hi).
> Known limit: on a cold page load Chrome blocks speech until the first tap,
> so the returning-farmer tile guide is visual-only (each tile lit 2.2s) until
> the farmer touches the screen.
> - 14.0 **Still open — needs a person:** speak into a real mic in Chrome,
>   once per language.
> - 14.1 First run: name, village, district, mobile → Home. Returning
>   farmer (saved profile) → straight to Home.
> - 14.2 Tiles: Weather (`GET /api/weather`, key `OPENWEATHER_API_KEY`
>   server-side; phone location, else saved village/district; one advice from
>   `web/src/js/weatherAdvice.js`, linking to Pesticides), Funds & Schemes
>   (unchanged flow), Pesticides (the existing card, moved), New Farmer
>   (`forms.json` → `new_farmer`, written from the team brief + NCERT soil
>   types — verify with a KVK).
> - 14.3 Returning + Read aloud on: each tile highlighted and described in
>   turn; Read aloud off: silent.
> - 14.4 Footer: hackathon line, version, engine badge, why-not-Wispr line;
>   README opens with the problem statement. **Team name still needed.**

## Post-launch fixes (from real-device testing)

> - P0 phone step stalled on spoken numbers -> `spokenDigits()` reads digits,
>   Devanagari digits and number words incl. "double seven" (en/hi/mr).
> - P0 wrong script -> STT model `whisper-1` (honours `language`); the
>   frontend logs the lang it sends, the server logs the lang it got.
> - P1 Read aloud enforced centrally in `voice.js` (`setTtsEnabled`); test
>   counts speechSynthesis.speak() calls = 0 through a full flow with it off.
> - P1 Home is a true 2x2 grid (`.home-grid`; `.tiles` was shared with the
>   3-column fertiliser tiles). Engine disclosure moved to "ⓘ About this build".
> - P2 Funds & Schemes = schemes + Farmer-ID-missing + MahaDBT, behind a
>   one-time Farmer ID question (format check only, never Aadhaar);
>   Pesticides = fertiliser bags/cost/guide + prescription card; New Farmer
>   gains a Farmer ID registration card.


## Phase 17 — New Farmer Q&A, district/village checks (done)
- 17.2: `forms.json → geo.maharashtra_districts` (36 districts, old names + Hindi spellings as aliases; English name stored). `validateDistrict` matches exactly or within edit distance 2 (1 for names of ≤4 letters; ties rejected). On a miss, all 36 districts appear as tap buttons.
- 17.3: villages are not validated; only `geo.not_a_village_blocklist` (countries, "test", "n/a", "don't know"…) is rejected.
- 17.1: optional 6-question Q&A on the New Farmer tile (after the existing content), same ask/listen/confirm/advance flow, every question skippable, saved on this phone only. Nothing is diagnosed or sold.
- Note: the brief said this data already existed in forms.json/validators.js; it didn't, so it was added here.
- Tests: `test/places.test.mjs` + new checks in the e2e and Phase 13-14 suites.

## Phase 18 — About screen (done)
- 18.1: "ⓘ About KhetVaani" in the footer (Welcome + Home) opens an About screen: the problem, 5 reasons for voice, what this build is (hackathon, live speech engine + why-not-Wispr disclosure, rule-based logic from official scheme pages), and what it does NOT do. Team section appears once `TEAM_NAME` in app.js is set. Replaces the old footer "About this build" dropdown. v0.18.
- 18.2: keep-awake ping is set up by the team on cron-job.org (every 10 min to https://khetvaani.onrender.com/). No code change.

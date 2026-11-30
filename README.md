# KhetVaani (खेतवाणी) — "Speak. Qualify. Apply."

**Scaler × Wispr Flow Hackathon · Round 2** · Team: **TEAM NAME HERE** · build v0.18

## The problem

Small and marginal farmers miss government support they already qualify
for — Kisan Credit Card, crop insurance (PMFBY), PM-KISAN — because finding
out means long forms, mostly in English, that assume typing and literacy.
Many keep borrowing from moneylenders at ~36% a year instead of a ~4% KCC
loan. KhetVaani lets a farmer simply **speak** (Hindi, Marathi or English),
tells them what they qualify for and how much they'd save, and prepares a
ready-to-take application draft — without ever submitting anything on
their behalf.

**Speech engine, honestly:** our team asked for a Wispr Flow API key and
didn't get one, so speech runs on OpenAI. The app is provider-agnostic —
`STT_PROVIDER=wispr` switches it to Wispr Flow with no code change — and the
live engine is shown under "ⓘ About this build" in the app footer. OpenAI
runs `whisper-1`, which follows the selected language strictly
(gpt-4o-mini-transcribe ignored it on short answers like a name).

## What it does

Home has four tiles: **Weather** (live forecast + one rule-based spray
advice), **Funds & Schemes** (Farmer ID asked once — format check only —
then the core voice flow: land → eligibility → application draft),
**Pesticides** (fertiliser bags + cost + guide, and Maharashtra's prescription
rule with a note to carry — no fake booking), and **New Farmer** (Farmer ID
registration, the free Soil Health Card scheme and soil types — KhetVaani
can't test soil itself and says so).

Full product spec: `KhetVaani_Product_Requirements_Document.pdf`; build
plan and status per phase: **`PHASES.md`**.

## What we'd do with more time

Real Wispr Flow (the moment a key arrives — one setting); Marathi text for
the scheme/fertiliser data files (Marathi shows Hindi there today, labelled
beta); soil-health-card photo capture; animal husbandry; more states than
Maharashtra; a field test with real farmers and a KVK check of the numbers.

## Changelog

- **v0.14** — Home with 4 tiles; real Weather tile (OpenWeatherMap proxy,
  spray advice); New Farmer tile; returning farmers land on Home with
  spoken tile guide; hackathon footer + Wispr disclosure.
- **v0.13** — Installable PWA (works offline), saved farmer profile on the
  device, OpenAI speech with engine badge, number words in speech.
- **v0.12 and earlier** — hands-free 3-language voice flow, eligibility,
  draft, fertiliser guide, polish/accessibility pass (see `PHASES.md`).

## What's already built and verified here

Everything below was actually run and checked against the PRD's own
golden scenario (section 14) before being committed — not just written
and hoped to be correct:

- **`web/src/js/landParser.js`** — the deterministic (no LLM) parser that
  turns one spoken sentence into plots, a loan amount, and a
  moneylender flag. Verified against the PRD's golden scenario in
  **both English and Hindi** (same input meaning, same output), plus a
  tenant-only farmer and a zero-land case.
- **`web/src/js/eligibilityEngine.js`** — KCC/PMFBY/PM-KISAN eligibility,
  evaluated purely from `rules/eligibility.json`. No network call, no
  LLM, fully traceable to the official source cited in that file.
- **`web/src/js/fertiliserCalculator.js`** — the urea/DAP/MOP dose and
  cost formulas from PRD section 9.3. Verified bag-for-bag and rupee-for-
  rupee against the golden scenario's expected ₹4,534 total.
- **`web/src/js/validators.js`** — field validation (mobile, age, loan
  amount, choice fields), including the PRD's explicit test case
  ("mobile 12345 is rejected").
- **`api/main.py`** — the speech-to-text proxy. Holds the API key
  server-side (it never reaches the browser), checks clip length, and
  forwards audio to the provider chosen by `STT_PROVIDER`.
- **`docker-compose.yml`, `api/Dockerfile`, `web/Dockerfile`,
  `web/nginx.conf`** — syntax-checked with `docker compose config`.
  **Not yet verified: that the images actually build** — this sandbox
  has the `docker` CLI but no running daemon, so `docker compose build`
  could not be executed here. Run it first thing (Phase 0).
- **`web/src/index.html` + `web/src/js/app.js`** — the full S0-S9 UI
  (welcome, profile, land, results, scheme, form skim, questions, review,
  draft, fertiliser guide) in Hindi, English and Marathi, hands-free
  (auto-listen, read-back, auto-advance), all state kept on the device only.
  `js/voice.js` is the shared mic/TTS engine; `js/i18n.js` holds screen text.
- **Speech-to-text: OpenAI, not Wispr Flow — stated plainly.** Our team
  has no Wispr Flow API key, so KhetVaani transcribes with OpenAI
  (`STT_PROVIDER=openai`, the default). The proxy is provider-agnostic: the
  Wispr Flow REST integration is implemented too and switches on with
  `STT_PROVIDER=wispr` + `WISPR_API_KEY`, no code change. The Welcome screen
  shows a badge naming the live engine (from `GET /api/stt-provider`), and
  the server logs the engine for every request. With no key set at all, the
  mic falls back to Chrome's built-in speech recognition.
- **Installable PWA + saved profile:** `manifest.json` + `sw.js` (app shell
  and scheme data work offline; speech needs network). The farmer's own
  profile is kept in this device's `localStorage` only — no server
  database — and "Start over" erases it.
- **Tests:** `node test/goldenScenario.test.mjs` (logic, incl. Hindi and
  Marathi sentences). With the app running on :8080, headless-Chrome UI
  tests: `test/e2e.chrome.mjs` (full flow, 3 languages),
  `test/e2e.phase11.chrome.mjs` (speech server down, bad mobile at review,
  yes/no voice words), `test/e2e.phase13.chrome.mjs` (PWA, offline, saved
  profile, coming-soon tabs) and `test/polish.chrome.mjs` (tap size, text
  size, contrast, 4G load time).
- **Run locally without Docker:** `cd api && python -m uvicorn main:app
  --port 8080 --env-file ../.env` serves both the API and the web app at
  http://localhost:8080.
- **`web/src/assets/logo.webp`, `logo-icon.webp`, `favicon.png`, `apple-touch-icon.png`** — the
  team's own KhetVaani logo (cream emblem on green), as a hero image, a
  tighter icon crop for the header, and favicon/home-screen icons.

## Running it

```bash
cp .env.example .env     # then edit .env: set OPENAI_API_KEY
```

Without Docker (serves the app and the API together):

```bash
cd api && pip install -r requirements.txt
python -m uvicorn main:app --port 8080 --env-file ../.env
```

Deploy (Render): `render.yaml` runs the same single service; set
`OPENAI_API_KEY` and `OPENWEATHER_API_KEY` in the Render dashboard. Render
gives an https URL, which phones need for the microphone.

With Docker: `docker compose up --build` (nginx serves the app and
proxies `/api/` to the api container, so the key never reaches the
browser — PRD section 12, "Security").

Open http://localhost:8080. Phones only allow the microphone on **https**
(or localhost), so deploy behind https.

Logic tests (no server or key needed): `node test/goldenScenario.test.mjs`.

## Privacy, by design (PRD section 12 / "Non-goals")

No Aadhaar number, bank account number, IFSC or PAN is ever collected or
stored — not in this repo's code, not in any data file. Audio is
processed and discarded; nothing is written to a server database in v1.
The farmer's profile (name, village, district, mobile, land, loan) stays in
this device's browser storage and "Start over" erases it.

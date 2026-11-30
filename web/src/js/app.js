/**
 * KhetVaani UI — screens S0-S9 (PRD section 8). All decisions come from the
 * deterministic modules + rule files; this file only renders and collects.
 * State lives on the device only — sessionStorage for the visit, localStorage for the
 * farmer profile (Phase 13.3) — nothing goes to a server (PRD 9.4 / F13).
 */
import { parseLandUtterance, totalLandAcres, normalizeNumberWords } from "./landParser.js";
import { evaluateEligibility, calculateMoneylenderSaving, pmfbyPremiumForPlot } from "./eligibilityEngine.js";
import { calculateFertiliserPlan } from "./fertiliserCalculator.js";
import { validateMobile, validateRequired, validateSchemeFields, validateDistrict, looksLikeObviouslyWrongPlace } from "./validators.js";
import { LANGS, STRINGS, SAMPLE_SENTENCE, SCHEME_TEXT } from "./i18n.js";
import { listen, speak, stopSpeaking, matchChoice, checkServerStt, sttEngine, setTtsEnabled } from "./voice.js";
import { weatherAdvice } from "./weatherAdvice.js";

const STORE_KEY = "khetvaani_state";
const PROFILE_FIELDS = ["name", "village", "district", "mobile"];
const SOIL_HEALTH_URL = "https://soilhealth.dac.gov.in";
const ADVANCE_DELAY_MS = 1500; // "✓ got it" pause before auto-advancing

const freshState = () => ({
  lang: "hi", tts: true, screen: "welcome", scheme: null, askTotal: 0,
  answers: {}, draft: {}, newFarmer: {}, visitedFunds: false, visitedPesticides: false, plots: [], loan_amount: null, moneylender: false, landText: "",
});
// Farmer profile kept across app restarts (Phase 13.3) — on this device only, never a server.
// Holds only what Profile + Land collect. Aadhaar, bank account, IFSC and PAN are never collected or stored.
const PROFILE_KEY = "khetvaani_profile_v1";
const savedProfile = () => { try { return JSON.parse(localStorage.getItem(PROFILE_KEY)); } catch { return null; } };
function persistProfile() {
  if (PROFILE_FIELDS.some((f) => !String(state.answers[f] ?? "").trim())) return;
  const { name, village, district, mobile, has_farmer_id, farmer_id } = state.answers;
  localStorage.setItem(PROFILE_KEY, JSON.stringify({
    lang: state.lang, tts: state.tts,
    answers: { name, village, district, mobile, ...(has_farmer_id ? { has_farmer_id } : {}), ...(farmer_id ? { farmer_id } : {}) },
    plots: state.plots, loan_amount: state.loan_amount, moneylender: state.moneylender, new_farmer: state.newFarmer,
    visitedFunds: state.visitedFunds, visitedPesticides: state.visitedPesticides,
  }));
}

const sessionSaved = sessionStorage.getItem(STORE_KEY);
let state = { ...freshState(), ...JSON.parse(sessionSaved || "{}") };
// New session but a saved profile on this device: skip straight to Home (PRD F3) and narrate the tiles.
if (!sessionSaved && savedProfile()) {
  const p = savedProfile();
  Object.assign(state, {
    lang: p.lang ?? state.lang, tts: p.tts ?? state.tts, answers: { ...p.answers }, plots: p.plots || [],
    loan_amount: p.loan_amount ?? null, moneylender: !!p.moneylender, newFarmer: p.new_farmer || {}, screen: "home", narrate: true,
    visitedFunds: !!p.visitedFunds, visitedPesticides: !!p.visitedPesticides,
  });
}
let rules = null;
const app = document.getElementById("app");

// Everything a screen starts (mic sessions, timers, speech) registers a
// cleanup here so re-rendering — e.g. a language switch — stops it cleanly.
let cleanups = [];
const onCleanup = (fn) => cleanups.push(fn);

// ---------- helpers ----------
function t(key, vars = {}) {
  const s = STRINGS[state.lang][key] ?? STRINGS.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const inr = (n) => Number(n).toLocaleString("en-IN");
const save = () => {
  sessionStorage.setItem(STORE_KEY, JSON.stringify(state));
  persistProfile();
};
const isEmpty = (v) => !validateRequired(v).valid;
// Rule files carry en/hi text only; Marathi reads that content in Hindi (shown via betaNote).
const dataLang = () => (state.lang === "mr" ? "hi" : state.lang);
const pick = (o) => o[state.lang] ?? o.hi ?? o.en;
const betaNote = () => (state.lang === "mr" ? `<p class="beta">ℹ️ ${t("mr_beta")}</p>` : "");

function el(html) {
  const div = document.createElement("div");
  div.className = "screen";
  div.innerHTML = html.trim();
  return div;
}

function go(screen, extra = {}) {
  Object.assign(state, { screen }, extra);
  save();
  render();
  window.scrollTo(0, 0);
}

function toast(msg) {
  const box = document.getElementById("toast");
  if (!box) return;
  box.textContent = msg;
  box.hidden = !msg;
}

/**
 * Speaks text unless "Read aloud" is off, then calls done. `fromButton` marks
 * a Listen/Read-back tap: with Read aloud off, it explains why nothing plays.
 */
function say(text, done = () => {}, { fromButton = false } = {}) {
  if (!state.tts) {
    if (fromButton) toast(t("tts_off"));
    setTimeout(done, 0);
    return;
  }
  if (!speak(text, state.lang, done, { force: fromButton })) toast(t("no_voice"));
}

const toDigits = (s) => String(s).replace(/[०-९]/g, (d) => "०१२३४५६७८९".indexOf(d)).replace(/[^\d]/g, "");
// Speech-to-text returns numbers as digits, Devanagari digits or words ("nine eight…", "नौ आठ…",
// "double seven"); all of them become plain digits here (P0: the phone step stalled on words).
const REPEAT_WORDS = { double: 2, triple: 3, "डबल": 2, "ट्रिपल": 3 };
function spokenDigits(raw) {
  const expanded = String(raw).replace(/(?<![\p{L}\p{M}])(double|triple|डबल|ट्रिपल)\s+(\S+)/giu, (_, w, d) => Array(REPEAT_WORDS[w.toLowerCase()]).fill(d).join(" "));
  return toDigits(normalizeNumberWords(expanded, rules.keywords));
}
// "My name is Ramesh" / "मेरा नाम रमेश है" / "माझे नाव रमेश आहे" -> "Ramesh"
const FILLER_START = /^(my name is|my name's|i am|i'm|i live in|my village is|my district is|it is|it's|मेरा नाम|मेरा गांव|मेरा गाँव|मेरा जिला|माझे नाव|माझं नाव|माझे गाव|माझं गाव|माझा जिल्हा)\s+/i;
const FILLER_END = /\s+(है|हैं|आहे)$/;
const cleanText = (s) => String(s).trim().replace(/[.।!?,]+$/, "").replace(FILLER_START, "").replace(FILLER_END, "").trim();

const cropLabel = (id) => pick((rules.crops.crops[id] || rules.crops.crops[rules.crops.default_crop]).label);
const plotsSummary = () =>
  state.plots.map((p) => `${p.area_acres} ${t("acres")} ${cropLabel(p.crop)} (${t(p.tenure)})`).join("; ");
const optionLabel = (o) => STRINGS[state.lang]["opt_" + o] || o;
const catalogue = () => rules.forms.field_catalogue;
const fieldLabel = (id) => pick(catalogue()[id].label);
const schemeName = (id) => rules.eligibility.schemes.find((s) => s.id === id).name[dataLang()];

function fieldValue(id) {
  if (id === "land") return plotsSummary();
  if (id === "crops") return [...new Set(state.plots.map((p) => cropLabel(p.crop)))].join(", ");
  if (id === "loan_amount") return state.loan_amount;
  return state.answers[id];
}
function displayValue(id) {
  const v = fieldValue(id);
  if (isEmpty(v)) return "—";
  if (catalogue()[id].type === "choice") return optionLabel(v);
  if (id === "loan_amount") return "₹" + inr(v);
  return v;
}
function validateField(id, value) {
  return validateSchemeFields([id], catalogue(), { [id]: value }).fields[id];
}
const errorText = (result) => (result.valid ? "" : t("err_" + result.reason_key));

const MIC_SVG = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a1 1 0 1 0-2 0 4 4 0 0 1-8 0 1 1 0 1 0-2 0 6 6 0 0 0 5 5.91V20H8.5a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2H13v-2.59a6 6 0 0 0 5-5.91Z"/></svg>`;
const SPEAKER = "🔊";
// Shown on Welcome so judges/users always see which speech engine is live.
const ENGINE_NAMES = { openai: "OpenAI", wispr: "Wispr Flow" };
const engineBadge = () => `<p class="stt-badge" data-engine="${sttEngine()}">🎙️ ${t("stt_badge", { engine: ENGINE_NAMES[sttEngine()] ?? t("engine_" + sttEngine()) })}</p>`;

// ---------- shared question engine (PRD F2 + Phase 1 addendum) ----------
/**
 * One question at a time, hands-free: speaks the question, listens, stops
 * on silence, validates, reads the answer back once, shows "✓ got it" and
 * auto-advances after ADVANCE_DELAY_MS. Invalid answers re-prompt the same
 * question. The mic button redoes the answer; typing always works too.
 */
function questionView({ id, step, total, label, type = "text", options = [], validate, onAnswer, onBack, placeholder, extra,
  labelFor = optionLabel, words, parse, fallbackOptions }) {
  const isNumber = type === "number" || id === "mobile";
  const root = el(`
    <section class="ask" data-state="idle">
      <div class="steps" aria-label="${step}/${total}">
        ${Array.from({ length: total }, (_, i) => `<span class="dot ${i < step - 1 ? "done" : i === step - 1 ? "now" : ""}"></span>`).join("")}
        <span class="count">${step}/${total}</span>
      </div>
      <div class="card qcard">
        <h2 class="q">${esc(label)}</h2>
        <button class="icon-btn listen" aria-label="${esc(t("listen"))}">${SPEAKER}</button>
      </div>
      ${type === "choice" ? `<div class="choices">${options.map((o) => `<button class="choice" data-opt="${esc(o)}">${esc(labelFor(o))}</button>`).join("")}</div>` : ""}
      <div class="answer-row">
        <label class="sr-only" for="answer">${esc(label)}</label>
        <input id="answer" class="answer" type="text" inputmode="${isNumber ? "numeric" : "text"}" placeholder="${esc(placeholder ?? t("type_here"))}" autocomplete="off">
        <button class="send" aria-label="${esc(t("send"))}">✓</button>
      </div>
      <p class="error" aria-live="assertive"></p>
      ${fallbackOptions ? `<div class="choices fallback" hidden>${fallbackOptions.map((o) => `<button class="choice" data-opt="${esc(o.value)}">${esc(o.label)}</button>`).join("")}</div>` : ""}
      <div class="mic-area">
        <button class="mic-fab" aria-label="${esc(t("tap_mic"))}">${MIC_SVG}</button>
        <p class="state" aria-live="polite">${t("tap_mic")}</p>
      </div>
      ${extra ? `<button class="ghost extra">${esc(extra.label)}</button>` : ""}
      ${onBack ? `<button class="link back">← ${t("back")}</button>` : ""}
    </section>`);
  const section = root.querySelector(".ask");
  const input = root.querySelector(".answer");
  const errorEl = root.querySelector(".error");
  const stateEl = root.querySelector(".state");
  input.value = state.draft[id] ?? "";

  let session = null;
  let timer = null;
  let alive = true;
  const setState = (name, msg) => { section.dataset.state = name; stateEl.textContent = msg; };
  const stopAll = () => { session?.cancel(); session = null; clearTimeout(timer); stopSpeaking(); };
  onCleanup(() => { alive = false; stopAll(); });

  const toValue = (raw) => {
    if (type === "choice") return matchChoice(raw, options, (o) => [labelFor(o), ...(words?.(o) ?? [])]);
    if (isNumber) return spokenDigits(raw);
    return parse ? parse(cleanText(raw)) : cleanText(raw);
  };
  const shown = (v) => (type === "choice" ? labelFor(v) : v);
  // Read a mobile number digit by digit so TTS doesn't say "nine billion…".
  const spoken = (v) => (id === "mobile" ? v.split("").join(" ") : shown(v));

  function startListening({ keepError = false } = {}) {
    if (!alive) return;
    stopAll();
    if (!keepError) errorEl.textContent = "";
    setState("listening", t("listening"));
    const s = (session = listen({
      lang: state.lang,
      onInterim: (text) => { input.value = text; },
      onState: () => setState("busy", t("transcribing")),
    }));
    s.result.then((r) => {
      if (session !== s || !alive || r.cancelled) return;
      session = null;
      if (r.error) {
        setState("idle", t("tap_mic"));
        // On a re-prompt, keep the validation reason visible alongside the mic message.
        errorEl.textContent = keepError && errorEl.textContent ? `${errorEl.textContent} ${t(r.error)}` : t(r.error);
        if (r.error === "nothing_heard") say(t("nothing_heard"));
        return;
      }
      input.value = r.text;
      submit(r.text);
    });
  }

  function submit(raw) {
    stopAll();
    const value = toValue(raw);
    const err = type === "choice" && !value ? t("err_choice_invalid") : validate(value);
    if (err) {
      // Re-prompt the same question rather than advancing.
      errorEl.textContent = err;
      root.querySelector(".fallback")?.removeAttribute("hidden"); // mic keeps mishearing -> tap the right one
      setState("idle", t("tap_mic"));
      say(err, () => startListening({ keepError: true }));
      return;
    }
    input.value = shown(value);
    setState("done", `✓ ${t("got_it")}`);
    delete state.draft[id];
    save();
    say(`${t("got_it")}: ${spoken(value)}`, () => {
      timer = setTimeout(() => alive && onAnswer(value), ADVANCE_DELAY_MS);
    });
  }

  root.querySelector(".mic-fab").addEventListener("click", () => (session ? session.stop() : startListening()));
  root.querySelector(".send").addEventListener("click", () => submit(input.value));
  root.querySelector(".listen").addEventListener("click", () => { stopAll(); say(label, () => {}, { fromButton: true }); });
  root.querySelectorAll(".choice").forEach((b) => b.addEventListener("click", () => submit(b.dataset.opt)));
  root.querySelector(".back")?.addEventListener("click", onBack);
  root.querySelector(".extra")?.addEventListener("click", () => { stopAll(); extra.onClick(); });
  input.addEventListener("keydown", (e) => {
    if (session) { session.cancel(); session = null; setState("idle", t("tap_mic")); }
    if (e.key === "Enter") submit(input.value);
  });
  input.addEventListener("input", () => {
    state.draft[id] = input.value;
    save();
    // Live mobile check (PRD F3).
    const digits = spokenDigits(input.value);
    errorEl.textContent = id === "mobile" && digits.length >= 10 ? errorText(validateMobile(digits)) : "";
  });

  setTimeout(() => alive && say(label, () => startListening()), 60);
  return root;
}

/** One-shot mic for a single field (review screen corrections). */
function micOnce(button, onText) {
  let session = null;
  onCleanup(() => session?.cancel());
  button.addEventListener("click", () => {
    if (session) return session.stop();
    stopSpeaking();
    button.classList.add("listening");
    const s = (session = listen({ lang: state.lang, onInterim: (txt) => onText(txt, false) }));
    s.result.then((r) => {
      button.classList.remove("listening");
      if (session !== s) return;
      session = null;
      if (r.text) onText(r.text, true);
      else if (r.error) toast(t(r.error));
    });
  });
}

// ---------- header ----------
function header() {
  const onWelcome = state.screen === "welcome";
  const showHome = !["welcome", "profile", "home"].includes(state.screen);
  const h = el(`
    <header class="appbar">
      <div class="bar">
        <img class="emblem" src="assets/logo-icon.webp" alt="" width="44" height="44">
        <div class="title">KhetVaani <span>खेतवाणी</span></div>
        ${showHome ? `<button class="icon-btn home-btn" aria-label="${esc(t("home"))}" title="${esc(t("home"))}">🏠</button>` : ""}
        ${onWelcome ? "" : `<button class="icon-btn restart" aria-label="${esc(t("start_over"))}" title="${esc(t("start_over"))}">↺</button>`}
      </div>
      <div class="controls">
        <div class="seg" role="group" aria-label="${esc(t("language"))}">
          ${LANGS.map((l) => `<button class="seg-btn" data-lang="${l.id}" aria-pressed="${l.id === state.lang}">${l.label}</button>`).join("")}
        </div>
        <label class="switch">
          <input type="checkbox" class="tts" ${state.tts ? "checked" : ""}>
          <span class="track"><span class="thumb"></span></span>
          <span class="switch-label">${t("read_aloud")}</span>
        </label>
      </div>
    </header>
    <div id="toast" class="toast" role="status" hidden></div>`);
  h.className = "header-wrap";
  h.querySelectorAll(".seg-btn").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.lang === state.lang) return;
    state.lang = b.dataset.lang; // answers are untouched; the screen re-renders in place
    save();
    render();
  }));
  h.querySelector(".tts").addEventListener("change", (e) => {
    state.tts = e.target.checked;
    setTtsEnabled(state.tts);
    if (!state.tts) stopSpeaking();
    save();
  });
  h.querySelector(".home-btn")?.addEventListener("click", () => go("home"));
  h.querySelector(".restart")?.addEventListener("click", () => {
    // F13: clear every stored answer — this session and the saved profile on this device.
    const { lang, tts } = state;
    sessionStorage.removeItem(STORE_KEY);
    localStorage.removeItem(PROFILE_KEY);
    state = { ...freshState(), lang, tts };
    go("welcome");
  });
  return h;
}

// ---------- footer: honest hackathon framing (Phase 14.4) ----------
const APP_VERSION = "v0.18";
const TEAM_NAME = ""; // shortcut: set once the team name is known; the About screen hides the Team line until then
const appFooter = () => `
  <footer class="app-footer">
    <button class="link about-link">ⓘ ${t("about_title")}</button>
    <p class="hackathon">${t("hackathon_line")} · ${APP_VERSION}</p>
  </footer>`;

// ---------- screens ----------
// Phase 18.1: About screen. Every claim here must match what the build actually does.
function screenAbout() {
  const titled = (key) => { const [h, b] = t(key).split("|"); return `<li><b>${esc(h)}</b> — ${esc(b)}</li>`; };
  const root = el(`
    <button class="link back">← ${t("back")}</button>
    <h2>ⓘ ${t("about_title")}</h2>
    <section class="card"><h3>${t("about_problem_h")}</h3><p>${t("about_problem")}</p></section>
    <section class="card"><h3>${t("about_voice_h")}</h3>
      <ul class="checklist">${[1, 2, 3, 4, 5].map((n) => titled("about_voice_" + n)).join("")}</ul></section>
    <section class="card about-this-build"><h3>${t("about_build_h")}</h3>
      <p>${t("about_build_p")}</p>
      ${engineBadge()}
      ${sttEngine() !== "wispr" ? `<p class="disclosure">${t("stt_disclosure")}</p>` : ""}
      <p>${t("about_rules")}</p></section>
    <section class="card"><h3>${t("about_limits_h")}</h3>
      <ul class="checklist">${t("about_limits").split("|").map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>
    ${TEAM_NAME ? `<section class="card"><h3>${t("about_team_h")}</h3><p>${esc(TEAM_NAME)}</p></section>` : ""}
    <p class="hackathon">${t("hackathon_line")} · ${APP_VERSION}</p>`);
  root.querySelector(".back").addEventListener("click", () => go(state.aboutFrom || "home"));
  return root;
}
document.addEventListener("click", (e) => {
  if (e.target.closest(".about-link")) go("about", { aboutFrom: state.screen === "about" ? state.aboutFrom : state.screen });
});

function screenWelcome() {
  const root = el(`
    <section class="welcome">
      <img class="hero-logo" src="assets/logo.webp" alt="KhetVaani logo" width="220" height="220">
      <h1 class="brand-name"><span class="sr-only">KhetVaani </span>खेतवाणी</h1>
      <p class="tagline">${t("tagline")}</p>
      <p class="lead">${t("welcome_body")}</p>
      <p class="choose">${t("choose_lang")}</p>
      <div class="lang-grid">
        ${LANGS.map((l) => `<button class="lang-card" data-lang="${l.id}">${l.label}<span>${STRINGS[l.id].tagline}</span></button>`).join("")}
      </div>
      ${appFooter()}
    </section>`);
  // Picking a language is the one tap that also unlocks mic + speech in the browser.
  root.querySelectorAll(".lang-card").forEach((b) => b.addEventListener("click", () => go("profile", { lang: b.dataset.lang })));
  return root;
}

function screenProfile() {
  const remaining = PROFILE_FIELDS.filter((f) => isEmpty(state.answers[f])); // F3: skip already-answered
  if (!remaining.length) {
    state.screen = "home";
    save();
    return screenHome();
  }
  const id = remaining[0];
  const idx = PROFILE_FIELDS.indexOf(id);
  return questionView({
    id,
    step: idx + 1,
    total: PROFILE_FIELDS.length,
    label: t("q_" + id),
    type: id === "mobile" ? "number" : "text",
    validate: (v) =>
      id === "village" && looksLikeObviouslyWrongPlace(v, rules.forms.geo.not_a_village_blocklist) ? t("err_not_a_village")
      : errorText(id === "mobile" ? validateMobile(v) : id === "district" ? validateDistrict(v, districts()) : validateRequired(v)),
    ...(id === "district" && {
      parse: (v) => validateDistrict(v, districts()).canonical ?? v,
      fallbackOptions: districts().map((d) => ({ value: d.name, label: state.lang === "en" ? d.name : d.name_mr })),
    }),
    onAnswer: (v) => { state.answers[id] = v; go("profile"); },
    onBack: idx > 0 ? () => { delete state.answers[PROFILE_FIELDS[idx - 1]]; go("profile"); } : null,
  });
}

const districts = () => rules.forms.geo.maharashtra_districts;

function screenLand() {
  const crops = rules.crops.crops;
  const root = el(`
    <div class="steps"><span class="dot done"></span><span class="dot done"></span><span class="dot done"></span><span class="dot done"></span><span class="dot now"></span></div>
    <section class="card qcard">
      <h2 class="q">${t("land_q")}</h2>
      <button class="icon-btn listen" aria-label="${esc(t("listen"))}">${SPEAKER}</button>
    </section>
    <p class="hint">${t("land_hint")}</p>
    <section class="ask land-ask" data-state="idle">
      <div class="answer-row">
        <label class="sr-only" for="landText">${t("land_q")}</label>
        <textarea id="landText" class="answer" rows="3" placeholder="${esc(t("type_here"))}"></textarea>
        <button class="send" aria-label="${esc(t("send"))}">✓</button>
      </div>
      <p class="error" aria-live="assertive"></p>
      <div class="mic-area">
        <button class="mic-fab" aria-label="${esc(t("tap_mic"))}">${MIC_SVG}</button>
        <p class="state" aria-live="polite">${state.plots.length ? t("speak_again") : t("tap_mic")}</p>
      </div>
      <button class="link sample">${t("sample")}</button>
    </section>
    <div class="plots"></div>
    <button class="ghost add">${t("add_plot")}</button>
    <section class="card">
      <label for="loan">${t("loan_needed")}</label>
      <input id="loan" type="text" inputmode="numeric" value="${esc(state.loan_amount ?? "")}">
      <p class="field-q">${t("moneylender_q")}</p>
      <div class="choices">
        <button class="choice ml" data-v="1" aria-pressed="${state.moneylender}">${t("yes")}</button>
        <button class="choice ml" data-v="0" aria-pressed="${!state.moneylender}">${t("no")}</button>
      </div>
    </section>
    <p class="error need"></p>
    <button class="primary big confirm">✓ ${t("confirm_land")}</button>`);

  const section = root.querySelector(".land-ask");
  const textEl = root.querySelector("#landText");
  const stateEl = root.querySelector(".land-ask .state");
  const errorEl = root.querySelector(".land-ask .error");
  const confirmBtn = root.querySelector(".confirm");
  textEl.value = state.landText;
  let session = null;
  let alive = true;
  const setState = (name, msg) => { section.dataset.state = name; stateEl.textContent = msg; };
  const stopAll = () => { session?.cancel(); session = null; stopSpeaking(); };
  onCleanup(() => { alive = false; stopAll(); });

  const hasLand = () => state.plots.some((p) => p.area_acres > 0); // F4
  const updateConfirm = () => {
    confirmBtn.disabled = !hasLand();
    root.querySelector(".need").textContent = hasLand() ? "" : t("need_plot");
  };
  const syncLoanFields = () => {
    root.querySelector("#loan").value = state.loan_amount ?? "";
    root.querySelectorAll(".ml").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.v === "1") === state.moneylender)));
  };

  const renderPlots = () => {
    const box = root.querySelector(".plots");
    box.innerHTML = "";
    state.plots.forEach((p, i) => {
      const card = el(`
        <section class="card plot">
          <div class="plot-head"><h3>🌾 ${t("plot")} ${i + 1}</h3><button class="del" aria-label="${esc(t("delete"))} ${t("plot")} ${i + 1}" title="${esc(t("delete"))}">✕</button></div>
          <div class="grid3">
            <label>${t("area_acres")}<input class="area" type="number" min="0" step="0.01" value="${p.area_acres}"></label>
            <label>${t("crop")}<select class="crop">${Object.keys(crops).map((c) => `<option value="${c}" ${c === p.crop ? "selected" : ""}>${esc(pick(crops[c].label))}</option>`).join("")}</select></label>
            <label>${t("tenure")}<select class="tenure">
              <option value="own" ${p.tenure === "own" ? "selected" : ""}>${t("own")}</option>
              <option value="rented" ${p.tenure === "rented" ? "selected" : ""}>${t("rented")}</option>
            </select></label>
          </div>
        </section>`);
      card.querySelector(".area").addEventListener("input", (e) => { p.area_acres = Math.max(0, parseFloat(e.target.value) || 0); save(); updateConfirm(); });
      card.querySelector(".crop").addEventListener("change", (e) => { p.crop = e.target.value; save(); });
      card.querySelector(".tenure").addEventListener("change", (e) => { p.tenure = e.target.value; save(); });
      card.querySelector(".del").addEventListener("click", () => { state.plots.splice(i, 1); save(); renderPlots(); updateConfirm(); });
      box.append(card.firstElementChild);
    });
  };

  function startListening(onText, opts = {}) {
    if (!alive) return;
    stopAll();
    errorEl.textContent = "";
    setState("listening", t("listening"));
    const s = (session = listen({
      lang: state.lang,
      silenceMs: opts.silenceMs ?? 2500, // one long utterance: allow thinking pauses
      maxWaitMs: opts.maxWaitMs ?? 10000,
      onInterim: (text) => { if (!opts.quiet) textEl.value = text; },
      onState: () => setState("busy", t("transcribing")),
    }));
    s.result.then((r) => {
      if (session !== s || !alive || r.cancelled) return;
      session = null;
      if (r.error) {
        setState("idle", hasLand() ? t("speak_again") : t("tap_mic"));
        if (!opts.quiet) errorEl.textContent = t(r.error);
        return;
      }
      onText(r.text);
    });
  }

  function readLand(text) {
    text = text.trim();
    if (!text) return;
    const parsed = parseLandUtterance(text, rules.keywords, rules.crops);
    if (!parsed.plots.length) {
      errorEl.textContent = t("land_none_found");
      setState("idle", t("tap_mic"));
      say(t("land_none_found"), () => startListening(readLand));
      return;
    }
    state.plots.push(...parsed.plots); // "speak again" appends, never replaces
    if (parsed.loan_amount) state.loan_amount = parsed.loan_amount;
    if (parsed.moneylender) state.moneylender = true;
    state.landText = "";
    textEl.value = "";
    save();
    renderPlots();
    syncLoanFields();
    updateConfirm();
    // PRD F4: never proceed on raw speech — read the parse back and ask to confirm.
    setState("done", `✓ ${t("got_it")}`);
    const readback = t("land_readback", {
      plots: plotsSummary(),
      loan: state.loan_amount ? "₹" + inr(state.loan_amount) : t("no_loan"),
      ml: state.moneylender ? t("yes") : t("no"),
    });
    say(`${readback} ${t("land_confirm_q")}`, () => startListening(onConfirmReply, { silenceMs: 1500, maxWaitMs: 8000, quiet: true }));
    root.querySelector(".plots").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function onConfirmReply(text) {
    const yn = matchChoice(text, ["yes", "no"], optionLabel);
    if (yn === "yes") return go("results");
    if (yn === "no") return setState("idle", t("speak_again"));
    readLand(text); // they described more land instead of answering
  }

  textEl.addEventListener("input", () => { state.landText = textEl.value; save(); });
  textEl.addEventListener("keydown", (e) => {
    if (session) { session.cancel(); session = null; setState("idle", t("tap_mic")); }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); readLand(textEl.value); }
  });
  root.querySelector(".send").addEventListener("click", () => readLand(textEl.value));
  root.querySelector(".mic-fab").addEventListener("click", () => (session ? session.stop() : startListening(readLand)));
  root.querySelector(".sample").addEventListener("click", () => { stopAll(); textEl.value = SAMPLE_SENTENCE[state.lang]; readLand(textEl.value); });
  root.querySelector(".listen").addEventListener("click", () => { stopAll(); say(t("land_q"), () => {}, { fromButton: true }); });
  root.querySelector(".add").addEventListener("click", () => {
    state.plots.push({ area_acres: 0, crop: rules.crops.default_crop, tenure: "own" });
    save();
    renderPlots();
    updateConfirm();
  });
  root.querySelector("#loan").addEventListener("input", (e) => {
    const n = parseFloat(e.target.value.replace(/[^\d.]/g, ""));
    state.loan_amount = Number.isFinite(n) ? n : null;
    save();
  });
  root.querySelectorAll(".ml").forEach((b) => b.addEventListener("click", () => { state.moneylender = b.dataset.v === "1"; save(); syncLoanFields(); }));
  confirmBtn.addEventListener("click", () => go("results"));

  renderPlots();
  updateConfirm();
  if (!state.plots.length) setTimeout(() => alive && say(t("land_q"), () => startListening(readLand)), 60);
  return root;
}

function screenResults() {
  const results = evaluateEligibility(state.plots, rules.eligibility, dataLang());
  const saving = calculateMoneylenderSaving(state.loan_amount, state.moneylender, rules.eligibility);
  const eligibleNames = results.filter((r) => r.eligible).map((r) => r.name);
  const a = state.answers;
  const acres = totalLandAcres(state.plots);
  // Maharashtra govt-integration content (forms.json). Each card only renders if its data exists.
  const gov = rules.forms.govt_integration_maharashtra;
  const root = el(`
    <section class="card summary">
      <div class="summary-head">
        <img class="emblem-sm" src="assets/logo-icon.webp" alt="" width="56" height="56">
        <div>
          <p class="eyebrow">${t("results_title")}</p>
          <h2>${esc(a.name)}</h2>
          <p class="muted">📍 ${esc(a.village)}, ${esc(a.district)} · 📞 ${esc(a.mobile)}</p>
        </div>
      </div>
      <ul class="plot-list">${state.plots.map((p) => `<li><b>${p.area_acres} ${t("acres")}</b> ${esc(cropLabel(p.crop))} <span class="tag ${p.tenure}">${t(p.tenure)}</span></li>`).join("")}</ul>
      <p class="total">${t("total_land")}: <b>${acres} ${t("acres")}</b>${state.loan_amount ? ` · ${t("loan_needed")}: <b>₹${inr(state.loan_amount)}</b>` : ""}</p>
      ${a.farmer_id ? `<p class="muted">🪪 ${t("farmer_id_on_file", { id: esc(a.farmer_id) })}</p>` : ""}
      <button class="link edit-land">✏️ ${t("edit_land")}</button>
    </section>
    ${gov?.farmer_id && state.answers.has_farmer_id === "no" ? `
      <section class="card farmer-id">
        <h3>🪪 ${t("farmer_id_missing_title")}</h3>
        <p>${esc(govText(gov.farmer_id.why_it_matters))}</p>
        ${govList(gov.farmer_id.if_no_next_steps, "ol")}
        ${govLink(gov.farmer_id)}
        ${govSource(gov.farmer_id)}
      </section>` : ""}
    ${saving ? `<section class="banner">💰 ${t("saving_banner", { amount: inr(saving) })}</section>` : ""}
    ${betaNote()}
    ${results.map((r) => `
      <section class="card scheme ${r.eligible ? "ok" : "no"}">
        <div class="scheme-head"><h3>${esc(r.name)}</h3><span class="pill ${r.eligible ? "ok" : "no"}">${r.eligible ? "✓ " + t("eligible") : "✕ " + t("not_eligible")}</span></div>
        <p>${esc(r.eligible ? r.benefit : r.reason)}</p>
        ${r.eligible && r.id === "pmfby" ? `<ul class="premiums">${state.plots.map((p) => `<li>${esc(cropLabel(p.crop))}: <b>${(pmfbyPremiumForPlot(p, rules.crops, rules.eligibility) * 100).toFixed(1).replace(/\.0$/, "")}%</b> ${t("premium")}</li>`).join("")}</ul>` : ""}
        ${r.eligible ? `<button class="primary open" data-id="${r.id}">${t("open_guide")} →</button>` : ""}
      </section>`).join("")}
    ${gov?.maha_dbt_portal ? `
      <section class="card">
        <h3>🏛️ ${t("mahadbt_title")}</h3>
        <p class="field-q">${esc(govText(gov.maha_dbt_portal.name))}</p>
        <p>${esc(govText(gov.maha_dbt_portal.use_for))}</p>
        ${govLink(gov.maha_dbt_portal)}
      </section>` : ""}`);
  root.querySelectorAll(".open").forEach((b) => b.addEventListener("click", () => go("scheme", { scheme: b.dataset.id })));
  root.querySelector(".edit-land").addEventListener("click", () => go("land"));

  // Summary brief, spoken once on arrival.
  const speech = [
    t("summary_speech", { name: a.name, village: a.village, district: a.district, acres }),
    eligibleNames.length ? t("results_speech", { count: eligibleNames.length, names: eligibleNames.join(", ") }) : t("results_speech_none"),
    saving ? t("saving_banner", { amount: inr(saving) }) : "",
  ].join(" ");
  onCleanup(stopSpeaking);
  setTimeout(() => say(speech), 60);
  return root;
}

// govt_integration text has en/hi only; Marathi reads Hindi (with the beta note).
const govText = (o) => (typeof o === "string" ? o : o?.[dataLang()] ?? o?.en ?? "");
function govList(o, tag = "ul") {
  const v = o?.[dataLang()] ?? o?.en ?? o;
  if (!v) return "";
  return Array.isArray(v) ? `<${tag} class="checklist">${v.map((x) => `<li>${esc(x)}</li>`).join("")}</${tag}>` : `<p>${esc(v)}</p>`;
}
const govLink = (block) => {
  const doc = block?.official_document;
  return doc?.url ? `<p><a href="${esc(doc.url)}" target="_blank" rel="noopener">📄 ${esc(govText(doc.title) || t("official_page"))}</a></p>` : "";
};
const govSource = (block) =>
  block?.source?.url ? `<p class="source">${t("source")}: <a href="${esc(block.source.url)}" target="_blank" rel="noopener">${esc(govText(block.source.title))}</a></p>` : "";

// ---------- Home: 4 tiles (Phase 14.1/14.2) ----------
const TILES = [
  { id: "weather", icon: "🌦️" },
  { id: "schemes", icon: "💰" },
  { id: "pesticides", icon: "🧴" },
  { id: "newfarmer", icon: "🌱" },
];
const LOCALE_TAG = { en: "en-IN", hi: "hi-IN", mr: "mr-IN" };
const TILE_DWELL_MS = 2200;

function screenHome() {
  const name = state.answers.name ?? "";
  const root = el(`
    <section class="home">
      <p class="eyebrow">${t("namaste", { name: esc(name) })}</p>
      <h2>${t("home_q")}</h2>
      <div class="home-grid">
        ${TILES.map((tl) => `<button class="tile-btn" data-tile="${tl.id}"><span class="tile-icon" aria-hidden="true">${tl.icon}</span><span class="tile-label">${t("tile_" + tl.id)}</span><span class="tile-sub">${t("tile_" + tl.id + "_sub")}</span></button>`).join("")}
      </div>
      ${appFooter()}
    </section>`);
  let stopped = false;
  const open = (id) => {
    if (id === "schemes") return go(schemesEntry(), { visitedFunds: true });
    if (id === "pesticides") return go(id, { visitedPesticides: true });
    go(id);
  };
  root.querySelectorAll(".tile-btn").forEach((b) => b.addEventListener("click", () => { stopped = true; open(b.dataset.tile); }));
  onCleanup(() => { stopped = true; stopSpeaking(); });

  // Returning farmer + Read aloud on: describe each tile in turn, highlighted, then stop (Phase 14.3).
  const narrate = state.narrate && state.tts;
  state.narrate = false;
  save(); // a returning farmer arrives here straight from the saved profile — record the session now
  if (narrate) {
    const tiles = [...root.querySelectorAll(".tile-btn")];
    const step = (i) => {
      tiles.forEach((tl, j) => tl.classList.toggle("narrating", j === i && !stopped));
      if (stopped || i >= tiles.length) return;
      // Each tile stays lit at least TILE_DWELL_MS: on a cold page load Chrome blocks speech
      // until the first tap, and the visual guide must still be readable then.
      const started = Date.now();
      say(t("tile_" + tiles[i].dataset.tile + "_say"), () => setTimeout(() => step(i + 1), Math.max(0, TILE_DWELL_MS - (Date.now() - started))));
    };
    setTimeout(() => say(t("home_welcome_back", { name }), () => step(0)), 60);
  } else {
    setTimeout(() => say(t("home_q")), 60);
  }
  return root;
}

function screenPesticides() {
  const gov = rules.forms.govt_integration_maharashtra;
  const hasLand = state.plots.some((p) => p.area_acres > 0);
  const plan = hasLand ? calculateFertiliserPlan(state.plots, rules.crops, rules.prices) : null;
  const root = el(`
    <button class="link back">← ${t("home")}</button>
    <h2>🧴 ${t("tile_pesticides")}</h2>
    ${betaNote()}
    <section class="card fert-card">
      <h3>🌱 ${t("fert_card_title")}</h3>
      ${plan ? `
        <div class="tiles">
          <div class="tile"><b>${plan.totals.urea_bags}</b><span>${t("urea")}</span></div>
          <div class="tile"><b>${plan.totals.dap_bags}</b><span>${t("dap")}</span></div>
          <div class="tile"><b>${plan.totals.mop_bags}</b><span>${t("mop")}</span></div>
        </div>
        <p class="big-num">${t("est_cost")}: ₹${inr(plan.totals.estimated_cost_inr)}</p>
        <button class="ghost fert">${t("open_fert")} →</button>` : `
        <p>${t("fert_needs_land")}</p>
        <button class="ghost add-land">${t("land_title")} →</button>`}
    </section>
    ${gov?.pesticide_prescription ? `
      <section class="card">
        <h3>🧴 ${t("pesticide_title")}</h3>
        <p>${esc(govText(gov.pesticide_prescription.explanation))}</p>
        <p class="field-q">${t("carry_to")}</p>
        ${govList(gov.pesticide_prescription.carry_to)}
        <div class="note-box">
          <p class="field-q">📝 ${t("requirement_note")}</p>
          ${(gov.pesticide_prescription.requirement_note_fields || []).map((f) => `<div class="field"><span class="label">${esc(fieldLabel(f))}</span><span class="value">${esc(displayValue(f))}</span></div>`).join("")}
        </div>
        ${govSource(gov.pesticide_prescription)}
      </section>` : ""}`);
  root.querySelector(".back").addEventListener("click", () => go("home"));
  root.querySelector(".fert")?.addEventListener("click", () => go("fertiliser"));
  root.querySelector(".add-land")?.addEventListener("click", () => go("land"));
  return root;
}

// Funds & Schemes opens behind a one-time Farmer ID question (P2.7). Format check only —
// nothing is verified, and this is never an Aadhaar number.
const FARMER_ID_FORMAT = /^[A-Za-z0-9][A-Za-z0-9 \/-]{3,29}$/;
const schemesEntry = () =>
  !state.answers.farmer_id && !state.answers.has_farmer_id ? "farmerid"
  : state.plots.some((p) => p.area_acres > 0) ? "results" : "land";

function screenFarmerId() {
  const fid = rules.forms.govt_integration_maharashtra.farmer_id;
  const after = () => go(state.plots.some((p) => p.area_acres > 0) ? "results" : "land");
  return questionView({
    id: "farmer_id",
    step: 1,
    total: 1,
    label: fid.question?.[state.lang] ?? t("farmer_id_enter"),
    placeholder: fid.demo_example_placeholder?.[state.lang] ?? t("farmer_id_placeholder"),
    validate: (v) => (FARMER_ID_FORMAT.test(String(v).trim()) ? "" : t("err_farmer_id")),
    onAnswer: (v) => {
      Object.assign(state.answers, { farmer_id: String(v).trim().toUpperCase(), has_farmer_id: "yes" });
      after();
    },
    extra: { label: t("no_farmer_id"), onClick: () => { state.answers.has_farmer_id = "no"; after(); } },
  });
}

const nfShown = (q, v) => (q.type === "choice" ? pick(q.options.find((o) => o.id === v)?.label ?? { en: v }) : v);

// Phase 17.1: the optional New Farmer questions, same ask/listen/confirm/advance mechanic as onboarding.
function screenNewFarmerQA() {
  const qs = rules.forms.new_farmer.interactive_questions;
  const i = Math.min(state.nfStep ?? 0, qs.length - 1);
  const q = qs[i];
  const next = () => (i + 1 < qs.length ? go("nfqa", { nfStep: i + 1 }) : go("newfarmer", { nfStep: 0, nfDone: true }));
  return questionView({
    id: "nf_" + q.id,
    step: i + 1,
    total: qs.length,
    label: pick(q.question),
    type: q.type,
    options: q.options?.map((o) => o.id) ?? [],
    labelFor: (id) => nfShown(q, id),
    words: (id) => q.options.find((o) => o.id === id)?.words ?? [],
    validate: (v) => (q.type === "choice" ? "" : errorText(validateRequired(v))),
    onAnswer: (v) => { state.newFarmer[q.id] = v; next(); },
    onBack: () => (i > 0 ? go("nfqa", { nfStep: i - 1 }) : go("newfarmer")),
    extra: q.optional ? { label: t("skip"), onClick: () => { delete state.newFarmer[q.id]; next(); } } : undefined,
  });
}

// Phase 19.2: rule-based tips, one per answer that actually triggers a rule — no AI, no diagnosis.
function nfTips() {
  const a = state.newFarmer ?? {};
  const tips = [];
  const soil = rules.forms.new_farmer.soil_types.find((st) => st.id === a.soil_type);
  if (soil) tips.push({ text: `${govText(soil.name)} — ${govText(soil.good_for)}` });
  if (a.irrigation === "rainfed") tips.push({ text: t("nf_tip_rainfed"), go: "weather" });
  const years = String(normalizeNumberWords(String(a.years_farming ?? ""), rules.keywords))
    .replace(/[०-९]/g, (d) => "०१२३४५६७८९".indexOf(d)).match(/\d+/);
  if (years && Number(years[0]) < 3) tips.push({ text: t("nf_tip_new") });
  if (!isEmpty(a.crop_problems)) tips.push({ text: t("nf_tip_problems"), go: "pesticides" });
  return tips;
}

// Phase 19.3: only the next steps that still apply; Weather is always relevant.
function nfNextSteps() {
  return [
    !state.answers.farmer_id && { key: "nf_next_farmer_id", scroll: ".farmer-id" },
    !state.visitedFunds && { key: "nf_next_funds", go: "funds" },
    !state.visitedPesticides && { key: "nf_next_pesticides", go: "pesticides" },
    { key: "nf_next_weather", go: "weather" },
  ].filter(Boolean);
}

function screenNewFarmer() {
  const nf = rules.forms.new_farmer;
  const nfAnswered = nf.interactive_questions.filter((q) => !isEmpty(state.newFarmer?.[q.id]));
  const gov = rules.forms.govt_integration_maharashtra;
  const shc = nf.soil_health_card;
  const tips = nfAnswered.length ? nfTips().slice(0, 4) : [];
  const steps = nfAnswered.length ? nfNextSteps() : [];
  const root = el(`
    <button class="link back">← ${t("home")}</button>
    <h2>🌱 ${t("tile_newfarmer")}</h2>
    ${betaNote()}
    <section class="card">
      <h3>🧪 ${esc(govText(shc.name))}</h3>
      <p>${esc(govText(shc.what))}</p>
      <p class="field-q">${t("how_to_get")}</p>
      ${govList(shc.how_to_get, "ol")}
      ${govLink(shc)}
      <button class="ghost listen">${SPEAKER} ${t("listen")}</button>
    </section>
    <div class="note-box not-built"><p>ℹ️ ${esc(govText(nf.not_built))}</p></div>
    ${gov?.farmer_id ? `
      <section class="card farmer-id">
        <h3>🪪 ${t("register_farmer_id")}</h3>
        <p class="muted">${esc(govText(gov.farmer_id.name))}</p>
        <p>${esc(govText(gov.farmer_id.why_it_matters))}</p>
        ${govList(gov.farmer_id.if_no_next_steps, "ol")}
        ${govLink(gov.farmer_id)}
      </section>` : ""}
    <section class="card">
      <h3>${t("soil_types")}</h3>
      <ul class="soil-list">${nf.soil_types.map((st) => `<li><b>${esc(govText(st.name))}</b> — ${esc(govText(st.good_for))}</li>`).join("")}</ul>
    </section>
    <section class="card nf-qa">
      <h3>📝 ${t("nf_qa_title")}</h3>
      <p class="muted">${t("nf_qa_intro", { n: nf.interactive_questions.length })}</p>
      ${nfAnswered.length ? `<ul class="checklist nf-answers">${nfAnswered.map((q) => `<li><b>${esc(pick(q.question))}</b><br>${esc(nfShown(q, state.newFarmer[q.id]))}</li>`).join("")}</ul>` : ""}
      <button class="primary nf-start">${t(nfAnswered.length ? "nf_qa_redo" : "nf_qa_start")}</button>
    </section>
    ${tips.length ? `
      <section class="card nf-tips">
        <h3>💡 ${t("nf_tips_title")}</h3>
        <ul class="checklist">${tips.map((tp, i) => `<li>${tp.go ? `<button class="link nf-go" data-tip="${i}">${esc(tp.text)} →</button>` : esc(tp.text)}</li>`).join("")}</ul>
      </section>` : ""}
    ${nfAnswered.length ? `
      <section class="card nf-next">
        <h3>➡️ ${t("nf_next_title")}</h3>
        <div class="choices">${steps.map((st, i) => `<button class="choice nf-step" data-step="${i}">${t(st.key)}</button>`).join("")}</div>
      </section>` : ""}`);
  const tipGo = (to) => (to === "pesticides" ? go(to, { visitedPesticides: true }) : go(to));
  root.querySelectorAll(".nf-go").forEach((b) => b.addEventListener("click", () => tipGo(tips[b.dataset.tip].go)));
  root.querySelectorAll(".nf-step").forEach((b) => b.addEventListener("click", () => {
    const st = steps[b.dataset.step];
    if (st.scroll) return root.querySelector(st.scroll)?.scrollIntoView({ behavior: "smooth" });
    if (st.go === "funds") return go(schemesEntry(), { visitedFunds: true });
    tipGo(st.go);
  }));
  // Read the tips once, right after the farmer finishes the questions.
  if (state.nfDone) {
    state.nfDone = false;
    if (tips.length) setTimeout(() => say(`${t("nf_tips_title")}. ${tips.map((tp) => tp.text).join(" ")}`), 60);
  }
  root.querySelector(".nf-start").addEventListener("click", () => go("nfqa", { nfStep: 0 }));
  onCleanup(stopSpeaking);
  root.querySelector(".back").addEventListener("click", () => go("home"));
  root.querySelector(".listen").addEventListener("click", () =>
    say(`${govText(shc.name)}. ${govText(shc.what)} ${[].concat(shc.how_to_get[dataLang()] ?? []).join(" ")}`, () => {}, { fromButton: true }));
  return root;
}

const ADVICE_ICON = { advice_rain: "🌧️", advice_wind: "💨", advice_heat: "🔥", advice_good: "✅" };

function screenWeather() {
  const root = el(`
    <button class="link back">← ${t("home")}</button>
    <h2>🌦️ ${t("tile_weather")}</h2>
    <div class="weather-body" aria-live="polite"><section class="card"><p class="muted">${t("weather_locating")}</p></section></div>`);
  root.querySelector(".back").addEventListener("click", () => go("home"));
  const body = root.querySelector(".weather-body");
  let alive = true;
  onCleanup(() => { alive = false; stopSpeaking(); });

  const fail = (key) => { body.innerHTML = `<section class="card"><p class="error">${t(key)}</p></section>`; };
  const show = (data, byVillage) => {
    const advice = weatherAdvice(data.next_24h || []);
    const day = (d) => new Date(d + "T12:00:00").toLocaleDateString(LOCALE_TAG[state.lang], { weekday: "short", day: "numeric", month: "short" });
    const now = data.current;
    body.innerHTML = `
      <section class="card weather-now">
        <p class="muted">📍 ${esc(data.place)}${byVillage ? ` · ${t("weather_by_village")}` : ""}</p>
        <div class="now-row"><span class="now-temp">${Math.round(now.temp)}°C</span><span class="now-desc">${esc(now.description)}</span></div>
        <p>${t("humidity")}: <b>${now.humidity}%</b> · ${t("wind")}: <b>${Math.round(now.wind_speed * 3.6)} km/h</b></p>
      </section>
      <section class="banner advice" data-advice="${advice}">${ADVICE_ICON[advice]} ${t(advice)}</section>
      ${advice === "advice_rain" || advice === "advice_wind" ? `<button class="ghost go-pest">🧴 ${t("tile_pesticides")} →</button>` : ""}
      <section class="card">
        <h3>${t("forecast")}</h3>
        <ul class="days">${(data.days || []).map((d) => `<li><span>${day(d.date)}</span><span>${Math.round(d.min)}° / ${Math.round(d.max)}°</span><span>💧 ${Math.round(d.pop * 100)}%</span></li>`).join("")}</ul>
      </section>
      <button class="ghost listen">${SPEAKER} ${t("listen")}</button>
      <p class="source">${t("weather_source")}</p>`;
    const speech = `${data.place}: ${Math.round(now.temp)}°C, ${now.description}. ${t(advice)}`;
    body.querySelector(".listen").addEventListener("click", () => say(speech, () => {}, { fromButton: true }));
    body.querySelector(".go-pest")?.addEventListener("click", () => go("pesticides"));
    say(speech);
  };
  const fetchWeather = async (params, byVillage) => {
    try {
      const res = await fetch(`/api/weather?${new URLSearchParams({ ...params, lang: state.lang })}`);
      const data = await res.json().catch(() => ({}));
      if (!alive) return;
      if (res.ok) return show(data, byVillage);
      fail(data.detail === "weather_not_configured" ? "weather_not_configured" : data.detail === "place_not_found" ? "weather_place_not_found" : "weather_down");
    } catch {
      if (alive) fail("weather_down");
    }
  };
  // Location denied or unavailable -> the farmer's saved village/district.
  const byVillage = () => fetchWeather({ q: [state.answers.village, state.answers.district, "IN"].filter(Boolean).join(",") }, true);
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => alive && fetchWeather({ lat: pos.coords.latitude.toFixed(2), lon: pos.coords.longitude.toFixed(2) }, false),
      () => alive && byVillage(),
      { timeout: 10000, maximumAge: 600000 }
    );
  } else byVillage();
  return root;
}

function screenScheme() {
  const id = state.scheme;
  const scheme = rules.eligibility.schemes.find((s) => s.id === id);
  const text = SCHEME_TEXT[id][state.lang];
  const root = el(`
    <button class="link back">← ${t("back")}</button>
    <h2>${esc(schemeName(id))}</h2>
    <section class="card">
      <h3>${t("what_it_is")}</h3><p>${esc(text.what)}</p>
      <h3>${t("how_to_get")}</h3><p>${esc(text.how)}</p>
      <button class="ghost listen">${SPEAKER} ${t("listen")}</button>
      <p><a href="${esc(scheme.official_document.url)}" target="_blank" rel="noopener">📄 ${t("official_doc")}: ${esc(scheme.official_document.title)}</a></p>
    </section>
    <button class="primary big startapp">${t("start_application")} →</button>`);
  onCleanup(stopSpeaking);
  root.querySelector(".listen").addEventListener("click", () => say(`${text.what} ${text.how}`, () => {}, { fromButton: true }));
  root.querySelector(".startapp").addEventListener("click", () => go("skim"));
  root.querySelector(".back").addEventListener("click", () => go("results"));
  return root;
}

// Missing = no value yet, whether it's a form-only field or a profile/land one the farmer never gave (e.g. loan amount).
const missingFields = () => rules.forms.schemes[state.scheme].fields.filter((f) => isEmpty(fieldValue(f)));

function screenSkim() {
  const fields = rules.forms.schemes[state.scheme].fields;
  const missing = missingFields();
  const body = missing.length
    ? t("skim_body", { total: fields.length, known: fields.length - missing.length, missing: missing.length })
    : t("skim_none");
  const root = el(`
    <button class="link back">← ${t("back")}</button>
    <h2>📝 ${t("skim_title")}</h2>
    <section class="card">
      <div class="meter"><span style="width:${Math.round(((fields.length - missing.length) / fields.length) * 100)}%"></span></div>
      <p class="q-sm">${esc(body)}</p>
      ${missing.length ? `<ul class="checklist">${missing.map((f) => `<li>${esc(fieldLabel(f))}</li>`).join("")}</ul>` : ""}
    </section>
    <button class="primary big go">${missing.length ? t("answer_questions", { n: missing.length }) : t("go_review")} →</button>`);
  onCleanup(stopSpeaking);
  root.querySelector(".go").addEventListener("click", () => go(missing.length ? "ask" : "review", { askTotal: missing.length }));
  root.querySelector(".back").addEventListener("click", () => go("scheme"));
  setTimeout(() => say(`${t("skim_title")}. ${body} ${missing.map(fieldLabel).join(", ")}`), 60);
  return root;
}

function screenAsk() {
  const missing = missingFields();
  if (!missing.length) {
    state.screen = "review";
    save();
    return screenReview();
  }
  const id = missing[0];
  const field = catalogue()[id];
  const total = Math.max(state.askTotal, missing.length);
  return questionView({
    id,
    step: total - missing.length + 1,
    total,
    label: fieldLabel(id),
    type: field.type,
    options: field.options || [],
    validate: (v) => errorText(validateField(id, v)),
    onAnswer: (v) => {
      if (id === "loan_amount") state.loan_amount = Number(v);
      else state.answers[id] = v;
      go("ask");
    },
  });
}

function screenReview() {
  const fields = rules.forms.schemes[state.scheme].fields;
  // Derived fields are read-only unless they're currently invalid (e.g. no loan amount was spoken).
  const editable = fields.filter((f) => !catalogue()[f].derived || !validateField(f, fieldValue(f)).valid);
  const root = el(`
    <button class="link back">← ${t("back")}</button>
    <h2>${t("review_title")}</h2>
    <p class="muted">${esc(schemeName(state.scheme))}</p>
    <section class="card review">
      ${fields.map((f) => {
        const c = catalogue()[f];
        if (!editable.includes(f)) return `<div class="field"><span class="label">${esc(fieldLabel(f))}</span><span class="value">${esc(displayValue(f))}</span></div>`;
        const v = fieldValue(f) ?? "";
        const control = c.type === "choice"
          ? `<select data-f="${f}"><option value=""></option>${c.options.map((o) => `<option value="${o}" ${o === v ? "selected" : ""}>${esc(optionLabel(o))}</option>`).join("")}</select>`
          : `<input data-f="${f}" type="text" ${c.type === "number" ? 'inputmode="numeric"' : ""} value="${esc(v)}">`;
        return `<div class="field editable"><label class="label">${esc(fieldLabel(f))}</label><div class="row">${control}<button class="mic-mini" data-f="${f}" aria-label="${esc(t("tap_mic"))}">${MIC_SVG}</button></div><p class="error" data-err="${f}"></p></div>`;
      }).join("")}
    </section>
    <div class="banner warn-banner" role="status" hidden></div>
    <button class="ghost readback">${SPEAKER} ${t("read_back")}</button>
    <p class="error fix"></p>
    <button class="primary big draft">${t("make_draft")} →</button>`);

  const draftBtn = root.querySelector(".draft");
  const setValue = (f, raw) => {
    const c = catalogue()[f];
    if (f === "loan_amount") {
      // "fifty thousand" / "50 हज़ार" / "50000": reuse the land parser's money reading.
      const n = parseLandUtterance(String(raw), rules.keywords, rules.crops).loan_amount ?? parseFloat(spokenDigits(raw));
      state.loan_amount = Number.isFinite(n) ? n : null;
    } else if (c.type === "choice") {
      state.answers[f] = matchChoice(raw, c.options, optionLabel) || "";
    } else {
      state.answers[f] = c.type === "number" ? spokenDigits(raw) : String(raw);
    }
    save();
  };
  const refresh = () => {
    const values = Object.fromEntries(fields.map((f) => [f, fieldValue(f)]));
    const result = validateSchemeFields(fields, catalogue(), values); // F9 live validation
    for (const f of editable) {
      root.querySelector(`[data-err="${f}"]`).textContent = errorText(result.fields[f]);
      root.querySelector(`[data-f="${f}"]:not(button)`).classList.toggle("invalid", !result.fields[f].valid);
    }
    // Non-blocking warnings (e.g. loan above ₹5 lakh) as a banner — shown for read-only fields too.
    const warnings = fields.map((f) => result.fields[f].warning_key).filter(Boolean).map((k) => "⚠️ " + t("warn_" + k));
    const banner = root.querySelector(".warn-banner");
    banner.textContent = warnings.join(" ");
    banner.hidden = !warnings.length;
    draftBtn.disabled = !result.allValid;
    root.querySelector(".fix").textContent = result.allValid ? "" : t("fix_errors");
  };

  root.querySelectorAll("input[data-f], select[data-f]").forEach((input) => {
    input.addEventListener("input", () => { setValue(input.dataset.f, input.value); refresh(); });
  });
  root.querySelectorAll("button.mic-mini").forEach((btn) => {
    const f = btn.dataset.f;
    const control = root.querySelector(`[data-f="${f}"]:not(button)`);
    micOnce(btn, (text, final) => {
      if (control.tagName === "SELECT") {
        if (!final) return;
        control.value = matchChoice(text, catalogue()[f].options, optionLabel) || "";
        setValue(f, control.value);
      } else {
        const value = final && catalogue()[f].type !== "number" ? cleanText(text) : text;
        control.value = value;
        setValue(f, value);
      }
      refresh();
    });
  });
  onCleanup(stopSpeaking);
  root.querySelector(".readback").addEventListener("click", () =>
    say(fields.map((f) => `${fieldLabel(f)}: ${displayValue(f)}`).join(". "), () => {}, { fromButton: true }));
  draftBtn.addEventListener("click", () => go("draft"));
  root.querySelector(".back").addEventListener("click", () => go("scheme"));
  refresh();
  return root;
}

function documentsFor(id) {
  const d = rules.forms.schemes[id].documents_checklist;
  return [
    ...d.always,
    ...(state.plots.some((p) => p.tenure === "own") ? d.if_any_plot_own : []),
    ...(state.plots.some((p) => p.tenure === "rented") ? d.if_any_plot_rented : []),
    ...d.scheme_specific,
  ];
}

function screenDraft() {
  const id = state.scheme;
  const form = rules.forms.schemes[id];
  const docs = documentsFor(id).map((d) => t("doc_" + d));
  const draftText = [
    `KhetVaani — ${schemeName(id)}`,
    "",
    ...form.fields.map((f) => `${fieldLabel(f)}: ${displayValue(f)}`),
    "",
    `${t("docs_to_bring")}:`,
    ...docs.map((d) => `- ${d}`),
    "",
    t("not_submitted"),
  ].join("\n");
  const root = el(`
    <h2>📄 ${t("draft_title")}</h2>
    <p class="muted">${esc(schemeName(id))}</p>
    <section class="banner safe">🔒 ${t("not_submitted")}</section>
    <section class="card"><pre class="draft-text">${esc(draftText)}</pre></section>
    <div class="actions">
      <a class="primary whatsapp" href="https://wa.me/?text=${encodeURIComponent(draftText)}" target="_blank" rel="noopener">${t("whatsapp")}</a>
      <button class="ghost copy">${t("copy")}</button>
      <button class="ghost listen">${SPEAKER} ${t("listen")}</button>
    </div>
    ${betaNote()}
    <section class="card">
      <h3>${t("docs_to_bring")}</h3>
      <ul class="checklist">${docs.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>
      <h3>${t("next_steps")}</h3>
      <ol>${form.next_steps[dataLang()].map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
      <h3>${t("links")}</h3>
      <ul>${Object.values(form.links).map((u) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a></li>`).join("")}</ul>
    </section>
    <button class="primary big others">${t("other_schemes")}</button>`);
  onCleanup(stopSpeaking);
  root.querySelector(".copy").addEventListener("click", async (e) => {
    try {
      await navigator.clipboard.writeText(draftText); // only exists on https / localhost
      e.target.textContent = t("copied");
    } catch {
      // Plain-http demo on a phone: select the draft so the farmer can long-press → Copy.
      const range = document.createRange();
      range.selectNodeContents(root.querySelector(".draft-text"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      toast(t("copy_manual"));
    }
  });
  root.querySelector(".listen").addEventListener("click", () => say(draftText, () => {}, { fromButton: true }));
  root.querySelector(".others").addEventListener("click", () => go("results"));
  return root;
}

function screenFertiliser() {
  const plan = calculateFertiliserPlan(state.plots, rules.crops, rules.prices);
  const facts = rules.prices.facts_for_farmer[dataLang()];
  const bagsLine = (x) => `${t("urea")}: ${x.urea_bags} · ${t("dap")}: ${x.dap_bags} · ${t("mop")}: ${x.mop_bags} ${t("bags")}`;
  const costLine = `${t("est_cost")}: ₹${inr(plan.totals.estimated_cost_inr)}`;
  const bagTiles = (x) => `<div class="tiles">
      <div class="tile"><b>${x.urea_bags}</b><span>${t("urea")}</span></div>
      <div class="tile"><b>${x.dap_bags}</b><span>${t("dap")}</span></div>
      <div class="tile"><b>${x.mop_bags}</b><span>${t("mop")}</span></div>
    </div>`;
  const root = el(`
    <button class="link back">← ${t("back")}</button>
    <h2>🌱 ${t("fert_title")}</h2>
    <section class="card total">
      <h3>${t("shopping_list")} (${t("bags")})</h3>
      ${bagTiles(plan.totals)}
      <p class="big-num">${costLine}</p>
      <p class="muted">${t("mop_not_priced")} ${t("season_note", { season: esc(rules.prices.season_priced_for) })}</p>
      <button class="ghost listen">${SPEAKER} ${t("listen")}</button>
    </section>
    ${plan.per_plot.map((pp, i) => `
      <section class="card">
        <h3>🌾 ${t("plot")} ${i + 1}: ${pp.plot.area_acres} ${t("acres")} ${esc(cropLabel(pp.plot.crop))}</h3>
        ${bagTiles(pp)}
      </section>`).join("")}
    ${betaNote()}
    <section class="card">
      <h3>🏪 ${t("at_the_shop")}</h3>
      <ul class="checklist">${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      <p><a href="${SOIL_HEALTH_URL}" target="_blank" rel="noopener">🧪 ${t("soil_card")}</a></p>
    </section>`);
  onCleanup(stopSpeaking);
  root.querySelector(".listen").addEventListener("click", () =>
    say(`${t("shopping_list")}. ${bagsLine(plan.totals)}. ${costLine}. ${facts.join(" ")}`, () => {}, { fromButton: true }));
  root.querySelector(".back").addEventListener("click", () => go("pesticides"));
  return root;
}

const SCREENS = {
  welcome: screenWelcome, profile: screenProfile, home: screenHome,
  weather: screenWeather, pesticides: screenPesticides, about: screenAbout, newfarmer: screenNewFarmer, nfqa: screenNewFarmerQA, farmerid: screenFarmerId, land: screenLand, results: screenResults,
  scheme: screenScheme, skim: screenSkim, ask: screenAsk, review: screenReview,
  draft: screenDraft, fertiliser: screenFertiliser,
};

function render() {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  document.documentElement.lang = state.lang;
  // Screens past the land step need plots; a fresh/stale session falls back safely.
  const needsLand = ["results", "scheme", "skim", "ask", "review", "draft", "fertiliser"].includes(state.screen);
  if (needsLand && !state.plots.some((p) => p.area_acres > 0)) state.screen = "land";
  if (["scheme", "skim", "ask", "review", "draft"].includes(state.screen) && !rules.forms.schemes[state.scheme]) state.screen = "results";
  const screen = (SCREENS[state.screen] || screenWelcome)();
  app.replaceChildren(header(), screen);
}

async function loadRules() {
  const names = ["keywords", "crops", "eligibility", "fertiliser_prices", "forms"];
  const [keywords, crops, eligibility, prices, forms] = await Promise.all(
    names.map((n) => fetch(`rules/${n}.json`).then((r) => r.json()))
  );
  rules = { keywords, crops, eligibility, prices, forms };
}

window.speechSynthesis?.getVoices(); // warm Chrome's lazy voice list
setTtsEnabled(state.tts);
// Know which STT engine is live before any screen can start listening — otherwise
// a reload mid-flow could send the first answer to the browser instead of Wispr.
Promise.all([loadRules(), checkServerStt()]).then(render);

// Installable PWA + offline app shell (Phase 13.2).
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});

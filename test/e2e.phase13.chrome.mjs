/**
 * PHASES Phase 13-14 checks: installable PWA + offline shell, saved farmer
 * profile (returning farmer -> Home, tile narration), honest speech-engine
 * badge + hackathon footer, and the Weather / New Farmer / Pesticides tiles.
 *
 * Run with the app on :8080:  node test/e2e.phase13.chrome.mjs [http://localhost:8080]
 */
import { openChrome, sleep } from "./cdp.mjs";

const BASE = process.argv[2] || "http://localhost:8080";
const page = await openChrome({ port: 9339 });
const { send, ev, $, text, stateOf, click, check, jsErrors, loadState } = page;

const PROFILE_KEY = "khetvaani_profile_v1";
const ALLOWED = ["name", "village", "district", "mobile", "has_farmer_id", "farmer_id"];
const profile = () => ev(`return JSON.parse(localStorage.getItem(${JSON.stringify(PROFILE_KEY)}))`);

try {
  await send("Runtime.enable");
  await send("Page.navigate", { url: BASE });
  await page.waitForScreen();

  // --- 13.1 badge --------------------------------------------------------
  check("About link on Welcome", (await ev(`return !!document.querySelector('.about-link')`)));
  const provider = await ev(`return fetch('/api/stt-provider').then(r => r.json())`);
  check("GET /api/stt-provider names the provider", ["openai", "wispr"].includes(provider.provider));

  // --- 13.2 PWA ------------------------------------------------------------
  const manifest = await ev(`return fetch(document.querySelector('link[rel=manifest]').href).then(r => r.json())`);
  check("manifest: name, standalone, start_url, colours",
    manifest.name === "KhetVaani" && manifest.short_name === "KhetVaani" && manifest.display === "standalone" &&
    manifest.start_url === "." && manifest.background_color === "#FFFFFF" && manifest.theme_color === "#1F5E2A");
  const iconSizes = await ev(`return Promise.all(${JSON.stringify(manifest.icons.map((i) => i.src))}.map(src => new Promise(res => { const im = new Image(); im.onload = () => res(im.naturalWidth + 'x' + im.naturalHeight); im.onerror = () => res('broken'); im.src = src; })))`);
  check("manifest icons 192 + 512 load at the right size", JSON.stringify(iconSizes) === JSON.stringify(["192x192", "512x512"]));
  const swReady = await ev(`return navigator.serviceWorker.ready.then(r => !!r.active)`);
  check("service worker active", swReady);
  await send("Page.reload");
  await page.waitForScreen();
  check("service worker controls the page after reload", await ev(`return !!navigator.serviceWorker.controller`));
  const cached = await ev(`return caches.open('khetvaani-v6').then(c => c.keys()).then(ks => ks.map(k => new URL(k.url).pathname))`);
  check("app shell + all rules files cached", ["/", "/js/app.js", "/rules/forms.json", "/rules/eligibility.json", "/assets/logo.webp"].every((p) => cached.includes(p)));

  // Offline: the whole app (with scheme data) still loads.
  await send("Network.enable");
  await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send("Page.reload");
  await page.waitForScreen();
  check("offline: app shell loads with language cards", (await ev(`return document.querySelectorAll('.lang-card').length`)) === 3);
  await loadState(BASE, { lang: "en", tts: false, screen: "results", scheme: "kcc", askTotal: 0, draft: {}, answers: { name: "R", village: "V", district: "D", mobile: "9876543210" }, plots: [{ area_acres: 2, crop: "soybean", tenure: "own" }], loan_amount: 50000, moneylender: true, landText: "" });
  check("offline: eligibility results render from cached rules", (await text()).includes("Kisan Credit Card"));
  await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // --- 13.3 saved profile ------------------------------------------------
  await ev(`localStorage.clear(); sessionStorage.clear()`);
  await send("Page.reload");
  await page.waitForScreen();
  // P1: count every real speechSynthesis.speak() call from here on.
  await ev(`const s = window.speechSynthesis; window.__speaks = 0; const o = s.speak.bind(s); s.speak = (u) => { window.__speaks++; return o(u); }`);
  await click(".tts"); // Read aloud OFF before anything is asked
  await click('.lang-card[data-lang="en"]');
  for (const v of ["Ramesh Patil", "Shirpur", "Dhule", "9876543210"]) await page.answer(v);
  check("profile saved locally once Profile step is done", (await profile())?.answers?.name === "Ramesh Patil");
  check("first run: profile -> Home tiles (no Farmer ID question yet)", (await ev(`return document.querySelectorAll('.tile-btn').length`)) === 4 && !(await text()).includes("Farmer ID"));
  await click('.tile-btn[data-tile="schemes"]');
  await click(".extra"); // no Farmer ID yet
  await click(".sample", 800);
  await click(".confirm");
  await click(".home-btn");
  await click('.tile-btn[data-tile="pesticides"]');
  check("P1: Read aloud off -> nothing spoken through profile, phone, Farmer ID, land, results, pesticides", (await ev(`return window.__speaks`)) === 0);
  await click(".back");
  const saved = await profile();
  check("saved profile has land + loan + farmer-ID answer", saved.plots.length === 2 && saved.loan_amount === 50000 && saved.answers.has_farmer_id === "no");
  check("saved profile holds only allowed fields (no Aadhaar/bank/IFSC/PAN)",
    Object.keys(saved.answers).every((k) => ALLOWED.includes(k)) && !/aadhaar|account|ifsc|pan\b/i.test(JSON.stringify(Object.keys(saved))));

  // --- 14.1/14.3 returning farmer: straight to Home; narration only with Read aloud on ---
  await ev(`sessionStorage.clear()`);
  await send("Page.reload");
  await page.waitForScreen();
  let t = await text();
  check("reopen (Read aloud off) -> straight to Home, nothing re-asked", (await stateOf()).screen === "home" && /ramesh patil/i.test(t) && (await ev(`return document.querySelectorAll('.tile-btn').length`)) === 4);
  await sleep(1500);
  check("Read aloud off -> no tile narration", (await ev(`return document.querySelectorAll('.tile-btn.narrating').length`)) === 0);
  await click('.tile-btn[data-tile="schemes"]');
  check("returning: Funds & Schemes opens saved results", (await text()).includes("3 acres") && (await stateOf()).screen === "results");
  await ev(`const p = JSON.parse(localStorage.getItem(${JSON.stringify(PROFILE_KEY)})); p.tts = true; localStorage.setItem(${JSON.stringify(PROFILE_KEY)}, JSON.stringify(p)); sessionStorage.clear()`);
  await send("Page.reload");
  await page.waitForScreen();
  let seen = new Set();
  // Headless Chrome has no voices, so each line runs to speak()'s length-based fallback timeout.
  for (let i = 0; i < 300 && seen.size < 4; i++) {
    const n = await ev(`return document.querySelector('.tile-btn.narrating')?.dataset.tile ?? null`);
    if (n) seen.add(n);
    await sleep(250);
  }
  check("Read aloud on -> each of the 4 tiles highlighted in turn", seen.size === 4);
  await sleep(12000);
  check("narration stops after the last tile", (await ev(`return document.querySelectorAll('.tile-btn.narrating').length`)) === 0);
  await click(".tts"); // Read aloud off again for the rest

  // --- 14.4 honest hackathon framing ---
  t = await text();
  check("footer: hackathon line + version", t.includes("Built for the Scaler × Wispr Flow Hackathon · Round 2") && /v0\.\d+/.test(t));
  await click(".about-link");
  t = await text();
  check("18.1 About: problem, 5 voice reasons, build + rules, limits", (await stateOf()).screen === "about" && t.includes("The problem") && (await ev(`return document.querySelectorAll('.card')[1].querySelectorAll('li').length`)) === 5 && t.includes("official government scheme pages") && t.includes("never submits an application") && t.includes("does not diagnose"));
  check("18.1 About: no Team section until a team name is set", !(await ev(`return [...document.querySelectorAll('h3')].some((h) => h.textContent === 'Team')`)));
  check("'About this build' opens: engine badge + why-not-Wispr disclosure", t.includes("Speech engine:") && t.includes("didn't get one"));
  await click(".back");
  check("About -> back returns to Home", (await stateOf()).screen === "home");

  // --- 20.2 New Farmer tile: mandatory Q&A first, then personalised results ---
  await click('.tile-btn[data-tile="newfarmer"]');
  check("20.2 New Farmer opens straight into question 1/6", (await stateOf()).screen === "nfqa" && (await text()).includes("How many years") && (await text()).includes("1/6"));
  check("20.2 required question has no skip", !(await ev(`return !!document.querySelector('.extra')`)));
  await page.answer("2 years");
  await page.answer("black soil"); // spoken choice
  await click('.choice[data-opt="rainfed"]', 2500);
  await page.answer("Urea");
  await page.answer("Leaves turning yellow");
  check("20.2 optional question shows skip", (await ev(`return !!document.querySelector('.extra')`)));
  await click(".extra"); // skip where they sell
  t = await text();
  check("20.2 results: only the matching soil type", (await stateOf()).screen === "newfarmer" && (await ev(`return document.querySelectorAll('.soil-list li').length`)) === 1 && t.includes("Black soil (regur)"));
  check("20.2 results: tips (rain-fed, new farmer, crop problem)", (await ev(`return document.querySelectorAll('.nf-tips li').length`)) === 3 && t.includes("Rain-fed only") && t.includes("New to farming") && t.includes("doesn't diagnose"));
  check("20.2 results: what's next includes Weather", t.includes("What's next") && t.includes("Check today's weather"));
  check("20.2 results: Soil Health Card + cannot-test note", t.includes("Soil Health Card Scheme") && t.includes("every 2 years") && t.includes("cannot take or test a soil sample"));
  check("20.2 results: answers listed, skipped one absent", t.includes("2 years") && t.includes("Leaves turning yellow") && (await ev(`return document.querySelectorAll('.nf-answers li').length`)) === 5);
  check("Q&A saved on this phone, outside the profile answers", (await profile()).new_farmer?.soil_type === "black");
  await click(".back");
  await click('.tile-btn[data-tile="newfarmer"]');
  check("20.2 returning: questions asked again every time", (await stateOf()).screen === "nfqa" && (await text()).includes("1/6"));
  await click(".back");

  // --- 14.2 Weather tile (forecast mocked: no OpenWeatherMap key needed for this test) ---
  const RAINY = { place: "Shirpur", current: { temp: 29.4, humidity: 71, wind_speed: 3.2, description: "light rain", icon: "10d" },
    next_24h: Array.from({ length: 8 }, (_, i) => ({ time: i, temp: 27, pop: i === 2 ? 0.8 : 0.1, rain_mm: 0, wind_speed: 3, description: "x" })),
    days: [{ date: "2026-11-30", min: 21, max: 30, pop: 0.8 }, { date: "2026-12-01", min: 20, max: 31, pop: 0.2 }] };
  const weatherUrls = [];
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/weather*" }] });
  page.on(async (d) => {
    if (d.method !== "Fetch.requestPaused") return;
    weatherUrls.push(d.params.request.url);
    await send("Fetch.fulfillRequest", { requestId: d.params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(RAINY)).toString("base64") });
  });
  await send("Browser.grantPermissions", { permissions: ["geolocation"], origin: new URL(BASE).origin });
  await send("Emulation.setGeolocationOverride", { latitude: 21.3512, longitude: 74.8806, accuracy: 50 });
  await click('.tile-btn[data-tile="weather"]', 1500);
  t = await text();
  check("Weather: uses the phone's location (rounded)", weatherUrls.some((u) => u.includes("lat=21.35") && u.includes("lon=74.88")));
  check("Weather: current conditions + forecast days", t.includes("29°C") && /light rain/i.test(t) && (await ev(`return document.querySelectorAll('.days li').length`)) === 2);
  check("Weather: one rule-based advice -> rain, hold off spraying", (await ev(`return document.querySelectorAll('.banner.advice').length`)) === 1 && t.includes("hold off spraying"));
  await click(".go-pest");
  check("Weather advice links to the Pesticides tile", (await stateOf()).screen === "pesticides");
  // The page was reloaded since the earlier counter was installed — install it again.
  await ev(`const s = window.speechSynthesis; window.__speaks = 0; const o = s.speak.bind(s); s.speak = (u) => { window.__speaks++; return o(u); }`);
  await click('.fert-card .fert');
  await click(".listen", 600);
  check("Listen with Read aloud off: stays silent and says how to turn it on", (await ev(`return window.__speaks`)) === 0 && (await ev(`return ${$("#toast")}.textContent`)).includes("Read aloud is off"));
  // Location denied -> saved village/district.
  await send("Browser.resetPermissions");
  await send("Emulation.setGeolocationOverride", {}); // position unavailable
  await click(".home-btn");
  weatherUrls.length = 0;
  await click('.tile-btn[data-tile="weather"]', 2500);
  check("Weather: no location -> falls back to the saved village/district", weatherUrls.some((u) => decodeURIComponent(u).includes("q=Shirpur,Dhule,IN")));
  await send("Fetch.disable");

  await click(".restart");
  check("Start over clears the saved profile too", (await ev(`return localStorage.getItem(${JSON.stringify(PROFILE_KEY)})`)) === null);

  check("no JS errors", jsErrors.length === 0);
  if (jsErrors.length) console.log(jsErrors.join("\n"));
} catch (e) {
  console.log("FAIL  crashed:", e.message);
  page.results.failures++;
} finally {
  await page.close();
}
const failures = page.results.failures;
console.log(`\n${failures === 0 ? "ALL PHASE 13-14 CHECKS PASSED" : `${failures} PHASE 13-14 CHECK(S) FAILED`}`);
process.exit(failures ? 1 : 0);

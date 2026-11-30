/**
 * End-to-end golden scenario through the real UI (PHASES Phase 11), driven
 * over the Chrome DevTools Protocol — no npm dependencies.
 *
 *   1. Start the app:  cd api && python -m uvicorn main:app --port 8080 --env-file ../.env
 *   2. Run:            node test/e2e.chrome.mjs [http://localhost:8080]
 *
 * Launches its own headless Chrome (set CHROME=/path/to/chrome if it isn't
 * at the default Windows location). Uses the typed-answer path, since a
 * headless browser has no microphone; TTS is switched off to keep it fast.
 */
import { openChrome, sleep } from "./cdp.mjs";

const BASE = process.argv[2] || "http://localhost:8080";
const page = await openChrome();
const { send, ev, $, text, stateOf, click, answer, check, jsErrors } = page;

try {
  await send("Runtime.enable");
  await send("Page.navigate", { url: BASE });
  await sleep(1500);
  await ev(`sessionStorage.clear(); location.reload()`).catch(() => {});
  await page.waitForScreen();

  check("welcome shows real logo", await ev(`return ${$(".hero-logo")}.naturalWidth > 0 && ${$(".emblem")}.naturalWidth > 0`));
  check("engine badge + disclosure moved behind 'About this build' (not on screen)", (await ev(`return !!document.querySelector('details.about-build .stt-badge') && !document.querySelector('details.about-build').open`)));
  check("welcome offers 3 languages", (await ev(`return document.querySelectorAll('.lang-card').length`)) === 3);
  await click('.lang-card[data-lang="en"]');
  await click(".tts"); // Read aloud off
  check("Read aloud toggle off", (await stateOf()).tts === false);
  check("profile q1 1/4, no Next button", (await text()).includes("1/4") && !(await text()).includes("Next"));

  let t0 = "";
  await answer("Ramesh Patil");
  check("auto-advanced to q2 after answer", (await text()).includes("2/4"));
  // Language switch mid-question keeps typed text and answers.
  await ev(`const i=${$(".answer")}; i.value='Shir'; i.dispatchEvent(new Event('input'))`);
  await click('.seg-btn[data-lang="hi"]');
  check("switch to Hindi re-renders question", (await text()).includes("गांव"));
  check("typed draft survives switch", (await ev(`return ${$(".answer")}.value`)) === "Shir");
  await click('.seg-btn[data-lang="en"]');
  await answer("China", 600);
  check("17.3 village: obvious non-place ('China') re-asked", (await text()).includes("doesn't look like a village") && (await text()).includes("2/4"));
  await answer("Shirpur");
  await answer("Indore", 600);
  check("17.2 district: non-Maharashtra rejected, 36 tappable districts shown", (await text()).includes("Maharashtra district") && (await ev(`const f=document.querySelector('.fallback'); return !f.hidden && f.querySelectorAll('.choice').length`)) === 36);
  await answer("Aurangabad", 2500);
  check("17.2 district: old name -> canonical", (await stateOf()).answers.district === "Chhatrapati Sambhajinagar");
  await click(".back");
  await answer("Dhulle"); // STT slip within edit distance
  check("17.2 district: near-miss accepted as Dhule", (await stateOf()).answers.district === "Dhule");
  await answer("12345", 600);
  check("mobile 12345 rejected, stays on 4/4", (await text()).includes("10 digits") && (await text()).includes("4/4"));
  await answer("nine eight double seven six five four three two one");
  check("P0: spoken phone number in words ('double seven') accepted", (await stateOf()).answers.mobile === "9877654321");
  check("profile done -> Home with 4 tiles", (await ev(`return document.querySelectorAll('.tile-btn').length`)) === 4);
  check("P1: Home tiles are a 2x2 grid", (await ev(`const r=[...document.querySelectorAll('.tile-btn')].map(b=>b.getBoundingClientRect()); return r[0].top===r[1].top && r[2].top===r[3].top && r[2].top>r[0].top && r[0].left===r[2].left`)));
  await click('.tile-btn[data-tile="schemes"]');
  t0 = await text();
  check("P2: Funds & Schemes asks for Farmer ID first, with demo placeholder", t0.includes("Enter your Farmer ID to see your schemes") && (await ev(`return ${$(".answer")}.placeholder`)).includes("MH-2026-104829") && !/aadhaar/i.test(t0));
  await answer("ab", 600);
  check("Farmer ID: format check rejects junk", (await text()).includes("letters and numbers"));
  await answer("mh-2026-104829");
  check("Farmer ID stored once -> land question", (await stateOf()).answers.farmer_id === "MH-2026-104829" && (await text()).includes("how much land"));

  await click(".sample", 800);
  const s1 = await stateOf();
  check("golden plots", JSON.stringify(s1.plots) === JSON.stringify([{ area_acres: 2, crop: "soybean", tenure: "own" }, { area_acres: 1, crop: "cotton", tenure: "rented" }]));
  check("loan 50000 + moneylender", s1.loan_amount === 50000 && s1.moneylender === true);
  // Speaking again appends; ✕ removes just that plot.
  await ev(`const t=${$("#landText")}; t.value="1 acre wheat"; t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))`);
  await sleep(500);
  check("speaking again appends a 3rd plot", (await stateOf()).plots.length === 3 && (await stateOf()).plots[2].crop === "wheat");
  await click(".plot:nth-child(3) .del");
  check("✕ removes that plot only", JSON.stringify((await stateOf()).plots) === JSON.stringify(s1.plots));
  await ev(`document.querySelectorAll('.plot .area').forEach(i=>{i.value='0'; i.dispatchEvent(new Event('input'))})`);
  check("Continue disabled with no area > 0", await ev(`return ${$(".confirm")}.disabled`));
  await ev(`const a=document.querySelectorAll('.plot .area'); a[0].value='2'; a[1].value='1'; a.forEach(i=>i.dispatchEvent(new Event('input')))`);
  await click(".confirm");
  let t = await text();
  check("summary: name + 3 acres", t.includes("Ramesh Patil") && t.includes("3 acres"));
  check("saving ₹16,000", t.includes("₹16,000"));
  check("3 schemes eligible", (t.match(/You qualify/g) || []).length === 3);
  check("PMFBY 2% / 5%", t.includes("Soybean: 2%") && t.includes("Cotton: 5%"));

  // Maharashtra govt cards (forms.json -> govt_integration_maharashtra).
  check("Farmer ID shown as 'format checked only', never 'Verified'", t.includes("Farmer ID: MH-2026-104829 (format checked only)") && !/verified/i.test(t.replace("format checked only", "")));
  check("ID given -> no 'missing Farmer ID' card", !t.includes("AgriStack enrolment camp"));
  check("P2: fertiliser guide no longer on Funds & Schemes", !(await ev(`return !!document.querySelector('.fert-card')`)));
  check("MahaDBT card with use-for text + portal link", t.includes("spray pumps") && (await ev(`return !!document.querySelector('a[href="https://mahadbt.maharashtra.gov.in/login/login"]')`)));
  check("pesticide card no longer auto-appears on Results", !t.includes("written prescription"));
  // Pesticides now live behind their own Home tile, unchanged.
  await click(".home-btn");
  await click('.tile-btn[data-tile="pesticides"]');
  t = await text();
  check("Pesticides tile: explanation, carry-to, requirement note with farmer's details",
    t.includes("written prescription") && t.includes("Krishi Sevak") && t.includes("Note to carry") && (await ev(`return ${$(".note-box")}.innerText.includes("Ramesh Patil")`)));
  check("P2: Pesticides tile has the fertiliser bags + cost + guide button", (await ev(`return [...document.querySelectorAll('.fert-card .tile b')].map(b=>b.textContent).join('/')`)) === "2/3/1.5" && t.includes("₹4,534") && (await ev(`return !!document.querySelector('.fert-card .fert')`)));
  check("no pesticide 'book' action anywhere", !/\bbook\b/i.test(await ev(`return [...document.querySelectorAll('button, a.primary')].map(b=>b.innerText).join(' ')`)));
  await click(".back");
  await click('.tile-btn[data-tile="schemes"]');
  check("Funds & Schemes tile -> straight to results once land is known", (await stateOf()).screen === "results");
  await click('.open[data-id="kcc"]');
  await click(".startapp");
  t = await text();
  check("skim: 12 details, 5 missing", t.includes("needs 12 details") && t.includes("still need 5"));
  await click(".go");
  await answer("Shankar Patil");
  await answer("17", 600);
  check("age 17 rejected", (await text()).includes("18 and 100"));
  await answer("45");
  await answer("Gat 112");
  await answer("SBI Shirpur");
  await click('.choice[data-opt="no"]', 2000);
  check("review reached after choice tap", (await text()).includes("Check your details"));
  check("Make draft enabled", !(await ev(`return ${$(".draft")}.disabled`)));
  await ev(`const i=document.querySelector('input[data-f=father_husband_name]'); i.value=''; i.dispatchEvent(new Event('input'))`);
  check("empty field disables Make draft", await ev(`return ${$(".draft")}.disabled`));
  await ev(`const i=document.querySelector('input[data-f=father_husband_name]'); i.value='Shankar Patil'; i.dispatchEvent(new Event('input'))`);
  await click(".draft");
  t = await text();
  check("draft: nothing-submitted notice", t.includes("Nothing has been submitted"));
  check("draft: land record + tenancy + photos", t.includes("7/12") && t.includes("Tenancy") && t.includes("photos"));
  check("draft: WhatsApp link", (await ev(`return ${$(".whatsapp")}.href`)).startsWith("https://wa.me/?text="));
  check("WhatsApp text carries the draft", decodeURIComponent((await ev(`return ${$(".whatsapp")}.href`)).split("text=")[1]).includes("Father's/Husband's name: Shankar Patil"));
  await click(".copy");
  check("Copy: copied, or draft selected for manual copy", (await text()).includes("Copied!") || (await ev(`return getSelection().toString().includes("KhetVaani")`)));
  await click('.seg-btn[data-lang="mr"]');
  t = await text();
  check("Marathi draft keeps data + beta note", t.includes("Ramesh Patil") && t.includes("मसुदा") && t.includes("बीटा"));
  await click('.seg-btn[data-lang="en"]');

  await click(".others");
  await click('.open[data-id="pm_kisan"]');
  await click(".startapp");
  check("2nd scheme reuses answers (PM-KISAN needs 2)", (await text()).includes("still need 2"));
  await click(".home-btn");
  await click('.tile-btn[data-tile="pesticides"]');
  await click(".fert");
  t = await text();
  check("fertiliser ₹4,534", t.includes("₹4,534"));
  const plotTiles = await ev(`return [...document.querySelectorAll('.card:not(.total) .tiles')].map(t=>[...t.querySelectorAll('b')].map(b=>b.textContent).join('/'))`);
  check("fertiliser per plot: soybean 0.5/2/1, cotton 2/1/1", JSON.stringify(plotTiles) === JSON.stringify(["0.5/2/1", "2/1/1"]));
  check("fertiliser: no MOP price, Soil Health link", t.includes("MOP is not priced") && (await ev(`return ${$('a[href="https://soilhealth.dac.gov.in"]')}?.target === "_blank"`)));
  check("fertiliser totals 2 / 3 / 1.5", (await ev(`return [...document.querySelectorAll('.total .tile b')].map(b=>b.textContent).join('/')`)) === "2/3/1.5");

  // Whole core flow again in Marathi.
  await click(".restart");
  const cleared = await stateOf();
  check("start over clears everything, back to Welcome",
    cleared.screen === "welcome" && Object.keys(cleared.answers).length === 0 && cleared.plots.length === 0 &&
    cleared.loan_amount === null && !cleared.moneylender && cleared.landText === "" && Object.keys(cleared.draft).length === 0 &&
    (await ev(`return document.querySelectorAll('.lang-card').length`)) === 3);
  check("nothing in localStorage or cookies", (await ev(`return localStorage.length === 0 && document.cookie === ""`)));
  await click('.lang-card[data-lang="mr"]');
  check("Marathi question", (await text()).includes("तुमचे नाव"));
  await answer("रमेश पाटील");
  await answer("शिरपूर");
  await answer("धुळे");
  await answer("९८७६५४३२१०");
  check("Devanagari digits accepted for mobile", (await stateOf()).answers.mobile === "9876543210");
  await click('.tile-btn[data-tile="schemes"]');
  await click(".extra"); // "I don't have a Farmer ID yet"
  await click(".sample", 800);
  check("Marathi sample -> same plots", JSON.stringify((await stateOf()).plots) === JSON.stringify(s1.plots));
  await click(".confirm");
  t = await text();
  check("Marathi results: 3 eligible", (t.match(/तुम्ही पात्र आहात/g) || []).length === 3);
  check("Marathi crop labels", t.includes("कापूस"));
  check("no Farmer ID -> 'missing Farmer ID' card with registration link", (await ev(`return !!document.querySelector('.farmer-id a[href="https://mhfr.agristack.gov.in"]')`)));

  // Same golden sentence in Hindi through the UI.
  const marathiState = await stateOf();
  await click(".restart");
  await click('.lang-card[data-lang="hi"]');
  await answer("रमेश पाटिल");
  await answer("शिरपुर");
  await answer("धुले");
  await answer("नौ आठ सात छह पांच चार तीन दो एक शून्य");
  check("P0: Hindi number words for mobile accepted", (await stateOf()).answers.mobile === "9876543210");
  await click('.tile-btn[data-tile="schemes"]');
  await answer("MH-2026-104829");
  await click(".sample", 800);
  check("Hindi sample -> same plots", JSON.stringify((await stateOf()).plots) === JSON.stringify(s1.plots));
  await click(".confirm");
  check("Hindi results: 3 eligible", ((await text()).match(/आप पात्र हैं/g) || []).length === 3);
  // Restore the Marathi farmer for the tenant-only check below.
  await ev(`sessionStorage.setItem('khetvaani_state', ${JSON.stringify(JSON.stringify(marathiState))}); location.reload()`).catch(() => {});
  await page.waitForScreen();

  // Tenant-only farmer: PM-KISAN not eligible, with a reason.
  await click(".edit-land");
  await ev(`document.querySelectorAll('.plot .tenure').forEach(s=>{s.value='rented'; s.dispatchEvent(new Event('change'))})`);
  await click(".confirm");
  check("tenant-only: PM-KISAN not eligible", (await ev(`return document.querySelectorAll('.pill.no').length`)) === 1);

  // Skim counts a never-given profile/land value (no loan amount) as missing, and asks it.
  await ev(`const s=JSON.parse(sessionStorage.getItem('khetvaani_state')); Object.assign(s,{lang:'en',screen:'skim',scheme:'kcc',loan_amount:null,answers:{name:'R',village:'V',district:'D',mobile:'9876543210'}}); sessionStorage.setItem('khetvaani_state',JSON.stringify(s)); location.reload()`).catch(() => {});
  await page.waitForScreen();
  t = await text();
  check("skim without loan: 6 missing incl. loan amount", t.includes("still need 6") && t.includes("Loan amount needed"));
  await click(".go");
  await answer("Shankar");
  await answer("45");
  check("loan amount asked as a question (form order)", (await text()).includes("Loan amount needed"));
  await answer("50000");
  await answer("Gat 1");
  await answer("SBI");
  await click('.choice[data-opt="no"]', 2000);
  check("loan answer reaches review", (await stateOf()).loan_amount === 50000 && (await text()).includes("Check your details"));
  // Loan above ₹5 lakh: warning banner even though the loan field is read-only; draft still allowed.
  await ev(`const s=JSON.parse(sessionStorage.getItem('khetvaani_state')); s.loan_amount=600000; sessionStorage.setItem('khetvaani_state',JSON.stringify(s)); location.reload()`).catch(() => {});
  await page.waitForScreen();
  check("₹5 lakh warning banner on read-only loan", (await ev(`return !${$(".warn-banner")}.hidden && ${$(".warn-banner")}.textContent.includes("5 lakh")`)) && !(await ev(`return !!document.querySelector('input[data-f=loan_amount]')`)));
  check("warning doesn't block Make draft", !(await ev(`return ${$(".draft")}.disabled`)));
  await click(".readback");
  check("Read it back respects Read aloud off", (await ev(`return !${$("#toast")}.hidden`)));
  // Phase 9 check: each screen re-renders in all three languages with different text.
  for (const screen of ["profile", "home", "farmerid", "land", "results", "scheme", "skim", "review", "draft", "fertiliser", "pesticides", "newfarmer", "nfqa", "weather"]) {
    const seen = [];
    for (const lang of ["en", "hi", "mr"]) {
      await ev(`const s=JSON.parse(sessionStorage.getItem('khetvaani_state')); Object.assign(s,{lang:${JSON.stringify(lang)},screen:${JSON.stringify(screen)},scheme:'kcc'}); s.answers.farmer_id = s.answers.farmer_id || 'MH-1'; if (${JSON.stringify(screen)}==='profile') s.answers={}; sessionStorage.setItem('khetvaani_state',JSON.stringify(s)); location.reload()`).catch(() => {});
      await page.waitForScreen();
      seen.push(await ev(`return document.querySelector('.screen:not(.header-wrap)').innerText`));
    }
    check(`${screen}: en/hi/mr all differ`, new Set(seen).size === 3);
  }
  check("no JS errors", jsErrors.length === 0);
  if (jsErrors.length) console.log(jsErrors.join("\n"));
} catch (e) {
  console.log("FAIL  crashed:", e.message);
  page.results.failures++;
} finally {
  await page.close();
}
const failures = page.results.failures;
console.log(`\n${failures === 0 ? "ALL E2E CHECKS PASSED" : `${failures} E2E CHECK(S) FAILED`}`);
process.exit(failures ? 1 : 0);

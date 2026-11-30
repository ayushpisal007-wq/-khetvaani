/**
 * PHASES Phase 12 audit (PRD section 12, non-functional), on a 360px phone:
 *  - tap targets >= 48px (inline links inside sentences exempt, per WCAG)
 *  - text >= 16px, questions >= 20px
 *  - text contrast >= 4.5:1 (3:1 for large text)
 *  - first screen interactive < 3s on throttled 4G + 4x slower CPU, cold cache
 *
 * Run with the app on :8080:  node test/polish.chrome.mjs [http://localhost:8080]
 */
import { openChrome, sleep } from "./cdp.mjs";

const BASE = process.argv[2] || "http://localhost:8080";
const page = await openChrome({ port: 9335 });
const { send, ev, check, loadState } = page;

const PLOTS = [{ area_acres: 2, crop: "soybean", tenure: "own" }, { area_acres: 1, crop: "cotton", tenure: "rented" }];
const ANSWERS = { farmer_id: "MH-2026-104829", name: "Ramesh Patil", village: "Shirpur", district: "Dhule", mobile: "9876543210", father_husband_name: "S", age: "45", survey_gat_numbers: "1", bank_and_branch: "SBI", kcc_loan_elsewhere: "no" };
const stateFor = (screen, lang) => ({ lang, tts: false, screen, scheme: "kcc", askTotal: 0, draft: {}, plots: PLOTS, loan_amount: 50000, moneylender: true, landText: "", answers: screen === "profile" ? {} : ANSWERS });

// Runs in the page: returns a list of problems on the current screen.
const AUDIT = `
  const lum = (c) => { const m = c.match(/[\\d.]+/g).map(Number); const [r,g,b] = m.slice(0,3).map(v => { v/=255; return v <= .03928 ? v/12.92 : ((v+.055)/1.055)**2.4; }); return { L: .2126*r + .7152*g + .0722*b, a: m[3] ?? 1 }; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage.includes('gradient')) { const m = cs.backgroundImage.match(/rgba?\\([^)]+\\)/); if (m) return m[0]; } const b = cs.backgroundColor; if (lum(b).a > 0.5) return b; } return 'rgb(255,255,255)'; };
  const ratio = (a, b) => { const [x, y] = [lum(a).L, lum(b).L].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]'); };
  const name = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' "' + (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 24) + '"';
  const problems = [];
  for (const el of document.querySelectorAll('button, a, input, select, textarea, label.switch')) {
    if (!visible(el) || el.closest('label.switch') && el.tagName === 'INPUT') continue;
    const inlineLink = el.tagName === 'A' && el.closest('p, li') && !el.classList.contains('primary');
    const r = el.getBoundingClientRect();
    if (!inlineLink && (r.height < 47.5 || r.width < 47.5)) problems.push('tap ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + name(el));
  }
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || ['SCRIPT','STYLE','svg','path','OPTION'].includes(el.tagName)) continue;
    const ownText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!ownText) continue;
    const cs = getComputedStyle(el), size = parseFloat(cs.fontSize);
    if (size < 15.5) problems.push('font ' + size + 'px ' + name(el));
    if (el.matches('.q') && size < 20) problems.push('question ' + size + 'px ' + name(el));
    const large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    const cr = ratio(cs.color, bgOf(el));
    if (cr < (large ? 3 : 4.5)) problems.push('contrast ' + cr.toFixed(2) + ' ' + name(el));
  }
  // Nothing may stick out past the screen edge (clipped header controls, etc.).
  for (const el of document.querySelectorAll('#app *')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 0.5 && !el.closest('.draft-text')) problems.push('overflow right ' + Math.round(r.right - innerWidth) + 'px ' + name(el));
  }
  return [...new Set(problems)];`;

try {
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 760, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: BASE });
  await sleep(1200);

  const screens = ["welcome", "profile", "home", "farmerid", "land", "results", "scheme", "skim", "review", "draft", "fertiliser", "pesticides", "newfarmer", "nfqa", "weather", "about"];
  for (const width of [360, 480]) {
  await send("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 2, mobile: true });
  for (const lang of ["en", "hi", "mr"]) {
    for (const screen of screens) {
      await loadState(BASE, stateFor(screen, lang));
      await sleep(400);
      const problems = await ev(AUDIT);
      check(`${width}px ${lang}/${screen}: tap targets, text size, contrast, overflow`, problems.length === 0);
      problems.forEach((p) => console.log("      " + p));
    }
  }
  }

  // First screen interactive on throttled 4G (cold cache).
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  await send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await ev(`sessionStorage.clear(); localStorage.clear()`); // a first-time visitor, not a returning farmer
  const t0 = Date.now();
  await send("Page.navigate", { url: BASE });
  let ms = null;
  while (Date.now() - t0 < 15000) {
    const ready = await ev(`return !!document.querySelector('.lang-card') && document.querySelector('.hero-logo').complete`).catch(() => false);
    if (ready) { ms = Date.now() - t0; break; }
    await sleep(50);
  }
  console.log(`      first screen interactive on slow 4G + 4x CPU: ${ms ?? ">15000"} ms`);
  check("first screen interactive < 3s on 4G", ms !== null && ms < 3000);
} catch (e) {
  console.log("FAIL  crashed:", e.message);
  page.results.failures++;
} finally {
  await page.close();
}
const failures = page.results.failures;
console.log(`\n${failures === 0 ? "ALL POLISH CHECKS PASSED" : `${failures} POLISH CHECK(S) FAILED`}`);
process.exit(failures ? 1 : 0);

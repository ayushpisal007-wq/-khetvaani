/**
 * PHASES Phase 11 checks the main e2e can't cover (it runs with no mic):
 *  - speech server down mid-flow (as if the api container were stopped)
 *  - mobile 12345 reaching Review keeps "Make draft" disabled
 *  - yes/no voice words (Farmer ID + land confirm) in en/hi/mr
 *
 * Run with the app on :8080:  node test/e2e.phase11.chrome.mjs [http://localhost:8080]
 * Chrome's fake microphone plays a generated clip — 1s silence, 1.5s tone,
 * then silence — so "someone speaks, then goes quiet" happens the same way
 * every run and the hands-free auto-stop is exercised without any tap.
 */
import { writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openChrome, sleep } from "./cdp.mjs";

function speechLikeWav() {
  const rate = 16000, secs = 8, n = rate * secs;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const v = t >= 1 && t < 2.5 ? Math.sin(2 * Math.PI * 220 * t) * 0.5 : 0;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  const path = join(tmpdir(), "kv-speech-like.wav");
  writeFileSync(path, buf);
  return path;
}

const BASE = process.argv[2] || "http://localhost:8080";
const page = await openChrome({ port: 9334, flags: [
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  `--use-file-for-fake-audio-capture=${speechLikeWav()}%noloop`,
] });
const { send, ev, $, text, stateOf, click, answer, check, jsErrors, loadState } = page;

const GOLDEN_PLOTS = [{ area_acres: 2, crop: "soybean", tenure: "own" }, { area_acres: 1, crop: "cotton", tenure: "rented" }];
const base = (extra) => ({ lang: "en", tts: false, scheme: "kcc", askTotal: 0, draft: {}, plots: GOLDEN_PLOTS, loan_amount: 50000, moneylender: true, landText: "", ...extra });

try {
  await send("Runtime.enable");
  await send("Page.navigate", { url: BASE });
  await sleep(1000);

  // --- Speech server down mid-flow ---------------------------------------
  // The server says STT is ready, then every /api/stt request is refused —
  // exactly what the browser sees when the api container is stopped.
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/stt-provider*" }, { urlPattern: "*/api/stt" }] });
  page.on(async (d) => {
    if (d.method !== "Fetch.requestPaused") return;
    const { requestId, request } = d.params;
    if (request.url.includes("/api/stt-provider")) {
      await send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from('{"provider":"wispr","ready":true}').toString("base64") });
    } else {
      await send("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
    }
  });
  await loadState(BASE, base({ screen: "profile", answers: { name: "Ramesh Patil", village: "Shirpur" } }));
  check("district question auto-listening", (await ev(`return ${$(".ask")}.dataset.state`)) === "listening");
  // Tone then silence -> auto-stop (no tap) -> upload -> connection refused.
  let t = "";
  for (let i = 0; i < 40 && !t.includes("could not be reached"); i++) { await sleep(250); t = await text(); }
  check("hands-free: stopped by itself after the speaker went quiet", (await ev(`return ${$(".ask")}.dataset.state`)) === "idle");
  check("api down: fallback message shown", t.includes("could not be reached"));
  check("api down: no crash, earlier answers kept", (await stateOf()).answers.name === "Ramesh Patil" && (await stateOf()).answers.village === "Shirpur");
  await answer("Dhule");
  check("api down: typing still advances", (await text()).includes("4/4") && (await stateOf()).answers.district === "Dhule");
  await send("Fetch.disable");

  // --- Mobile 12345 reaching Review ----------------------------------------
  await loadState(BASE, base({ screen: "review", answers: { name: "R", village: "V", district: "D", mobile: "12345", father_husband_name: "S", age: "45", survey_gat_numbers: "1", bank_and_branch: "SBI", kcc_loan_elsewhere: "no" } }));
  check("review: bad mobile becomes editable", await ev(`return !!document.querySelector('input[data-f=mobile]')`));
  check("review: mobile 12345 -> Make draft disabled", await ev(`return ${$(".draft")}.disabled`));
  check("review: reason shown", (await text()).includes("10 digits"));
  await ev(`const i=document.querySelector('input[data-f=mobile]'); i.value='9876543210'; i.dispatchEvent(new Event('input'))`);
  check("review: fixed mobile enables Make draft", !(await ev(`return ${$(".draft")}.disabled`)));

  // --- Yes/No voice words (Farmer ID, land confirm) -------------------------
  const yn = await ev(`
    const { matchChoice } = await import('/js/voice.js');
    const said = ["yes", "Haan ji", "हाँ", "हां", "हो", "होय", "no", "nahi", "नहीं", "नाही", "I don't know", "nominee"];
    return said.map((s) => matchChoice(s, ["yes", "no"], (o) => o));`);
  check("yes/no words in en/hi/mr", JSON.stringify(yn) === JSON.stringify(["yes", "yes", "yes", "yes", "yes", "yes", "no", "no", "no", "no", null, null]));

  check("no JS errors", jsErrors.length === 0);
  if (jsErrors.length) console.log(jsErrors.join("\n"));
} catch (e) {
  console.log("FAIL  crashed:", e.message);
  page.results.failures++;
} finally {
  await page.close();
}
const failures = page.results.failures;
console.log(`\n${failures === 0 ? "ALL PHASE 11 CHECKS PASSED" : `${failures} PHASE 11 CHECK(S) FAILED`}`);
process.exit(failures ? 1 : 0);

/**
 * Tiny Chrome DevTools Protocol harness shared by the e2e tests (no npm deps).
 * Launches an isolated headless Chrome and returns page helpers.
 */
import { spawn } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openChrome({ port = 9333, flags = [] } = {}) {
  const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const profile = mkdtempSync(join(tmpdir(), "kv-e2e-"));
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=480,1000", ...flags, "about:blank"], { stdio: "ignore" });

  let tabs;
  for (let i = 0; i < 100 && !tabs; i++) {
    await sleep(200);
    tabs = await fetch(`http://localhost:${port}/json`).then((r) => r.json()).catch(() => null);
  }
  if (!tabs) throw new Error(`Chrome did not open its debugging port ${port} (is CHROME set correctly?)`);
  const ws = new WebSocket(tabs.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = {};
  const jsErrors = [];
  const listeners = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; }
    if (d.method === "Runtime.exceptionThrown") jsErrors.push(d.params.exceptionDetails.exception?.description);
    listeners.forEach((fn) => fn(d));
  };
  const send = (method, params = {}) => new Promise((r) => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(`${expr} => ${r.result.exceptionDetails.exception?.description}`);
    return r.result.result.value;
  };
  const $ = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const results = { failures: 0 };
  const page = {
    send, ev, $, jsErrors, results,
    on: (fn) => listeners.push(fn),
    text: () => ev(`return document.getElementById('app').innerText`),
    stateOf: () => ev(`return JSON.parse(sessionStorage.getItem('khetvaani_state'))`),
    click: async (s, wait = 400) => { await ev(`${$(s)}.click()`); await sleep(wait); },
    // Typed answer + Enter, then wait out the "✓ got it" pause so the next question is up.
    answer: async (v, wait = 2000) => {
      await ev(`const i=${$(".answer")}; i.value=${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))`);
      await sleep(wait);
    },
    check: (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) results.failures++; },
    // Load the app with a given session state (skips re-typing earlier steps).
    loadState: async (base, st) => {
      await ev(`sessionStorage.setItem('khetvaani_state', ${JSON.stringify(JSON.stringify(st))}); location.href=${JSON.stringify(base)}`).catch(() => {});
      await page.waitForScreen();
    },
    // After a navigation/reload: wait for the app to render a screen, not a fixed delay.
    waitForScreen: async () => {
      await sleep(300);
      for (let i = 0; i < 100; i++) {
        if (await ev(`return !!document.querySelector('#app .screen:not(.header-wrap)')`).catch(() => false)) break;
        await sleep(100);
      }
      await sleep(300);
    },
    close: async () => {
      ws.close();
      chrome.kill();
      await sleep(500);
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
    },
  };
  return page;
}

/**
 * Shared voice engine (PRD F2 / PHASES Phase 1). Screens never touch the
 * mic or speechSynthesis directly — they call listen() and speak().
 *
 * Speech-to-text goes through our /api/stt proxy (Wispr Flow, key held
 * server-side). Until a key is configured the server says so via
 * /api/stt-provider and we fall back to Chrome's built-in SpeechRecognition.
 * Both paths stop by themselves when the speaker goes quiet, so the
 * question flow needs no "Stop" or "Next" tap.
 */

let serverReady = null; // null = not checked yet
let serverProvider = null;
export async function checkServerStt() {
  try {
    const res = await fetch("/api/stt-provider");
    const body = res.ok ? await res.json() : {};
    serverReady = body.ready === true;
    serverProvider = body.provider || null;
  } catch {
    serverReady = false;
  }
  return serverReady;
}

/** Which engine transcribes speech right now: "openai" | "wispr" | "browser" | "none". */
export const sttEngine = () => (serverReady ? serverProvider : BrowserRecognition ? "browser" : "none");

const BrowserRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const usingBrowserStt = () => serverReady === false && !!BrowserRecognition;

const LOCALE = { hi: "hi-IN", en: "en-IN", mr: "mr-IN" };

// ---------- TTS ----------
let currentSpeech = null;
// The header's "Read aloud" switch, enforced here — the only place speech is produced —
// so no screen can speak with it off. `force` is for an explicit Listen tap.
let ttsEnabled = true;
export function setTtsEnabled(on) {
  ttsEnabled = !!on;
  if (!ttsEnabled) stopSpeaking();
}

export function stopSpeaking() {
  currentSpeech?.cancel();
  currentSpeech = null;
  window.speechSynthesis?.cancel();
}

const findVoice = (voices, lang) => voices.find((v) => v.lang.replace("_", "-").toLowerCase().startsWith(lang));

/**
 * Speaks text, then calls onDone (also on error / no voice). Returns false
 * when the device has voices but none for this language, so the caller can
 * show the text prominently instead. Marathi falls back to a Hindi voice
 * (same script) because few devices ship a Marathi one.
 */
export function speak(text, lang, onDone = () => {}, { force = false } = {}) {
  stopSpeaking();
  if (!window.speechSynthesis || !text || (!ttsEnabled && !force)) {
    setTimeout(onDone, 0);
    return true;
  }
  const voices = speechSynthesis.getVoices();
  const voice = findVoice(voices, lang) || (lang === "mr" ? findVoice(voices, "hi") : null);
  // Chrome loads voices lazily; an empty list means "unknown", so still try.
  if (voices.length && !voice) {
    setTimeout(onDone, 0);
    return false;
  }
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    onDone();
  };
  // Chrome sometimes never fires onend (and blocks speech before the first
  // tap), so a length-based timeout keeps the flow moving regardless.
  const timer = setTimeout(finish, 1500 + text.length * 110);
  const u = new SpeechSynthesisUtterance(text);
  u.lang = voice?.lang || LOCALE[lang];
  if (voice) u.voice = voice;
  u.onend = finish;
  u.onerror = finish;
  currentSpeech = { cancel: () => { finished = true; clearTimeout(timer); } };
  speechSynthesis.speak(u);
  return true;
}

// ---------- STT ----------
/**
 * Starts listening right away and stops on its own after `silenceMs` of
 * quiet following speech (or `maxWaitMs` with no speech at all).
 * @returns {{ stop: () => void, cancel: () => void,
 *   result: Promise<{text: string} | {error: 'mic_denied'|'nothing_heard'|'stt_down'|'no_mic_support'} | {cancelled: true}>}}
 */
export function listen({ lang, silenceMs = 1500, maxWaitMs = 8000, onInterim = () => {}, onState = () => {} }) {
  if (serverReady) return listenViaServer({ lang, silenceMs, maxWaitMs, onState });
  if (BrowserRecognition) return listenViaBrowser({ lang, silenceMs, maxWaitMs, onInterim });
  return { stop() {}, cancel() {}, result: Promise.resolve({ error: "no_mic_support" }) };
}

function listenViaBrowser({ lang, silenceMs, maxWaitMs, onInterim }) {
  const rec = new BrowserRecognition();
  rec.lang = LOCALE[lang];
  console.debug("[KhetVaani STT] browser recognition, lang=%s", rec.lang);
  rec.continuous = true;
  rec.interimResults = true;
  let text = "";
  let error = null;
  let cancelled = false;
  let silenceTimer;
  const startTimer = setTimeout(() => rec.stop(), maxWaitMs);

  const result = new Promise((resolve) => {
    rec.onresult = (e) => {
      clearTimeout(startTimer);
      text = Array.from(e.results, (r) => r[0].transcript).join(" ").replace(/\s+/g, " ").trim();
      onInterim(text);
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => rec.stop(), silenceMs);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") error = "mic_denied";
      else if (e.error === "network") error = "stt_down";
    };
    rec.onend = () => {
      clearTimeout(startTimer);
      clearTimeout(silenceTimer);
      if (cancelled) resolve({ cancelled: true });
      else if (text) resolve({ text });
      else resolve({ error: error || "nothing_heard" });
    };
  });
  try {
    rec.start();
  } catch {
    return { stop() {}, cancel() {}, result: Promise.resolve({ error: "mic_denied" }) };
  }
  return {
    stop: () => rec.stop(),
    cancel: () => { cancelled = true; rec.abort(); },
    result,
  };
}

function listenViaServer({ lang, silenceMs, maxWaitMs, onState }) {
  let recorder = null;
  let cancelled = false;
  let stopRequested = false; // a tap on Stop before the mic finished opening must still count
  const stop = () => {
    stopRequested = true;
    if (recorder?.state === "recording") recorder.stop();
  };

  const result = (async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return { error: "no_mic_support" };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return { error: "mic_denied" };
    }
    if (cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      return { cancelled: true };
    }
    // Simple voice-activity detection: loudness above a floor counts as speech.
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    // shortcut: fixed RMS threshold, may need tuning per mic; upgrade to adaptive noise floor if it misfires.
    const SPEECH_RMS = 0.02;

    recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => (recorder.onstop = r));
    recorder.start();
    if (stopRequested) recorder.stop();

    let spoke = false;
    const started = performance.now();
    let lastLoud = started;
    const poll = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
      const now = performance.now();
      if (rms > SPEECH_RMS) { spoke = true; lastLoud = now; }
      if ((spoke && now - lastLoud > silenceMs) || (!spoke && now - started > maxWaitMs) || now - started > 60000) stop();
    }, 100);

    await stopped;
    clearInterval(poll);
    stream.getTracks().forEach((t) => t.stop());
    ctx.close();
    if (cancelled) return { cancelled: true };
    if (!spoke) return { error: "nothing_heard" };

    onState("transcribing");
    const type = recorder.mimeType || "audio/webm";
    const form = new FormData();
    form.append("audio", new Blob(chunks, { type }), type.includes("mp4") ? "recording.mp4" : "recording.webm");
    form.append("lang", lang);
    console.debug("[KhetVaani STT] sending to /api/stt, lang=%s", lang);
    try {
      const res = await fetch("/api/stt", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (cancelled) return { cancelled: true };
      if (res.ok && body.text?.trim()) return { text: body.text.trim() };
      if (res.ok || body.detail === "nothing_heard") return { error: "nothing_heard" };
      return { error: "stt_down" };
    } catch {
      return { error: "stt_down" };
    }
  })();

  return { stop, cancel: () => { cancelled = true; stop(); }, result };
}

// ---------- choice matching ----------
// Spoken words that pick each option, in all three languages.
const OPTION_WORDS = {
  yes: ["yes", "yeah", "yep", "haan", "ha", "ji", "हां", "हाँ", "हा", "जी", "हो", "होय", "सही", "बरोबर", "ठीक", "right", "correct", "ok", "okay"],
  no: ["no", "nope", "nahi", "नहीं", "नही", "ना", "नाही", "नको", "गलत", "चूक", "wrong"],
  male: ["male", "man", "पुरुष", "आदमी", "मर्द"],
  female: ["female", "woman", "महिला", "स्त्री", "औरत"],
  general: ["general", "open", "सामान्य", "जनरल", "खुला", "खुल्ला"],
  obc: ["obc", "ओबीसी", "ओ बी सी"],
  sc: ["sc", "एससी", "एस सी", "अनुसूचित जाति", "अनुसूचित जाती"],
  st: ["st", "एसटी", "एस टी", "अनुसूचित जनजाति", "अनुसूचित जमाती"],
};

/** Matches a spoken/typed answer to one of `options` by whole word or phrase. */
export function matchChoice(text, options, labelFor) {
  const said = String(text || "").toLowerCase().trim();
  if (!said) return null;
  const words = said.split(/[\s,.।!?]+/).filter(Boolean);
  const hits = (w) => {
    w = w.toLowerCase();
    return w.includes(" ") ? said.includes(w) : words.includes(w);
  };
  return options.find((o) => [o, ...[].concat(labelFor(o)), ...(OPTION_WORDS[o] || [])].some(hits)) || null;
}

"""
KhetVaani's only backend service (PRD section 11): a thin proxy that holds
the speech-to-text API key server-side (it must never reach the browser).

STT is provider-agnostic, chosen by STT_PROVIDER:
  - "openai" (default): OpenAI transcription. The team has no Wispr Flow key,
    so this is the engine the app actually ships with.
  - "wispr": Wispr Flow REST API — fully implemented below, enable it by
    setting STT_PROVIDER=wispr and WISPR_API_KEY.

Confirmed directly against Wispr Flow's published REST API docs
(api-docs.wisprflow.ai/rest_api_transcribe) on 2026-11-29:
  - Endpoint:  POST https://platform-api.wisprflow.ai/api/v1/dash/api
  - Auth:      Authorization: Bearer <WISPR_API_KEY>
  - Body:      JSON {"audio": "<base64 16kHz mono WAV>", "language": [<code>]}
  - Limits:    25MB or 6 minutes of audio
  - Response:  {"id", "text", "detected_language", "total_time", "generated_tokens"}

Browsers record WebM/Opus (Chrome) or MP4 (Safari) — never 16kHz WAV — so
every upload is converted with ffmpeg before it goes anywhere near Wispr.

Endpoints (matches the table in PRD section 11):
  POST /api/stt   — multipart: audio (blob), lang (hi|en|mr) -> {"text": ...}
  GET  /api/weather?lat=&lon=  (or ?q=village,district) — trimmed OpenWeatherMap forecast
  GET  /healthz   — Docker health check
"""

import base64
import logging
import os
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone

from pathlib import Path

import httpx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

WISPR_ENDPOINT = "https://platform-api.wisprflow.ai/api/v1/dash/api"
OPENAI_ENDPOINT = "https://api.openai.com/v1/audio/transcriptions"
# whisper-1 honours the `language` hint strictly; gpt-4o-mini-transcribe ignored it on short
# clips in testing (a spoken "Ayush" came back as "Ayuş" with language=en/hi/mr alike).
OPENAI_MODEL = os.environ.get("OPENAI_STT_MODEL", "whisper-1")
DEFAULT_MAX_AUDIO_SECONDS = 70  # PRD: "one long utterance" for land capture; generous headroom over that

log = logging.getLogger("uvicorn.error")
app = FastAPI(title="KhetVaani API")

allowed_origin = os.environ.get("ALLOWED_ORIGIN", "*")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[allowed_origin],
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)


def get_provider() -> str:
    return os.environ.get("STT_PROVIDER", "openai").lower()


log.info("STT provider: %s", get_provider())


def get_provider_key() -> str | None:
    env = "OPENAI_API_KEY" if get_provider() == "openai" else "WISPR_API_KEY"
    key = os.environ.get(env, "")
    # The .env.example placeholders count as "not set".
    return key if key and not key.startswith("your-") else None


def get_max_audio_seconds() -> int:
    try:
        return int(os.environ.get("MAX_AUDIO_SECONDS", DEFAULT_MAX_AUDIO_SECONDS))
    except ValueError:
        return DEFAULT_MAX_AUDIO_SECONDS


def probe_duration_seconds(path: str) -> float | None:
    try:
        result = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                path,
            ],
            capture_output=True, text=True, check=True,
        )
    except FileNotFoundError:
        # shortcut: no ffprobe on this machine (local dev outside Docker) so the
        # length check is skipped; the Docker image always has ffmpeg.
        return None
    return float(result.stdout.strip())


def convert_to_16k_wav(input_path: str, output_path: str) -> None:
    # -ac 1: mono, -ar 16000: 16kHz, matching Wispr's required format exactly.
    subprocess.run(
        ["ffmpeg", "-y", "-i", input_path, "-ac", "1", "-ar", "16000", output_path],
        capture_output=True, check=True,
    )


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.get("/api/stt-provider")
def stt_provider():
    # Lets the browser fall back to its own speech recognition when no key is set yet.
    return {"provider": get_provider(), "ready": get_provider_key() is not None}


@app.post("/api/stt")
async def speech_to_text(audio: UploadFile = File(...), lang: str = Form("hi")):
    if lang not in ("hi", "en", "mr"):
        raise HTTPException(status_code=400, detail="lang must be 'hi', 'en' or 'mr'")

    key = get_provider_key()
    if not key:
        raise HTTPException(status_code=503, detail="stt_not_configured")
    provider = get_provider()
    log.info("STT request lang=%s served by engine=%s", lang, provider)
    max_seconds = get_max_audio_seconds()
    raw = await audio.read()

    request_id = uuid.uuid4().hex
    with tempfile.TemporaryDirectory() as tmp_dir:
        input_path = os.path.join(tmp_dir, f"{request_id}-input")
        wav_path = os.path.join(tmp_dir, f"{request_id}.wav")

        with open(input_path, "wb") as f:
            f.write(raw)

        # PRD F2 failure handling: "Audio shorter than about one second or
        # silent: say that nothing was heard and ask again." We check this
        # before spending an STT API call on it.
        try:
            duration = probe_duration_seconds(input_path)
        except (subprocess.CalledProcessError, ValueError):
            raise HTTPException(status_code=400, detail="nothing_heard")

        if duration is not None and duration < 1.0:
            raise HTTPException(status_code=400, detail="nothing_heard")
        if duration is not None and duration > max_seconds:
            raise HTTPException(
                status_code=400,
                detail=f"audio_too_long (max {max_seconds}s, got {duration:.1f}s)",
            )

        if provider == "openai":
            # OpenAI accepts browser WebM/MP4 directly — no conversion needed.
            return await transcribe_openai(key, raw, audio.filename or "recording.webm", lang)

        try:
            convert_to_16k_wav(input_path, wav_path)
        except FileNotFoundError:
            raise HTTPException(status_code=500, detail="ffmpeg_not_installed")
        except subprocess.CalledProcessError as e:
            raise HTTPException(status_code=400, detail=f"could_not_decode_audio: {e}")

        with open(wav_path, "rb") as f:
            wav_bytes = f.read()

    if len(wav_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="audio_too_large (Wispr limit is 25MB)")

    audio_b64 = base64.b64encode(wav_bytes).decode("ascii")

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                WISPR_ENDPOINT,
                headers={"Authorization": f"Bearer {key}"},
                json={"audio": audio_b64, "language": [lang]},
            )
    except httpx.RequestError as e:
        raise HTTPException(status_code=502, detail=f"stt_unreachable: {e}")

    if response.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"stt_error: {response.status_code} {response.text[:300]}",
        )

    body = response.json()
    return {
        "text": body.get("text", ""),
        "detected_language": body.get("detected_language"),
    }


async def transcribe_openai(key: str, raw: bytes, filename: str, lang: str):
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="audio_too_large (25MB limit)")
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            response = await client.post(
                OPENAI_ENDPOINT,
                headers={"Authorization": f"Bearer {key}"},
                data={"model": OPENAI_MODEL, "language": lang},
                files={"file": (filename, raw)},
            )
    except httpx.RequestError as e:
        raise HTTPException(status_code=502, detail=f"stt_unreachable: {e}")
    if response.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"stt_error: {response.status_code} {response.text[:300]}",
        )
    return {"text": response.json().get("text", ""), "detected_language": lang}


# ---------- Weather (Phase 14.2) ----------
# Same pattern as /api/stt: the OpenWeatherMap key stays server-side. The
# browser sends a location (coordinates, or the farmer's saved village/district
# when location is denied) and gets back a small, trimmed forecast.
OWM_BASE = "https://api.openweathermap.org"
OWM_LANG = {"en": "en", "hi": "hi", "mr": "hi"}  # OWM has no Marathi; Hindi reads closest


def get_weather_key() -> str | None:
    key = os.environ.get("OPENWEATHER_API_KEY", "")
    return key if key and not key.startswith("your-") else None


def summarise_weather(current: dict, forecast: dict) -> dict:
    """Trim OWM's current + 5-day/3-hour responses to what the app shows."""
    tz = forecast.get("city", {}).get("timezone", 0)
    slots = [
        {
            "time": item["dt"],
            "temp": item["main"]["temp"],
            "pop": item.get("pop", 0),
            "rain_mm": item.get("rain", {}).get("3h", 0),
            "wind_speed": item["wind"]["speed"],
            "description": item["weather"][0]["description"],
        }
        for item in forecast.get("list", [])
    ]
    days: dict[str, dict] = {}
    for s in slots:
        day = datetime.fromtimestamp(s["time"] + tz, timezone.utc).strftime("%Y-%m-%d")
        d = days.setdefault(day, {"date": day, "min": s["temp"], "max": s["temp"], "pop": 0})
        d["min"], d["max"], d["pop"] = min(d["min"], s["temp"]), max(d["max"], s["temp"]), max(d["pop"], s["pop"])
    return {
        "place": current.get("name") or forecast.get("city", {}).get("name"),
        "current": {
            "temp": current["main"]["temp"],
            "humidity": current["main"]["humidity"],
            "wind_speed": current["wind"]["speed"],
            "description": current["weather"][0]["description"],
            "icon": current["weather"][0]["icon"],
        },
        "next_24h": slots[:8],
        "days": list(days.values())[:4],
    }


@app.get("/api/weather")
async def weather(lat: float | None = None, lon: float | None = None, q: str | None = None, lang: str = "en"):
    key = get_weather_key()
    if not key:
        raise HTTPException(status_code=503, detail="weather_not_configured")
    if lang not in OWM_LANG:
        raise HTTPException(status_code=400, detail="lang must be 'hi', 'en' or 'mr'")
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            if lat is None or lon is None:
                if not q or len(q) > 100:
                    raise HTTPException(status_code=400, detail="give lat+lon or a place name")
                geo = await client.get(f"{OWM_BASE}/geo/1.0/direct", params={"q": q, "limit": 1, "appid": key})
                if geo.status_code != 200:
                    raise HTTPException(status_code=502, detail=f"weather_error: geo {geo.status_code}")
                if not geo.json():
                    raise HTTPException(status_code=404, detail="place_not_found")
                lat, lon = geo.json()[0]["lat"], geo.json()[0]["lon"]
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise HTTPException(status_code=400, detail="bad coordinates")
            # ~1 km precision is plenty for a forecast and avoids sending an exact farm location.
            params = {"lat": round(lat, 2), "lon": round(lon, 2), "units": "metric", "lang": OWM_LANG[lang], "appid": key}
            cur = await client.get(f"{OWM_BASE}/data/2.5/weather", params=params)
            fc = await client.get(f"{OWM_BASE}/data/2.5/forecast", params=params)
    except httpx.RequestError as e:
        raise HTTPException(status_code=502, detail=f"weather_unreachable: {e}")
    if cur.status_code != 200 or fc.status_code != 200:
        raise HTTPException(status_code=502, detail=f"weather_error: {cur.status_code}/{fc.status_code}")
    log.info("weather request served (lang=%s, by=%s)", lang, "coords" if q is None else "place")
    return summarise_weather(cur.json(), fc.json())

# Local dev without Docker/nginx: serve the frontend from this same process so
# /api/* is same-origin. In Docker the api image has no web/ folder, so this is skipped.
_web_dir = Path(__file__).resolve().parent.parent / "web" / "src"
if _web_dir.is_dir():
    app.mount("/", StaticFiles(directory=_web_dir, html=True), name="web")

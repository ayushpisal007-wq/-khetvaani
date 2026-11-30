/**
 * One rule-based recommendation from the next 24 hours of forecast
 * (Phase 14.2). Deterministic, no LLM — the first matching rule wins:
 *   1. rain likely  -> hold off spraying pesticide / applying urea
 *   2. strong wind  -> spray drift, hold off spraying
 *   3. very hot     -> spray only early morning or evening
 *   4. otherwise    -> good window for spraying / fertiliser
 * Returns an i18n key (advice_*), so the text is in the farmer's language.
 */
export const RAIN_POP = 0.6; // 60%+ chance in any 3-hour slot
export const RAIN_MM = 1; // or 1mm+ forecast in a slot
export const WIND_MS = 5.5; // ~20 km/h: spray drifts off the crop
export const HOT_C = 38;

export function weatherAdvice(next24h) {
  if (next24h.some((s) => s.pop >= RAIN_POP || s.rain_mm >= RAIN_MM)) return "advice_rain";
  if (next24h.some((s) => s.wind_speed >= WIND_MS)) return "advice_wind";
  if (next24h.some((s) => s.temp >= HOT_C)) return "advice_heat";
  return "advice_good";
}

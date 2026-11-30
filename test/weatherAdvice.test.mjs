// node test/weatherAdvice.test.mjs — the one weather rule shown on the Weather tile.
import { weatherAdvice } from "../web/src/js/weatherAdvice.js";

const calm = { temp: 30, pop: 0.1, rain_mm: 0, wind_speed: 2 };
const day = (over = {}) => Array.from({ length: 8 }, (_, i) => (i === 4 ? { ...calm, ...over } : calm));
let failures = 0;
const check = (label, got, want) => {
  const ok = got === want;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : ` (got ${got}, want ${want})`}`);
  if (!ok) failures++;
};

check("calm, dry day -> good window", weatherAdvice(day()), "advice_good");
check("60% rain chance in one slot -> hold off spraying", weatherAdvice(day({ pop: 0.6 })), "advice_rain");
check("1mm rain forecast -> hold off spraying", weatherAdvice(day({ rain_mm: 1.2 })), "advice_rain");
check("59% chance, no mm -> not rain", weatherAdvice(day({ pop: 0.59 })), "advice_good");
check("strong wind -> spray drift warning", weatherAdvice(day({ wind_speed: 6 })), "advice_wind");
check("very hot -> spray early/late", weatherAdvice(day({ temp: 39 })), "advice_heat");
check("rain beats wind and heat (exactly one advice)", weatherAdvice(day({ pop: 0.9, wind_speed: 9, temp: 40 })), "advice_rain");
check("empty forecast -> good (no false alarm)", weatherAdvice([]), "advice_good");

console.log(`\n${failures === 0 ? "ALL WEATHER CHECKS PASSED" : `${failures} WEATHER CHECK(S) FAILED`}`);
process.exit(failures ? 1 : 0);

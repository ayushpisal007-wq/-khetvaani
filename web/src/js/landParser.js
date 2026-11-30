/**
 * Deterministic land + money parser — PRD section 10 "Voice and language
 * specification". No LLM, no network call, no randomness: the same input
 * string always produces the same output, so results can be re-checked
 * against the PRD's golden scenario (section 14) line for line.
 *
 * The parsed result returned here is ALWAYS shown back to the farmer for
 * confirmation before anything else happens (PRD F4: "The app never
 * proceeds on raw speech-to-text alone.") — this module only produces the
 * best-guess parse; the UI layer is responsible for the confirm/correct step.
 */

function normalizeDigits(text, keywords) {
  let out = normalizeNumberWords(text, keywords);
  for (const [deva, western] of Object.entries(keywords.devanagari_digits)) {
    out = out.split(deva).join(western);
  }
  // Remove thousands commas that sit between digits, e.g. "50,000" -> "50000"
  out = out.replace(/(\d),(\d{3})/g, "$1$2");
  return out;
}

/**
 * Speech-to-text often writes numbers as words ("two acres", "दो एकड़",
 * "पन्नास हजार"), so spoken numbers from keywords.number_words become
 * digits before parsing. Whole words only — "एक" never matches inside
 * "एकर" — and the longest phrase wins ("two and a half" before "two").
 */
export function normalizeNumberWords(text, keywords) {
  const map = keywords.number_words || {};
  const words = Object.keys(map).filter((w) => !w.startsWith("_")).sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(?<![\\p{L}\\p{M}])(?:${escaped.join("|")})(?![\\p{L}\\p{M}])`, "giu");
  return text
    .replace(/(\p{L})-(\p{L})/gu, "$1 $2") // "twenty-five" -> "twenty five"
    .replace(re, (m) => String(map[m.toLowerCase()] ?? m))
    .replace(/(?<![\d.])([2-9]0) ([1-9])(?![\d.])/g, (_, tens, unit) => String(Number(tens) + Number(unit))); // "20 5" -> 25
}

function splitClauses(text, keywords) {
  // Build a single regex alternation from the configured delimiters, longest
  // first so multi-char delimiters (" and ") aren't shadowed by a shorter one.
  const delimiters = [...keywords.clause_delimiters].sort((a, b) => b.length - a.length);
  const escaped = delimiters.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(escaped.join("|"), "g");
  // A decimal point is not a sentence end: "2.5 acres" must stay one clause.
  const DOT = "\u0000";
  return text
    .replace(/(\d)\.(\d)/g, `$1${DOT}$2`)
    .split(re)
    .map((c) => c.split(DOT).join(".").trim())
    .filter((c) => c.length > 0);
}

function findUnitSize(clause, keywords) {
  for (const [unitId, unit] of Object.entries(keywords.units)) {
    for (const word of unit.words) {
      // A number (possibly decimal) immediately before the unit word.
      const re = new RegExp("(\\d+(?:\\.\\d+)?)\\s*" + word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const m = clause.match(re);
      if (m) {
        const value = parseFloat(m[1]);
        return { acres: value * unit.to_acres, matchedText: m[0] };
      }
    }
  }
  return null;
}

function findFirstKeyword(clause, wordMap) {
  const lowerClause = clause.toLowerCase();
  for (const [id, words] of Object.entries(wordMap)) {
    for (const word of words) {
      if (lowerClause.includes(word.toLowerCase())) {
        return id;
      }
    }
  }
  return null;
}

function containsAny(text, words) {
  const lower = text.toLowerCase();
  return words.some((w) => lower.includes(w.toLowerCase()));
}

/**
 * @param {string} rawText - the transcript returned by Wispr Flow
 * @param {object} keywords - parsed contents of rules/keywords.json
 * @param {object} crops - parsed contents of rules/crops.json (for default crop)
 * @returns {{ plots: Array<{area_acres: number, crop: string, tenure: 'own'|'rented'}>,
 *             loan_amount: number|null, moneylender: boolean, unparsed_clauses: string[] }}
 */
export function parseLandUtterance(rawText, keywords, crops) {
  const text = normalizeDigits(rawText, keywords);
  const clauses = splitClauses(text, keywords);

  const plots = [];
  const sizeMatchedTexts = [];
  const unparsedClauses = [];
  const defaultCrop = crops.default_crop;

  for (const clause of clauses) {
    const sizeMatch = findUnitSize(clause, keywords);
    const tenureId = findFirstKeyword(clause, keywords.tenure);
    const cropId = findFirstKeyword(clause, keywords.crop_words);

    if (sizeMatch) {
      // A clause with a size starts a new plot (PRD section 10).
      plots.push({
        area_acres: Math.round(sizeMatch.acres * 100) / 100,
        crop: cropId || defaultCrop,
        tenure: tenureId || "own",
      });
      sizeMatchedTexts.push(sizeMatch.matchedText);
    } else if ((tenureId || cropId) && plots.length > 0) {
      // No size, but a crop/tenure word — applies to the previous plot.
      const lastPlot = plots[plots.length - 1];
      if (cropId) lastPlot.crop = cropId;
      if (tenureId) lastPlot.tenure = tenureId;
    } else {
      unparsedClauses.push(clause);
    }
  }

  // Money parsing: remove land-size number tokens from the full text, then
  // the first remaining number worth >= 1000 is the loan amount.
  let moneyText = text;
  for (const matched of sizeMatchedTexts) {
    moneyText = moneyText.replace(matched, " ");
  }

  let loanAmount = null;
  // [\p{L}\p{M}]+ (not just \p{L}) — Devanagari words routinely combine a
  // base letter with a nukta or vowel sign (Unicode category Mark, not
  // Letter), e.g. हज़ार = ह(L) ज(L) ़(M) ा(M) र(L). Matching \p{L} alone
  // truncates the word at the first such mark and silently breaks matching
  // against the money_multipliers word list for every Hindi amount.
  const numberWithMultiplierRe = /(\d+(?:\.\d+)?)\s*([\p{L}\p{M}]+)?/gu;
  let match;
  while ((match = numberWithMultiplierRe.exec(moneyText)) !== null) {
    let value = parseFloat(match[1]);
    const trailingWord = (match[2] || "").toLowerCase();
    for (const mult of Object.values(keywords.money_multipliers)) {
      if (mult.words.some((w) => trailingWord.includes(w.toLowerCase()))) {
        value *= mult.multiplier;
        break;
      }
    }
    if (value >= 1000) {
      loanAmount = value;
      break;
    }
  }

  const moneylender = containsAny(text, keywords.moneylender_words);

  return {
    plots,
    loan_amount: loanAmount,
    moneylender,
    unparsed_clauses: unparsedClauses,
  };
}

export function totalLandAcres(plots) {
  return Math.round(plots.reduce((sum, p) => sum + p.area_acres, 0) * 100) / 100;
}

export function hasAtLeastOneOwnPlot(plots) {
  return plots.some((p) => p.tenure === "own");
}

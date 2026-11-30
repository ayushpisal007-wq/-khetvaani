/**
 * Field validators — PRD F3 and section 9.2: "mobile 10 digits starting
 * 6-9; age 18 to 100; loan amount greater than 0; choice fields must match
 * an option; all other fields required." Pure functions, no side effects,
 * so the UI's live-validation (F9: "Make draft button stays disabled until
 * all fields pass") can call these on every keystroke/voice correction.
 */

export function validateMobile(value) {
  if (!/^[6-9]\d{9}$/.test(String(value || "").trim())) {
    return { valid: false, reason_key: "mobile_invalid" };
  }
  return { valid: true };
}

export function validateAge(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 18 || n > 100) {
    return { valid: false, reason_key: "age_invalid" };
  }
  return { valid: true };
}

export function validateLoanAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return { valid: false, reason_key: "loan_amount_invalid" };
  }
  // PRD F9: "Loan amount above ₹5 lakh shows a warning that the interest
  // benefit applies only up to ₹5 lakh." — a warning, not a validation
  // failure, so the field is still valid; the caller decides whether to
  // show the warning banner.
  return { valid: true, warning_key: n > 500000 ? "loan_amount_above_5_lakh" : null };
}

export function validateChoice(value, options) {
  if (!options.includes(value)) {
    return { valid: false, reason_key: "choice_invalid" };
  }
  return { valid: true };
}

export function validateRequired(value) {
  const isEmpty = value === undefined || value === null || String(value).trim() === "";
  return isEmpty ? { valid: false, reason_key: "required" } : { valid: true };
}

/**
 * Validates one scheme's full field set against the farmer's current
 * answers (as collected across profile, land and the scheme's own form
 * questions). Returns per-field results plus an overall `allValid` the UI
 * uses to enable/disable "Make draft" (PRD F9).
 */
export function validateSchemeFields(fieldIds, fieldCatalogue, answers) {
  const results = {};
  let allValid = true;

  for (const fieldId of fieldIds) {
    const field = fieldCatalogue[fieldId];
    const value = answers[fieldId];
    let result;

    if (fieldId === "mobile") result = validateMobile(value);
    else if (fieldId === "age") result = validateAge(value);
    else if (fieldId === "loan_amount") result = validateLoanAmount(value);
    else if (field.type === "choice") result = validateChoice(value, field.options);
    else if (field.derived) result = { valid: true }; // derived fields are read-only, always valid
    else result = validateRequired(value);

    results[fieldId] = result;
    if (!result.valid) allValid = false;
  }

  return { fields: results, allValid };
}

// ---- Phase 17: places ----
const normPlace = (s) =>
  String(s ?? "").toLowerCase().normalize("NFC")
    .replace(/[.,।!?'"]/g, "").replace(/\s+(district|dist|जिला|ज़िला|जिल्हा)$/u, "").replace(/\s+/g, " ").trim();

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/**
 * Maharashtra district check (Phase 17.2). Matches the English/Marathi name or
 * an old-name alias exactly, or within edit distance 2 (1 for names of 4
 * letters or fewer) to absorb speech-to-text slips. If two districts are
 * equally close, nothing is guessed. Returns the canonical English name.
 */
export function validateDistrict(value, districtEntries) {
  const said = normPlace(value);
  if (!said) return { valid: false, reason_key: "required" };
  let best = null, bestD = Infinity, tie = false;
  for (const e of districtEntries) {
    for (const n of [e.name, e.name_mr, ...(e.aliases || [])]) {
      const target = normPlace(n);
      const dist = editDistance(said, target);
      if (dist > (Math.min(said.length, target.length) <= 4 ? 1 : 2)) continue;
      if (dist < bestD) { best = e; bestD = dist; tie = false; }
      else if (dist === bestD && best !== e) tie = true;
    }
  }
  return best && !tie ? { valid: true, canonical: best.name } : { valid: false, reason_key: "district_invalid" };
}

/** Villages can't be positively validated (600,000+); only reject obvious non-answers (Phase 17.3). */
export function looksLikeObviouslyWrongPlace(value, blocklist) {
  const said = normPlace(value);
  return blocklist.some((w) => normPlace(w) === said);
}

/**
 * Runs the exact golden scenario from PRD section 14 "Acceptance test"
 * through the real deterministic modules (not a hand-simulation) and
 * checks every expected number. Run with: node test/goldenScenario.test.mjs
 *
 * This is the single most important check in this repo: it proves the
 * eligibility/fertiliser/parsing logic that will tell a real farmer what
 * they qualify for actually produces the numbers the PRD says it should.
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { parseLandUtterance, totalLandAcres } from "../web/src/js/landParser.js";
import {
  evaluateEligibility,
  calculateMoneylenderSaving,
  pmfbyPremiumForPlot,
} from "../web/src/js/eligibilityEngine.js";
import { calculateFertiliserPlan } from "../web/src/js/fertiliserCalculator.js";
import { validateMobile } from "../web/src/js/validators.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rulesDir = join(__dirname, "..", "web", "src", "rules");

const keywords = JSON.parse(readFileSync(join(rulesDir, "keywords.json"), "utf8"));
const crops = JSON.parse(readFileSync(join(rulesDir, "crops.json"), "utf8"));
const eligibilityData = JSON.parse(readFileSync(join(rulesDir, "eligibility.json"), "utf8"));
const priceData = JSON.parse(readFileSync(join(rulesDir, "fertiliser_prices.json"), "utf8"));

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}  ${pass ? "" : `(got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`);
  if (!pass) failures++;
}

console.log("--- English input ---");
const input =
  "I have 2 acres of my own land with soybean and 1 acre of rented land with cotton. I need 50 thousand rupees, I took a loan from a moneylender.";

const parsed = parseLandUtterance(input, keywords, crops);

check("plot 1 area", parsed.plots[0]?.area_acres, 2);
check("plot 1 crop", parsed.plots[0]?.crop, "soybean");
check("plot 1 tenure", parsed.plots[0]?.tenure, "own");
check("plot 2 area", parsed.plots[1]?.area_acres, 1);
check("plot 2 crop", parsed.plots[1]?.crop, "cotton");
check("plot 2 tenure", parsed.plots[1]?.tenure, "rented");
check("loan amount", parsed.loan_amount, 50000);
check("moneylender", parsed.moneylender, true);
check("total land acres", totalLandAcres(parsed.plots), 3);

const eligibility = evaluateEligibility(parsed.plots, eligibilityData, "en");
const kcc = eligibility.find((s) => s.id === "kcc");
const pmfby = eligibility.find((s) => s.id === "pmfby");
const pmKisan = eligibility.find((s) => s.id === "pm_kisan");
check("KCC eligible", kcc.eligible, true);
check("PMFBY eligible", pmfby.eligible, true);
check("PM-KISAN eligible (one plot is Own)", pmKisan.eligible, true);

check("soybean PMFBY premium", pmfbyPremiumForPlot(parsed.plots[0], crops, eligibilityData), 0.02);
check("cotton PMFBY premium", pmfbyPremiumForPlot(parsed.plots[1], crops, eligibilityData), 0.05);

const saving = calculateMoneylenderSaving(parsed.loan_amount, parsed.moneylender, eligibilityData);
check("moneylender saving (~50,000 x 0.32)", saving, 16000);

const fertPlan = calculateFertiliserPlan(parsed.plots, crops, priceData);
check("soybean plot urea bags", fertPlan.per_plot[0].urea_bags, 0.5);
check("soybean plot DAP bags", fertPlan.per_plot[0].dap_bags, 2);
check("soybean plot MOP bags", fertPlan.per_plot[0].mop_bags, 1);
check("cotton plot urea bags", fertPlan.per_plot[1].urea_bags, 2);
check("cotton plot DAP bags", fertPlan.per_plot[1].dap_bags, 1);
check("cotton plot MOP bags", fertPlan.per_plot[1].mop_bags, 1);
check("total urea bags", fertPlan.totals.urea_bags, 2);
check("total DAP bags", fertPlan.totals.dap_bags, 3);
check("total MOP bags", fertPlan.totals.mop_bags, 1.5);
check("estimated cost", fertPlan.totals.estimated_cost_inr, 4534);

for (const [label, sentence] of [
  ["Hindi", "मेरे पास 2 एकड़ अपनी ज़मीन है जिसमें सोयाबीन है और 1 एकड़ किराए की ज़मीन है जिसमें कपास है। मुझे 50 हज़ार रुपये चाहिए, मैंने साहूकार से कर्ज़ लिया है।"],
  ["Marathi", "माझ्याकडे 2 एकर स्वतःची जमीन आहे त्यात सोयाबीन आहे आणि 1 एकर भाड्याने घेतलेली जमीन आहे त्यात कापूस आहे। मला 50 हजार रुपये हवे आहेत, मी सावकाराकडून कर्ज घेतले आहे।"],
  // Real OpenAI transcript of the golden sentence spoken aloud — numbers come back as words.
  ["English number words (real STT output)", "I have two acres of my own land with soybean and one acre of rented land with cotton. I need fifty thousand rupees. I took a loan from a money lender."],
  ["Hindi number words", "मेरे पास दो एकड़ अपनी ज़मीन है जिसमें सोयाबीन है और एक एकड़ किराए की ज़मीन है जिसमें कपास है। मुझे पचास हज़ार रुपये चाहिए, मैंने साहूकार से कर्ज़ लिया है।"],
  ["Marathi number words", "माझ्याकडे दोन एकर स्वतःची जमीन आहे त्यात सोयाबीन आहे आणि एक एकर भाड्याने घेतलेली जमीन आहे त्यात कापूस आहे। मला पन्नास हजार रुपये हवे आहेत, मी सावकाराकडून कर्ज घेतले आहे।"],
]) {
  console.log(`\n--- ${label}: same result as English ---`);
  const p = parseLandUtterance(sentence, keywords, crops);
  check(`${label} plots`, p.plots, parsed.plots);
  check(`${label} loan amount`, p.loan_amount, 50000);
  check(`${label} moneylender`, p.moneylender, true);
}

console.log("\n--- Spoken fractions and compounds ---");
for (const [sentence, acres, loan] of [
  ["two and a half acres of wheat, I need twenty-five thousand", 2.5, 25000],
  ["ढाई एकड़ गेहूं, मुझे एक लाख चाहिए", 2.5, 100000],
  ["अडीच एकर गहू, मला दीड लाख हवे", 2.5, 150000],
  ["half acre onion", 0.5, null],
  ["10 एकर ऊस", 10, null], // "एक" must not match inside "एकर"
]) {
  const p = parseLandUtterance(sentence, keywords, crops);
  check(`"${sentence}" -> ${acres} acres, loan ${loan}`, [p.plots[0]?.area_acres, p.loan_amount], [acres, loan]);
}

console.log("\n--- Edge case: tenant-only farmer (PM-KISAN must be ineligible) ---");
const tenantOnly = parseLandUtterance("I have 3 acres of rented land with wheat.", keywords, crops);
const tenantEligibility = evaluateEligibility(tenantOnly.plots, eligibilityData, "en");
check("tenant-only KCC eligible", tenantEligibility.find((s) => s.id === "kcc").eligible, true);
check("tenant-only PM-KISAN eligible", tenantEligibility.find((s) => s.id === "pm_kisan").eligible, false);
check(
  "tenant-only PM-KISAN reason is set",
  typeof tenantEligibility.find((s) => s.id === "pm_kisan").reason === "string",
  true
);

console.log("\n--- Edge case: zero land (every scheme ineligible) ---");
const noLand = parseLandUtterance("Hello, just checking this out.", keywords, crops);
const noLandEligibility = evaluateEligibility(noLand.plots, eligibilityData, "en");
check("no land -> KCC ineligible", noLandEligibility.find((s) => s.id === "kcc").eligible, false);
check("no land -> PMFBY ineligible", noLandEligibility.find((s) => s.id === "pmfby").eligible, false);
check("no land -> PM-KISAN ineligible", noLandEligibility.find((s) => s.id === "pm_kisan").eligible, false);

console.log("\n--- Validation: PRD section 14 'Entering mobile 12345 is rejected' ---");
check("mobile 12345 rejected", validateMobile("12345").valid, false);
check("mobile 9876543210 accepted", validateMobile("9876543210").valid, true);
check("mobile starting with 5 rejected", validateMobile("5876543210").valid, false);

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

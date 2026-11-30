/**
 * Deterministic eligibility engine — PRD section F5: "Deterministic rules
 * loaded from a versioned data file. No LLM is involved in any eligibility
 * decision." This file is the ONLY place scheme eligibility is decided;
 * it reads rules/eligibility.json and never calls a network service.
 */

import { totalLandAcres, hasAtLeastOneOwnPlot } from "./landParser.js";

const RULES = {
  total_land_acres_gt_zero: (plots) => totalLandAcres(plots) > 0,
  has_at_least_one_own_plot: (plots) => hasAtLeastOneOwnPlot(plots),
};

/**
 * @param {Array} plots
 * @param {object} eligibilityData - parsed rules/eligibility.json
 * @param {string} lang - 'en' | 'hi'
 */
export function evaluateEligibility(plots, eligibilityData, lang = "en") {
  return eligibilityData.schemes.map((scheme) => {
    const ruleFn = RULES[scheme.eligible_when.rule];
    const eligible = ruleFn ? ruleFn(plots) : false;
    return {
      id: scheme.id,
      name: scheme.name[lang],
      eligible,
      benefit: eligible ? scheme.benefit[lang] : null,
      reason: !eligible ? (scheme.ineligible_reason ? scheme.ineligible_reason[lang] : null) : null,
      basis: scheme.basis,
      official_document: scheme.official_document,
      raw: scheme,
    };
  });
}

/**
 * PRD F12: saving per year = loan x (moneylender rate - formal rate).
 * Shown only when the farmer said they borrow from a moneylender AND gave
 * a loan amount.
 */
export function calculateMoneylenderSaving(loanAmount, moneylender, eligibilityData) {
  if (!moneylender || !loanAmount) return null;
  const { saving_multiplier } = eligibilityData.moneylender_saving;
  return Math.round(loanAmount * saving_multiplier);
}

/**
 * Per-plot PMFBY premium percentage, for display on the Results screen
 * (PRD golden scenario: "PMFBY premiums shown: soybean 2%, cotton 5%").
 */
export function pmfbyPremiumForPlot(plot, cropsData, eligibilityData) {
  const crop = cropsData.crops[plot.crop] || cropsData.crops[cropsData.default_crop];
  const pmfby = eligibilityData.schemes.find((s) => s.id === "pmfby");
  return pmfby.premium_by_group[crop.premium_group];
}

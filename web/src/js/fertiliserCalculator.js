/**
 * Fertiliser dose calculator — formulas transcribed verbatim from PRD
 * section 9.3. Deterministic arithmetic only; no LLM, no estimation.
 * Verified against the PRD's golden scenario (section 14) by
 * test/goldenScenario.test.mjs — do not change the rounding rule without
 * re-running that test.
 */

function roundToHalfBag(bags) {
  return Math.round(bags * 2) / 2;
}

function kgForPlot(plot, cropsData) {
  const crop = cropsData.crops[plot.crop] || cropsData.crops[cropsData.default_crop];
  const N = crop.N * plot.area_acres;
  const P2O5 = crop.P2O5 * plot.area_acres;
  const K2O = crop.K2O * plot.area_acres;

  const dapKg = P2O5 / 0.46;
  const ureaKg = Math.max(0, N - 0.18 * dapKg) / 0.46;
  const mopKg = K2O / 0.6;

  return { ureaKg, dapKg, mopKg };
}

/**
 * @param {Array} plots - [{area_acres, crop, tenure}, ...]
 * @param {object} cropsData - parsed rules/crops.json
 * @param {object} priceData - parsed rules/fertiliser_prices.json
 */
export function calculateFertiliserPlan(plots, cropsData, priceData) {
  const perPlot = plots.map((plot) => {
    const { ureaKg, dapKg, mopKg } = kgForPlot(plot, cropsData);
    return {
      plot,
      urea_bags: roundToHalfBag(ureaKg / priceData.bags.urea.bag_kg),
      dap_bags: roundToHalfBag(dapKg / priceData.bags.dap.bag_kg),
      mop_bags: roundToHalfBag(mopKg / priceData.bags.mop.bag_kg),
    };
  });

  // PRD section 9.3: "Total quantities are summed across plots in kg first
  // and then converted to bags" — NOT the sum of each plot's rounded bags.
  const totalsKg = plots.reduce(
    (acc, plot) => {
      const { ureaKg, dapKg, mopKg } = kgForPlot(plot, cropsData);
      acc.ureaKg += ureaKg;
      acc.dapKg += dapKg;
      acc.mopKg += mopKg;
      return acc;
    },
    { ureaKg: 0, dapKg: 0, mopKg: 0 }
  );

  const totalUreaBags = roundToHalfBag(totalsKg.ureaKg / priceData.bags.urea.bag_kg);
  const totalDapBags = roundToHalfBag(totalsKg.dapKg / priceData.bags.dap.bag_kg);
  const totalMopBags = roundToHalfBag(totalsKg.mopKg / priceData.bags.mop.bag_kg);

  const estimatedCost =
    totalUreaBags * priceData.bags.urea.price_per_bag_inr +
    totalDapBags * priceData.bags.dap.price_per_bag_inr;
  // MOP is intentionally excluded from cost — PRD: "MOP is not priced because
  // companies set its price."

  return {
    per_plot: perPlot,
    totals: {
      urea_bags: totalUreaBags,
      dap_bags: totalDapBags,
      mop_bags: totalMopBags,
      estimated_cost_inr: Math.round(estimatedCost),
    },
  };
}

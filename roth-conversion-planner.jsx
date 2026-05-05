import React, { useState, useMemo } from 'react';
import { LineChart, Line, BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, ComposedChart, Area } from 'recharts';

const APP_VERSION = '1.1';

// 2026 Tax Brackets — IRS Revenue Procedure 2025-32 (post-OBBBA)
// OBBBA gave a 4% inflation adjustment to the bottom two brackets and 2.3% to higher brackets.
const TAX_BRACKETS_2026 = {
  mfj: [
    { rate: 0.10, top: 24800 },
    { rate: 0.12, top: 100800 },
    { rate: 0.22, top: 211400 },
    { rate: 0.24, top: 403550 },
    { rate: 0.32, top: 512450 },
    { rate: 0.35, top: 768700 },
    { rate: 0.37, top: Infinity },
  ],
  single: [
    { rate: 0.10, top: 12400 },
    { rate: 0.12, top: 50400 },
    { rate: 0.22, top: 105700 },
    { rate: 0.24, top: 201775 },
    { rate: 0.32, top: 256225 },
    { rate: 0.35, top: 640600 },
    { rate: 0.37, top: Infinity },
  ],
};

const STD_DEDUCTION_2026 = { mfj: 32200, single: 16100 };

// 2026 IRMAA brackets (Part B + D combined annual surcharge per person, estimated)
const IRMAA_BRACKETS = {
  mfj: [
    { magi: 212000, surcharge: 0 },
    { magi: 266000, surcharge: 1050 },
    { magi: 334000, surcharge: 2730 },
    { magi: 400000, surcharge: 4410 },
    { magi: 750000, surcharge: 6090 },
    { magi: Infinity, surcharge: 6650 },
  ],
  single: [
    { magi: 106000, surcharge: 0 },
    { magi: 133000, surcharge: 1050 },
    { magi: 167000, surcharge: 2730 },
    { magi: 200000, surcharge: 4410 },
    { magi: 500000, surcharge: 6090 },
    { magi: Infinity, surcharge: 6650 },
  ],
};

// Uniform Lifetime Table for RMDs (selected ages)
const RMD_DIVISORS = {
  73: 26.5, 74: 25.5, 75: 24.6, 76: 23.7, 77: 22.9, 78: 22.0, 79: 21.1,
  80: 20.2, 81: 19.4, 82: 18.5, 83: 17.7, 84: 16.8, 85: 16.0, 86: 15.2,
  87: 14.4, 88: 13.7, 89: 12.9, 90: 12.2, 91: 11.5, 92: 10.8, 93: 10.1,
  94: 9.5, 95: 8.9,
};

const calcTax = (taxable, filing) => {
  if (taxable <= 0) return 0;
  const brackets = TAX_BRACKETS_2026[filing];
  let tax = 0, prev = 0;
  for (const b of brackets) {
    if (taxable <= b.top) { tax += (taxable - prev) * b.rate; break; }
    tax += (b.top - prev) * b.rate;
    prev = b.top;
  }
  return tax;
};

// Returns the per-bracket breakdown of a tax calculation. For each bracket the
// taxpayer's income reaches into, returns { rate, incomeInBracket, taxInBracket }.
// Empty array if taxable <= 0.
const calcTaxByBracket = (taxable, filing) => {
  if (taxable <= 0) return [];
  const brackets = TAX_BRACKETS_2026[filing];
  const breakdown = [];
  let prev = 0;
  for (const b of brackets) {
    if (taxable <= b.top) {
      breakdown.push({ rate: b.rate, incomeInBracket: taxable - prev, taxInBracket: (taxable - prev) * b.rate });
      break;
    }
    breakdown.push({ rate: b.rate, incomeInBracket: b.top - prev, taxInBracket: (b.top - prev) * b.rate });
    prev = b.top;
  }
  return breakdown;
};

// Solve for the largest additional conversion that keeps the year's taxable
// income (after standard deduction and SS provisional-income feedback) at or
// below the given bracket-top threshold. Returns 0 if already past the top.
const solveHeadroom = (otherTaxableNonConv, ssBenefit, filing, bracketTopTaxable) => {
  const stdDed = STD_DEDUCTION_2026[filing];
  // Quick check: if current taxable already exceeds the threshold, no headroom
  const currentTaxableSS = calcTaxableSS(ssBenefit, otherTaxableNonConv, filing);
  const currentTaxable = Math.max(0, otherTaxableNonConv + currentTaxableSS - stdDed);
  if (currentTaxable >= bracketTopTaxable) return 0;
  // Binary search
  let lo = 0, hi = 2_000_000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const newOtherTaxable = otherTaxableNonConv + mid;
    const newTaxableSS = calcTaxableSS(ssBenefit, newOtherTaxable, filing);
    const newTaxable = Math.max(0, newOtherTaxable + newTaxableSS - stdDed);
    if (newTaxable <= bracketTopTaxable) lo = mid; else hi = mid;
  }
  return Math.max(0, Math.round(lo));
};

const marginalRate = (taxable, filing) => {
  const brackets = TAX_BRACKETS_2026[filing];
  for (const b of brackets) if (taxable <= b.top) return b.rate;
  return 0.37;
};

const calcIRMAA = (magi, filing, onMedicare) => {
  if (!onMedicare) return 0;
  const brackets = IRMAA_BRACKETS[filing];
  for (const b of brackets) if (magi <= b.magi) return b.surcharge;
  return 6650;
};

// Social Security taxation: provisional income test
// Provisional income = AGI (excl SS) + tax-exempt interest + 50% of SS benefits
// MFJ thresholds: $32K (50% taxable above) / $44K (85% taxable above)
// Single thresholds: $25K / $34K
const calcTaxableSS = (ssBenefit, otherTaxableIncome, filing) => {
  if (ssBenefit <= 0) return 0;
  const t1 = filing === 'mfj' ? 32000 : 25000;
  const t2 = filing === 'mfj' ? 44000 : 34000;
  const provisional = otherTaxableIncome + 0.5 * ssBenefit;
  if (provisional <= t1) return 0;
  if (provisional <= t2) {
    return Math.min(0.5 * (provisional - t1), 0.5 * ssBenefit);
  }
  const tier2 = 0.85 * (provisional - t2);
  const tier1 = Math.min(0.5 * (t2 - t1), 0.5 * ssBenefit);
  return Math.min(tier1 + tier2, 0.85 * ssBenefit);
};

const fmt = (n) => '$' + Math.round(n).toLocaleString();
const fmtK = (n) => '$' + Math.round(n / 1000) + 'K';
const fmtK1 = (n) => '$' + (n / 1000).toFixed(1) + 'K';
const fmtK2 = (n) => '$' + (n / 1000).toFixed(2) + 'K';
const fmtM = (n) => '$' + (n / 1000000).toFixed(2) + 'M';

// Mulberry32 — small, fast, deterministic seedable RNG
const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// Box-Muller transform: convert two uniforms into one standard normal sample
const sampleNormal = (rng) => {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

// Quantile from a sorted array, 0 <= q <= 1
const quantile = (sortedArr, q) => {
  if (sortedArr.length === 0) return 0;
  const pos = (sortedArr.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sortedArr[base + 1] !== undefined) {
    return sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base]);
  }
  return sortedArr[base];
};

// Build a histogram from a list of values. Returns array of {bucket, count}
// where bucket is the left edge of each bin.
const buildHistogram = (values, numBins = 30) => {
  if (!values || values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ bucket: min, count: values.length }];
  const range = max - min;
  // Round bin width to a nice number
  const rawWidth = range / numBins;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawWidth)));
  const niceWidth = Math.ceil(rawWidth / magnitude) * magnitude;
  const start = Math.floor(min / niceWidth) * niceWidth;
  const bins = [];
  for (let edge = start; edge <= max + niceWidth; edge += niceWidth) {
    bins.push({ bucket: edge, count: 0 });
  }
  values.forEach(v => {
    const idx = Math.min(bins.length - 1, Math.floor((v - start) / niceWidth));
    if (idx >= 0 && bins[idx]) bins[idx].count++;
  });
  return bins;
};

export default function RothPlanner() {
  const [iraBalance, setIraBalance] = useState(1000000);
  const [currentAge, setCurrentAge] = useState(58);
  const [filing, setFiling] = useState('mfj');
  const [otherIncome, setOtherIncome] = useState(0);
  const [ssAnnualBenefit, setSsAnnualBenefit] = useState(0);
  const [ssStartAge, setSsStartAge] = useState(67);
  const [growthRate, setGrowthRate] = useState(6);
  const [conversionAmount, setConversionAmount] = useState(0);
  const [conversionStartAge, setConversionStartAge] = useState(60);
  const [conversionEndAge, setConversionEndAge] = useState(64);
  const [rmdAge, setRmdAge] = useState(75);
  const [endAge, setEndAge] = useState(90);
  const [payTaxFromIra, setPayTaxFromIra] = useState(true);
  const [withdrawalAge, setWithdrawalAge] = useState(60);
  const [withdrawalEndAge, setWithdrawalEndAge] = useState(74);
  const [annualWithdrawal, setAnnualWithdrawal] = useState(0);
  const [withdrawal2Age, setWithdrawal2Age] = useState(0);
  const [withdrawal2EndAge, setWithdrawal2EndAge] = useState(0);
  const [annualWithdrawal2, setAnnualWithdrawal2] = useState(0);

  // Helper: compute the withdrawal amount that applies for a given age based
  // on the configured ranges. RMDs override voluntary withdrawals once active.
  const withdrawalForAge = (age) => {
    if (annualWithdrawal > 0 && age >= withdrawalAge && age <= withdrawalEndAge) {
      return annualWithdrawal;
    }
    if (annualWithdrawal2 > 0 && age >= withdrawal2Age && age <= withdrawal2EndAge) {
      return annualWithdrawal2;
    }
    return 0;
  };

  // Monte Carlo settings
  const [useMonteCarlo, setUseMonteCarlo] = useState(true);
  const [mcRuns, setMcRuns] = useState(2500);
  const [mcVolatility, setMcVolatility] = useState(12);
  const [mcSeed, setMcSeed] = useState(1);

  // Which ledger rows are expanded (set of age values)
  const [expandedRows, setExpandedRows] = useState(new Set());
  const toggleRow = (age) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(age)) next.delete(age); else next.add(age);
      return next;
    });
  };

  // Single-path simulation. Takes a getReturn(yearIndex) function that returns
  // the growth multiplier for that year (e.g. 1.06 for 6%). This makes it easy
  // to swap between deterministic and stochastic returns.
  const simulatePath = (getReturn) => {
    const noConversion = [];
    const withConversion = [];

    let trad1 = iraBalance, trad2 = iraBalance, roth2 = 0;
    let cumTax1 = 0, cumTax2 = 0, cumIrmaa1 = 0, cumIrmaa2 = 0;
    let cumSS = 0;

    let yearIdx = 0;
    for (let age = currentAge; age <= endAge; age++) {
      const onMedicare = age >= 65;
      const g = getReturn(yearIdx);
      const ss = age >= ssStartAge ? ssAnnualBenefit : 0;
      cumSS += ss;
      yearIdx++;

      // Scenario 1: No conversions
      let wd1 = 0;
      if (age >= rmdAge && RMD_DIVISORS[age]) wd1 = trad1 / RMD_DIVISORS[age];
      else {
        const voluntaryWd = withdrawalForAge(age);
        wd1 = Math.min(voluntaryWd, trad1);
      }
      trad1 -= wd1;
      const otherTaxable1 = otherIncome + wd1;
      const taxableSS1 = calcTaxableSS(ss, otherTaxable1, filing);
      const gross1 = otherTaxable1 + taxableSS1;
      const taxable1 = Math.max(0, gross1 - STD_DEDUCTION_2026[filing]);
      const tax1 = calcTax(taxable1, filing);
      const taxByBracket1 = calcTaxByBracket(taxable1, filing);
      const irmaa1 = calcIRMAA(gross1, filing, onMedicare);
      cumTax1 += tax1;
      cumIrmaa1 += irmaa1;
      trad1 *= g;

      // Scenario 2: With conversions
      let conv = 0;
      if (age >= conversionStartAge && age <= conversionEndAge) {
        conv = Math.min(conversionAmount, trad2);
      }
      let wd2 = 0;
      if (age >= rmdAge && RMD_DIVISORS[age]) wd2 = trad2 / RMD_DIVISORS[age];
      else {
        const voluntaryWd = withdrawalForAge(age);
        wd2 = Math.min(voluntaryWd, trad2);
      }
      trad2 -= (wd2 + conv);

      const otherTaxable2 = otherIncome + wd2 + conv;
      const taxableSS2 = calcTaxableSS(ss, otherTaxable2, filing);
      const gross2 = otherTaxable2 + taxableSS2;
      const taxable2 = Math.max(0, gross2 - STD_DEDUCTION_2026[filing]);
      const tax2 = calcTax(taxable2, filing);
      const taxByBracket2 = calcTaxByBracket(taxable2, filing);
      const irmaa2 = calcIRMAA(gross2, filing, onMedicare);
      cumTax2 += tax2;
      cumIrmaa2 += irmaa2;

      const otherTaxable2NoConv = otherIncome + wd2;
      const taxableSS2NoConv = calcTaxableSS(ss, otherTaxable2NoConv, filing);
      const gross2NoConv = otherTaxable2NoConv + taxableSS2NoConv;
      const taxable2NoConv = Math.max(0, gross2NoConv - STD_DEDUCTION_2026[filing]);
      const convTaxOnly = Math.max(0, calcTax(taxable2, filing) - calcTax(taxable2NoConv, filing));
      let rothAdd = conv;
      if (payTaxFromIra) rothAdd = Math.max(0, conv - convTaxOnly);
      roth2 += rothAdd;

      trad2 *= g;
      roth2 *= g;

      const baseRate = marginalRate(otherIncome - STD_DEDUCTION_2026[filing], filing);
      const estate1 = trad1 * (1 - baseRate);
      const estate2 = trad2 * (1 - baseRate) + roth2;

      // Bracket headroom: how much MORE income (i.e. additional conversion)
      // could fit in the year before crossing into the next bracket. Accounts
      // for SS provisional-income feedback via binary search.
      const computeHeadroom = (currentTaxable, otherTaxableThisYear) => {
        if (currentTaxable <= 0) {
          // Headroom up to first bracket top, but adjusted for SS feedback
          const brackets = TAX_BRACKETS_2026[filing];
          return solveHeadroom(otherTaxableThisYear, ss, filing, brackets[0].top);
        }
        const brackets = TAX_BRACKETS_2026[filing];
        // Find the bracket that currentTaxable falls into
        for (let i = 0; i < brackets.length; i++) {
          if (currentTaxable <= brackets[i].top) {
            // Same-bracket headroom: solve for max additional conversion that
            // keeps taxable at or below this bracket's top.
            return solveHeadroom(otherTaxableThisYear, ss, filing, brackets[i].top);
          }
        }
        return 0; // already in top bracket
      };
      const headroom2 = computeHeadroom(taxable2, otherTaxable2);

      noConversion.push({
        age, traditional: trad1, total: trad1,
        tax: tax1, irmaa: irmaa1, cumTax: cumTax1, cumIrmaa: cumIrmaa1,
        marginalBracket: marginalRate(taxable1, filing) * 100, estate: estate1,
        taxByBracket: taxByBracket1,
        cumSS,
      });
      withConversion.push({
        age, traditional: trad2, roth: roth2, total: trad2 + roth2,
        conversion: conv, withdrawal: wd2, socialSecurity: ss, taxableSS: taxableSS2,
        tax: tax2, irmaa: irmaa2, cumTax: cumTax2, cumIrmaa: cumIrmaa2,
        marginalBracket: marginalRate(taxable2, filing) * 100, estate: estate2,
        taxByBracket: taxByBracket2,
        cumSS,
        bracketHeadroom: headroom2,
      });
    }

    return { noConversion, withConversion };
  };

  // Run either deterministic or Monte Carlo. For MC: run N paths with random
  // returns each year, then aggregate per-age percentiles (P10/P50/P90) for
  // balances and tax/IRMAA. Final-row distributions of lifetime savings and
  // estate improvement are also returned for the histogram.
  const projectionData = useMemo(() => {
    if (!useMonteCarlo) {
      const path = simulatePath(() => 1 + growthRate / 100);
      return { mode: 'deterministic', path };
    }

    const rng = mulberry32(mcSeed);
    const mu = growthRate / 100;
    const sigma = mcVolatility / 100;

    const allPaths = [];
    const lifetimeSavingsList = [];
    const estateImprovementList = [];

    for (let r = 0; r < mcRuns; r++) {
      const path = simulatePath(() => {
        // Lognormal-ish: sample from N(mu, sigma) annually
        const z = sampleNormal(rng);
        return 1 + mu + sigma * z;
      });
      allPaths.push(path);

      const finalNoConv = path.noConversion[path.noConversion.length - 1];
      const finalConv = path.withConversion[path.withConversion.length - 1];
      const ls = (finalNoConv.cumTax + finalNoConv.cumIrmaa) -
                 (finalConv.cumTax + finalConv.cumIrmaa);
      const ei = finalConv.estate - finalNoConv.estate;
      lifetimeSavingsList.push(ls);
      estateImprovementList.push(ei);
    }

    // Identify a representative "median path" — the single simulation whose
    // total lifetime tax+IRMAA most closely matches the median across all paths.
    // Using a single coherent path guarantees that for every year, the bracket
    // breakdown (used by the chart and detail panel) sums exactly to the
    // displayed tax value. Otherwise, mixing aggregated medians with a single
    // specific path produces visible mismatches between chart and table.
    const finalNoConvTotals = allPaths.map(p => {
      const f = p.noConversion[p.noConversion.length - 1];
      return f.cumTax + f.cumIrmaa;
    });
    const finalConvTotals = allPaths.map(p => {
      const f = p.withConversion[p.withConversion.length - 1];
      return f.cumTax + f.cumIrmaa;
    });
    const sortedNoConv = [...finalNoConvTotals].sort((a, b) => a - b);
    const sortedConv = [...finalConvTotals].sort((a, b) => a - b);
    const medianNoConv = sortedNoConv[Math.floor(sortedNoConv.length / 2)];
    const medianConv = sortedConv[Math.floor(sortedConv.length / 2)];
    let medianPathIdx = 0;
    let bestDist = Infinity;
    allPaths.forEach((p, idx) => {
      const dist = Math.abs(finalNoConvTotals[idx] - medianNoConv) +
                   Math.abs(finalConvTotals[idx] - medianConv);
      if (dist < bestDist) { bestDist = dist; medianPathIdx = idx; }
    });
    const medianPath = allPaths[medianPathIdx];

    // Aggregate per-age percentiles
    const numYears = allPaths[0].noConversion.length;
    const aggregated = [];
    for (let i = 0; i < numYears; i++) {
      const age = allPaths[0].noConversion[i].age;
      const pick = (selector) => {
        const vals = allPaths.map(selector).sort((a, b) => a - b);
        return {
          p10: quantile(vals, 0.10),
          p50: quantile(vals, 0.50),
          p90: quantile(vals, 0.90),
          mean: vals.reduce((a, b) => a + b, 0) / vals.length,
        };
      };
      // Use the representative median path for per-year displayed values so
      // that the chart, table, and detail panel are all internally consistent.
      const medRow = medianPath.withConversion[i];
      const medRowNo = medianPath.noConversion[i];
      aggregated.push({
        age,
        noConv_total: pick(p => p.noConversion[i].total),
        conv_total: pick(p => p.withConversion[i].total),
        conv_trad: pick(p => p.withConversion[i].traditional),
        conv_roth: pick(p => p.withConversion[i].roth),
        noConv_cumTaxIrmaa: pick(p => p.noConversion[i].cumTax + p.noConversion[i].cumIrmaa),
        conv_cumTaxIrmaa: pick(p => p.withConversion[i].cumTax + p.withConversion[i].cumIrmaa),
        // Per-year displayed values: pull from the median path so that
        // tax = sum of taxByBracket within the same path.
        noConv_tax: { p50: medRowNo.tax, p10: medRowNo.tax, p90: medRowNo.tax, mean: medRowNo.tax },
        noConv_irmaa: { p50: medRowNo.irmaa, p10: medRowNo.irmaa, p90: medRowNo.irmaa, mean: medRowNo.irmaa },
        conv_tax: { p50: medRow.tax, p10: medRow.tax, p90: medRow.tax, mean: medRow.tax },
        conv_irmaa: { p50: medRow.irmaa, p10: medRow.irmaa, p90: medRow.irmaa, mean: medRow.irmaa },
        conv_marginalBracket: { p50: medRow.marginalBracket, p10: medRow.marginalBracket, p90: medRow.marginalBracket, mean: medRow.marginalBracket },
        conv_headroom: { p50: medRow.bracketHeadroom || 0, p10: medRow.bracketHeadroom || 0, p90: medRow.bracketHeadroom || 0, mean: medRow.bracketHeadroom || 0 },
        conversion: medRow.conversion,
        conv_withdrawal: { p50: medRow.withdrawal, p10: medRow.withdrawal, p90: medRow.withdrawal, mean: medRow.withdrawal },
        conv_ss: medRow.socialSecurity,
        conv_taxableSS: { p50: medRow.taxableSS, p10: medRow.taxableSS, p90: medRow.taxableSS, mean: medRow.taxableSS },
        // Tax bracket breakdown — comes from the same median path, so sums to
        // the displayed tax value above. This makes chart and table consistent.
        conv_taxByBracket: medRow.taxByBracket,
        noConv_taxByBracket: medRowNo.taxByBracket,
        // Cumulative SS — deterministic (depends only on age & start age)
        conv_cumSS: medRow.cumSS,
      });
    }

    return {
      mode: 'montecarlo',
      aggregated,
      lifetimeSavingsList,
      estateImprovementList,
    };
  }, [iraBalance, currentAge, filing, otherIncome, ssAnnualBenefit, ssStartAge,
      growthRate, conversionAmount, conversionStartAge, conversionEndAge, rmdAge,
      endAge, payTaxFromIra, withdrawalAge, withdrawalEndAge, annualWithdrawal,
      withdrawal2Age, withdrawal2EndAge, annualWithdrawal2,
      useMonteCarlo, mcRuns, mcVolatility, mcSeed]);

  // For backward compatibility with downstream code: build a "projection" array
  // that the existing charts/tables can consume. In MC mode this uses median (P50).
  const projection = useMemo(() => {
    if (projectionData.mode === 'deterministic') {
      const { path } = projectionData;
      return path.noConversion.map((row, i) => ({
        age: row.age,
        noConv_trad: row.traditional,
        noConv_total: row.total,
        noConv_tax: row.tax,
        noConv_irmaa: row.irmaa,
        noConv_cumTax: row.cumTax,
        noConv_cumIrmaa: row.cumIrmaa,
        noConv_estate: row.estate,
        conv_trad: path.withConversion[i].traditional,
        conv_roth: path.withConversion[i].roth,
        conv_total: path.withConversion[i].total,
        conv_tax: path.withConversion[i].tax,
        conv_irmaa: path.withConversion[i].irmaa,
        conv_cumTax: path.withConversion[i].cumTax,
        conv_cumIrmaa: path.withConversion[i].cumIrmaa,
        conv_estate: path.withConversion[i].estate,
        conv_withdrawal: path.withConversion[i].withdrawal,
        conv_marginalBracket: path.withConversion[i].marginalBracket,
        conv_ss: path.withConversion[i].socialSecurity,
        conv_taxableSS: path.withConversion[i].taxableSS,
        conversion: path.withConversion[i].conversion,
        conv_taxByBracket: path.withConversion[i].taxByBracket,
        noConv_taxByBracket: row.taxByBracket,
        conv_cumSS: path.withConversion[i].cumSS,
        conv_headroom: path.withConversion[i].bracketHeadroom,
      }));
    }
    // Monte Carlo: map median values into the same shape
    return projectionData.aggregated.map((row) => ({
      age: row.age,
      noConv_trad: row.noConv_total.p50,
      noConv_total: row.noConv_total.p50,
      noConv_tax: row.noConv_tax.p50,
      noConv_irmaa: row.noConv_irmaa.p50,
      noConv_cumTax: row.noConv_cumTaxIrmaa.p50,
      noConv_cumIrmaa: 0,
      noConv_estate: 0,
      conv_trad: row.conv_trad.p50,
      conv_roth: row.conv_roth.p50,
      conv_total: row.conv_total.p50,
      conv_tax: row.conv_tax.p50,
      conv_irmaa: row.conv_irmaa.p50,
      conv_cumTax: row.conv_cumTaxIrmaa.p50,
      conv_cumIrmaa: 0,
      conv_estate: 0,
      conv_withdrawal: row.conv_withdrawal.p50,
      conv_marginalBracket: row.conv_marginalBracket.p50,
      conv_ss: row.conv_ss,
      conv_taxableSS: row.conv_taxableSS.p50,
      conversion: row.conversion,
      conv_taxByBracket: row.conv_taxByBracket,
      noConv_taxByBracket: row.noConv_taxByBracket,
      conv_cumSS: row.conv_cumSS,
      conv_headroom: row.conv_headroom.p50,
      // MC-specific bands as [lower, upper] tuples — this is Recharts' supported
      // range Area format. Stacked white-fill masking does not work reliably.
      conv_total_band: [row.conv_total.p10, row.conv_total.p90],
      noConv_total_band: [row.noConv_total.p10, row.noConv_total.p90],
      conv_cum_band: [row.conv_cumTaxIrmaa.p10, row.conv_cumTaxIrmaa.p90],
      noConv_cum_band: [row.noConv_cumTaxIrmaa.p10, row.noConv_cumTaxIrmaa.p90],
    }));
  }, [projectionData]);

  // Summary statistics — deterministic mode uses the single path,
  // MC mode uses median + percentile bands of the lifetime distributions.
  const summary = useMemo(() => {
    if (projectionData.mode === 'deterministic') {
      const final = projection[projection.length - 1];
      const ls = (final.noConv_cumTax + final.noConv_cumIrmaa) -
                 (final.conv_cumTax + final.conv_cumIrmaa);
      const ei = final.conv_estate - final.noConv_estate;
      return {
        mode: 'deterministic',
        lifetimeSavings: ls,
        estateImprovement: ei,
        totalNoConv: final.noConv_cumTax + final.noConv_cumIrmaa,
        totalConv: final.conv_cumTax + final.conv_cumIrmaa,
      };
    }
    const ls = [...projectionData.lifetimeSavingsList].sort((a, b) => a - b);
    const ei = [...projectionData.estateImprovementList].sort((a, b) => a - b);
    const finalAgg = projectionData.aggregated[projectionData.aggregated.length - 1];
    const winRate = ls.filter(v => v > 0).length / ls.length;
    return {
      mode: 'montecarlo',
      lifetimeSavings: quantile(ls, 0.5),
      lifetimeSavings_p10: quantile(ls, 0.10),
      lifetimeSavings_p90: quantile(ls, 0.90),
      estateImprovement: quantile(ei, 0.5),
      estateImprovement_p10: quantile(ei, 0.10),
      estateImprovement_p90: quantile(ei, 0.90),
      totalNoConv: finalAgg.noConv_cumTaxIrmaa.p50,
      totalConv: finalAgg.conv_cumTaxIrmaa.p50,
      winRate,
      lifetimeSavingsList: ls,
    };
  }, [projection, projectionData]);

  const finalRow = projection[projection.length - 1];
  const lifetimeSavings = summary.lifetimeSavings;
  const estateImprovement = summary.estateImprovement;
  const totalNoConvTax = finalRow.noConv_cumTax;
  const totalConvTax = finalRow.conv_cumTax;
  const totalNoConvIrmaa = finalRow.noConv_cumIrmaa;
  const totalConvIrmaa = finalRow.conv_cumIrmaa;

  // Bracket-fill amounts: largest annual conversion that fills (without crossing)
  // each bracket every year in the conversion window. Uses the most-constrained
  // year — i.e., the smallest per-year fill — so the chosen amount works for
  // every year of the window. Properly accounts for SS provisional-income
  // taxation feedback: adding more conversion can pull more SS into taxation,
  // which itself raises taxable income.
  const fillAmounts = useMemo(() => {
    const stdDed = STD_DEDUCTION_2026[filing];
    const startA = Math.min(conversionStartAge, conversionEndAge);
    const endA = Math.max(conversionStartAge, conversionEndAge);

    // For a given year (with its own SS and withdrawal status), find the
    // largest conversion that keeps taxable income at or below the target.
    const solveYear = (age, bracketTopTaxable) => {
      const ss = age >= ssStartAge ? ssAnnualBenefit : 0;
      // Determine voluntary withdrawal for this age from configured ranges.
      // RMDs override voluntary withdrawals once active.
      let wd = 0;
      if (age < rmdAge) {
        if (annualWithdrawal > 0 && age >= withdrawalAge && age <= withdrawalEndAge) {
          wd = annualWithdrawal;
        } else if (annualWithdrawal2 > 0 && age >= withdrawal2Age && age <= withdrawal2EndAge) {
          wd = annualWithdrawal2;
        }
      }
      const baseOther = otherIncome + wd;

      // Quick check: if non-conversion income alone already exceeds target, no room.
      const baseTaxableSS = calcTaxableSS(ss, baseOther, filing);
      const baseTaxable = Math.max(0, baseOther + baseTaxableSS - stdDed);
      if (baseTaxable >= bracketTopTaxable) return 0;

      // Binary search for the conversion amount whose total taxable income
      // exactly equals the bracket top.
      let lo = 0, hi = 2_000_000;
      for (let i = 0; i < 50; i++) {
        const mid = (lo + hi) / 2;
        const otherTaxable = baseOther + mid;
        const taxableSS = calcTaxableSS(ss, otherTaxable, filing);
        const taxableIncome = Math.max(0, otherTaxable + taxableSS - stdDed);
        if (taxableIncome <= bracketTopTaxable) lo = mid; else hi = mid;
      }
      return Math.max(0, lo);
    };

    // Across all years in the window, take the minimum (most constrained)
    // per-year fill and round down to the nearest $1,000.
    const solveWindow = (bracketTopTaxable) => {
      let minFill = Infinity;
      for (let age = startA; age <= endA; age++) {
        const yearFill = solveYear(age, bracketTopTaxable);
        if (yearFill < minFill) minFill = yearFill;
      }
      if (!Number.isFinite(minFill)) minFill = 0;
      return Math.max(0, Math.floor(minFill / 1000) * 1000);
    };

    return {
      fillTo12: solveWindow(TAX_BRACKETS_2026[filing][1].top),
      fillTo22: solveWindow(TAX_BRACKETS_2026[filing][2].top),
      fillTo24: solveWindow(TAX_BRACKETS_2026[filing][3].top),
    };
  }, [filing, otherIncome, ssAnnualBenefit, ssStartAge, conversionStartAge,
      conversionEndAge, withdrawalAge, withdrawalEndAge, annualWithdrawal,
      withdrawal2Age, withdrawal2EndAge, annualWithdrawal2, rmdAge]);
  const { fillTo12, fillTo22, fillTo24 } = fillAmounts;

  // IRMAA-optimal conversion: largest amount that keeps MAGI under the first IRMAA tier
  // during the years that would affect Medicare premiums (age 63+ in conversion period,
  // since IRMAA uses 2-year lookback starting at age 65)
  const irmaaOptimal = useMemo(() => {
    const firstTier = IRMAA_BRACKETS[filing][0].magi; // top of "no surcharge" tier

    // Determine if any conversion years feed into IRMAA-affected Medicare years.
    // IRMAA at age 65 looks back to age 63. So conversion years >= 63 matter.
    // If entire conversion window is < 63, no IRMAA constraint at all.
    const anyIrmaaConstrainedYear = conversionEndAge >= 63;
    if (!anyIrmaaConstrainedYear) {
      // No IRMAA constraint — just fill the 24% bracket as a sensible cap
      return { amount: fillTo24, constrained: false, threshold: firstTier };
    }

    // Compute voluntary withdrawal for a given age (matches simulation logic)
    const wdFor = (age) => {
      if (age >= rmdAge) return 0;
      if (annualWithdrawal > 0 && age >= withdrawalAge && age <= withdrawalEndAge) {
        return annualWithdrawal;
      }
      if (annualWithdrawal2 > 0 && age >= withdrawal2Age && age <= withdrawal2EndAge) {
        return annualWithdrawal2;
      }
      return 0;
    };

    // For each IRMAA-constrained year (>= 63 and within conversion window),
    // solve for the max conversion that keeps MAGI <= firstTier. Take the min
    // (most constrained year) so the chosen amount works for every year.
    const solveYearForIrmaa = (age) => {
      const ss = age >= ssStartAge ? ssAnnualBenefit : 0;
      const wd = wdFor(age);
      const baseOther = otherIncome + wd;
      let lo = 0, hi = 2_000_000;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const otherTaxable = baseOther + mid;
        const taxableSS = calcTaxableSS(ss, otherTaxable, filing);
        const magi = otherTaxable + taxableSS;
        if (magi <= firstTier) lo = mid; else hi = mid;
      }
      return Math.max(0, lo);
    };

    let minFill = Infinity;
    for (let age = Math.max(63, conversionStartAge); age <= conversionEndAge; age++) {
      const yearFill = solveYearForIrmaa(age);
      if (yearFill < minFill) minFill = yearFill;
    }
    if (!Number.isFinite(minFill)) minFill = 0;
    const result = Math.max(0, Math.floor(minFill / 1000) * 1000);
    return { amount: result, constrained: true, threshold: firstTier, worstYear: true };
  }, [filing, conversionStartAge, conversionEndAge, otherIncome, ssAnnualBenefit,
      ssStartAge, withdrawalAge, withdrawalEndAge, annualWithdrawal,
      withdrawal2Age, withdrawal2EndAge, annualWithdrawal2, rmdAge, fillTo24]);

  // Strategic analysis — examines the projection and surfaces specific findings
  // about the user's settings. Produces structured strengths, concerns, and
  // suggestions tailored to their actual numbers.
  const analysis = useMemo(() => {
    const strengths = [];
    const concerns = [];
    const suggestions = [];

    const hasConversions = conversionAmount > 0;
    const conversionYears = Math.max(0, conversionEndAge - conversionStartAge + 1);
    const totalConverted = hasConversions ? conversionAmount * conversionYears : 0;

    // --- Find peak marginal bracket during conversion years and during RMD years ---
    const convYearRows = projection.filter(r => r.age >= conversionStartAge && r.age <= conversionEndAge);
    const rmdYearRows = projection.filter(r => r.age >= rmdAge);
    const peakConvBracket = convYearRows.length > 0
      ? Math.max(...convYearRows.map(r => r.conv_marginalBracket || 0)) : 0;
    const peakRmdBracket = rmdYearRows.length > 0
      ? Math.max(...rmdYearRows.map(r => r.conv_marginalBracket || 0)) : 0;

    // --- IRMAA hit count in conversion years ---
    const convIrmaaYears = convYearRows.filter(r => r.conv_irmaa > 0).length;
    const totalIrmaaYears = projection.filter(r => r.conv_irmaa > 0).length;

    // --- Final balance composition ---
    const finalRow = projection[projection.length - 1];
    const finalRoth = finalRow.conv_roth || 0;
    const finalTrad = finalRow.conv_trad || 0;
    const finalTotal = finalRoth + finalTrad;
    const rothShare = finalTotal > 0 ? finalRoth / finalTotal : 0;

    // --- Tax bracket arbitrage check: are conversions happening at lower brackets than future RMDs? ---
    const bracketArbitrage = peakRmdBracket - peakConvBracket;

    // ============== STRENGTHS ==============
    if (hasConversions && conversionStartAge < 65) {
      strengths.push({
        title: 'Pre-Medicare conversion window',
        text: `Converting before age 65 means no IRMAA Medicare premium surcharge concerns during ${Math.max(0, Math.min(conversionEndAge, 64) - conversionStartAge + 1)} of your conversion year(s). This is the cleanest window for aggressive conversions.`,
      });
    }
    if (hasConversions && ssAnnualBenefit > 0 && conversionEndAge < ssStartAge) {
      strengths.push({
        title: 'Conversions complete before SS claims',
        text: `Your conversion window ends at ${conversionEndAge}, before SS begins at ${ssStartAge}. This avoids the "tax torpedo" where conversions push more SS into the taxable column, which would inflate the effective marginal rate.`,
      });
    }
    if (hasConversions && bracketArbitrage > 0) {
      strengths.push({
        title: 'Bracket arbitrage in your favor',
        text: `You're converting at a peak bracket of ${Math.round(peakConvBracket)}% but your RMD years would otherwise hit ${Math.round(peakRmdBracket)}%. That's a ${Math.round(bracketArbitrage)}-point bracket arbitrage — paying tax now to avoid a higher rate later.`,
      });
    }
    if (hasConversions && !payTaxFromIra) {
      strengths.push({
        title: 'Paying tax from outside the IRA',
        text: 'Using taxable-account funds to pay conversion taxes preserves the full conversion amount in the Roth, where it grows tax-free. On accounts your size, this typically improves lifetime outcomes by six figures.',
      });
    }
    if (summary.mode === 'montecarlo' && summary.winRate >= 0.75) {
      strengths.push({
        title: 'Robust across market scenarios',
        text: `The strategy beats the no-conversion baseline in ${(summary.winRate * 100).toFixed(0)}% of simulated market histories. That's a strong signal — the conclusion is not dependent on a particular market outcome.`,
      });
    }

    // ============== CONCERNS ==============
    if (!hasConversions) {
      concerns.push({
        title: 'No conversions configured',
        text: `With no conversion amount entered, you're seeing the do-nothing baseline. For an IRA of ${fmtM(iraBalance)} growing at ${growthRate}%, RMDs at ${rmdAge} will be substantial and may push you into higher brackets and IRMAA tiers permanently.`,
      });
    }
    if (hasConversions && convIrmaaYears > 0) {
      concerns.push({
        title: `IRMAA triggered in ${convIrmaaYears} conversion year(s)`,
        text: `Your conversion amount pushes MAGI into IRMAA territory in ${convIrmaaYears} year(s). The IRMAA Optimizer in the controls panel can find the maximum conversion that avoids surcharges. Whether this is worth it depends on whether the bracket arbitrage exceeds the IRMAA cost.`,
      });
    }
    if (hasConversions && payTaxFromIra) {
      concerns.push({
        title: 'Paying conversion tax from the IRA itself',
        text: 'When tax is paid from the IRA, less ends up in the Roth, which compounds the cost. If you have a taxable brokerage account or cash savings to pay the conversion tax instead, uncheck "Pay tax from IRA" to see the difference — it typically improves outcomes substantially.',
      });
    }
    if (hasConversions && bracketArbitrage < 0) {
      concerns.push({
        title: 'Converting at a higher bracket than future RMDs',
        text: `You're converting at ${Math.round(peakConvBracket)}% but your RMD-year peak bracket is only ${Math.round(peakRmdBracket)}%. This is reverse arbitrage — you may be paying more tax now than you would by simply taking RMDs. Consider reducing the conversion amount or extending the window.`,
      });
    }
    if (summary.mode === 'montecarlo' && summary.winRate < 0.5) {
      concerns.push({
        title: 'Strategy underperforms in most scenarios',
        text: `The conversion strategy beats baseline in only ${(summary.winRate * 100).toFixed(0)}% of simulations. This is a weak signal — the chosen amount may be too aggressive, or the timing may not align with your tax situation.`,
      });
    }
    if (otherIncome === 0 && ssAnnualBenefit === 0 && hasConversions) {
      concerns.push({
        title: 'No other taxable income configured',
        text: 'With $0 in Other Income and no SS, the model assumes you have zero taxable income outside conversions and RMDs. If you have a pension, dividends, or part-time work, add that — it materially affects the bracket math and the conversion sweet spot.',
      });
    }
    if (hasConversions && rothShare < 0.20 && conversionYears < 10) {
      concerns.push({
        title: 'Modest Roth footprint at end of horizon',
        text: `Even with conversions, only ${(rothShare * 100).toFixed(0)}% of your final balance will be in the Roth. A longer conversion window or larger annual amount would shift more wealth to the tax-free bucket.`,
      });
    }

    // ============== SUGGESTIONS ==============
    if (!hasConversions || (hasConversions && peakConvBracket <= 12 && peakRmdBracket >= 22)) {
      suggestions.push({
        title: 'Try filling at least the 12% bracket',
        text: `Use the "Use 12%" button to fill the 12% bracket each year. This converts ${fmt(fillTo12)} per year at a low rate now — almost certainly cheaper than the 22%+ bracket your RMDs will eventually fall into.`,
      });
    }
    if (hasConversions && peakConvBracket <= 22 && peakRmdBracket >= 24) {
      suggestions.push({
        title: 'Consider going up to the 22% bracket',
        text: `Your RMDs will likely hit 24% (after standard deduction). Filling the 22% bracket now (use the "Use 22%" button) is typically still net positive when RMDs would otherwise spill into 24% — especially with IRMAA stacking on top.`,
      });
    }
    if (hasConversions && conversionEndAge >= 63 && irmaaOptimal.constrained && conversionAmount > irmaaOptimal.amount) {
      suggestions.push({
        title: 'IRMAA-aware optimization available',
        text: `Your current conversion amount of ${fmt(conversionAmount)} exceeds the IRMAA-safe ceiling of ${fmt(irmaaOptimal.amount)}. The "Apply IRMAA-Optimal Amount" button finds the largest conversion that avoids any Medicare surcharge. Worth comparing both scenarios.`,
      });
    }
    if (hasConversions && ssAnnualBenefit > 0 && conversionStartAge < ssStartAge && conversionEndAge >= ssStartAge) {
      suggestions.push({
        title: 'Consider front-loading conversions before SS claim',
        text: `Your conversion window spans the SS claim age. Conversions before SS begins are simpler — no SS taxability complication. Try shifting more of the conversion total into pre-SS years (ages ${conversionStartAge} to ${ssStartAge - 1}).`,
      });
    }
    if (filing === 'mfj' && hasConversions) {
      suggestions.push({
        title: 'Stress-test the widow/er scenario',
        text: 'MFJ brackets are roughly twice as wide as single brackets, and IRMAA thresholds are similarly larger. If one spouse passes, the survivor files single. Try toggling Filing Status to "Single" to see how the math shifts — it often makes more aggressive conversions while both spouses are alive look attractive.',
      });
    }
    if (summary.mode === 'deterministic') {
      suggestions.push({
        title: 'Enable Monte Carlo for a robustness check',
        text: 'Deterministic mode assumes a fixed return every year. Real markets are volatile. Enabling Monte Carlo shows whether the strategy holds up across a range of market scenarios and reports the win rate vs. baseline.',
      });
    }

    return { strengths, concerns, suggestions };
  }, [projection, summary, conversionAmount, conversionStartAge, conversionEndAge,
      ssAnnualBenefit, ssStartAge, payTaxFromIra, otherIncome, iraBalance,
      growthRate, rmdAge, filing, fillTo12, irmaaOptimal]);

  // Export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [copyState, setCopyState] = useState('idle'); // 'idle' | 'copied' | 'failed'

  // Build a structured plain-text summary of inputs + key projection results,
  // designed to be pasted into an AI assistant for analysis.
  const buildSummaryText = () => {
    const lines = [];
    const finalRow = projection[projection.length - 1];
    const horizonYears = endAge - currentAge + 1;

    lines.push('# ROTH CONVERSION PLAN — INPUT & PROJECTION SUMMARY');
    lines.push('');
    lines.push(`Generated by an interactive Roth conversion planner. The figures below`);
    lines.push(`represent a multi-decade projection. Please review my plan and provide:`);
    lines.push(`(1) an honest assessment of the strategy's strengths and weaknesses,`);
    lines.push(`(2) suggestions for improving lifetime tax efficiency, and`);
    lines.push(`(3) any blind spots or considerations the model may be missing.`);
    lines.push('');
    lines.push('## CURRENT SITUATION');
    lines.push(`- Age: ${currentAge}`);
    lines.push(`- Filing status: ${filing === 'mfj' ? 'Married Filing Jointly' : 'Single'}`);
    lines.push(`- Traditional IRA balance: ${fmt(iraBalance)}`);
    lines.push(`- Other annual taxable income: ${fmt(otherIncome)} (pension, dividends, etc., assumed constant)`);
    lines.push(`- Expected annual return: ${growthRate}%`);
    lines.push(`- Projection horizon: through age ${endAge} (${horizonYears} years)`);
    lines.push('');
    lines.push('## SOCIAL SECURITY');
    if (ssAnnualBenefit > 0) {
      lines.push(`- Household annual benefit: ${fmt(ssAnnualBenefit)}`);
      lines.push(`- Claiming age: ${ssStartAge}`);
    } else {
      lines.push(`- Not configured (set to $0)`);
    }
    lines.push('');
    lines.push('## WITHDRAWAL & RMD SETTINGS');
    if (annualWithdrawal > 0) {
      lines.push(`- Voluntary withdrawal range 1: ${fmt(annualWithdrawal)}/yr from age ${withdrawalAge} through ${withdrawalEndAge}`);
    } else {
      lines.push(`- Voluntary withdrawal range 1: not configured`);
    }
    if (annualWithdrawal2 > 0) {
      lines.push(`- Voluntary withdrawal range 2: ${fmt(annualWithdrawal2)}/yr from age ${withdrawal2Age} through ${withdrawal2EndAge}`);
    }
    lines.push(`- RMD start age: ${rmdAge}`);
    lines.push('');
    lines.push('## CONVERSION STRATEGY');
    if (conversionAmount > 0) {
      const totalConv = conversionAmount * Math.max(0, conversionEndAge - conversionStartAge + 1);
      lines.push(`- Annual conversion amount: ${fmt(conversionAmount)}`);
      lines.push(`- Conversion window: age ${conversionStartAge} through ${conversionEndAge} (${conversionEndAge - conversionStartAge + 1} years)`);
      lines.push(`- Total nominal amount converted: ${fmt(totalConv)}`);
      lines.push(`- Tax payment source: ${payTaxFromIra ? 'from the IRA itself (reduces Roth funding)' : 'from a taxable account (preserves full Roth amount)'}`);
    } else {
      lines.push(`- No conversions configured (do-nothing baseline)`);
    }
    lines.push('');
    lines.push('## KEY PROJECTED OUTCOMES');
    if (summary.mode === 'montecarlo') {
      lines.push(`(Monte Carlo: ${mcRuns} simulations, σ=${mcVolatility}% annual return volatility)`);
      lines.push(`- Median lifetime tax + IRMAA, no conversions: ${fmt(summary.totalNoConv)}`);
      lines.push(`- Median lifetime tax + IRMAA, with strategy: ${fmt(summary.totalConv)}`);
      lines.push(`- Median lifetime savings from strategy: ${fmt(summary.lifetimeSavings)}`);
      lines.push(`- P10–P90 savings range: ${fmt(summary.lifetimeSavings_p10)} to ${fmt(summary.lifetimeSavings_p90)}`);
      lines.push(`- Strategy win rate vs. baseline: ${(summary.winRate * 100).toFixed(1)}% of simulations`);
    } else {
      lines.push(`(Deterministic projection — fixed ${growthRate}% annual return)`);
      lines.push(`- Lifetime tax + IRMAA, no conversions: ${fmt(summary.totalNoConv)}`);
      lines.push(`- Lifetime tax + IRMAA, with strategy: ${fmt(summary.totalConv)}`);
      lines.push(`- Lifetime savings from strategy: ${fmt(summary.lifetimeSavings)}`);
      lines.push(`- Final after-tax estate (no conv): ${fmt(finalRow.noConv_estate)}`);
      lines.push(`- Final after-tax estate (with strategy): ${fmt(finalRow.conv_estate)}`);
    }
    lines.push(`- Final Traditional IRA balance: ${fmt(finalRow.conv_trad)}`);
    lines.push(`- Final Roth balance: ${fmt(finalRow.conv_roth)}`);
    lines.push(`- Final combined balance (with strategy): ${fmt(finalRow.conv_trad + finalRow.conv_roth)}`);
    lines.push('');

    // Year-by-year snapshot at key milestones + every 5 years
    lines.push('## YEAR-BY-YEAR SNAPSHOT (with strategy)');
    lines.push('Age | Convert | SS | Trad IRA | Roth | Total | Tax | IRMAA | Bracket');
    lines.push('----|---------|----|---------|------|-------|-----|-------|--------');
    const snapshotAges = new Set();
    // Always include start, end, milestones, and every 5 years
    snapshotAges.add(currentAge);
    snapshotAges.add(endAge);
    if (ssAnnualBenefit > 0) snapshotAges.add(ssStartAge);
    snapshotAges.add(65);
    snapshotAges.add(rmdAge);
    if (conversionAmount > 0) {
      snapshotAges.add(conversionStartAge);
      snapshotAges.add(conversionEndAge);
    }
    for (let a = currentAge; a <= endAge; a += 5) snapshotAges.add(a);
    const sortedAges = [...snapshotAges].filter(a => a >= currentAge && a <= endAge).sort((a, b) => a - b);
    sortedAges.forEach(a => {
      const r = projection.find(p => p.age === a);
      if (!r) return;
      const cells = [
        String(r.age).padStart(3),
        (r.conversion > 0 ? fmtK(r.conversion) : '—').padStart(7),
        (r.conv_ss > 0 ? fmtK(r.conv_ss) : '—').padStart(6),
        fmtK(r.conv_trad).padStart(7),
        (r.conv_roth > 0 ? fmtK(r.conv_roth) : '—').padStart(6),
        fmtK(r.conv_trad + r.conv_roth).padStart(7),
        fmtK(r.conv_tax).padStart(6),
        (r.conv_irmaa > 0 ? fmtK(r.conv_irmaa) : '—').padStart(5),
        `${Math.round(r.conv_marginalBracket || 0)}%`.padStart(4),
      ];
      lines.push(cells.join(' | '));
    });
    lines.push('');

    // Strategic findings from the analysis
    if (analysis.strengths.length > 0) {
      lines.push('## STRENGTHS THE MODEL IDENTIFIED');
      analysis.strengths.forEach(s => {
        lines.push(`- ${s.title}: ${s.text}`);
      });
      lines.push('');
    }
    if (analysis.concerns.length > 0) {
      lines.push('## CONCERNS THE MODEL IDENTIFIED');
      analysis.concerns.forEach(c => {
        lines.push(`- ${c.title}: ${c.text}`);
      });
      lines.push('');
    }
    if (analysis.suggestions.length > 0) {
      lines.push('## SUGGESTIONS THE MODEL OFFERED');
      analysis.suggestions.forEach(s => {
        lines.push(`- ${s.title}: ${s.text}`);
      });
      lines.push('');
    }

    lines.push('## METHODOLOGY NOTES');
    lines.push(`- Tax brackets: official IRS 2026 values per Revenue Procedure 2025-32 (post-OBBBA)`);
    lines.push(`- IRMAA brackets: 2026 estimates`);
    lines.push(`- Standard deduction MFJ 2026: $32,200; Single 2026: $16,100`);
    lines.push(`- Social Security taxation: provisional-income test applied (50% / 85% tiers)`);
    lines.push(`- RMD divisors: IRS Uniform Lifetime Table`);
    lines.push(`- State taxes: NOT modeled`);
    lines.push(`- Inflation indexing of brackets: NOT modeled (2026 dollars throughout)`);
    lines.push(`- Capital gains preferential rates: NOT modeled (ordinary rates assumed for all "Other Income")`);
    lines.push(`- Surviving-spouse filing transition: NOT modeled`);
    lines.push(`- Heir tax brackets / SECURE Act 10-year rule: NOT modeled`);
    lines.push('');
    lines.push('Please give me your honest assessment.');

    return lines.join('\n');
  };

  const handleCopy = async () => {
    const text = buildSummaryText();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyState('copied');
      } else {
        // Fallback: select and execCommand for older browsers
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopyState('copied');
      }
      setTimeout(() => setCopyState('idle'), 2000);
    } catch (err) {
      setCopyState('failed');
      setTimeout(() => setCopyState('idle'), 2000);
    }
  };

  const summaryText = exportOpen ? buildSummaryText() : '';

  return (
    <div style={styles.app}>
      <style>{globalCss}</style>

      <header style={styles.header}>
        <div style={styles.headerInner}>
          <div style={styles.brand}>
            <div style={styles.brandMark}>RC</div>
            <div>
              <div style={styles.brandTitle}>Roth Conversion Planner</div>
              <div style={styles.brandSub}>Multi-decade tax & IRMAA projection · 2026 brackets</div>
            </div>
          </div>
          <div style={styles.versionBadge}>v{APP_VERSION}</div>
        </div>
      </header>

      <div style={styles.disclaimer}>
        <strong>Not financial advice.</strong> This is a planning model for educational use.
        Tax brackets shown are official 2026 IRS values (Rev. Proc. 2025-32, post-OBBBA). IRMAA brackets are 2026 estimates.
        Future-year inflation indexing of brackets is not modeled.
        Consult a fee-only fiduciary CFP or CPA before acting.
      </div>

      <div style={styles.layout}>
        {/* === LEFT: CONTROLS === */}
        <aside style={styles.controlsPane}>
          <div style={styles.paneHeader}>
            <span style={styles.paneTitle}>Parameters</span>
          </div>

          <ControlGroup label="Your Situation">
            <NumberInput label="Traditional IRA Balance" value={iraBalance} onChange={setIraBalance} prefix="$" step={25000} />
            <NumberInput label="Current Age" value={currentAge} onChange={setCurrentAge} step={1} />
            <SelectInput label="Filing Status" value={filing} onChange={setFiling} options={[
              { value: 'mfj', label: 'Married Filing Jointly' },
              { value: 'single', label: 'Single' },
            ]} />
            <NumberInput label="Other Annual Income (pension, dividends)" value={otherIncome} onChange={setOtherIncome} prefix="$" step={5000} />
            <NumberInput label="Expected Growth Rate" value={growthRate} onChange={setGrowthRate} suffix="%" step={0.5} />
          </ControlGroup>

          <ControlGroup label="Social Security">
            <NumberInput label="Annual SS Benefit (household)" value={ssAnnualBenefit} onChange={setSsAnnualBenefit} prefix="$" step={1000} />
            <NumberInput label="SS Claiming Age" value={ssStartAge} onChange={setSsStartAge} step={1} />
            <div style={styles.hint}>
              Up to 85% of benefits become taxable once provisional income exceeds {filing === 'mfj' ? '$44K' : '$34K'}.
              Large IRA withdrawals or conversions can pull SS into taxation — a hidden marginal-rate trap.
            </div>
          </ControlGroup>

          <ControlGroup label="Withdrawals (Pre-RMD)">
            <div style={styles.subgroupLabel}>Range 1</div>
            <NumberInput label="Annual Amount" value={annualWithdrawal} onChange={setAnnualWithdrawal} prefix="$" step={5000} />
            <div style={styles.rangeRow}>
              <NumberInput label="From Age" value={withdrawalAge} onChange={setWithdrawalAge} step={1} />
              <NumberInput label="Through Age" value={withdrawalEndAge} onChange={setWithdrawalEndAge} step={1} />
            </div>
            <div style={styles.subgroupLabel}>Range 2 (optional)</div>
            <NumberInput label="Annual Amount" value={annualWithdrawal2} onChange={setAnnualWithdrawal2} prefix="$" step={5000} />
            <div style={styles.rangeRow}>
              <NumberInput label="From Age" value={withdrawal2Age} onChange={setWithdrawal2Age} step={1} />
              <NumberInput label="Through Age" value={withdrawal2EndAge} onChange={setWithdrawal2EndAge} step={1} />
            </div>
            <NumberInput label="RMD Start Age" value={rmdAge} onChange={setRmdAge} step={1} />
            <div style={styles.hint}>
              Two voluntary withdrawal ranges, e.g. a bridge income from 60–66 and a different amount 67–74.
              Range 1 takes precedence in any overlapping years. RMDs override both once active.
              SECURE 2.0: RMDs start at age 73 if born 1951–1959, age 75 if born 1960+.
            </div>
          </ControlGroup>

          <ControlGroup label="Conversion Strategy">
            <NumberInput label="Annual Conversion Amount" value={conversionAmount} onChange={setConversionAmount} prefix="$" step={5000} />
            <NumberInput label="Convert From Age" value={conversionStartAge} onChange={setConversionStartAge} step={1} />
            <NumberInput label="Convert Through Age" value={conversionEndAge} onChange={setConversionEndAge} step={1} />
            <CheckboxInput label="Pay tax from IRA (vs. taxable account)" checked={payTaxFromIra} onChange={setPayTaxFromIra} />
            <div style={styles.hint}>Paying from a taxable account meaningfully improves the math.</div>
          </ControlGroup>

          <ControlGroup label="Bracket-Fill Suggestions">
            <div style={styles.suggestion}>
              <div style={styles.suggLabel}>Fill 12% bracket</div>
              <div style={styles.suggValue}>{fmt(fillTo12)}</div>
            </div>
            <div style={styles.suggestion}>
              <div style={styles.suggLabel}>Fill 22% bracket</div>
              <div style={styles.suggValue}>{fmt(fillTo22)}</div>
            </div>
            <div style={styles.suggestion}>
              <div style={styles.suggLabel}>Fill 24% bracket</div>
              <div style={styles.suggValue}>{fmt(fillTo24)}</div>
            </div>
            <div style={styles.suggButtons}>
              <button data-suggestion style={styles.suggBtn} onClick={() => setConversionAmount(Math.round(fillTo12 / 1000) * 1000)}>Use 12%</button>
              <button data-suggestion style={styles.suggBtn} onClick={() => setConversionAmount(Math.round(fillTo22 / 1000) * 1000)}>Use 22%</button>
              <button data-suggestion style={styles.suggBtn} onClick={() => setConversionAmount(Math.round(fillTo24 / 1000) * 1000)}>Use 24%</button>
            </div>
          </ControlGroup>

          <ControlGroup label="IRMAA Optimizer">
            <div style={styles.irmaaCard}>
              <div style={styles.irmaaKicker}>MAX CONVERSION · NO IRMAA</div>
              <div style={styles.irmaaValue}>{fmt(irmaaOptimal.amount)}</div>
              <div style={styles.irmaaDetail}>
                {irmaaOptimal.constrained
                  ? `Keeps MAGI under the first IRMAA tier (${fmt(irmaaOptimal.threshold)}) during years that affect Medicare premiums.`
                  : `Conversion window ends before age 63, so no IRMAA constraint applies. Showing 24% bracket fill instead.`}
              </div>
              <button
                data-irmaa
                style={styles.irmaaBtn}
                onClick={() => setConversionAmount(irmaaOptimal.amount)}
              >
                Apply IRMAA-Optimal Amount
              </button>
            </div>
            <div style={styles.hint}>
              IRMAA uses a 2-year lookback: age 65 premiums are based on age 63 income.
              The optimizer finds the binding constraint year and accounts for SS provisional-income taxation.
            </div>
          </ControlGroup>

          <ControlGroup label="Monte Carlo Simulation">
            <CheckboxInput
              label="Enable Monte Carlo (stochastic returns)"
              checked={useMonteCarlo}
              onChange={setUseMonteCarlo}
              tooltip="Instead of assuming a fixed annual return, runs many simulations with random year-over-year returns to show a range of possible outcomes — including how the strategy performs in good and bad market scenarios."
            />
            {useMonteCarlo && (
              <>
                <NumberInput
                  label="Number of Simulations"
                  value={mcRuns}
                  onChange={setMcRuns}
                  step={100}
                  tooltip="How many alternate market scenarios to run. More simulations give smoother percentile bands but take longer to compute. 500 is enough to see the shape of the distribution; 1,000+ for sharper P10/P90 estimates."
                />
                <NumberInput
                  label="Annual Return Volatility (σ)"
                  value={mcVolatility}
                  onChange={setMcVolatility}
                  suffix="%"
                  step={1}
                  tooltip="Standard deviation of yearly returns. Higher volatility means a wider range of outcomes. Reference points: 100% stocks ≈ 15–18%, balanced 60/40 portfolio ≈ 10–12%, conservative 40/60 ≈ 7–9%."
                />
                <NumberInput
                  label="Random Seed (for reproducibility)"
                  value={mcSeed}
                  onChange={setMcSeed}
                  step={1}
                  tooltip="Initializes the random number generator. Same seed = same sequence of simulated returns, so results are reproducible. Change the seed to explore a different set of alternate market histories."
                />
                <div style={styles.hint}>
                  Each year's return is drawn from N(μ={growthRate}%, σ={mcVolatility}%).
                  500 runs is a reasonable default; 1,000+ for tighter percentile bands.
                  S&P 500 historical volatility is ~15–18%; a 60/40 portfolio is ~10–12%.
                </div>
              </>
            )}
          </ControlGroup>

          <ControlGroup label="Projection Horizon">
            <NumberInput label="Project To Age" value={endAge} onChange={setEndAge} step={1} />
          </ControlGroup>
        </aside>

        {/* === RIGHT: RESULTS === */}
        <main style={styles.resultsPane}>
          <div style={styles.paneHeader}>
            <span style={styles.paneTitle}>Results</span>
            <button
              type="button"
              data-export
              style={styles.exportBtn}
              onClick={() => setExportOpen(true)}
            >
              <span style={styles.exportBtnIcon}>↗</span>
              Export for AI analysis
            </button>
          </div>

          <AnalysisCard analysis={analysis} />

          <div style={styles.summaryGrid}>
            <SummaryCard
              kicker={summary.mode === 'montecarlo' ? "MEDIAN LIFETIME COST" : "LIFETIME TAX & IRMAA"}
              label="Without Conversions"
              value={fmt(summary.totalNoConv)}
              detail={summary.mode === 'deterministic'
                ? `Tax ${fmtK(totalNoConvTax)}  ·  IRMAA ${fmtK(totalNoConvIrmaa)}`
                : `Median across ${mcRuns} simulations`}
              tone="neutral"
            />
            <SummaryCard
              kicker={summary.mode === 'montecarlo' ? "MEDIAN LIFETIME COST" : "LIFETIME TAX & IRMAA"}
              label="With Conversions"
              value={fmt(summary.totalConv)}
              detail={summary.mode === 'deterministic'
                ? `Tax ${fmtK(totalConvTax)}  ·  IRMAA ${fmtK(totalConvIrmaa)}`
                : `Median across ${mcRuns} simulations`}
              tone="neutral"
            />
            <SummaryCard
              kicker={summary.mode === 'montecarlo' ? "MEDIAN DIFFERENCE" : "DIFFERENCE"}
              label={lifetimeSavings >= 0 ? "Lifetime Savings" : "Lifetime Cost"}
              value={fmt(Math.abs(lifetimeSavings))}
              detail={summary.mode === 'montecarlo'
                ? `P10 ${fmtK(summary.lifetimeSavings_p10)}  ·  P90 ${fmtK(summary.lifetimeSavings_p90)}`
                : (lifetimeSavings >= 0 ? "Conversions reduce lifetime burden" : "Conversions increase lifetime burden")}
              tone={lifetimeSavings >= 0 ? 'positive' : 'negative'}
            />
            {summary.mode === 'montecarlo' ? (
              <SummaryCard
                kicker="STRATEGY WIN RATE"
                label="Conversions Beat Baseline"
                value={`${(summary.winRate * 100).toFixed(1)}%`}
                detail={`In ${Math.round(summary.winRate * mcRuns)} of ${mcRuns} simulations`}
                tone={summary.winRate >= 0.5 ? 'positive' : 'negative'}
              />
            ) : (
              <SummaryCard
                kicker={`ESTATE AT AGE ${endAge}`}
                label={estateImprovement >= 0 ? "After-Tax Improvement" : "After-Tax Reduction"}
                value={fmt(Math.abs(estateImprovement))}
                detail="Roth + after-tax traditional"
                tone={estateImprovement >= 0 ? 'positive' : 'negative'}
              />
            )}
          </div>

          {/* Chart 1: Account balances */}
          <ChartCard
            title="Account Balances Over Time"
            subtitle={summary.mode === 'montecarlo'
              ? "Median balance with P10–P90 uncertainty bands across simulations"
              : "Traditional IRA vs. converted Roth balance, with and without strategy"}
          >
            <ResponsiveContainer width="100%" height={320}>
              <ComposedChart data={projection} margin={{ top: 20, right: 20, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="2 4" stroke="var(--rule)" />
                <XAxis dataKey="age" stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <YAxis tickFormatter={(v) => '$' + (v/1e6).toFixed(1) + 'M'} stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <Tooltip content={<CustomTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'var(--mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }} />
                {summary.mode === 'montecarlo' && (
                  <Area key="nocb" type="monotone" dataKey="noConv_total_band" stroke="none" fill="var(--accent)" fillOpacity={0.18} name="No Conv P10–P90" isAnimationActive={false} />
                )}
                {summary.mode === 'montecarlo' && (
                  <Area key="ccb" type="monotone" dataKey="conv_total_band" stroke="none" fill="var(--teal)" fillOpacity={0.22} name="Strategy P10–P90" isAnimationActive={false} />
                )}
                {summary.mode === 'deterministic' && (
                  <Area key="croth" type="monotone" dataKey="conv_roth" stackId="1" stroke="var(--teal)" fill="var(--teal-fill)" name="Roth (w/ strategy)" />
                )}
                {summary.mode === 'deterministic' && (
                  <Area key="ctrad" type="monotone" dataKey="conv_trad" stackId="1" stroke="var(--ink)" fill="var(--ink-fill)" name="Traditional (w/ strategy)" />
                )}
                {summary.mode === 'montecarlo' && (
                  <Line key="ncline" type="monotone" dataKey="noConv_total" stroke="var(--accent)" strokeWidth={2.5} strokeDasharray="4 3" dot={false} name="No Conv (median)" isAnimationActive={false} />
                )}
                {summary.mode === 'montecarlo' && (
                  <Line key="cline" type="monotone" dataKey="conv_total" stroke="var(--teal)" strokeWidth={2.5} dot={false} name="Strategy (median)" isAnimationActive={false} />
                )}
                {summary.mode === 'deterministic' && (
                  <Line key="ncdline" type="monotone" dataKey="noConv_total" stroke="var(--accent)" strokeWidth={2.5} strokeDasharray="4 3" dot={false} name="No Conversion (Total)" />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </ChartCard>

          {/* Monte Carlo Distribution Histogram */}
          {summary.mode === 'montecarlo' && (() => {
            const histData = buildHistogram(summary.lifetimeSavingsList, 30);
            return (
            <ChartCard
              title="Distribution of Lifetime Savings"
              subtitle={`How the conversion strategy performs across ${mcRuns} market scenarios — bars show the count of simulations falling in each bucket`}
            >
              <ResponsiveContainer width="100%" height={300}>
                <BarChart
                  data={histData}
                  margin={{ top: 20, right: 20, left: 10, bottom: 10 }}
                >
                  <CartesianGrid strokeDasharray="2 4" stroke="var(--rule)" />
                  <XAxis
                    dataKey="bucket"
                    stroke="var(--ink-soft)"
                    style={{ fontSize: 10, fontFamily: 'var(--mono)' }}
                    tickFormatter={(v) => fmtK(v)}
                  />
                  <YAxis
                    stroke="var(--ink-soft)"
                    style={{ fontSize: 11, fontFamily: 'var(--mono)' }}
                    label={{ value: 'Simulations', angle: -90, position: 'insideLeft', style: { fontFamily: 'var(--mono)', fontSize: 10, fill: 'var(--ink-soft)', letterSpacing: '0.1em' } }}
                  />
                  <Tooltip content={<HistTooltip />} />
                  <Bar dataKey="count" name="Simulations">
                    {histData.map((entry, i) => (
                      <Cell key={i} fill={entry.bucket >= 0 ? 'var(--teal)' : 'var(--accent)'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <div style={styles.histLegend}>
                <span><span style={{ ...styles.legendSwatch, background: 'var(--teal)' }} /> Strategy wins (savings &gt; 0)</span>
                <span><span style={{ ...styles.legendSwatch, background: 'var(--accent)' }} /> Strategy loses (savings &lt; 0)</span>
              </div>
            </ChartCard>
            );
          })()}

          {/* Chart 2: Annual tax burden */}
          <ChartCard title="Annual Tax + IRMAA Burden" subtitle="Yearly federal tax plus Medicare surcharges">
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={projection} margin={{ top: 20, right: 20, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="2 4" stroke="var(--rule)" />
                <XAxis dataKey="age" stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <YAxis tickFormatter={(v) => '$' + (v/1000) + 'K'} stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <Tooltip content={<CustomTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'var(--mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }} />
                <Bar dataKey="noConv_tax" fill="var(--accent)" name="No Conv: Tax" />
                <Bar dataKey="noConv_irmaa" fill="var(--accent-soft)" name="No Conv: IRMAA" />
                <Bar dataKey="conv_tax" fill="var(--teal)" name="Strategy: Tax" />
                <Bar dataKey="conv_irmaa" fill="var(--teal-soft)" name="Strategy: IRMAA" />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>

          {/* Tax-by-bracket stacked chart */}
          <ChartCard
            title="Tax by Bracket — Conversion Strategy"
            subtitle="Bars show how each year's federal tax is distributed across brackets. The dashed line overlays the IRMAA Medicare surcharge for the same year."
          >
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart
                data={projection.map(d => {
                  const bb = d.conv_taxByBracket || [];
                  const row = { age: d.age, irmaa: d.conv_irmaa || 0 };
                  bb.forEach((b) => {
                    const key = `tax_${Math.round(b.rate * 100)}`;
                    row[key] = b.taxInBracket;
                  });
                  return row;
                })}
                margin={{ top: 20, right: 20, left: 10, bottom: 10 }}
              >
                <CartesianGrid strokeDasharray="2 4" stroke="var(--rule)" />
                <XAxis dataKey="age" stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <YAxis tickFormatter={(v) => '$' + Math.round(v/1000) + 'K'} stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <Tooltip content={<BracketTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'var(--mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }} />
                <Bar dataKey="tax_10" stackId="brackets" fill="#a8d5b8" name="10% bracket" />
                <Bar dataKey="tax_12" stackId="brackets" fill="#7ab895" name="12% bracket" />
                <Bar dataKey="tax_22" stackId="brackets" fill="#e8a838" name="22% bracket" />
                <Bar dataKey="tax_24" stackId="brackets" fill="#d97f30" name="24% bracket" />
                <Bar dataKey="tax_32" stackId="brackets" fill="#d63329" name="32% bracket" />
                <Bar dataKey="tax_35" stackId="brackets" fill="#a02d22" name="35% bracket" />
                <Bar dataKey="tax_37" stackId="brackets" fill="#6b1d16" name="37% bracket" />
                <Line type="monotone" dataKey="irmaa" stroke="var(--accent)" strokeWidth={2.5} strokeDasharray="5 3" dot={{ r: 2.5, fill: 'var(--accent)' }} name="IRMAA surcharge" isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </ChartCard>

          {/* Chart 3: Cumulative comparison */}
          <ChartCard title="Cumulative Tax + IRMAA Paid" subtitle="Tax and IRMAA shown separately, with combined totals — where the strategies diverge over the lifetime">
            <ResponsiveContainer width="100%" height={340}>
              <LineChart data={projection.map(d => ({
                age: d.age,
                noConv_tax: d.noConv_cumTax,
                noConv_irmaa: d.noConv_cumIrmaa,
                noConv_total: d.noConv_cumTax + d.noConv_cumIrmaa,
                conv_tax: d.conv_cumTax,
                conv_irmaa: d.conv_cumIrmaa,
                conv_total: d.conv_cumTax + d.conv_cumIrmaa,
              }))} margin={{ top: 20, right: 20, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="2 4" stroke="var(--rule)" />
                <XAxis dataKey="age" stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <YAxis tickFormatter={(v) => '$' + (v/1000) + 'K'} stroke="var(--ink-soft)" style={{ fontSize: 11, fontFamily: 'var(--mono)' }} />
                <Tooltip content={<CustomTooltip />} />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'var(--mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }} />
                <Line type="monotone" dataKey="noConv_tax" stroke="var(--accent)" strokeWidth={2} dot={false} name="No Conv: Tax" />
                <Line type="monotone" dataKey="noConv_irmaa" stroke="var(--accent-soft)" strokeWidth={1.5} strokeDasharray="5 3" dot={false} name="No Conv: IRMAA" />
                <Line type="monotone" dataKey="noConv_total" stroke="var(--accent)" strokeWidth={3.5} dot={false} name="No Conv: Total" />
                <Line type="monotone" dataKey="conv_tax" stroke="var(--teal)" strokeWidth={2} dot={false} name="Strategy: Tax" />
                <Line type="monotone" dataKey="conv_irmaa" stroke="var(--teal-soft)" strokeWidth={1.5} strokeDasharray="5 3" dot={false} name="Strategy: IRMAA" />
                <Line type="monotone" dataKey="conv_total" stroke="var(--teal)" strokeWidth={3.5} dot={false} name="Strategy: Total" />
              </LineChart>
            </ResponsiveContainer>
          </ChartCard>

          {/* Year-by-year table */}
          <ChartCard title="Year-by-Year Schedule" subtitle="Full projection by age. Click any row to see federal tax broken down by bracket plus conversion headroom.">
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.thNarrow}></th>
                    <th style={styles.th}>Age</th>
                    <th style={styles.th}>Convert</th>
                    <th style={styles.th}>SS</th>
                    <th style={styles.th}>Cum. SS</th>
                    <th style={styles.th}>Trad. IRA</th>
                    <th style={styles.th}>Roth</th>
                    <th style={styles.th}>Total</th>
                    <th style={styles.th}>RMD/WD</th>
                    <th style={styles.th}>Tax</th>
                    <th style={styles.th}>IRMAA</th>
                    <th style={styles.th}>Bracket</th>
                  </tr>
                </thead>
                <tbody>
                  {projection.map((row, i) => {
                    const isOpen = expandedRows.has(row.age);
                    const baseStyle = i % 2 === 0 ? styles.trEven : styles.trOdd;
                    // Determine if this row is a milestone year
                    let milestone = null;
                    if (ssAnnualBenefit > 0 && row.age === ssStartAge) {
                      milestone = { label: 'SS BEGINS', color: 'var(--teal)' };
                    } else if (row.age === 65) {
                      milestone = { label: 'MEDICARE / IRMAA', color: 'var(--accent)' };
                    } else if (row.age === rmdAge) {
                      milestone = { label: 'RMDs BEGIN', color: 'var(--plum)' };
                    }
                    const rowStyle = milestone
                      ? { ...baseStyle, ...styles.trMilestone, borderLeftColor: milestone.color, cursor: 'pointer' }
                      : { ...baseStyle, cursor: 'pointer' };
                    return (
                      <React.Fragment key={i}>
                        <tr
                          style={rowStyle}
                          onClick={() => toggleRow(row.age)}
                        >
                          <td style={styles.tdChevron}>
                            <span style={{
                              display: 'inline-block',
                              transition: 'transform 0.15s',
                              transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                              fontFamily: 'var(--mono)',
                              fontSize: 11,
                              color: 'var(--ink-soft)',
                            }}>▶</span>
                          </td>
                          <td style={milestone ? { ...styles.tdAge, color: milestone.color } : styles.tdAge}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                              <span>{row.age}</span>
                              {milestone && (
                                <span style={{ ...styles.milestoneBadge, color: milestone.color, borderColor: milestone.color }}>
                                  {milestone.label}
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={styles.td}>{row.conversion > 0 ? fmtK(row.conversion) : '—'}</td>
                          <td style={styles.td}>{row.conv_ss > 0 ? fmtK2(row.conv_ss) : '—'}</td>
                          <td style={styles.td}>{row.conv_cumSS > 0 ? fmtK(row.conv_cumSS) : '—'}</td>
                          <td style={styles.td}>{fmtM(row.conv_trad)}</td>
                          <td style={styles.td}>{row.conv_roth > 0 ? fmtM(row.conv_roth) : '—'}</td>
                          <td style={styles.tdTotal}>{fmtM(row.conv_trad + row.conv_roth)}</td>
                          <td style={styles.td}>{row.conv_withdrawal > 0 ? fmtK1(row.conv_withdrawal) : '—'}</td>
                          <td style={styles.td}>{fmtK1(row.conv_tax)}</td>
                          <td style={styles.td}>{row.conv_irmaa > 0 ? fmtK(row.conv_irmaa) : '—'}</td>
                          <td style={styles.tdBracket}>{Math.round(row.conv_marginalBracket)}%</td>
                        </tr>
                        {isOpen && (
                          <tr style={styles.expandedRow}>
                            <td colSpan={12} style={styles.expandedCell}>
                              <RowDetail row={row} filing={filing} otherIncome={otherIncome} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </ChartCard>

          <footer style={styles.footer}>
            <div style={styles.footerText}>
              <strong>Methodology note.</strong> Figures are projections based on stated assumptions and official 2026 IRS brackets (Rev. Proc. 2025-32).
              Actual results will differ. Reasonable people disagree on whether to fill the 22% or 24% bracket;
              the answer depends on your specific RMD trajectory, surviving-spouse risk, and state tax outlook.
            </div>
          </footer>
        </main>
      </div>

      {exportOpen && (
        <div style={styles.modalBackdrop} onClick={() => setExportOpen(false)}>
          <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <div>
                <div style={styles.modalKicker}>Export</div>
                <h2 style={styles.modalTitle}>Plan summary for AI analysis</h2>
                <div style={styles.modalLede}>
                  Copy this summary and paste it into Claude, ChatGPT, Gemini, or any AI assistant
                  to get a second opinion on your strategy. The summary includes your inputs, key
                  projection results, model findings, and methodology caveats.
                </div>
              </div>
              <button
                type="button"
                data-modal-close
                style={styles.modalClose}
                onClick={() => setExportOpen(false)}
                aria-label="Close"
              >×</button>
            </div>
            <div style={styles.modalBody}>
              <textarea
                readOnly
                value={summaryText}
                style={styles.modalTextarea}
                onFocus={(e) => e.target.select()}
              />
            </div>
            <div style={styles.modalFooter}>
              <div style={styles.modalFooterHint}>
                {copyState === 'copied' && '✓ Copied to clipboard'}
                {copyState === 'failed' && '✗ Could not copy — select the text manually'}
                {copyState === 'idle' && `${summaryText.split('\n').length} lines · ${summaryText.length.toLocaleString()} chars`}
              </div>
              <div style={styles.modalFooterActions}>
                <button type="button" data-modal-secondary style={styles.modalBtnSecondary} onClick={() => setExportOpen(false)}>
                  Close
                </button>
                <button type="button" data-modal-primary style={styles.modalBtnPrimary} onClick={handleCopy}>
                  {copyState === 'copied' ? 'Copied!' : 'Copy to clipboard'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// === COMPONENTS ===
const ControlGroup = ({ label, children }) => (
  <div style={styles.controlGroup}>
    <div style={styles.groupLabel}>{label}</div>
    <div style={styles.groupBody}>{children}</div>
  </div>
);

const InfoTip = ({ text }) => (
  <span className="infotip" style={styles.infoTipWrap} tabIndex={0}>
    <span className="infotip-icon" style={styles.infoTipIcon}>i</span>
    <span className="infotip-bubble" style={styles.infoTipBubble}>{text}</span>
  </span>
);

const NumberInput = ({ label, value, onChange, prefix, suffix, step = 1, tooltip }) => {
  const isDollar = prefix === '$';
  // For dollar inputs, render as text with comma grouping. Strip non-digits on
  // input so the user can type "1,000,000" or "1000000" or even just paste with
  // dollar signs — we extract digits and update the numeric value.
  const handleChange = (e) => {
    if (isDollar) {
      const digits = e.target.value.replace(/[^0-9.-]/g, '');
      const n = parseFloat(digits);
      onChange(Number.isFinite(n) ? n : 0);
    } else {
      onChange(parseFloat(e.target.value) || 0);
    }
  };
  const displayValue = isDollar
    ? (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '0')
    : value;
  return (
    <label style={styles.field}>
      <span style={styles.fieldLabel}>
        {label}
        {tooltip && <InfoTip text={tooltip} />}
      </span>
      <div style={styles.inputWrap}>
        {prefix && <span style={styles.affix}>{prefix}</span>}
        <input
          type={isDollar ? 'text' : 'number'}
          inputMode={isDollar ? 'numeric' : 'decimal'}
          value={displayValue}
          step={step}
          onChange={handleChange}
          style={styles.input}
        />
        {suffix && <span style={styles.affix}>{suffix}</span>}
      </div>
    </label>
  );
};

const SelectInput = ({ label, value, onChange, options }) => (
  <label style={styles.field}>
    <span style={styles.fieldLabel}>{label}</span>
    <select value={value} onChange={(e) => onChange(e.target.value)} style={styles.select}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  </label>
);

const CheckboxInput = ({ label, checked, onChange, tooltip }) => (
  <label style={styles.checkField}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={styles.checkbox} />
    <span style={styles.checkLabel}>
      {label}
      {tooltip && <InfoTip text={tooltip} />}
    </span>
  </label>
);

// Color palette for tax brackets — matches the bracket-stack chart so visual
// recognition carries across both views.
const BRACKET_COLORS = {
  10: '#a8d5b8',
  12: '#7ab895',
  22: '#e8a838',
  24: '#d97f30',
  32: '#d63329',
  35: '#a02d22',
  37: '#6b1d16',
};

const RowDetail = ({ row, filing, otherIncome }) => {
  const bb = row.conv_taxByBracket || [];
  const total = bb.reduce((s, b) => s + b.taxInBracket, 0);
  const stdDed = STD_DEDUCTION_2026[filing];
  const conv = row.conversion || 0;
  const wd = row.conv_withdrawal || 0;
  const ss = row.conv_ss || 0;
  const taxableSS = row.conv_taxableSS || 0;
  const other = otherIncome || 0;
  const totalIncomeInBrackets = bb.reduce((s, b) => s + b.incomeInBracket, 0);

  return (
    <div style={styles.detailWrap}>
      <div style={styles.detailGrid}>
        {/* Left column: income composition */}
        <div style={styles.detailCol}>
          <div style={styles.detailHeading}>Income for the Year</div>
          <DetailLine label="Other Income (pension, dividends, etc.)" value={other} faded={!other} />
          <DetailLine label="RMD / Withdrawal" value={wd} faded={!wd} />
          <DetailLine label="Conversion" value={conv} faded={!conv} />
          <DetailLine label="Social Security (gross)" value={ss} faded={!ss} />
          <DetailLine label="  Taxable portion of SS" value={taxableSS} faded={!ss} indent />
          <DetailLine label="Standard Deduction" value={-stdDed} subtle />
          <DetailLine label="Taxable Income" value={totalIncomeInBrackets} bold />
        </div>

        {/* Right column: bracket breakdown */}
        <div style={styles.detailCol}>
          <div style={styles.detailHeading}>Federal Tax by Bracket</div>
          {bb.length === 0 && (
            <div style={styles.detailEmpty}>No federal tax owed this year.</div>
          )}
          {bb.map((b, idx) => {
            const pct = Math.round(b.rate * 100);
            // Compute this bracket's full width (top of this bracket - top of previous)
            const brackets = TAX_BRACKETS_2026[filing];
            const bIdx = brackets.findIndex(br => Math.abs(br.rate - b.rate) < 1e-9);
            const prevTop = bIdx > 0 ? brackets[bIdx - 1].top : 0;
            const thisTop = brackets[bIdx].top;
            const bracketWidth = Number.isFinite(thisTop) ? (thisTop - prevTop) : null;
            // Fill % of this bracket's capacity that was actually used
            const fillPct = bracketWidth && bracketWidth > 0
              ? Math.min(100, (b.incomeInBracket / bracketWidth) * 100)
              : 100; // top bracket is unbounded; treat as fully filled if reached
            return (
              <div key={idx} style={styles.bracketRow}>
                <div style={styles.bracketLabel}>
                  <span style={{ ...styles.bracketSwatch, background: BRACKET_COLORS[pct] || '#888' }} />
                  <span style={styles.bracketPct}>{pct}%</span>
                  <span style={styles.bracketIncome}>on {fmt(b.incomeInBracket)}</span>
                </div>
                <div style={styles.bracketBarTrack} title={bracketWidth ? `${Math.round(fillPct)}% of the ${pct}% bracket used (${fmt(b.incomeInBracket)} of ${fmt(bracketWidth)})` : 'Top bracket — unbounded'}>
                  <div style={{ ...styles.bracketBarFill, width: `${fillPct}%`, background: BRACKET_COLORS[pct] || '#888' }} />
                </div>
                <div style={styles.bracketTax}>{fmt(b.taxInBracket)}</div>
              </div>
            );
          })}
          {bb.length > 0 && (
            <div style={styles.bracketTotalRow}>
              <span>Total federal tax</span>
              <span>{fmt(total)}</span>
            </div>
          )}
          {row.conv_irmaa > 0 && (
            <div style={styles.detailIrmaa}>
              + IRMAA Medicare surcharge: <strong>{fmt(row.conv_irmaa)}</strong>
            </div>
          )}
          {row.conv_headroom !== undefined && (
            <div style={styles.detailHeadroom}>
              <div style={styles.detailHeadroomLabel}>Conversion headroom</div>
              <div style={styles.detailHeadroomValue}>
                {row.conv_headroom > 0 ? fmt(row.conv_headroom) : '—'}
                <span style={styles.detailHeadroomBracket}>
                  {row.conv_headroom > 0
                    ? ` available in the ${Math.round(row.conv_marginalBracket)}% bracket`
                    : ' (currently at top of bracket)'}
                </span>
              </div>
              <div style={styles.detailHeadroomHint}>
                Additional conversion that would fit at this year's marginal rate before crossing into the next bracket.
                Accounts for SS provisional-income feedback.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const DetailLine = ({ label, value, faded, subtle, bold, indent }) => (
  <div style={{
    display: 'flex',
    justifyContent: 'space-between',
    padding: '4px 0',
    fontFamily: 'var(--mono)',
    fontSize: 12,
    color: faded ? 'var(--ink-soft)' : subtle ? 'var(--ink-soft)' : 'var(--ink)',
    fontWeight: bold ? 700 : 400,
    borderTop: bold ? '1px solid var(--rule)' : 'none',
    marginTop: bold ? 6 : 0,
    paddingTop: bold ? 8 : 4,
    paddingLeft: indent ? 16 : 0,
    fontStyle: indent ? 'italic' : 'normal',
  }}>
    <span>{label}</span>
    <span>{faded && !value ? '—' : (value < 0 ? '−' + fmt(-value) : fmt(value))}</span>
  </div>
);

const AnalysisCard = ({ analysis }) => {
  const sections = [
    { key: 'strengths', items: analysis.strengths, title: 'Strengths', icon: '✓', color: 'var(--teal)' },
    { key: 'concerns', items: analysis.concerns, title: 'Concerns', icon: '!', color: 'var(--accent)' },
    { key: 'suggestions', items: analysis.suggestions, title: 'Suggestions', icon: '→', color: 'var(--plum)' },
  ];
  const hasAny = sections.some(s => s.items.length > 0);
  if (!hasAny) return null;

  return (
    <section style={styles.analysisCard}>
      <div style={styles.analysisHeader}>
        <div style={styles.analysisKicker}>Plan Analysis</div>
        <h2 style={styles.analysisTitle}>Strategic Insights</h2>
        <div style={styles.analysisLede}>
          A read of your current settings and projections — what's working, what isn't,
          and where the strategy could be sharpened. Not a substitute for a CFP, but a
          sanity check on the levers you're pulling.
        </div>
      </div>
      <div style={styles.analysisGrid}>
        {sections.map(s => (
          s.items.length > 0 && (
            <div key={s.key} style={styles.analysisSection}>
              <div style={{ ...styles.analysisSectionHeader, color: s.color, borderBottomColor: s.color }}>
                <span style={{ ...styles.analysisIcon, background: s.color }}>{s.icon}</span>
                <span>{s.title}</span>
                <span style={styles.analysisCount}>{s.items.length}</span>
              </div>
              <div style={styles.analysisItems}>
                {s.items.map((item, i) => (
                  <div key={i} style={styles.analysisItem}>
                    <div style={{ ...styles.analysisItemTitle, color: s.color }}>{item.title}</div>
                    <div style={styles.analysisItemText}>{item.text}</div>
                  </div>
                ))}
              </div>
            </div>
          )
        ))}
      </div>
    </section>
  );
};

const SummaryCard = ({ kicker, label, value, detail, tone }) => {
  const toneColor = tone === 'positive' ? 'var(--teal)' : tone === 'negative' ? 'var(--danger)' : 'var(--ink)';
  return (
    <div style={{ ...styles.summaryCard, borderTopColor: toneColor }}>
      <div style={styles.summaryKicker}>{kicker}</div>
      <div style={styles.summaryLabel}>{label}</div>
      <div style={{ ...styles.summaryValue, color: toneColor }}>{value}</div>
      <div style={styles.summaryDetail}>{detail}</div>
    </div>
  );
};

const ChartCard = ({ title, subtitle, children }) => (
  <section style={styles.chartCard}>
    <div style={styles.chartHeader}>
      <h2 style={styles.chartTitle}>{title}</h2>
      <div style={styles.chartSubtitle}>{subtitle}</div>
    </div>
    <div style={styles.chartBody}>{children}</div>
  </section>
);

const CustomTooltip = ({ active, payload, label }) => {
  if (!active || !payload || !payload.length) return null;
  return (
    <div style={styles.tooltip}>
      <div style={styles.tooltipLabel}>AGE {label}</div>
      {payload.map((p, i) => (
        <div key={i} style={styles.tooltipRow}>
          <span style={{ ...styles.tooltipDot, background: p.color }} />
          <span style={styles.tooltipName}>{p.name}</span>
          <span style={styles.tooltipValue}>{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
};

const HistTooltip = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload;
  return (
    <div style={styles.tooltip}>
      <div style={styles.tooltipLabel}>BUCKET {fmtK(d.bucket)}</div>
      <div style={styles.tooltipRow}>
        <span style={styles.tooltipName}>Simulations</span>
        <span style={styles.tooltipValue}>{d.count}</span>
      </div>
    </div>
  );
};

const BracketTooltip = ({ active, payload, label }) => {
  if (!active || !payload || !payload.length) return null;
  // Separate the IRMAA line (overlay) from bracket bars so it's not summed
  // into "total tax" — IRMAA is a Medicare premium surcharge, not income tax.
  const bracketRows = payload.filter(p => p.dataKey !== 'irmaa' && p.value > 0);
  const irmaaRow = payload.find(p => p.dataKey === 'irmaa' && p.value > 0);
  const total = bracketRows.reduce((sum, p) => sum + p.value, 0);
  return (
    <div style={styles.tooltip}>
      <div style={styles.tooltipLabel}>AGE {label}</div>
      {bracketRows.map((p, i) => (
        <div key={i} style={styles.tooltipRow}>
          <span style={{ ...styles.tooltipDot, background: p.color }} />
          <span style={styles.tooltipName}>{p.name}</span>
          <span style={styles.tooltipValue}>{fmt(p.value)}</span>
        </div>
      ))}
      {bracketRows.length > 1 && (
        <div style={{ ...styles.tooltipRow, borderTop: '1px solid rgba(255,255,255,0.15)', marginTop: 4, paddingTop: 4, fontWeight: 700 }}>
          <span style={styles.tooltipDot} />
          <span style={styles.tooltipName}>Total federal tax</span>
          <span style={styles.tooltipValue}>{fmt(total)}</span>
        </div>
      )}
      {irmaaRow && (
        <div style={{ ...styles.tooltipRow, borderTop: '1px solid rgba(255,255,255,0.15)', marginTop: 4, paddingTop: 4 }}>
          <span style={{ ...styles.tooltipDot, background: irmaaRow.color }} />
          <span style={styles.tooltipName}>{irmaaRow.name}</span>
          <span style={styles.tooltipValue}>{fmt(irmaaRow.value)}</span>
        </div>
      )}
    </div>
  );
};

// === STYLES ===
const globalCss = `
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap');

  :root {
    --bg: #f5f7fa;
    --bg-subtle: #eef1f6;
    --surface: #ffffff;
    --surface-2: #fafbfc;
    --ink: #0b1426;
    --ink-soft: #5a657a;
    --ink-faint: #8a93a6;
    --ink-fill: rgba(11, 20, 38, 0.85);
    --rule: #e1e6ee;
    --rule-strong: #c8cfdb;
    --accent: #1e6bd6;
    --accent-fill: rgba(30, 107, 214, 0.85);
    --accent-bg: #e6f0fc;
    --positive: #00875a;
    --positive-soft: #4cb88a;
    --positive-bg: #e3f4ec;
    --negative: #d63329;
    --negative-soft: #f17a72;
    --negative-bg: #fbe9e7;
    --warn: #d97f30;
    --warn-soft: #f0a965;
    --teal: #0a8a8f;
    --teal-soft: #4fb3b7;
    --teal-fill: rgba(10, 138, 143, 0.85);
    --plum: #6b2d5c;
    --gold: #e8a838;
    --sans: 'Inter', -apple-system, system-ui, sans-serif;
    --mono: 'JetBrains Mono', 'SF Mono', Menlo, monospace;
    /* Legacy aliases — older code refers to these names */
    --paper: var(--bg);
    --paper-warm: var(--bg-subtle);
    --paper-card: var(--surface);
    --serif: var(--sans);
    --accent-soft: var(--accent);
    --danger: var(--negative);
    --danger-soft: var(--negative-soft);
  }

  * { box-sizing: border-box; }

  input[type="number"]::-webkit-inner-spin-button,
  input[type="number"]::-webkit-outer-spin-button { opacity: 0.5; }

  button[data-suggestion]:hover { background: var(--ink) !important; color: var(--surface) !important; border-color: var(--ink) !important; }
  button[data-irmaa]:hover { background: var(--surface) !important; color: var(--ink) !important; }

  .infotip:hover .infotip-icon,
  .infotip:focus .infotip-icon { background: var(--accent) !important; }
  .infotip:hover .infotip-bubble,
  .infotip:focus .infotip-bubble { opacity: 1 !important; }

  button[data-export]:hover { background: var(--accent) !important; color: white !important; }
  button[data-modal-primary]:hover { background: #1654a8 !important; border-color: #1654a8 !important; }
  button[data-modal-secondary]:hover { background: var(--surface-2) !important; }
  button[data-modal-close]:hover { color: var(--ink) !important; }
  table { border-collapse: collapse; }

  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: var(--bg-subtle); }
  ::-webkit-scrollbar-thumb { background: var(--rule-strong); border-radius: 5px; }
  ::-webkit-scrollbar-thumb:hover { background: var(--ink-faint); }
`;

const styles = {
  app: {
    minHeight: '100vh',
    background: 'var(--bg)',
    color: 'var(--ink)',
    fontFamily: 'var(--sans)',
    padding: '24px 24px 60px',
  },
  header: {
    maxWidth: 1800,
    margin: '0 auto 20px',
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderRadius: 12,
    padding: '16px 20px',
    boxShadow: '0 1px 2px rgba(11, 20, 38, 0.04)',
  },
  headerInner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 24,
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: 14,
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: 10,
    background: 'linear-gradient(135deg, var(--accent) 0%, #1a4ea8 100%)',
    color: 'white',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: 'var(--mono)',
    fontSize: 14,
    fontWeight: 700,
    letterSpacing: '0.05em',
  },
  brandTitle: {
    fontSize: 18,
    fontWeight: 700,
    letterSpacing: '-0.01em',
    color: 'var(--ink)',
    lineHeight: 1.2,
  },
  brandSub: {
    fontSize: 12,
    color: 'var(--ink-soft)',
    fontWeight: 500,
    marginTop: 2,
  },
  versionBadge: {
    marginLeft: 'auto',
    fontFamily: 'var(--mono)',
    fontSize: 11,
    fontWeight: 600,
    color: 'var(--ink-soft)',
    background: 'var(--surface-2)',
    border: '1px solid var(--rule)',
    borderRadius: 4,
    padding: '4px 8px',
    letterSpacing: '0.02em',
  },
  headerMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 16,
  },
  metaItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 12,
    color: 'var(--ink-soft)',
    fontWeight: 500,
    fontFamily: 'var(--mono)',
  },
  metaDot: {
    width: 8,
    height: 8,
    borderRadius: '50%',
    background: 'var(--positive)',
    boxShadow: '0 0 0 3px rgba(0, 135, 90, 0.15)',
  },
  disclaimer: {
    maxWidth: 1800,
    margin: '0 auto 20px',
    padding: '12px 16px',
    background: 'var(--accent-bg)',
    border: '1px solid #c5dcf6',
    borderRadius: 8,
    fontFamily: 'var(--sans)',
    fontSize: 12,
    color: '#0f4a99',
    lineHeight: 1.5,
  },
  layout: {
    maxWidth: 1800,
    margin: '0 auto',
    display: 'grid',
    gridTemplateColumns: '400px 1fr',
    gap: 20,
  },
  controlsPane: {
    position: 'sticky',
    top: 24,
    alignSelf: 'start',
    maxHeight: 'calc(100vh - 48px)',
    overflowY: 'auto',
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderRadius: 12,
    padding: '20px 20px 24px',
    boxShadow: '0 1px 2px rgba(11, 20, 38, 0.04)',
  },
  resultsPane: {
    minWidth: 0,
  },
  paneHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    marginBottom: 18,
    paddingBottom: 12,
    borderBottom: '1px solid var(--rule)',
  },
  paneTitle: {
    fontFamily: 'var(--sans)',
    fontSize: 14,
    fontWeight: 700,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: 'var(--ink-soft)',
  },
  exportBtn: {
    marginLeft: 'auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    background: 'var(--surface)',
    color: 'var(--accent)',
    border: '1px solid var(--accent)',
    borderRadius: 6,
    padding: '7px 12px',
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.15s',
  },
  exportBtnIcon: {
    fontFamily: 'var(--mono)',
    fontWeight: 700,
    fontSize: 13,
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(11, 20, 38, 0.55)',
    backdropFilter: 'blur(4px)',
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modal: {
    background: 'var(--surface)',
    borderRadius: 12,
    width: '100%',
    maxWidth: 760,
    maxHeight: 'calc(100vh - 40px)',
    display: 'flex',
    flexDirection: 'column',
    boxShadow: '0 24px 64px rgba(11, 20, 38, 0.32)',
    overflow: 'hidden',
  },
  modalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: '20px 24px 16px',
    borderBottom: '1px solid var(--rule)',
    background: 'var(--surface-2)',
    gap: 16,
  },
  modalKicker: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: 'var(--accent)',
    fontWeight: 700,
    marginBottom: 4,
  },
  modalTitle: {
    fontFamily: 'var(--sans)',
    fontSize: 18,
    fontWeight: 700,
    margin: '0 0 6px',
    letterSpacing: '-0.01em',
    color: 'var(--ink)',
  },
  modalLede: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--ink-soft)',
    maxWidth: 560,
  },
  modalClose: {
    background: 'transparent',
    border: 'none',
    fontSize: 22,
    color: 'var(--ink-soft)',
    cursor: 'pointer',
    padding: '0 4px',
    lineHeight: 1,
    flexShrink: 0,
  },
  modalBody: {
    flex: 1,
    overflow: 'hidden',
    padding: 16,
    background: 'var(--surface-2)',
  },
  modalTextarea: {
    width: '100%',
    height: '100%',
    minHeight: 320,
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderRadius: 8,
    padding: '14px 16px',
    fontFamily: 'var(--mono)',
    fontSize: 11,
    lineHeight: 1.55,
    color: 'var(--ink)',
    resize: 'vertical',
    outline: 'none',
    boxSizing: 'border-box',
  },
  modalFooter: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '14px 20px',
    borderTop: '1px solid var(--rule)',
    background: 'var(--surface)',
    gap: 12,
  },
  modalFooterHint: {
    fontFamily: 'var(--mono)',
    fontSize: 11,
    color: 'var(--ink-soft)',
  },
  modalFooterActions: {
    display: 'flex',
    gap: 8,
  },
  modalBtnSecondary: {
    background: 'var(--surface)',
    color: 'var(--ink)',
    border: '1px solid var(--rule-strong)',
    borderRadius: 6,
    padding: '8px 14px',
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  modalBtnPrimary: {
    background: 'var(--accent)',
    color: 'white',
    border: '1px solid var(--accent)',
    borderRadius: 6,
    padding: '8px 14px',
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  controlGroup: {
    marginBottom: 22,
  },
  groupLabel: {
    fontFamily: 'var(--sans)',
    fontSize: 11,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: 'var(--ink-soft)',
    fontWeight: 700,
    paddingBottom: 6,
    marginBottom: 10,
    borderBottom: '1px solid var(--rule)',
  },
  groupBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  subgroupLabel: {
    fontFamily: 'var(--mono)',
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: 'var(--accent)',
    marginTop: 4,
    paddingBottom: 2,
  },
  rangeRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 8,
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12,
    color: 'var(--ink-soft)',
    fontWeight: 500,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  },
  infoTipWrap: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    cursor: 'help',
    outline: 'none',
  },
  infoTipIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 14,
    height: 14,
    borderRadius: '50%',
    background: 'var(--ink-faint)',
    color: 'white',
    fontFamily: 'var(--sans)',
    fontStyle: 'italic',
    fontWeight: 700,
    fontSize: 9,
    lineHeight: 1,
    transition: 'background 0.15s',
  },
  infoTipBubble: {
    position: 'absolute',
    bottom: 'calc(100% + 8px)',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 240,
    padding: '10px 12px',
    background: 'var(--ink)',
    color: 'white',
    fontFamily: 'var(--sans)',
    fontSize: 11,
    fontWeight: 400,
    lineHeight: 1.45,
    letterSpacing: 'normal',
    textTransform: 'none',
    borderRadius: 6,
    boxShadow: '0 8px 24px rgba(11, 20, 38, 0.16)',
    pointerEvents: 'none',
    opacity: 0,
    transition: 'opacity 0.15s',
    zIndex: 100,
    whiteSpace: 'normal',
  },
  inputWrap: {
    display: 'flex',
    alignItems: 'center',
    background: 'var(--surface-2)',
    border: '1px solid var(--rule)',
    borderRadius: 6,
    transition: 'all 0.15s',
  },
  affix: {
    fontFamily: 'var(--mono)',
    fontSize: 13,
    color: 'var(--ink-faint)',
    padding: '0 10px',
    fontWeight: 500,
  },
  input: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    padding: '9px 8px',
    fontFamily: 'var(--mono)',
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--ink)',
    outline: 'none',
    width: '100%',
  },
  select: {
    background: 'var(--surface-2)',
    border: '1px solid var(--rule)',
    borderRadius: 6,
    padding: '9px 12px',
    fontFamily: 'var(--sans)',
    fontSize: 13,
    fontWeight: 500,
    color: 'var(--ink)',
    outline: 'none',
    cursor: 'pointer',
  },
  checkField: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    cursor: 'pointer',
    padding: '4px 0',
  },
  checkbox: {
    width: 16,
    height: 16,
    accentColor: 'var(--accent)',
    cursor: 'pointer',
  },
  checkLabel: {
    fontSize: 12,
    color: 'var(--ink)',
  },
  hint: {
    fontFamily: 'var(--sans)',
    fontSize: 11,
    color: 'var(--ink-soft)',
    lineHeight: 1.5,
    marginTop: 4,
    background: 'var(--surface-2)',
    padding: '8px 10px',
    borderRadius: 6,
    border: '1px solid var(--rule)',
  },
  suggestion: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    padding: '6px 0',
    borderBottom: '1px solid var(--rule)',
  },
  suggLabel: {
    fontSize: 12,
    color: 'var(--ink-soft)',
    fontWeight: 500,
  },
  suggValue: {
    fontFamily: 'var(--mono)',
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--ink)',
    fontVariant: 'tabular-nums',
  },
  suggButtons: {
    display: 'flex',
    gap: 6,
    marginTop: 10,
  },
  suggBtn: {
    flex: 1,
    background: 'var(--surface)',
    color: 'var(--ink)',
    border: '1px solid var(--rule-strong)',
    borderRadius: 6,
    padding: '8px 4px',
    fontFamily: 'var(--sans)',
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.02em',
    cursor: 'pointer',
    transition: 'all 0.15s',
  },
  irmaaCard: {
    background: 'linear-gradient(135deg, #0b1426 0%, #1a2845 100%)',
    color: 'white',
    padding: '16px 16px 14px',
    border: '1px solid var(--ink)',
    borderRadius: 10,
  },
  irmaaKicker: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: 'var(--gold)',
    fontWeight: 700,
    marginBottom: 6,
  },
  irmaaValue: {
    fontFamily: 'var(--sans)',
    fontSize: 26,
    fontWeight: 700,
    letterSpacing: '-0.02em',
    lineHeight: 1,
    marginBottom: 10,
    color: 'white',
    fontVariant: 'tabular-nums',
  },
  irmaaDetail: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    lineHeight: 1.5,
    color: 'rgba(255,255,255,0.75)',
    marginBottom: 12,
  },
  irmaaBtn: {
    width: '100%',
    background: 'var(--gold)',
    color: 'var(--ink)',
    border: 'none',
    borderRadius: 6,
    padding: '10px 12px',
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: '0.02em',
    cursor: 'pointer',
    transition: 'all 0.15s',
  },
  summaryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: 16,
    marginBottom: 32,
  },
  analysisCard: {
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderRadius: 12,
    marginBottom: 20,
    boxShadow: '0 1px 2px rgba(11, 20, 38, 0.04)',
    overflow: 'hidden',
  },
  analysisHeader: {
    padding: '16px 20px 14px',
    borderBottom: '1px solid var(--rule)',
    background: 'var(--surface-2)',
  },
  analysisKicker: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: 'var(--accent)',
    fontWeight: 700,
    marginBottom: 4,
  },
  analysisTitle: {
    fontFamily: 'var(--sans)',
    fontSize: 18,
    fontWeight: 700,
    margin: '0 0 4px',
    letterSpacing: '-0.01em',
    color: 'var(--ink)',
  },
  analysisLede: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--ink-soft)',
    maxWidth: 720,
  },
  analysisGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
    gap: 0,
  },
  analysisSection: {
    padding: '16px 20px 20px',
    borderRight: '1px solid var(--rule)',
  },
  analysisSectionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    fontFamily: 'var(--sans)',
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    paddingBottom: 10,
    marginBottom: 14,
    borderBottom: '1px solid currentColor',
  },
  analysisIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    borderRadius: '50%',
    color: 'white',
    fontFamily: 'var(--sans)',
    fontWeight: 700,
    fontSize: 12,
    lineHeight: 1,
  },
  analysisCount: {
    marginLeft: 'auto',
    fontFamily: 'var(--mono)',
    fontSize: 11,
    color: 'var(--ink-faint)',
    fontWeight: 600,
    letterSpacing: 'normal',
    background: 'var(--surface-2)',
    padding: '2px 8px',
    borderRadius: 10,
    border: '1px solid var(--rule)',
  },
  analysisItems: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  analysisItem: {
    paddingLeft: 12,
    borderLeft: '2px solid var(--rule)',
  },
  analysisItemTitle: {
    fontFamily: 'var(--sans)',
    fontSize: 13,
    fontWeight: 700,
    lineHeight: 1.3,
    marginBottom: 4,
    letterSpacing: '-0.005em',
  },
  analysisItemText: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--ink-soft)',
  },
  summaryCard: {
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderTop: '3px solid var(--ink)',
    borderRadius: 10,
    padding: '14px 16px 16px',
    boxShadow: '0 1px 2px rgba(11, 20, 38, 0.04)',
  },
  summaryKicker: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    color: 'var(--ink-faint)',
    fontWeight: 700,
    marginBottom: 6,
  },
  summaryLabel: {
    fontFamily: 'var(--sans)',
    fontSize: 13,
    color: 'var(--ink-soft)',
    marginBottom: 8,
    fontWeight: 500,
  },
  summaryValue: {
    fontFamily: 'var(--sans)',
    fontSize: 28,
    fontWeight: 700,
    letterSpacing: '-0.02em',
    lineHeight: 1,
    marginBottom: 8,
    fontVariant: 'tabular-nums',
  },
  summaryDetail: {
    fontFamily: 'var(--mono)',
    fontSize: 11,
    color: 'var(--ink-soft)',
    fontWeight: 500,
  },
  chartCard: {
    background: 'var(--surface)',
    border: '1px solid var(--rule)',
    borderRadius: 12,
    marginBottom: 16,
    boxShadow: '0 1px 2px rgba(11, 20, 38, 0.04)',
    overflow: 'hidden',
  },
  chartHeader: {
    padding: '16px 20px 14px',
    borderBottom: '1px solid var(--rule)',
    background: 'var(--surface-2)',
  },
  chartTitle: {
    fontFamily: 'var(--sans)',
    fontSize: 15,
    fontWeight: 700,
    margin: '0 0 4px',
    letterSpacing: '-0.005em',
    color: 'var(--ink)',
  },
  chartSubtitle: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    color: 'var(--ink-soft)',
    fontWeight: 400,
    lineHeight: 1.4,
  },
  chartBody: {
    padding: 16,
    background: 'var(--surface)',
  },
  tooltip: {
    background: 'var(--ink)',
    border: 'none',
    padding: '10px 12px',
    fontFamily: 'var(--mono)',
    fontSize: 11,
    color: 'white',
    borderRadius: 6,
    boxShadow: '0 8px 24px rgba(11, 20, 38, 0.18)',
  },
  tooltipLabel: {
    fontWeight: 700,
    letterSpacing: '0.1em',
    paddingBottom: 6,
    marginBottom: 6,
    borderBottom: '1px solid rgba(255,255,255,0.15)',
    color: 'white',
  },
  tooltipRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '2px 0',
  },
  tooltipDot: {
    width: 8,
    height: 8,
    flexShrink: 0,
    borderRadius: 2,
  },
  tooltipName: {
    flex: 1,
    color: 'rgba(255,255,255,0.7)',
  },
  tooltipValue: {
    fontWeight: 600,
    color: 'white',
  },
  histLegend: {
    display: 'flex',
    justifyContent: 'center',
    gap: 32,
    padding: '8px 16px 16px',
    fontFamily: 'var(--mono)',
    fontSize: 11,
    letterSpacing: '0.05em',
    color: 'var(--ink-soft)',
  },
  legendSwatch: {
    display: 'inline-block',
    width: 12,
    height: 12,
    marginRight: 6,
    verticalAlign: 'middle',
  },
  tableWrap: {
    maxHeight: 400,
    overflowY: 'auto',
    overflowX: 'auto',
  },
  table: {
    width: '100%',
    fontFamily: 'var(--mono)',
    fontSize: 12,
    fontVariant: 'tabular-nums',
  },
  th: {
    position: 'sticky',
    top: 0,
    background: 'var(--surface-2)',
    color: 'var(--ink-soft)',
    padding: '10px 12px',
    textAlign: 'right',
    fontWeight: 700,
    letterSpacing: '0.05em',
    fontSize: 10,
    textTransform: 'uppercase',
    borderBottom: '1px solid var(--rule)',
    fontFamily: 'var(--sans)',
  },
  trEven: {
    background: 'var(--surface)',
  },
  trOdd: {
    background: 'var(--surface-2)',
  },
  trMilestone: {
    background: '#fff9e6',
    boxShadow: 'inset 3px 0 0 0 currentColor',
  },
  milestoneBadge: {
    display: 'inline-block',
    fontFamily: 'var(--sans)',
    fontSize: 9,
    fontWeight: 700,
    letterSpacing: '0.05em',
    padding: '2px 6px',
    border: '1px solid currentColor',
    borderRadius: 4,
    whiteSpace: 'nowrap',
    background: 'var(--surface)',
  },
  td: {
    padding: '8px 12px',
    textAlign: 'right',
    color: 'var(--ink)',
    borderBottom: '1px solid var(--rule)',
    fontWeight: 500,
  },
  tdAge: {
    padding: '8px 12px',
    textAlign: 'right',
    fontWeight: 700,
    color: 'var(--ink)',
    borderBottom: '1px solid var(--rule)',
  },
  tdTotal: {
    padding: '8px 12px',
    textAlign: 'right',
    fontWeight: 700,
    color: 'var(--accent)',
    borderBottom: '1px solid var(--rule)',
  },
  tdBracket: {
    padding: '8px 12px',
    textAlign: 'right',
    color: 'var(--ink-soft)',
    borderBottom: '1px solid var(--rule)',
    fontWeight: 500,
  },
  detailHeadroom: {
    marginTop: 12,
    padding: '12px 14px',
    background: 'var(--positive-bg)',
    border: '1px solid var(--positive-soft)',
    borderLeft: '3px solid var(--positive)',
    borderRadius: 6,
  },
  detailHeadroomLabel: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: 'var(--positive)',
    fontWeight: 700,
    marginBottom: 4,
  },
  detailHeadroomValue: {
    fontFamily: 'var(--mono)',
    fontSize: 16,
    fontWeight: 700,
    color: 'var(--ink)',
    fontVariant: 'tabular-nums',
    marginBottom: 4,
  },
  detailHeadroomBracket: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 500,
    color: 'var(--ink-soft)',
    marginLeft: 4,
  },
  detailHeadroomHint: {
    fontFamily: 'var(--sans)',
    fontSize: 11,
    color: 'var(--ink-soft)',
    lineHeight: 1.4,
  },
  thNarrow: {
    position: 'sticky',
    top: 0,
    background: 'var(--surface-2)',
    color: 'var(--ink-soft)',
    padding: '10px 6px',
    width: 28,
    borderBottom: '1px solid var(--rule)',
  },
  tdChevron: {
    padding: '8px 6px',
    textAlign: 'center',
    width: 28,
    borderBottom: '1px solid var(--rule)',
    userSelect: 'none',
  },
  expandedRow: {
    background: 'var(--accent-bg)',
  },
  expandedCell: {
    padding: 0,
    borderBottom: '1px solid var(--rule-strong)',
  },
  detailWrap: {
    padding: '20px 24px 22px',
    background: 'var(--accent-bg)',
  },
  detailGrid: {
    display: 'grid',
    gridTemplateColumns: '1fr 1.4fr',
    gap: 36,
  },
  detailCol: {
    minWidth: 0,
  },
  detailHeading: {
    fontFamily: 'var(--sans)',
    fontSize: 10,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: 'var(--ink-soft)',
    fontWeight: 700,
    paddingBottom: 8,
    marginBottom: 10,
    borderBottom: '1px solid var(--rule)',
  },
  detailEmpty: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    color: 'var(--ink-soft)',
    padding: '8px 0',
  },
  detailIrmaa: {
    marginTop: 12,
    padding: '10px 12px',
    background: 'var(--negative-bg)',
    border: '1px solid var(--negative-soft)',
    borderLeft: '3px solid var(--negative)',
    borderRadius: 6,
    fontFamily: 'var(--sans)',
    fontSize: 12,
    color: 'var(--ink)',
  },
  bracketRow: {
    display: 'grid',
    gridTemplateColumns: '180px 1fr 80px',
    alignItems: 'center',
    gap: 12,
    padding: '5px 0',
  },
  bracketLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontFamily: 'var(--sans)',
    fontSize: 12,
    fontWeight: 500,
  },
  bracketSwatch: {
    width: 12,
    height: 12,
    flexShrink: 0,
    borderRadius: 3,
  },
  bracketPct: {
    fontWeight: 700,
    color: 'var(--ink)',
    minWidth: 32,
    fontFamily: 'var(--mono)',
    fontVariant: 'tabular-nums',
  },
  bracketIncome: {
    color: 'var(--ink-soft)',
    fontSize: 11,
    fontFamily: 'var(--mono)',
  },
  bracketBarTrack: {
    height: 14,
    background: 'var(--surface-2)',
    border: '1px solid var(--rule)',
    borderRadius: 4,
    position: 'relative',
    overflow: 'hidden',
  },
  bracketBarFill: {
    height: '100%',
    transition: 'width 0.2s',
  },
  bracketTax: {
    fontFamily: 'var(--mono)',
    fontSize: 12,
    fontWeight: 600,
    textAlign: 'right',
    color: 'var(--ink)',
    fontVariant: 'tabular-nums',
  },
  bracketTotalRow: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '10px 0 0',
    marginTop: 6,
    borderTop: '1px solid var(--rule-strong)',
    fontFamily: 'var(--mono)',
    fontSize: 13,
    fontWeight: 700,
    color: 'var(--ink)',
    fontVariant: 'tabular-nums',
  },
  footer: {
    marginTop: 28,
    padding: '20px 24px',
    background: 'var(--surface-2)',
    border: '1px solid var(--rule)',
    borderRadius: 10,
  },
  footerRule: {
    display: 'none',
  },
  footerText: {
    fontFamily: 'var(--sans)',
    fontSize: 12,
    color: 'var(--ink-soft)',
    lineHeight: 1.5,
  },
};

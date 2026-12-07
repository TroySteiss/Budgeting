import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  generateAnnualLines, regenerateAnnual, clearRowFormula, defaultAnnualInputs, tiltMonths, COST_DRIFT_DEFAULT, formulaSetFromBudget, applyFormulaSet, formulaOverride, acqTieKeysOf, corpGuidanceLine, mgmtFeeRates, summaryColumn, sumSummaryCols, summaryLabels, stmtCalendar, stmtLastMonth, stmtAnnualized, trailing12, annualizedFromCal,
  refFromCalendar, refColumn, annualBaseline, expirationsFromLeases, CORP_RATES, corpRatesFor, vacancyByMonth, budgetRefLabel, gprStepsForTarget, gprStepsSummary, lagMonths, TURN_EXPENSE_GLS, applyT12Adjust, applySmallT12, contractMonths, flatFeeFromSchedule, guidanceCheck, elevatedInsuranceRate, fitToT12, noiQuarters, qShiftTargets, normalizeGuidance, type TemplateData, type AnnualSources,
  refollowMgmtFee, allocFeeIncome, mgmtFeeFromMatrix,
} from '../shared/annual.js';
import { sum, zero12, rollup, CURVES, mroundKeep, ruleMround, type CoaAccount, type Months, type BudgetLine } from '../shared/domain.js';
import { parseYardiBudgetTemplate, parseRentRoll, parseMonarchStatement, detectUploadKind } from '../src/importers.js';
import { loadAnnualRules } from '../src/annual-rules.js';

// The pre-drift inputs: existing tests check the template's / GRKS draft's own monthly cells, so
// they switch the within-year cost drift OFF. The drift is tested on its own at the end.
const baseInputs = (...a: Parameters<typeof defaultAnnualInputs>) => { const i = defaultAnnualInputs(...a); return { ...i, baseline: { ...i.baseline!, costDrift: 0 } }; };
const coaList: CoaAccount[] = JSON.parse(readFileSync(join(process.cwd(), 'seed', 'coa.json'), 'utf8'));
const detail = new Set(coaList.filter((a) => a.kind === 'detail').map((a) => a.code));
const fx = (name: string): string => join(process.cwd(), 'test', 'fixtures', name);
const have = (name: string): boolean => existsSync(fx(name));
const L = (lines: BudgetLine[], gl: string) => lines.find((l) => l.gl_code === gl)!;
const cal = (vals: number[]): Months => vals as Months;

/* a tiny property: 10 units, trailing-12 Nov-24..Oct-25 laid on the calendar */
function synthetic(): Record<string, Months> {
  return {
    '4994': cal(Array(12).fill(10000)),
    '5003': cal(Array(12).fill(-500)),
    '5031': cal(Array(12).fill(-400)),
    '5035': cal(Array(12).fill(-100)),
    '5036': cal(Array(12).fill(50)),
    '5019': cal(Array(12).fill(-60)),
    '5165': cal([100, 100, 110, 110, 120, 120, 130, 130, 120, 110, 100, 100]),
    '5170': cal(Array(12).fill(800)),
    '5105': cal(Array(12).fill(40)),
    '5135': cal(Array(12).fill(200)),       // T12 2,400 > 1,000 → flat
    '5151': cal(Array(12).fill(50)),        // T12 600 ≤ 1,000 → nothing
    '5110': cal([0, 0, 300, 0, 0, 600, 0, 0, 0, 0, 0, 0]),
    '6116': cal([900, 900, 900, 900, 900, 900, 900, 900, 900, 1000, 1000, 1000]),   // Oct = 1000
    '6302': cal(Array(12).fill(100)),
    '6604': cal([200, 190, 180, 150, 120, 110, 110, 120, 130, 160, 180, 200]),
    '6620': cal(Array(12).fill(300)),
    '6702': cal(Array(12).fill(50)),
    '6402': cal(Array(12).fill(2000)),
    '6418': cal(Array(12).fill(200)),
    '6408': cal([3000, 0, 0, 3000, 0, 0, 3000, 0, 0, 3000, 0, 0]),   // quarterly NOI bonus, Jan/Apr/Jul/Oct
    '6413': cal([600, 600, 600, 600, 600, 600, 600, 600, 600, 650, 650, 650]),   // employee rent: Oct = 650
    '6112': cal(Array(12).fill(400)),
    '7300': cal(Array(12).fill(1500)),
    '7321': cal(Array(12).fill(5000)),      // special projects — never carried forward
  };
}

describe('annualBaseline shapes', () => {
  const c = cal([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200]);
  it('actual = same month × factor', () => {
    const m = annualBaseline(c, { pct: 0.05, shape: 'actual' });
    expect(m[0]).toBe(105); expect(m[11]).toBe(1260);
  });
  it('wavg is total-preserving 1-2-1 smoothing', () => {
    const m = annualBaseline(c, { pct: 0, shape: 'wavg' });
    expect(sum(m)).toBeCloseTo(sum(c), 1);
    expect(m[0]).toBe((2 * 100 + 1200 + 200) / 4);
  });
  it('last = the last actual month, flat; avgnz = mean of active months', () => {
    expect(annualBaseline(c, { pct: 0, shape: 'last', lastMonth: 10 })).toEqual(Array(12).fill(1000));
    expect(annualBaseline(cal([0, 0, 300, 0, 0, 600, 0, 0, 0, 0, 0, 0]), { pct: 0, shape: 'avgnz' })[5]).toBe(450);
  });
  it('per-month pct array (Conservice forecast) and MROUND', () => {
    const m = annualBaseline(c, { pcts: cal([0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5]), shape: 'actual', mult: 50 });
    expect(m[0]).toBe(100); expect(m[11]).toBe(1800); expect(m[1]).toBe(200);
  });
});

describe('generateAnnualLines — template rules on own history', () => {
  const actual = synthetic();
  const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const lines = generateAnnualLines(coaList, inputs, src);

  it('RE tax: a 2027 budget at a site with bill inputs takes the bill rule; without them the accrual rule, flagged (spec §2)', () => {
    const in27 = { ...inputs, year: 2027 };
    const clnd = L(generateAnnualLines(coaList, in27, { ...src, propertyCode: 'clnd' }), '6116');
    expect(clnd.months[0]).toBeCloseTo(521039 * 1.03 / 12, 1);
    expect((clnd.driver as any).reTax.branch).toBe('A');
    const fhnd = L(generateAnnualLines(coaList, in27, { ...src, propertyCode: 'fhnd' }), '6116');
    expect(sum(fhnd.months)).toBeCloseTo(350131, -1);
    // a 2026 budget, or a site with no inputs: the accrual rule, with the review flag
    const none = L(generateAnnualLines(coaList, in27, { ...src, propertyCode: 'zzzz' }), '6116');
    expect((none.driver as any).reTax).toBeUndefined();
    expect((none.driver as any).taxNoInputs).toBe(true);
    expect((none.driver as any).accrual).toBe(900);
    // a budget's own inputs.reTax wins over the table
    const own = L(generateAnnualLines(coaList, { ...in27, reTax: { year: 2027, saleOnRoll: true, riley2026: 1200 } } as any, { ...src, propertyCode: 'clnd' }), '6116');
    expect(own.months[0]).toBeCloseTo(1200 * 1.03 / 12, 2);
  });
  it('GPR = last actual month × monthly % changes (no rent roll)', () => {
    expect(L(lines, '4994').months[0]).toBe(10000);
    expect((L(lines, '4994').driver as any).method).toBe('gpr');
  });
  it('vacancy defaults to the last actual month % of GPR', () => {
    expect(inputs.vacancyPct[0]).toBeCloseTo(0.04, 4);
    expect(L(lines, '5031').months[3]).toBe(-400);
  });
  it('ordinary lines = same month × category factor (admin 5%, maintenance 5%, reims 5%, trash 7%)', () => {
    expect(L(lines, '6302').months[0]).toBe(105);
    expect(L(lines, '6702').months[0]).toBe(52.5);
    expect(L(lines, '5170').months[0]).toBe(840);
    expect(L(lines, '6620').months[0]).toBe(321);
    expect(L(lines, '5165').months[2]).toBe(110);          // other income 0%
  });
  it('real estate taxes = this year\'s cost (posted Jan–Oct + the rest at the current accrual) × 1.03, flat; no $1,000 threshold (Troy 2026-11-13)', () => {
    // Oct 1,000 against Sep 900 is a one-off: the accrual is the 900 that repeats; the year = 9 × 900 + 1,000 + 2 × 900
    expect(L(lines, '6116').months).toEqual(Array(12).fill(935.58));
    expect((L(lines, '6116').driver as any).accrual).toBe(900);
    expect((L(lines, '6116').driver as any).taxYear).toBe(10900);
    expect((L(lines, '6116').driver as any).shape).toBe('flat');
    const small = { ...actual, '6116': cal(Array(12).fill(50)) };          // T12 600 ≤ 1,000 still budgets
    expect(L(generateAnnualLines(coaList, inputs, { ...src, actual: small }), '6116').months[0]).toBe(51.5);
    // the GRKS rule for 6116 is `fixedAnnual` (RMC typed an annual) — same flat default, rule carried
    const withRule = L(generateAnnualLines(coaList, inputs, { ...src, rules: { '6116': { method: 'fixedAnnual' } } }), '6116');
    expect(withRule.months).toEqual(Array(12).fill(935.58));
    expect((withRule.driver as any).rule).toBe('fixedAnnual');
  });
  it('"October actual" lines are flat at the last actual month, and flag a last month far off the T12 average', () => {
    const a = { ...actual, '6618': cal([90, 90, 90, 90, 90, 90, 90, 90, 90, 100, 90, 90]), '6104': cal([223, 223, 223, 223, 223, 223, 223, 223, 223, 500, 223, 223]) };
    const l = generateAnnualLines(coaList, inputs, { ...src, actual: a });
    expect(L(l, '6618').months).toEqual(Array(12).fill(100));             // phones: October flat, 0% (within 25% of the average → no flag)
    expect((L(l, '6618').driver as any).shape).toBe('last');
    expect((L(l, '6618').driver as any).lastDev).toBeUndefined();
    expect(L(l, '6104').months[0]).toBe(525);                              // auto insurance: October 500 × 1.05 flat
    expect((L(l, '6104').driver as any).lastDev).toBeCloseTo(500 / (2953 / 12) - 1, 2);   // +103% vs the average → flagged
  });
  it('T12/12 flat only above $1,000; bad-debt recovery runs on the delinquency chain when asked, collection fees at 50% of it', () => {
    expect(L(lines, '5135').months[0]).toBe(200);
    expect(sum(L(lines, '5151').months)).toBe(0);
    // the review checklist (2026-11-18): by default recovery is the T12, flat, no growth
    const flatRec = L(lines, '5110');
    expect((flatRec.driver as any).method).toBe('baseline');
    expect(sum(flatRec.months)).toBeCloseTo(sum(actual['5110']), 2);
    // Troy 2026-11-12, now opt-in: recovery = the T12 recovery rate × what is still uncollected 60 days on (dqChain)
    const chained = generateAnnualLines(coaList, { ...inputs, recoveryChain: true }, { actual, budget: null, lastMonth: 10 });
    const rec = L(chained, '5110');
    expect((rec.driver as any).method).toBe('badDebtRecovery');
    expect(sum(rec.months)).toBeGreaterThan(0);
    const fee = lines.find((l) => l.gl_code === '6309');
    const feeC = chained.find((l) => l.gl_code === '6309');
    if (feeC) expect(feeC.months.map((v) => Math.round(v))).toEqual(rec.months.map((v) => Math.round(v * 0.5)));
  });
  it('delinquency / prior-period collections / PEP run at their ratios', () => {
    expect((L(lines, '5035').driver as any).method).toBe('pctGpr');
    expect((L(lines, '5036').driver as any).method).toBe('collections');   // a rate on the previous month's delinquency
    expect(L(lines, '5019').months[0]).toBe(-60);          // last-month ratio × same GPR
  });
  it('mgmt fee = actual % of the PRIOR month\'s income, whole dollars; LTL starts at the last actual month', () => {
    const inc = sum(L(lines, '4994').months) + sum(L(lines, '5003').months);
    expect(inputs.mgmtPct).toBeGreaterThan(0.03);
    expect(Number.isInteger(L(lines, '6112').months[0])).toBe(true);
    // 2027 template: the fee bills a month in arrears — Feb's fee is Jan's total income × %
    const incomeOf = (i: number) => rollup(new Map(lines.map((l) => [l.gl_code, l.months]))).get('5500')![i];
    expect(L(lines, '6112').months[1]).toBe(Math.round(incomeOf(0) * inputs.mgmtPct));
    expect(L(lines, '6112').months[11]).toBe(Math.round(incomeOf(10) * inputs.mgmtPct));
    expect((L(lines, '6112').driver as any).priorMonth).toBe(true);
    // with no current-year budget January runs on its own income; with one, on December's budgeted income
    expect(L(lines, '6112').months[0]).toBe(Math.round(incomeOf(0) * inputs.mgmtPct));
    const budget: Record<string, Months> = { '4994': cal([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50000]), '5170': cal([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000]) };
    const withBud = generateAnnualLines(coaList, inputs, { actual, budget, lastMonth: 10 });
    expect(L(withBud, '6112').months[0]).toBe(Math.round(51000 * inputs.mgmtPct));
    expect(L(withBud, '6112').months[1]).toBe(L(lines, '6112').months[1]);
    expect(L(lines, '5003').months[0]).toBe(-500);
    expect(inc).toBeGreaterThan(0);
  });
  it('corporate rates: insurance $285/unit/yr, legal $7.86/unit/yr', () => {
    expect(L(lines, '6108').months[0]).toBe(Math.round((10 * 285) / 12 * 100) / 100);
    expect(L(lines, '6320').months[0]).toBe(Math.round((10 * 7.86) / 12 * 100) / 100);
    expect((L(lines, '6108').driver as any).method).toBe('corpRate');
  });
  it('6310 follows the budget year: units x 58.17 / 12 + 513 from 2027 (workbook rev2), the 2026 rate before; a typed rate wins', () => {
    const u = Number(inputs.units);
    const gen = (extra: Partial<typeof inputs>) => L(generateAnnualLines(coaList, { ...inputs, ...extra }, src), '6310').months[0];
    expect(gen({ year: 2027 })).toBe(Math.round(((u * 58.17) / 12 + 513) * 100) / 100);
    expect(gen({ year: 2026 })).toBe(Math.round(((u * 43.14) / 12 + 483) * 100) / 100);
    expect(gen({ year: 2027, corpRates: { '6310': { perUnitYr: 50, flatMo: 500 } } })).toBe(Math.round(((u * 50) / 12 + 500) * 100) / 100);
  });
  it('special projects are never carried forward; interest falls back to history when no schedule / loan', () => {
    expect(sum(L(lines, '7321').months)).toBe(0);
    expect(L(lines, '7300').months[0]).toBe(1500);
  });
  it('payroll: wages flat × (1 + raise); burden = prior-year % of wages × each month of wages, so it steps with the raise', () => {
    // no model: own T12 24,000 × 1.035 flat = 2,070/mo (never the lumpy same-month history)
    const w = L(lines, '6402');
    expect(w.months.every((v) => v === w.months[0])).toBe(true);
    expect(sum(w.months)).toBeCloseTo(24000 * 1.035, 0);
    // 6418 was 10% of wages last year → 10% of each month's wages
    const b = L(lines, '6418');
    expect((b.driver as any).method).toBe('burdenRatio');
    expect((b.driver as any).ratio).toBeCloseTo(0.1, 5);
    expect(sum(b.months)).toBeCloseTo(0.1 * sum(w.months), 0);
    b.months.forEach((v, i) => expect(v).toBeCloseTo(0.1 * w.months[i], 2));
    // a model (or a hand-typed wage line) changes wages → burden follows, month by month:
    // the model's March raise step shows in the burden too (Troy 2026-11-09: monthly, not annualized)
    const withModel = generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': 30000 } });
    const mw = L(withModel, '6402').months, mb = L(withModel, '6418').months;
    expect(sum(mw)).toBeGreaterThan(30000);   // March raise
    expect(mw[2]).toBeGreaterThan(mw[1]);
    mb.forEach((v, i) => expect(v).toBeCloseTo(0.1 * mw[i], 2));
    expect(mb[2]).toBeGreaterThan(mb[1]);
    expect(mb[0]).toBeCloseTo(0.1 * 2500, 2);
  });
  it('burden ratio is SAME-MONTH: a quarterly bonus keeps its Jan/Apr/Jul/Oct shape instead of smearing flat', () => {
    const b = L(lines, '6408'), w = L(lines, '6402');
    expect((b.driver as any).sameMonth).toBe(true);
    // Jan: 3000 / 2000 wages = 150% of that month's budgeted wages; Feb: 0%
    expect(b.months[0]).toBeCloseTo(1.5 * w.months[0], 2);
    expect(b.months[1]).toBe(0);
    expect(b.months.filter((v) => v > 0).length).toBe(4);
    expect([0, 3, 6, 9].every((i) => b.months[i] > 0)).toBe(true);
    // the annual ratio is still carried for the chip, and the ratios array is calendar-indexed
    expect((b.driver as any).ratio).toBeCloseTo(12000 / 24000, 5);
    expect((b.driver as any).ratios[3]).toBeCloseTo(1.5, 5);
    // a budget starting in October reads the calendar ratios rotated: month 0 = October's 150%
    const oct = generateAnnualLines(coaList, { ...inputs, startMonth: 10 } as any, src);
    const bo = L(oct, '6408'), wo = L(oct, '6402');
    expect(bo.months[0]).toBeCloseTo(1.5 * wo.months[0], 2);
    expect(bo.months[1]).toBe(0);
  });
  it('flat-fee utility billing: reimbursement income = last actual month, scaled to budgeted occupancy, flat (Troy 2026-11-09)', () => {
    // synthetic: 5170 = 800 in every month, October (last month) GPR 10,000 with vacancy 400 → 96% occupied
    const flat = generateAnnualLines(coaList, { ...inputs, utilities: { ...(inputs.utilities || {}), billing: 'flat' }, vacancyPct: Array(12).fill(0.05) as Months }, src);
    const u = L(flat, '5170');
    expect((u.driver as any).method).toBe('flatFee');
    expect((u.driver as any).occLast).toBeCloseTo(0.96, 4);
    // 800 × (1 − 5%) ÷ 96% = 791.67 in every month — ties to the vacancy assumption, no GPR growth
    u.months.forEach((v) => expect(v).toBeCloseTo(791.67, 2));
    // a steeper budgeted vacancy in one month lowers that month alone
    const vac = Array(12).fill(0.05) as Months; vac[5] = 0.10;
    const dip = L(generateAnnualLines(coaList, { ...inputs, utilities: { billing: 'flat' }, vacancyPct: vac }, src), '5170');
    expect(dip.months[5]).toBeCloseTo(750, 2);
    expect(dip.months[4]).toBeCloseTo(791.67, 2);
    // a typed per-GL % is a fee increase
    const up = L(generateAnnualLines(coaList, { ...inputs, utilities: { billing: 'flat' }, vacancyPct: Array(12).fill(0.05) as Months, baseline: { ...inputs.baseline!, glGrowth: { '5170': 0.1 } } }, src), '5170');
    expect(up.months[0]).toBeCloseTo(870.83, 2);
    // RUBS / default: history as before (same month × factor)
    expect((L(lines, '5170').driver as any).method).toBe('baseline');
    // site default (Troy 2026-11-09): BCND / PHND / FHND are flat-fee unless the budget says otherwise
    expect((L(generateAnnualLines(coaList, inputs, { ...src, propertyCode: 'bcnd' }), '5170').driver as any).method).toBe('flatFee');
    expect((L(generateAnnualLines(coaList, inputs, { ...src, propertyCode: 'clnd' }), '5170').driver as any).method).toBe('baseline');
    expect((L(generateAnnualLines(coaList, { ...inputs, utilities: { billing: 'rubs' } }, { ...src, propertyCode: 'fhnd' }), '5170').driver as any).method).toBe('baseline');
  });
  it('employee rent 6413 is not a % of wages: the last actual month carried flat, no raise', () => {
    const e = L(lines, '6413');
    expect((e.driver as any).method).toBe('baseline');
    expect((e.driver as any).shape).toBe('last');
    expect((e.driver as any).pct).toBe(0);
    expect(e.months.every((v) => v === 650)).toBe(true);
    // the row's shape menu can keep ANY payroll line off the ratio
    const shaped = generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6418': 'last' as const } } }, src);
    expect((L(shaped, '6418').driver as any).method).toBe('baseline');
    expect(L(shaped, '6418').months.every((v) => v === 207)).toBe(true);   // 200 × 1.035 raise default
  });
  it('loss to lease per lease: expired / MTM leases spread over the year, market growth deepens every lease still below market', () => {
    // 24 leases: 12 already expired (MTM), 12 expiring one per month; gap $100 each, market $1,000
    const leases = [
      ...Array.from({ length: 12 }, () => ({ m: 1000, r: 900, e: '2025-06-01' })),
      ...Array.from({ length: 12 }, (_, i) => ({ m: 1000, r: 900, e: `2026-${String(i + 1).padStart(2, '0')}-01` })),
    ];
    const noGrow = { ...inputs, ltl: { ...inputs.ltl, mode: 'leases' as const, renewalPct: 0, burnoffNew: 1, followGpr: false } };
    const l = L(generateAnnualLines(coaList, noGrow, { ...src, leases }), '5003');
    // January = the rent roll (24 × 100). MTM leases take months 0..10 (two in the first slot); a lease
    // re-prices the month after it ends, so February has 3 fewer, then 2 a month; the Dec-1 lease is
    // still on its rent in December
    expect(l.months[0]).toBe(-2400);
    expect(l.months[1]).toBe(-2100);
    for (let i = 2; i < 12; i++) expect(l.months[i]).toBe(l.months[i - 1] + 200);
    expect(l.months[11]).toBe(-100);
    // with 12% GPR growth in month 2 and "follows GPR": every lease's gap is measured against the
    // grown market ($1,120). The 21 not-yet-reset leases carry 100 + 120; January's 3 re-prices start
    // in February, so they sign into the grown market.
    const grow = { ...noGrow, ltl: { ...noGrow.ltl, followGpr: true }, gpr: { ...inputs.gpr, growthPct: [0, 0.12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as Months } };
    const l2 = L(generateAnnualLines(coaList, grow, { ...src, leases }), '5003');
    expect(l2.months[1]).toBeCloseTo(-(21 * 220), 0);
    // December: every lease but the Dec-1 one has re-priced at the grown market
    expect(l2.months[11]).toBeCloseTo(-220, 0);
  });
  it('loss to lease: 100% renewal with 0% burnoff burns NOTHING — the gap holds all year, market step included (Troy 2026-11-09)', () => {
    const leases = [
      ...Array.from({ length: 12 }, () => ({ m: 1000, r: 900, e: '2025-06-01' })),
      ...Array.from({ length: 12 }, (_, i) => ({ m: 1000, r: 900, e: `2026-${String(i + 1).padStart(2, '0')}-01` })),
    ];
    const hold = { ...inputs, ltl: { ...inputs.ltl, mode: 'leases' as const, renewalPct: 1, burnoffRenew: 0, burnoffNew: 0.95, followGpr: true }, gpr: { ...inputs.gpr, growthPct: [0, 0.03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as Months } };
    const l = L(generateAnnualLines(coaList, hold, { ...src, leases }), '5003');
    expect(l.months[0]).toBe(-2400);                                   // 24 x $100
    // February: market +3% on all 24 occupied units ($30 each) and it STAYS there — no renewal gives any of it back
    for (let i = 1; i < 12; i++) expect(l.months[i]).toBeCloseTo(-2400 - 24 * 30, 0);
    // same leases at 50% burnoff on renewal: each reset halves that lease's whole gap, growth included
    const half = L(generateAnnualLines(coaList, { ...hold, ltl: { ...hold.ltl, burnoffRenew: 0.5 } }, { ...src, leases }), '5003');
    expect(half.months[11]).toBeCloseTo(-(23 * 65) - 130, 0);   // 23 re-price at the grown market, halving 130; the Dec-1 lease is still on its rent   // January's 2 halved before the step, then +30; the other 22 halve 130
  });
  it('loss to lease: flat mode holds the last actual month with no burnoff (deepens only with GPR when asked)', () => {
    const flatIn = { ...inputs, ltl: { ...inputs.ltl, mode: 'flat' as const, followGpr: false } };
    const l = L(generateAnnualLines(coaList, flatIn, src), '5003');
    expect(l.months.every((v) => v === -500)).toBe(true);
    const follow = { ...inputs, ltl: { ...inputs.ltl, mode: 'flat' as const, followGpr: true }, gpr: { ...inputs.gpr, growthPct: Array(12).fill(0.01) as Months } };
    const l2 = L(generateAnnualLines(coaList, follow, src), '5003');
    expect(l2.months[0]).toBe(-500);
    expect(l2.months[11]).toBeLessThan(-500);
  });
  it('tie-out reference from the same history: budget at 0% factors reproduces its own T12 by category', () => {
    const flat = { ...inputs, baseline: { source: 'actual' as const, growthPct: { '*': 0 }, shape: 'actual' as const, mround: 0 } };
    const ref = refFromCalendar(coaList, actual, 10, 'T12');
    expect(ref.egi).toBeGreaterThan(0);
    expect(ref.y1['12']).toBe(sum(actual['6604']) + sum(actual['6620']));
    const col = refColumn(actual);
    expect(col.totals['5500']).toBe(ref.egi);
    expect(flat.baseline.growthPct['*']).toBe(0);
  });
  it('regenerateAnnual keeps overrides and notes', () => {
    const edited = lines.map((l) => (l.gl_code === '6302' ? { ...l, months: Array(12).fill(999) as Months, override: true, note: 'hand' } : l));
    const re = regenerateAnnual(edited, coaList, inputs, src);
    expect(L(re, '6302').months[0]).toBe(999);
    expect(L(re, '6302').note).toBe('hand');
    expect(L(re, '6702').months[0]).toBe(52.5);
  });
  it('per-GL shape + factor overrides win', () => {
    const inp2 = { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6604': 'flat' as const }, glGrowth: { '6604': 0.1 } } };
    const l2 = generateAnnualLines(coaList, inp2, src);
    expect(L(l2, '6604').months.every((v) => v === L(l2, '6604').months[0])).toBe(true);
    expect(sum(L(l2, '6604').months)).toBeCloseTo(sum(actual['6604']) * 1.1, 1);
  });
});

describe('lease expirations and turnover-driven lines', () => {
  it('expirationsFromLeases counts lease ends by budget month; MTM/expired spread one twelfth a month; pre-start turns are not expirations', () => {
    const leases = [{ m: 1000, r: 900, e: '2026-03-15' }, { m: 1000, r: 900, e: '2025-12-01' }, { m: 1000, r: 900, e: null }, { m: 1000, r: 900, e: '2027-01-01' }];
    const e = expirationsFromLeases(leases, 2026);
    expect(e[2]).toBe(1); expect(e[0]).toBe(1); expect(e[1]).toBe(1); expect(sum(e)).toBe(3);   // no as-of: the Dec-25 and undated leases are MTM, round-robin
    const withRoll = expirationsFromLeases(leases, 2026, { asOf: '11/15/2025' });
    expect(withRoll[2]).toBe(1); expect(withRoll[0]).toBe(1); expect(withRoll[11]).toBe(1); expect(sum(withRoll)).toBe(3);   // Dec-25 ends after the roll → turned before January, up again Dec-26
  });
  it('a lease ending between the roll date and the budget start re-prices first thing (from month 1; January stays the roll) with the renewal mix, not MTM all year', () => {
    const actual = synthetic();
    const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const noGrow = { ...inputs, ltl: { ...inputs.ltl, mode: 'leases' as const, renewalPct: 0, burnoffNew: 1, followGpr: false } };
    // 12 leases ending 15 Dec 2025 (gap $100 each), roll as of 30 Sep 2025, budget Jan 2026
    const leases = Array.from({ length: 12 }, () => ({ m: 1000, r: 900, e: '2025-12-15' }));
    const stale = L(generateAnnualLines(coaList, noGrow, { actual, budget: null, lastMonth: 10, leases }), '5003');
    expect(stale.months[0]).toBe(-1200);                                   // January = the rent roll
    expect(stale.months[1]).toBe(-1000);                                   // no as-of: treated as MTM, 1 resets a month
    const fresh = L(generateAnnualLines(coaList, noGrow, { actual, budget: null, lastMonth: 10, leases, rollAsOf: '2025-09-30' }), '5003');
    expect(fresh.months[0]).toBe(-1200);                                   // January = the rent roll
    expect(fresh.months[1]).toBe(0);                                       // all 12 turned before January
    const expired = L(generateAnnualLines(coaList, noGrow, { actual, budget: null, lastMonth: 10, leases: leases.map((l) => ({ ...l, e: '2025-06-01' })), rollAsOf: '2025-09-30' }), '5003');
    expect(expired.months[1]).toBe(-1000);                                 // already expired at the roll → still MTM
  });
  it('per-move-in income starts at the T12 and follows turnover (Troy 2026-11-19)', () => {
    const actual = synthetic();
    const tpl = { lastActual: { month: 10, year: 2025 }, units: 100, leaseExpirations: cal([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0]), renewalPct: 0.5 } as any;
    const at = (patch: Record<string, any>, ltl: Record<string, any> = {}) => {
      const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
      return L(generateAnnualLines(coaList, { ...b, ...patch, ltl: { ...b.ltl, renewalPct: 0.5, ...ltl } }, { actual, budget: null, lastMonth: 10, template: tpl }), '5105');
    };
    const start = at({});
    expect((start.driver as any).method).toBe('perTurn');
    expect(sum(start.months)).toBeCloseTo(480, 1);              // the starting point is the T12
    expect(start.months[2]).toBeCloseTo(480, 1);                // on the month with the move-ins
    expect(sum(at({}, { renewalPct: 0.25 }).months)).toBeCloseTo(720, 1);    // 7.5 move-ins, not 5: +50%
    expect(sum(at({ expirations: cal([0, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }).months)).toBeCloseTo(960, 1);   // twice the expirations
    expect(sum(at({ turnFees: { '5105': 120 } }).months)).toBeCloseTo(600, 1);   // a typed $ applies: 5 × 120
    // a budget made from the template carries the template's expirations; a linked rent roll does not move the start
    const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const leases = Array.from({ length: 40 }, () => ({ m: 1000, r: 950, e: '2026-06-15' }));
    const withRoll = L(generateAnnualLines(coaList, { ...b, expirations: tpl.leaseExpirations, ltl: { ...b.ltl, renewalPct: 0.5 } }, { actual, budget: null, lastMonth: 10, template: tpl, leases, rollAsOf: '2025-09-30' }), '5105');
    expect(sum(withRoll.months)).toBeCloseTo(480, 1);
  });
  it('a typed $/move-in takes effect over a row shape, and a typed 0 is a zero line', () => {
    const actual = synthetic();
    const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const ex = { expirations: cal([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
    const shaped = { ...b, ...ex, baseline: { ...b.baseline!, glShape: { '5105': 'flat' as const } } };
    expect((L(generateAnnualLines(coaList, shaped, { actual, budget: null, lastMonth: 10 }), '5105').driver as any).method).not.toBe('perTurn');
    const typed = L(generateAnnualLines(coaList, { ...shaped, turnFees: { '5105': 50 } }, { actual, budget: null, lastMonth: 10 }), '5105');
    expect((typed.driver as any).method).toBe('perTurn');
    expect(sum(typed.months)).toBeCloseTo(50 * sum(cal([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0])) * (1 - (b.ltl.renewalPct ?? 0.65)), 1);
    const zero = L(generateAnnualLines(coaList, { ...b, ...ex, turnFees: { '5105': 0 } }, { actual, budget: null, lastMonth: 10 }), '5105');
    expect(sum(zero.months)).toBe(0);
  });
});

describe('stmt helpers', () => {
  const stmt = { monthCal: [11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], monthYear: [2024, 2024, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025], rows: [{ gl: '6604', name: 'E', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], total: 78 }] };
  it('stmtCalendar lands each column on its calendar month', () => {
    const c = stmtCalendar(stmt);
    expect(c['6604'][10]).toBe(1); expect(c['6604'][0]).toBe(3); expect(c['6604'][9]).toBe(12);
  });
  it('stmtLastMonth = latest column by date; stmtAnnualized = last n × 12/n', () => {
    expect(stmtLastMonth(stmt)).toBe(10);
    expect(stmtAnnualized(stmt, 4)['6604']).toBe((9 + 10 + 11 + 12) * 3);
  });
  // Troy: "the model is trying to pull months that do not exist, instead of pulling last months of '25"
  const cy2026 = { monthCal: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], monthYear: Array(12).fill(2026), rows: [{ gl: '6604', name: 'E', months: [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 0, 0], total: 1055 }] };
  const cy2025 = { monthCal: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], monthYear: Array(12).fill(2025), rows: [{ gl: '6604', name: 'E', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], total: 78 }] };
  it('a calendar-year export with empty Nov–Dec: last actual month is October, not December', () => {
    expect(stmtLastMonth(cy2026)).toBe(10);
  });
  it('trailing12 composes Nov–Oct across statements and names what is missing', () => {
    const alone = trailing12([cy2026])!;
    expect(alone.lastMonth).toBe(10); expect(alone.period).toBe('Nov 2025-Oct 2026');
    expect(alone.missing).toEqual(['Nov 2025', 'Dec 2025']);
    expect(alone.cal['6604'][10]).toBe(0);                        // nothing covers Nov 2025 → zero, flagged
    const both = trailing12([cy2026, cy2025])!;
    expect(both.missing).toEqual([]);
    expect(both.cal['6604'][10]).toBe(11); expect(both.cal['6604'][11]).toBe(12);   // Nov/Dec 2025 from last year's export
    expect(both.cal['6604'][0]).toBe(101); expect(both.cal['6604'][9]).toBe(110);   // Jan–Oct 2026 from this year's
    expect(annualizedFromCal(both.cal, both.lastMonth, 4)['6604']).toBe((107 + 108 + 109 + 110) * 3);
    // the template's own Nov–Oct statement composes to itself
    const tpl = trailing12([stmt])!;
    expect(tpl.period).toBe('Nov 2024-Oct 2025'); expect(tpl.missing).toEqual([]); expect(tpl.cal['6604'][10]).toBe(1);
  });
  // Troy (ECND): the statement is Oct 2025–Sep 2026 but the property was taken
  // over in December — Oct/Nov 2025 have no rent and must not feed "same month"
  it('trailing12 treats months with no GPR as pre-acquisition: filled with the live-month average, labelled', () => {
    const ecnd = {
      monthCal: [10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9], monthYear: [2025, 2025, 2025, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026],
      rows: [
        { gl: '4994', name: 'GPR', months: [0, 0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], total: 10000 },
        { gl: '6604', name: 'Electric', months: [0, 500000, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100], total: 501000 },   // Nov: a closing entry, not operations
      ],
    };
    const t = trailing12([ecnd], { excludeStartup: 0 })!;      // the dead-month rule on its own (start-up months tested below)
    expect(t.dead).toEqual(['Oct 2025', 'Nov 2025']);
    expect(t.liveMonths).toBe(10);
    expect(t.period).toBe('Oct 2025-Sep 2026 · 10 mo annualized');
    expect(t.cal['4994'][9]).toBe(1000); expect(t.cal['4994'][10]).toBe(1000);           // Oct/Nov = live average
    expect(t.cal['6604'][10]).toBe(100);                                                 // the closing entry is gone
    expect(sum(t.cal['6604'])).toBe(1200);                                               // 10 live months annualized
    expect(sum(t.cal['4994'])).toBe(12000);
  });
});

describe('new acquisition start-up months (Troy 2026-11-09): the first month is left out; months 2-3 are flagged', () => {
  const stmt = (gprs: number[], elec: number[]) => ({
    monthCal: [11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], monthYear: [2025, 2025, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026],
    rows: [{ gl: '4994', name: 'GPR', months: gprs, total: 0 }, { gl: '6604', name: 'Electric', months: elec, total: 0 }],
  });
  it('acquired mid-August: August (a partial month) is left out; September and October are the whole history and are flagged', () => {
    //                      Nov Dec Jan Feb Mar Apr May Jun Jul  Aug   Sep   Oct
    const s3 = stmt([0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 1000, 1000], [0, 0, 0, 0, 0, 0, 0, 0, 0, 9000, 100, 120]);
    const t = trailing12([s3])!;
    expect(t.startup).toEqual(['Aug 2026']);
    expect(t.early).toEqual(['Sep 2026', 'Oct 2026']);
    expect(t.liveMonths).toBe(2);
    expect(t.period).toContain('2 mo annualized');
    // the partial rent month and the closing-month electric bill are gone: every month is the Sep/Oct average
    expect(t.cal['4994'].every((v) => v === 1000)).toBe(true);
    expect(sum(t.cal['6604'])).toBe(12 * 110);
    // the old behaviour (nothing left out) would have averaged the 9,000 in
    expect(sum(trailing12([s3], { excludeStartup: 0 })!.cal['6604'])).toBeGreaterThan(30000);
  });
  it('acquired last December: December is left out, January and February are flagged, the rest is trusted', () => {
    const s11 = stmt([0, 500, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], [0, 7000, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]);
    const t = trailing12([s11])!;
    expect(t.dead).toEqual(['Nov 2025']);
    expect(t.startup).toEqual(['Dec 2025']);
    expect(t.early).toEqual(['Jan 2026', 'Feb 2026']);
    expect(t.liveMonths).toBe(10);
    expect(sum(t.cal['6604'])).toBe(1200);
    // leaving two or three months out is a setting; at least two months always remain
    expect(trailing12([s11], { excludeStartup: 3 })!.startup).toEqual(['Dec 2025', 'Jan 2026', 'Feb 2026']);
    expect(trailing12([s11], { excludeStartup: 3 })!.early).toEqual([]);
  });
  it('a property with a full year of operations is untouched', () => {
    const full = stmt(Array(12).fill(1000), Array(12).fill(100));
    const t = trailing12([full])!;
    expect(t.startup || []).toEqual([]);
    expect(t.dead).toEqual([]);
    expect(t.liveMonths).toBe(12);
  });
  it('only two months of operations: nothing more can be left out', () => {
    const s2 = stmt([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 600, 1000], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 100]);
    const t = trailing12([s2])!;
    expect(t.startup).toEqual([]);
    expect(t.early).toEqual(['Sep 2026', 'Oct 2026']);
    expect(t.liveMonths).toBe(2);
  });
});

describe('parseYardiBudgetTemplate — clnd 2026 template (real export)', () => {
  if (!have('yardi-template-clnd.xlsm')) { it.skip('fixture missing', () => {}); return; }
  const p = parseYardiBudgetTemplate(readFileSync(fx('yardi-template-clnd.xlsm')), detail);
  const t = p.template;
  it('never reads the pasted payroll roster — only the sheet NAME is reported as skipped', () => {
    expect(p.skippedSheets).toEqual(['Paste Payroll Here']);
    // nothing from that sheet: the parsed payload holds only the template tables + statements
    expect(Object.keys(p).sort()).toEqual(['actual', 'budget', 'skippedSheets', 'template']);
    expect(Object.keys(p.template)).not.toContain('payroll');
  });
  it('property facts, PY anchors and the last actual month', () => {
    expect(t.code).toBe('clnd'); expect(t.units).toBe(341); expect(t.capital).toBe(17400000); expect(t.budgetYear).toBe(2026);
    expect(t.lastActual).toEqual({ year: 2025, month: 10 });
    expect(t.pyYears).toEqual([2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2025, 2024, 2024]);
  });
  it('trailing-12 and CY budget statements come out of PriorFinancials', () => {
    expect(p.actual.period).toBe('Nov 2024-Oct 2025');
    expect(p.actual.gpr).toBeCloseTo(5340671.7, 1);
    expect(p.budget.period).toBe('Jan 2025-Dec 2025');
    expect(p.budget.rows.length).toBeGreaterThan(100);
    const e = p.actual.rows.find((r) => r.gl === '6604')!;
    expect(e.months[0]).toBeCloseTo(6907.86, 2);   // Jan-25
    expect(e.months[10]).toBeCloseTo(6015.57, 2);  // Nov-24
  });
  it('template tables: debt schedule, fee actual, Conservice forecast, suggestions, expirations, mortgage', () => {
    expect(t.debt.interest[0]).toBeCloseTo(120480.21, 2);
    expect(t.debt.principalGl).toBe('3080');
    expect(t.mgmtFee.actualPct).toBeCloseTo(0.04, 3);
    expect(Object.keys(t.mgmtFee.matrix).length).toBeGreaterThan(5);
    expect(t.utilForecast['6604'][0]).toBeCloseTo(0.05, 6);
    expect(t.suggestions['6102'][2]).toBeCloseTo(1708.19, 2);
    expect(t.softwareFixedMo).toBe(275);
    expect(t.leaseExpirations[9]).toBe(29);
    expect(t.renewalPct).toBeCloseTo(0.6631, 3);
    expect(t.mortgage[0].rate).toBeCloseTo(0.0525, 4);
  });
  it('the engine reproduces the template\'s own Budget Worksheet values', () => {
    const actual = stmtCalendar({ monthCal: p.actual.monthCal, monthYear: p.actual.monthYear, rows: p.actual.rows });
    const budget = stmtCalendar({ monthCal: p.budget.monthCal, rows: p.budget.rows });
    const inputs = baseInputs(2026, t.units, actual, null, coaList, t, 10);
    inputs.baseline!.useUtilForecast = true;   // the raw template applies Conservice's forecast (the GRKS foundation uses a flat factor)
    const lines = generateAnnualLines(coaList, inputs, { actual, budget, lastMonth: 10, template: t });
    expect(L(lines, '4994').months[0]).toBe(460704);                 // Oct actual
    expect(L(lines, '4994').months[1]).toBeCloseTo(463007.52, 2);    // × 1.005
    expect(L(lines, '6604').months[0]).toBeCloseTo(7253.25, 2);      // PY Jan × 1.05 (Conservice)
    expect(L(lines, '6604').months[1]).toBeCloseTo(7396.13, 2);
    expect(L(lines, '7300').months[0]).toBeCloseTo(120480.21, 2);    // amortization schedule
    expect(L(lines, '6331').months[0]).toBe(275);                    // fixed software cost
    expect(L(lines, '6108').months[0]).toBeCloseTo((341 * 285) / 12, 2);
    expect((L(lines, '6102').driver as any).method).toBe('suggested');
    const ref = refFromCalendar(coaList, actual, t.units, 'T12');
    expect(ref.egi).toBeGreaterThan(5_000_000);
  });
});

describe('parseYardiBudgetTemplate — GRKS RMC draft ties to its Summary', () => {
  if (!have('yardi-template-grks-draft.xlsm')) { it.skip('fixture missing', () => {}); return; }
  const p = parseYardiBudgetTemplate(readFileSync(fx('yardi-template-grks-draft.xlsm')), detail);
  it('trailing-12 income / expenses / NOI match the workbook Summary', () => {
    const actual = stmtCalendar({ monthCal: p.actual.monthCal, monthYear: p.actual.monthYear, rows: p.actual.rows });
    const ref = refFromCalendar(coaList, actual, p.template.units, 'T12');
    expect(ref.egi).toBeCloseTo(1580185.29, 1);
    expect(ref.toe).toBeCloseTo(821755.25, 1);
    expect(ref.noi).toBeCloseTo(758430.04, 1);
  });
  it('template-driven lines land where the RMC draft did', () => {
    const t = p.template;
    const actual = stmtCalendar({ monthCal: p.actual.monthCal, monthYear: p.actual.monthYear, rows: p.actual.rows });
    const inputs = baseInputs(2026, t.units, actual, null, coaList, t, 10);
    const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, template: t });
    expect(sum(L(lines, '4994').months)).toBeCloseTo(1493914.18, 1);
    expect(sum(L(lines, '6116').months)).toBeCloseTo(103355.3 * 1.03, 0);   // RE tax: the current accrual (October repeats September: RMC's 103,355) × 1.03 (Troy 2026-11-13)
    expect(sum(L(lines, '6108').months)).toBe(28500);
    expect(sum(L(lines, '7300').months)).toBeCloseTo(234066.04, 1);
    expect(sum(L(lines, '3080').months)).toBeCloseTo(-100862.94, 1);
    expect(sum(L(lines, '6102').months)).toBeCloseTo(4373.76, 1);
  });
});

describe('rounding to the nearest $10 keeps the year on its growth (Troy 2026-11-30)', () => {
  it('mroundKeep: every month on the multiple, the year the raw year to the nearest multiple', () => {
    const raw = Array(12).fill(0).map((_, i) => 1234.56 + i * 37.3);
    const out = mroundKeep(raw, 10);
    expect(out.every((v) => v % 10 === 0)).toBe(true);
    expect(sum(out)).toBe(Math.round(raw.reduce((a, b) => a + b, 0) / 10) * 10);
    expect(mroundKeep(raw, 0)).toEqual(raw.map((v) => Math.round(v * 100) / 100));
  });
  it('a formula-set multiple over $10 is held to $10; 3% over the T12 lands at 3%', () => {
    expect(ruleMround(250)).toBe(10); expect(ruleMround(50)).toBe(10); expect(ruleMround(5)).toBe(5); expect(ruleMround(0)).toBe(0);
    const cal = [833, 790, 901, 655, 1020, 870, 760, 990, 845, 812, 930, 777] as Months;
    const t12 = cal.reduce((a, b) => a + b, 0);
    const m = annualBaseline(cal, { pct: 0.03, shape: 'actual', mult: 10 });
    expect(Math.abs(sum(m) - t12 * 1.03)).toBeLessThanOrEqual(5);
    expect(((sum(m) - t12) / t12 * 100).toFixed(1)).toBe('3.0');
  });
});

describe('foundation rules (seed/annual-rules.json, extracted from the GRKS draft)', () => {
  const rules = loadAnnualRules();
  it('cover the chart with the four history methods', () => {
    expect(Object.keys(rules).length).toBeGreaterThan(200);
    expect(rules['5103']).toMatchObject({ method: 'same', mround: 10 });
    expect(rules['6604']).toMatchObject({ method: 'wavg', mround: 250, factor: 0.05 });
    expect(rules['6702']).toMatchObject({ method: 'flatT12', factor: 0.1 });
    expect(rules['6309']).toMatchObject({ method: 'flatT12', noThreshold: true });
    expect(rules['6116'].method).toBe('fixedAnnual');
  });
  it('the engine applies them: shape, factor and MROUND per GL', () => {
    const actual = synthetic();
    actual['6702'] = cal(Array(12).fill(500));     // T12 6,000 > $1,000
    const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, rules });
    expect(L(lines, '6702').months[0]).toBe(550);                    // flatT12 × 1.10 / 12
    expect((L(lines, '6702').driver as any).rule).toBe('flatT12');
    const e = L(lines, '6604');                                        // wavg × 1.05; the rule's MROUND 250 is held to $10 (Troy 2026-11-30); Jan/Dec plain × factor MROUND 10 (RMC's edges)
    expect(e.months.every((v) => v % 10 === 0)).toBe(true);
    expect(e.months.slice(1, 11).some((v) => v % 250 !== 0)).toBe(true);
    expect(e.months[0]).toBe(Math.round((200 * 1.05) / 10) * 10);
    expect(L(lines, '5165').months[0] % 10).toBe(0);                 // same, the rule's MROUND 50 held to $10
    expect(L(lines, '6302').months[0]).toBe(110);                    // same × 1.05 → MROUND 10 (100 → 105 → 110)
  });
  if (have('yardi-template-grks-draft.xlsm')) {
    it('reproduce the GRKS draft\'s own cells where RMC left the formulas alone', () => {
      const p = parseYardiBudgetTemplate(readFileSync(fx('yardi-template-grks-draft.xlsm')), detail);
      const t = p.template;
      const actual = stmtCalendar({ monthCal: p.actual.monthCal, monthYear: p.actual.monthYear, rows: p.actual.rows });
      const inputs = baseInputs(2026, t.units, actual, null, coaList, t, 10);
      const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, template: t, rules });
      expect(L(lines, '6604').months[0]).toBe(800);                  // Jan: PY × 1.05 → MROUND 10 (RMC: 800)
      expect(sum(L(lines, '6702').months)).toBeCloseTo(2092.2, 0);   // flatT12 × 1.10 (RMC: 2,092)
      expect(L(lines, '5165').months[0]).toBe(1030);                 // PY Jan 1,030.65 → the rule's MROUND 50 held to $10 (RMC: 1,050; Troy 2026-11-30: nearest $10)
      // RE tax (Troy 2026-11-13): the current accrual — October repeats September, so 103,355 a year, RMC's own typed
      // annual — × 1.03, not the trailing-12's 101,839 that still carries last year's lower rate
      expect(sum(L(lines, '6116').months)).toBeCloseTo(103355.3 * 1.03, 0);
      expect((L(lines, '6116').driver as any).rule).toBe('fixedAnnual');
    });
    it('a typed category % outranks the per-GL foundation factors (the Assumptions boxes used to be inert)', () => {
      const p = parseYardiBudgetTemplate(readFileSync(fx('yardi-template-grks-draft.xlsm')), detail);
      const t = p.template;
      const actual = stmtCalendar({ monthCal: p.actual.monthCal, monthYear: p.actual.monthYear, rows: p.actual.rows });
      const inputs = baseInputs(2026, t.units, actual, null, coaList, t, 10);
      const src: AnnualSources = { actual, budget: null, lastMonth: 10, template: t, rules };
      const catOf = (ls: BudgetLine[], pc: string) => ls.reduce((a, l) => a + (coaList.find((x) => x.code === l.gl_code)?.pcode === pc ? sum(l.months) : 0), 0);
      const base = generateAnnualLines(coaList, inputs, src);
      const typed = generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, growthPct: { '13': 0.25 } } }, src);
      expect(sum(L(typed, '6702').months)).toBeCloseTo(sum(L(base, '6702').months) * 1.25 / 1.10, 0);   // flatT12 rule 10% → typed 25%
      expect(catOf(typed, '13') / catOf(base, '13')).toBeGreaterThan(1.1);                              // the category really moves
      expect(catOf(typed, '9')).toBe(catOf(base, '9'));                                                 // other categories untouched
      // a GL's own typed factor still wins over the category
      const own = generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, growthPct: { '13': 0.25 }, glGrowth: { '6702': 0 } } }, src);
      expect(sum(L(own, '6702').months)).toBeCloseTo(sum(L(base, '6702').months) / 1.10, 0);
    });
  }
});

describe('parseRentRoll — Yardi "Rent Roll with Lease Charges" (9/30/26, all ND)', () => {
  if (!have('rentroll-lease-charges.xlsx')) { it.skip('fixture missing', () => {}); return; }
  const props = parseRentRoll(readFileSync(fx('rentroll-lease-charges.xlsx')));
  it('parses all 15 properties and 3,305 units, market rent ties to the report total', () => {
    expect(props.length).toBe(15);
    expect(props.reduce((a, p) => a + p.units, 0)).toBe(3305);
    expect(props.reduce((a, p) => a + p.marketMonthly, 0)).toBeCloseTo(4714910, 0);
    expect(props.find((p) => p.code === 'phnd')!.units).toBe(202);
  });
  it('captures per-lease detail and recurring charge codes (occupied units only)', () => {
    const bc = props.find((p) => p.code === 'bcnd')!;
    expect(bc.leases!.length).toBe(539);
    expect(bc.charges!['ubutil']).toBe(42775);
    expect(bc.charges!['petfee']).toBe(1890);
    expect(bc.charges!['rent']).toBeUndefined();
  });
});

describe('parseMonarchStatement — 12 Month Budget export', () => {
  if (!have('minot4-12mo-budget.xlsx')) { it.skip('fixture missing', () => {}); return; }
  it('detects the Budget kind, months and detail rows', () => {
    const st = parseMonarchStatement(readFileSync(fx('minot4-12mo-budget.xlsx')), detail);
    expect(st.kind).toBe('budget');
    expect(st.monthCal).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(st.monthYear[0]).toBe(2026);
    expect(st.rows.some((r) => r.gl === '5004')).toBe(false);     // subtotal rows dropped
    expect(st.gpr).toBeCloseTo(12274765.85, 1);
  });
});

describe('CORP_RATES', () => {
  it('match the 2026 template constants', () => {
    expect(CORP_RATES['6108'].perUnitYr).toBe(285);
    expect(CORP_RATES['6310'].flatMo).toBe(483);
    expect(zero12().length).toBe(12);
  });
  it('6310 takes the 2027 workbook rev2 figures from 2027 on; earlier years keep the 2026 rate', () => {
    expect(corpRatesFor(2026)['6310']).toMatchObject({ perUnitYr: 43.14, flatMo: 483 });
    expect(corpRatesFor(2027)['6310']).toMatchObject({ perUnitYr: 58.17, flatMo: 513 });
    expect(corpRatesFor(2028)['6310'].perUnitYr).toBe(58.17);
    // the other corporate rates are untouched by the 2027 release
    for (const gl of ['6320', '6560']) expect(corpRatesFor(2027)[gl]).toEqual(CORP_RATES[gl]);
  });
  it('6108 insurance is the $275 blanket rate from 2027 on; 2026 keeps $285', () => {
    expect(corpRatesFor(2026)['6108'].perUnitYr).toBe(285);
    expect(corpRatesFor(2027)['6108'].perUnitYr).toBe(275);
  });
});

/* The Data page takes any file and guesses what it is — every fixture on disk
   must come back as its own kind (the Yardi template must never be mistaken
   for a statement, the rent roll never for a comp set). */
describe('detectUploadKind — Data page auto-detect', () => {
  const cases: [string, string][] = [
    ['yardi-template-clnd.xlsm', 'yardi_template'],
    ['yardi-template-grks-draft.xlsm', 'yardi_template'],
    ['rentroll-lease-charges.xlsx', 'rent_roll'],
    ['rentroll-summary.xlsx', 'rent_roll'],
    ['rentroll-unit-level.xlsx', 'rent_roll'],
    ['minot4-12mo-budget.xlsx', 'statement'],
    ['comparison-minot4.xlsx', 'comparison'],
    ['comparison-northda-aug26.xlsx', 'month_actuals'],
    ['bismarck-uw.xlsx', 'uw_book'],
    ['jamestown-uw.xlsx', 'uw_book'],
    ['deerridge-t12.xlsx', 'seller_t12'],
  ];
  for (const [file, kind] of cases) {
    it(`${file} → ${kind}`, () => {
      if (!existsSync(fx(file))) return;
      expect(detectUploadKind(readFileSync(fx(file)))).toBe(kind);
    });
  }
});

describe('payroll flow (Troy 2026-11-03): roster wages carry their raises; burden from a mix of historicals', () => {
  const actual = synthetic();
  const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };

  it('roster wages get NO second March step — the Pay-rates apply already prorated each raise', () => {
    const model = generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': 30000 } });
    expect(sum(L(model, '6402').months)).toBeGreaterThan(30000);             // the old model: + March raise
    const roster = generateAnnualLines(coaList, { ...inputs, wagesFromRoster: true }, { ...src, payrollWages: { '6402': 30000 } });
    const w = L(roster, '6402');
    expect(sum(w.months)).toBeCloseTo(30000, 0);
    expect(w.months.every((v) => Math.abs(v - 2500) < 0.01)).toBe(true);
    expect((w.driver as any).roster).toBe(true);
    // burden still follows the (un-stepped) wages
    expect(sum(L(roster, '6418').months)).toBeCloseTo(0.1 * 30000, 0);
  });

  it('LIVE Payroll-tab wages (the default source): no March step, no generic raise %, driver names the cycle and its draft state', () => {
    const wagesLive = { label: 'FY27 raises', effective: '2027-01', draft: true };
    // payrollRaisePct is set high on purpose: it must not touch roster wages
    const ls = generateAnnualLines(coaList, { ...inputs, payrollRaisePct: 0.5 }, { ...src, payrollWages: { '6402': 30000 }, wagesLive });
    const w = L(ls, '6402');
    expect(w.months.every((v) => Math.abs(v - 2500) < 0.01)).toBe(true);
    expect(w.driver).toMatchObject({ method: 'payrollModel', roster: true, live: true, cycle: 'FY27 raises', effective: '2027-01', draft: true });
    expect(sum(L(ls, '6418').months)).toBeCloseTo(0.1 * 30000, 0);            // burden follows the roster wages
    const fin = generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': 30000 }, wagesLive: { ...wagesLive, draft: false } });
    expect((L(fin, '6402').driver as any).draft).toBe(false);
  });

  it('payroll MODEL wages (no roster): the raise % is half in February and full from March', () => {
    const ls = generateAnnualLines(coaList, { ...inputs, payrollRaisePct: 0.04 }, { ...src, payrollWages: { '6402': 30000 } });
    const w = L(ls, '6402').months;
    expect(w[0]).toBeCloseTo(2500, 2);
    expect(w[1]).toBeCloseTo(2500 * 1.02, 2);
    expect(w.slice(2).every((v) => Math.abs(v - 2500 * 1.04) < 0.01)).toBe(true);
  });

  it('LIVE wages keep the raise step: months before the effective month stay at the old rate (never smeared flat)', () => {
    // raise effective April: Jan-Mar 2,400, Apr-Dec 2,500
    const monthly = { '6402': [2400, 2400, 2400, 2500, 2500, 2500, 2500, 2500, 2500, 2500, 2500, 2500] as Months };
    const annual = 2400 * 3 + 2500 * 9;
    const wagesLive = { label: 'FY27', effective: '2027-04', draft: true, monthly };
    const ls = generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': annual }, wagesLive });
    expect(L(ls, '6402').months).toEqual(monthly['6402']);
    // burden follows each month's own wages, so it steps too
    const tax = L(ls, '6418').months;
    expect(tax[3]).toBeGreaterThan(tax[0]);
    // a wage total typed on the budget rides the same shape, scaled, and ties to the penny
    const typed = L(generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': annual * 1.1 }, wagesLive }), '6402').months;
    expect(sum(typed)).toBeCloseTo(annual * 1.1, 2);
    expect(typed[0]).toBeLessThan(typed[3]);
    expect(typed[0] / typed[3]).toBeCloseTo(2400 / 2500, 3);
  });

  it("position vacancy (Troy 2026-12-02): a wage row's % comes off its months; burden follows", () => {
    const wagesLive = { label: 'FY27', effective: '2027-01', draft: false };
    const full = generateAnnualLines(coaList, inputs, { ...src, payrollWages: { '6402': 30000 }, wagesLive });
    const vac = generateAnnualLines(coaList, { ...inputs, positionVacancy: { '6402': 0.05 } }, { ...src, payrollWages: { '6402': 30000 }, wagesLive });
    const w = L(vac, '6402');
    expect(w.months.every((v) => Math.abs(v - 2500 * 0.95) < 0.01)).toBe(true);
    expect((w.driver as any).posVac).toMatchObject({ pct: 0.05, gross: 30000 });
    expect(sum(L(vac, '6418').months)).toBeCloseTo(0.1 * 30000 * 0.95, 0);   // taxes read the wages after vacancy
    // the own-history fallback (no roster for the GL) takes it too
    const t12 = L(generateAnnualLines(coaList, { ...inputs, positionVacancy: { '6404': 0.1 } }, src), '6404');
    expect(sum(t12.months)).toBeCloseTo(sum(L(generateAnnualLines(coaList, inputs, src), '6404').months) * 0.9, 0);
    // nothing typed: no change, no marker
    expect((L(full, '6402').driver as any).posVac).toBeUndefined();
  });

  it('position vacancy never cuts a hand-typed wage line (regenerateAnnual)', () => {
    const wagesLive = { label: 'FY27', effective: '2027-01', draft: false };
    const s2 = { ...src, payrollWages: { '6402': 30000 }, wagesLive };
    const base = generateAnnualLines(coaList, inputs, s2);
    const hand = base.map((l) => (l.gl_code === '6402' ? { ...l, months: Array(12).fill(3000) as Months, override: true } : l));
    const out = regenerateAnnual(hand, coaList, { ...inputs, positionVacancy: { '6402': 0.2 } }, s2);
    expect(sum(L(out, '6402').months)).toBeCloseTo(36000, 0);
    expect(sum(L(out, '6418').months)).toBeCloseTo(0.1 * 36000, 0);
  });

  it('a wage GL the roster books NOTHING to is a set zero — the trailing-12 fallback cannot refill it', () => {
    const a2 = { ...actual, '6407': cal(Array(12).fill(400)) };                 // rover wages in the history
    const base = { ...src, actual: a2 };
    // no roster: 6407 comes back from its own trailing-12
    expect(sum(L(generateAnnualLines(coaList, inputs, base), '6407').months)).toBeGreaterThan(4800);
    // roster books rovers to 6404 and reports 6407 = 0: it stays zero (no double count)
    const ls = generateAnnualLines(coaList, inputs, { ...base, payrollWages: { '6402': 30000, '6404': 20000, '6407': 0 }, wagesLive: { label: 'c', effective: '2027-01', draft: false } });
    expect(sum(L(ls, '6407').months)).toBe(0);
    expect((L(ls, '6407').driver as any).roster).toBe(true);
    // a plain payroll MODEL with a zero keeps the old behaviour (history fills the GL)
    expect(sum(L(generateAnnualLines(coaList, inputs, { ...base, payrollWages: { '6402': 30000, '6407': 0 } }), '6407').months)).toBeGreaterThan(4800);
  });

  it('burden basis: T12 actual ratio (default), CY budget ratio, or the average of the two', () => {
    const budget: Record<string, Months> = { '6402': cal(Array(12).fill(2000)), '6418': cal(Array(12).fill(300)) };   // 15% of wages in the CY budget
    const wages = { '6402': 30000 };
    const t12 = generateAnnualLines(coaList, { ...inputs, wagesFromRoster: true }, { ...src, budget, payrollWages: wages });
    const bud = generateAnnualLines(coaList, { ...inputs, wagesFromRoster: true, burdenBasis: 'budget' }, { ...src, budget, payrollWages: wages });
    const mix = generateAnnualLines(coaList, { ...inputs, wagesFromRoster: true, burdenBasis: 'mix' }, { ...src, budget, payrollWages: wages });
    const d = (ls: BudgetLine[]) => L(ls, '6418').driver as any;
    expect(d(t12).basis).toBe('t12'); expect(d(t12).ratio).toBeCloseTo(0.10, 5);
    expect(d(bud).basis).toBe('budget'); expect(d(bud).ratio).toBeCloseTo(0.15, 5);
    expect(d(mix).basis).toBe('mix'); expect(d(mix).ratio).toBeCloseTo(0.125, 5);
    expect(d(mix).t12Ratio).toBeCloseTo(0.10, 5); expect(d(mix).budgetRatio).toBeCloseTo(0.15, 5);
    expect(sum(L(mix, '6418').months)).toBeCloseTo(0.125 * 30000, 0);
    // a basis with no history on that side falls back to the other
    const budOnly = generateAnnualLines(coaList, { ...inputs, wagesFromRoster: true, burdenBasis: 'budget' }, { ...src, payrollWages: wages });
    expect(d(budOnly).ratio).toBeCloseTo(0.10, 5);
  });
});

describe('GPR increases in specific months (Troy 2026-11-03)', () => {
  it('a tie scales the month pattern instead of blanketing a uniform rate', () => {
    const steps = cal([0, 0, 0.03, 0, 0, 0, 0, 0, 0.02, 0, 0, 0]);
    const base = 10000;
    const annualOf = (s: Months) => { let c = base, t = 0; for (let i = 0; i < 12; i++) { c *= 1 + s[i]; t += c; } return t; };
    const target = annualOf(steps) * 1.02;
    const out = gprStepsForTarget(base, steps, target);
    expect(out.k).not.toBeNull();
    expect(out.growthPct.filter((v) => v).length).toBe(2);               // still March and September only
    expect(out.growthPct[2]).toBeGreaterThan(0.03); expect(out.growthPct[8]).toBeGreaterThan(0.02);
    expect(out.growthPct[2] / out.growthPct[8]).toBeCloseTo(1.5, 3);      // same proportions
    expect(annualOf(out.growthPct)).toBeCloseTo(target, 0);
    // no pattern on file → the old uniform rate
    const flat = gprStepsForTarget(base, zero12(), base * 12 * 1.02);
    expect(flat.g).not.toBeNull();
    expect(flat.growthPct.every((v) => v === flat.growthPct[0])).toBe(true);
  });
  it('summarises the steps for labels', () => {
    expect(gprStepsSummary(cal([0, 0, 0.03, 0, 0, 0, 0, 0, 0.02, 0, 0, 0]))).toBe('Mar +3%, Sep +2%');
    expect(gprStepsSummary(cal(Array(12).fill(0.005)))).toBe('0.50% every month');
    expect(gprStepsSummary(zero12())).toBe('no increases');
  });
});

describe('turn costs follow lease expirations with a one-month lag (Troy 2026-11-04)', () => {
  const actual = { ...synthetic(), '6926': cal(Array(12).fill(500)), '6728': cal(Array(12).fill(100)) };   // painting contractor 6,000/yr, paint 1,200/yr
  const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
  // 24 leases: 12 end in March, 12 in September
  const leases = [...Array(12).fill({ m: 1000, r: 950, e: '2026-03-31' }), ...Array(12).fill({ m: 1000, r: 950, e: '2026-09-30' })];
  it('lagMonths shifts the curve forward and wraps December into January', () => {
    expect(lagMonths(cal([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]))).toEqual([2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
  it('painting lands in April and October, the months after the expirations', () => {
    const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, leases });
    const p = L(lines, '6926');
    expect((p.driver as any).shape).toBe('turns');
    expect(sum(p.months)).toBeCloseTo(6000 * (1 + (p.driver as any).pct), 0);
    expect(p.months[3]).toBeGreaterThan(0); expect(p.months[9]).toBeGreaterThan(0);
    expect(p.months.filter((v) => v).length).toBe(2);
    expect(TURN_EXPENSE_GLS.has('6926') && TURN_EXPENSE_GLS.has('7006')).toBe(true);
    // a GL outside the turn set keeps its template shape
    expect((L(lines, '6604').driver as any).shape).not.toBe('turns');
  });
  it('rent-roll / UAD leases beat the template expirations; typed expirations beat both; no expirations → flat', () => {
    const tpl = { leaseExpirations: cal([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]) } as any;
    const fromLeases = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, leases, template: tpl });
    expect(L(fromLeases, '6926').months.filter((v) => v).length).toBe(2);
    const typed = generateAnnualLines(coaList, { ...inputs, expirations: cal([0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0]) }, { actual, budget: null, lastMonth: 10, leases });
    expect(L(typed, '6926').months[6]).toBeGreaterThan(0); expect(L(typed, '6926').months.filter((v) => v).length).toBe(1);
    const none = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
    expect((L(none, '6926').driver as any).shape).not.toBe('turns');
  });
});

describe('vacancy: an annual average on a carry-over curve (Troy 2026-11-09)', () => {
  const gpr = Array(12).fill(100000) as Months;
  // expirations by calendar month: heavy in summer
  const exp = [2, 2, 4, 6, 10, 14, 16, 12, 6, 4, 2, 2] as Months;
  const flat5 = Array(12).fill(0.05);
  const wmean = (p: number[], g: number[]) => p.reduce((a, v, i) => a + v * g[i], 0) / sum(g);

  it('the year always averages the input, whatever the starting point', () => {
    for (const startPct of [null, 0.02, 0.05, 0.09]) {
      const v = vacancyByMonth(flat5, exp, gpr, 1, { startPct, lastMonth: 10 });
      expect(v.shaped).toBe('expirations');
      expect(wmean(v.pcts, gpr)).toBeCloseTo(0.05, 5);
    }
  });
  it('not 1:1 with expirations: vacancy carries over, so the peak is later and far flatter than the expiration curve', () => {
    const v = vacancyByMonth(flat5, exp, gpr, 1, { startPct: 0.05, lastMonth: 10 });
    // expirations swing 8:1 (16 vs 2); vacancy must swing far less
    expect(Math.max(...v.pcts) / Math.min(...v.pcts)).toBeLessThan(3);
    // July's 16 expirations vacate in August and keep weighing on the following months:
    // the peak is August or later, never before
    expect(v.pcts.indexOf(Math.max(...v.pcts))).toBeGreaterThanOrEqual(7);
    // every month carries some vacancy — none drops to zero
    expect(Math.min(...v.pcts)).toBeGreaterThan(0.01);
  });
  it('starts from the last actual month: a high recent vacancy does not vanish by January', () => {
    const low = vacancyByMonth(flat5, exp, gpr, 1, { startPct: 0.03, lastMonth: 10 });
    const high = vacancyByMonth(flat5, exp, gpr, 1, { startPct: 0.10, lastMonth: 10 });
    expect(high.pcts[0]).toBeGreaterThan(low.pcts[0]);
    // 10% posted in October, 85% carried each winter month: January is still well above half of it
    expect(high.pcts[0]).toBeGreaterThan(0.05);
    expect(high.startPct).toBe(0.10);
  });
  it('with a normal starting point Q1 runs lighter than Q4 (winter fills slowly after the fall move-outs)', () => {
    const real = [10, 10, 13, 20, 35, 45, 42, 43, 39, 31, 24, 8] as Months;
    const v = vacancyByMonth(Array(12).fill(0.0229), real, gpr, 1, { startPct: 0.023, lastMonth: 10 });
    const q = (i: number) => (v.pcts[i] + v.pcts[i + 1] + v.pcts[i + 2]) / 3;
    expect(q(0)).toBeLessThan(q(9));
  });
  it('weight blends toward flat; 0 is flat; no expirations is flat; twelve typed values are kept', () => {
    const full = vacancyByMonth(flat5, exp, gpr, 1, { startPct: 0.05, lastMonth: 10 }).pcts;
    const half = vacancyByMonth(flat5, exp, gpr, 0.5, { startPct: 0.05, lastMonth: 10 }).pcts;
    expect(half[7]).toBeCloseTo((full[7] + 0.05) / 2, 5);
    expect(vacancyByMonth(flat5, exp, gpr, 0)).toMatchObject({ shaped: 'flat', pcts: flat5 });
    expect(vacancyByMonth(flat5, zero12(), gpr)).toMatchObject({ shaped: 'flat', pcts: flat5 });
    const typed = [0.03, 0.03, 0.04, 0.05, 0.06, 0.07, 0.07, 0.06, 0.05, 0.04, 0.03, 0.03];
    expect(vacancyByMonth(typed, exp, gpr)).toMatchObject({ shaped: 'typed', pcts: typed });
  });
  it('a partial expiration schedule (a few months only) never piles the year onto those months — flat', () => {
    const partial = [0, 0, 0, 0, 0, 0, 0, 0, 2, 29, 0, 0] as Months;
    expect(vacancyByMonth(flat5, partial, gpr)).toMatchObject({ shaped: 'flat', pcts: flat5 });
  });
  it('an average below what the carry-over alone leaves keeps the decay shape, scaled to the average', () => {
    const v = vacancyByMonth(Array(12).fill(0.005), exp, gpr, 1, { startPct: 0.10, lastMonth: 10 });
    expect(wmean(v.pcts, gpr)).toBeCloseTo(0.005, 5);
    expect(v.pcts[0]).toBeGreaterThan(v.pcts[11]);
  });
  it('rising GPR: the average is GPR-weighted, so vacancy $ ties to average x the year GPR', () => {
    const g = Array.from({ length: 12 }, (_, i) => 100000 + i * 1000) as Months;
    const v = vacancyByMonth(flat5, exp, g, 1, { startPct: 0.04, lastMonth: 10 });
    expect(v.pcts.reduce((a, p, i) => a + p * g[i], 0)).toBeCloseTo(0.05 * sum(g), 0);
  });
  it('engine: 5031 follows the curve from the last actual month and totals the average to the cent', () => {
    const actual = synthetic();
    const inputs = { ...baseInputs(2026, 10, actual, null, coaList, null, 10), vacancyPct: flat5 as Months, expirations: exp };
    const ls = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
    const vacL = L(ls, '5031'), gprL = L(ls, '4994');
    expect((vacL.driver as any).shaped).toBe('expirations');
    expect(sum(vacL.months)).toBeCloseTo(-0.05 * sum(gprL.months), 2);
    expect(vacL.months.every((v) => v < 0)).toBe(true);
    const flat = L(generateAnnualLines(coaList, { ...inputs, vacancyExpWeight: 0 }, { actual, budget: null, lastMonth: 10 }), '5031');
    expect((flat.driver as any).shaped).toBe('flat');
    expect(sum(flat.months)).toBeCloseTo(sum(vacL.months), 0);
  });
});

describe('prior-period collections follow the previous month\'s delinquency (Troy 2026-11-09)', () => {
  const actual = synthetic();
  const f = (v: number) => cal(Array(12).fill(v));
  const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);

  it('each month = the collection rate x the PREVIOUS month\'s budgeted delinquency; January uses the last actual month', () => {
    // history: 800 of delinquency and 300 collected a month -> a 37.5% collection rate
    const ls = generateAnnualLines(coaList, inputs, { actual: { ...actual, '5035': f(-800), '5036': f(300) }, budget: null, lastMonth: 10 });
    const dq = L(ls, '5035').months, pp = L(ls, '5036').months, d = L(ls, '5036').driver as any;
    expect(d.method).toBe('collections');
    expect(d.pct).toBeCloseTo(0.375, 4);
    expect(pp[0]).toBeCloseTo(0.375 * 800, 1);                       // against October's actual delinquency
    for (let i = 1; i < 12; i++) expect(pp[i]).toBeCloseTo(0.375 * Math.abs(dq[i - 1]), 1);
  });
  it('higher delinquency one month means higher collections the NEXT month', () => {
    // loss to lease held (not following GPR), so a GPR step in June raises net rent and with it delinquency
    const held = { ...inputs, ltl: { ...inputs.ltl, mode: 'flat' as const, followGpr: false } };
    const base = generateAnnualLines(coaList, held, { actual: { ...actual, '5035': f(-800), '5036': f(300) }, budget: null, lastMonth: 10 });
    const stepped = generateAnnualLines(coaList, { ...held, gpr: { ...held.gpr, growthPct: [0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0] as Months } }, { actual: { ...actual, '5035': f(-800), '5036': f(300) }, budget: null, lastMonth: 10 });
    const dq = L(stepped, '5035').months, pp = L(stepped, '5036').months;
    const dq0 = L(base, '5035').months, pp0 = L(base, '5036').months;
    expect(Math.abs(dq[5])).toBeGreaterThan(Math.abs(dq0[5]) * 1.2);   // June delinquency is well above the no-step budget…
    expect(pp[6]).toBeGreaterThan(pp0[6] * 1.2);                       // …and July collections rise with it
    expect(pp[6] / pp0[6]).toBeCloseTo(Math.abs(dq[5]) / Math.abs(dq0[5]), 3);
  });
  it('never more than the delinquency it collects against: a trailing-12 that collected more is capped at 100%', () => {
    const ls = generateAnnualLines(coaList, inputs, { actual: { ...actual, '5035': f(-300), '5036': f(800) }, budget: null, lastMonth: 10 });
    const dq = L(ls, '5035').months, pp = L(ls, '5036').months, d = L(ls, '5036').driver as any;
    expect(d.pct).toBe(1);
    expect(d.capped).toBe(true);
    for (let i = 1; i < 12; i++) expect(pp[i]).toBeLessThanOrEqual(Math.abs(dq[i - 1]) + 0.005);
    expect(sum(pp)).toBeLessThanOrEqual(Math.abs(sum(dq)) + 300 + 0.01);
  });
  it('a typed collection rate wins; with no delinquency budgeted the old ratio to net GPR still applies', () => {
    const typed = generateAnnualLines(coaList, { ...inputs, collectPct: 0.5 }, { actual: { ...actual, '5035': f(-800), '5036': f(300) }, budget: null, lastMonth: 10 });
    expect((L(typed, '5036').driver as any).pct).toBe(0.5);
    const none = generateAnnualLines(coaList, inputs, { actual: { ...actual, '5035': f(0), '5036': f(300) }, budget: null, lastMonth: 10 });
    expect((L(none, '5036').driver as any).method).toBe('pctGpr');
  });
});

describe('reviewability (2026-11-09): budget column label, dropped lines', () => {
  it('budgetRefLabel names the real window: a calendar year reads "2026 budget", a T12-window budget names its months', () => {
    expect(budgetRefLabel('Jan 2026-Dec 2026')).toBe('2026 budget');
    expect(budgetRefLabel('Nov 2025-Oct 2026')).toBe('budget Nov-25–Oct-26');     // was "2025 budget" on a 2027 budget
    expect(budgetRefLabel('')).toBe('CY budget');
  });
  it('a line the $1,000 rule drops stays at zero but carries a "dropped" driver with its T12; choosing a shape on the row budgets it', () => {
    const actual = { ...synthetic(), '6736': cal(Array(12).fill(50)) };   // $600 of windows a year
    const inputs = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const rules = { '6736': { method: 'flatT12' as const, factor: 0.1 } };
    const l = L(generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, rules }), '6736');
    expect(sum(l.months)).toBe(0);
    expect(l.driver).toMatchObject({ method: 'dropped', t12: 600, limit: 1000 });
    const picked = L(generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6736': 'flat' } } }, { actual, budget: null, lastMonth: 10, rules }), '6736');
    expect(sum(picked.months)).toBeCloseTo(660, 0);
  });
});

describe('within-year cost drift (Troy 2026-11-09): expense lines cost a little more late in the year', () => {
  it('tiltMonths: a straight-line tilt, December `drift` above January, year total unchanged to the cent', () => {
    const flat = Array(12).fill(1000) as Months;
    const t = tiltMonths(flat, 0.03);
    expect(sum(t)).toBeCloseTo(12000, 2);
    expect(t[0]).toBeCloseTo(985, 0);
    expect(t[11]).toBeCloseTo(1015, 0);
    for (let i = 1; i < 12; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
    // a seasonal line keeps its season and its total; only the balance shifts later
    const seasonal = [3000, 2500, 1500, 800, 400, 300, 300, 300, 500, 1200, 2200, 2900] as Months;
    const s2 = tiltMonths(seasonal, 0.03);
    expect(sum(s2)).toBeCloseTo(sum(seasonal), 2);
    expect(s2[0]).toBeLessThan(seasonal[0]);
    expect(s2[11]).toBeGreaterThan(seasonal[11]);
    expect(tiltMonths(flat, 0)).toEqual(flat);
  });
  it('engine: on by default (3%) for admin / marketing / utilities / R&M / rehab; totals match the no-drift budget', () => {
    const actual = { ...synthetic(), '6332': cal(Array(12).fill(400)), '6622': cal(Array(12).fill(3000)), '6920': cal(Array(12).fill(2000)) };
    const on = defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10);
    const off = { ...on, baseline: { ...on.baseline!, costDrift: 0 } };
    expect(COST_DRIFT_DEFAULT).toBe(0.03);
    const a = generateAnnualLines(coaList, on, { actual, budget: null, lastMonth: 10 });
    const b = generateAnnualLines(coaList, off, { actual, budget: null, lastMonth: 10 });
    for (const gl of ['6332', '6622', '6920']) {
      const x = L(a, gl), y = L(b, gl);
      expect(sum(x.months)).toBeCloseTo(sum(y.months), 2);          // the year does not move
      expect(x.months[11]).toBeGreaterThan(x.months[0]);            // it lands later
      expect(x.months[11] / x.months[0]).toBeCloseTo(1.03 / 0.97 * 0.97 / 0.985 * 0.985 / 1, 1);   // roughly 3% end over start
      expect((x.driver as any).drift).toBe(0.03);
      expect((y.driver as any).drift).toBeUndefined();
    }
    // NOI for the year is identical with and without it
    const noi = (ls: BudgetLine[]) => sum(rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get('7280')!);
    expect(noi(a)).toBeCloseTo(noi(b), 0);
  });
  it('not applied to payroll, real estate taxes, corporate rates or contract-flat (last month) lines', () => {
    const actual = { ...synthetic(), '6116': cal(Array(12).fill(10000)), '6616': cal(Array(12).fill(300)) };
    const on = defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10);
    const ls = generateAnnualLines(coaList, on, { actual, budget: null, lastMonth: 10 });
    for (const gl of ['6116', '6616', '6402', '6418', '6108']) {
      const l = L(ls, gl);
      if (!l || !sum(l.months)) continue;
      expect((l.driver as any).drift).toBeUndefined();
    }
    expect(new Set(L(ls, '6116').months).size).toBe(1);
  });
});

describe('saved formula sets (Troy 2026-11-09): the recipe of a budget, without its hard codes', () => {
  const actual = { ...synthetic(), '6332': cal(Array(12).fill(400)), '6622': cal(Array(12).fill(3000)), '6920': cal(Array(12).fill(2000)), '6736': cal(Array(12).fill(300)) };
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const base = defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10);
  // the SOURCE budget: its own per-GL choices, a category factor, and one hand-typed line
  const srcInputs = { ...base, rules: {}, baseline: { ...base.baseline!, growthPct: { '13': 0.08 }, costDrift: 0.02, glShape: { '6332': 'flat' as const, '6622': 'wavg' as const }, glGrowth: { '6332': 0.04 }, glMround: { '6622': 50 } }, ltl: { ...base.ltl, renewalPct: 0.9, burnoffRenew: 0.2 } };
  const built = generateAnnualLines(coaList, srcInputs, src).map((l) => (l.gl_code === '6736' ? { ...l, override: true, months: cal(Array(12).fill(999)), driver: { method: 'manual' } as any } : l));
  const set = formulaSetFromBudget(built, srcInputs);

  it('saves each history-based line as shape / factor / MROUND, and the formula settings', () => {
    expect(set.rules['6332']).toMatchObject({ method: 'flatT12', factor: 0.04, noThreshold: true });
    expect(set.rules['6622']).toMatchObject({ method: 'wavg', mround: 50 });
    expect(set.rules['6920']).toMatchObject({ method: 'same', factor: 0.08 });          // the category factor, resolved per line
    expect(set.settings.baseline).toMatchObject({ costDrift: 0.02, growthPct: { '13': 0.08 } });
    expect(set.settings.ltl).toMatchObject({ renewalPct: 0.9, burnoffRenew: 0.2 });
  });
  it('leaves out the hard codes: hand-typed lines, dollars, GPR, expirations (the vacancy % travels as an assumption since 2026-11-18)', () => {
    expect(set.rules['6736']).toBeUndefined();                       // typed by hand
    expect(set.lines?.['6736']).toBeUndefined();
    expect(set.rules['4994']).toBeUndefined();                       // engine lines carry no rule
    const flat = JSON.stringify(set);
    for (const k of ['baseMonthly', 'startMonthly', 'expirations', 'corpRates', 'turnFees', 'units', 'capital', 'glShape']) expect(flat).not.toContain(k);
    expect(set.assume?.vacancyPct).toHaveLength(12);
  });
  it('applied to another budget it reproduces the formulas on THAT property\'s history and keeps its own data', () => {
    const other = { ...actual, '6332': cal(Array(12).fill(1000)), '6622': cal(Array(12).fill(5000)) };
    const tBase = defaultAnnualInputs(2026, 20, other, null, coaList, null, 10);
    const target = applyFormulaSet({ ...tBase, vacancyPct: Array(12).fill(0.07) as Months, baseline: { ...tBase.baseline!, glShape: { '6920': 'last' as const } } }, set, { id: 7, name: 'CLND 2027' }, { assume: false });
    expect(target.rulesFrom).toMatchObject({ id: 7, name: 'CLND 2027' });
    expect(target.vacancyPct![0]).toBe(0.07);                        // assumptions not asked for: the target's own stays
    expect(target.units).toBe(20);
    expect(target.baseline!.glShape).toEqual({});                    // its old per-line choices are replaced by the set
    expect(target.ltl!.renewalPct).toBe(0.9);
    const ls = generateAnnualLines(coaList, target, { actual: other, budget: null, lastMonth: 10, rules: target.rules as any });
    expect(sum(L(ls, '6332').months)).toBeCloseTo(12000 * 1.04, 0);  // flat x 4% on the TARGET's history
    expect((L(ls, '6332').driver as any).shape).toBe('flat');
    expect((L(ls, '6622').driver as any).shape).toBe('wavg');
    expect((L(ls, '6622').driver as any).mult).toBe(10);             // the set's MROUND 50, held to $10 (Troy 2026-11-30)
    expect((L(ls, '6920').driver as any).pct).toBeCloseTo(0.08, 6);
  });
  it('a set from a plan-run budget carries its off-plan lines; a set without them leaves the target\'s own (Troy 2026-11-13)', () => {
    const s1 = formulaSetFromBudget(built, { ...srcInputs, offPlan: ['6920', '9999'] } as any);
    expect(s1.offPlan).toEqual(['6920']);                                             // only lines the source budgets
    expect((applyFormulaSet({ ...base, offPlan: ['6601'] } as any, s1, { id: 5, name: 'CWND' }) as any).offPlan).toEqual(['6920']);
    const s0 = formulaSetFromBudget(built, srcInputs);
    expect(s0.offPlan).toBeUndefined();
    expect((applyFormulaSet({ ...base, offPlan: ['6601'] } as any, s0, { id: 4, name: 'BCND' }) as any).offPlan).toEqual(['6601']);
  });
  it('a zero-out in the set stays zero on the target; "template defaults" is an empty rule set', () => {
    const z = formulaSetFromBudget(built.map((l) => (l.gl_code === '6920' ? { ...l, months: zero12(), driver: { method: 'zero' } as any } : l)), srcInputs);
    expect(z.rules['6920']).toEqual({ method: 'zero' });
    const t = applyFormulaSet(base, z, { id: 1, name: 'z' });
    const ls = generateAnnualLines(coaList, t, { ...src, rules: t.rules as any });
    expect(sum(L(ls, '6920').months)).toBe(0);
    expect((L(ls, '6920').driver as any).method).toBe('zero');
    const tpl = applyFormulaSet(base, { rules: {}, settings: {} }, { id: null, name: 'Template defaults' });
    expect(tpl.rules).toEqual({});
  });
  it('"Zero out row" (saved as an edited line) travels with the set; a zeroed row typed over does not', () => {
    const zr = built.map((l) => (l.gl_code === '6920' ? { ...l, override: true, months: zero12(), driver: { method: 'zero' } as any } : l));
    const z = formulaSetFromBudget(zr, srcInputs);
    expect(z.rules['6920']).toEqual({ method: 'zero' });
    const t = applyFormulaSet(base, z, { id: 1, name: 'z' });
    const ls = generateAnnualLines(coaList, t, { ...src, rules: t.rules as any });
    expect(sum(L(ls, '6920').months)).toBe(0);
    const typed = formulaSetFromBudget(built.map((l) => (l.gl_code === '6920' ? { ...l, override: true, months: cal(Array(12).fill(50)), driver: { method: 'zero', revised: true } as any } : l)), srcInputs);
    expect(typed.rules['6920']).toBeUndefined();
  });
  it('increase %s land as picked: a row % and a section % under a typed category % keep their own %', () => {
    const a6920 = coaList.find((a) => a.code === '6920')!;
    const sec = coaList.find((a) => a.code === '6332')!.section!;
    const inp = { ...srcInputs, baseline: { ...srcInputs.baseline!, glGrowth: { ...srcInputs.baseline!.glGrowth, '6920': 0.05 }, secGrowth: { [sec]: 0.06 }, growthPct: { [a6920.pcode!]: 0.08, [coaList.find((a) => a.code === '6332')!.pcode!]: 0.02 } } };
    const ls0 = generateAnnualLines(coaList, inp, src);
    const s2 = formulaSetFromBudget(ls0, inp);
    expect(s2.row!.glGrowth!['6920']).toBe(0.05);
    expect(s2.row!.secGrowth).toEqual({ [sec]: 0.06 });
    const t = applyFormulaSet(base, s2, { id: 2, name: 'pct' });
    const ls = generateAnnualLines(coaList, t, { ...src, rules: t.rules as any });
    expect((L(ls, '6920').driver as any).pct).toBeCloseTo(0.05, 6);        // not the 8% category
    const secLine = coaList.find((a) => a.section === sec && a.kind === 'detail' && a.code !== '6332' && L(ls0, a.code) && (L(ls0, a.code).driver as any)?.method === 'baseline');
    if (secLine) expect((L(ls, secLine.code).driver as any).pct).toBeCloseTo((L(ls0, secLine.code).driver as any).pct, 6);
    expect((L(ls, '6332').driver as any).pct).toBeCloseTo((L(ls0, '6332').driver as any).pct, 6);
  });
});

describe('first-year management fee (Troy 2026-11-09): 3% for the first 12 months of ownership, then the regular %', () => {
  it('mgmtFeeRates: the rate follows the month the income was earned (the fee bills in arrears)', () => {
    // ownership began Aug 2026 -> first 12 months Aug-26..Jul-27. In a 2027 budget the fees posted
    // Jan..Aug are on Dec-26..Jul-27 income (first year); Sep onward is the regular rate.
    const r = mgmtFeeRates(2027, 1, 0.04, { pct: 0.03, start: '2026-08' });
    expect(r.rates).toEqual([0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.04, 0.04, 0.04, 0.04]);
    expect(r.firstMonths).toBe(8);
    expect(r.through).toBe('Jul 2027');
    // ownership more than a year back, no first-year %, or the same % -> the regular rate all year
    expect(mgmtFeeRates(2027, 1, 0.04, { pct: 0.03, start: '2025-12' }).rates.every((v) => v === 0.04)).toBe(true);
    expect(mgmtFeeRates(2027, 1, 0.04, { pct: null, start: '2026-08' }).firstMonths).toBe(0);
    expect(mgmtFeeRates(2027, 1, 0.04, null).firstMonths).toBe(0);
    // bought in January of the budget year: January's fee is on December (before ownership) -> regular; Feb..Dec first year
    expect(mgmtFeeRates(2027, 1, 0.04, { pct: 0.03, start: '2027-01' }).rates).toEqual([0.04, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03]);
  });
  it('engine: 6112 uses 3% while the income month is inside the first year, 4% after; a typed first-year wins; none typed = flat', () => {
    const actual = synthetic();
    const inputs = { ...baseInputs(2027, 10, actual, null, coaList, null, 10), mgmtPct: 0.04 };
    const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
    const incomeOf = (ls: BudgetLine[]) => rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get('5500')!;
    const a = generateAnnualLines(coaList, inputs, { ...src, acquisition: { start: '2026-08', firstYearPct: 0.03 } });
    const inc = incomeOf(a), fee = L(a, '6112');
    expect(fee.months[1]).toBe(Math.round(inc[0] * 0.03));           // Feb fee on Jan income: first year
    expect(fee.months[7]).toBe(Math.round(inc[6] * 0.03));           // Aug fee on Jul income: still first year
    expect(fee.months[8]).toBe(Math.round(inc[7] * 0.04));           // Sep fee on Aug income: regular
    expect((fee.driver as any).firstYear).toMatchObject({ pct: 0.03, months: 8, through: 'Jul 2027' });
    const flat = L(generateAnnualLines(coaList, inputs, src), '6112');
    expect(flat.months[1]).toBe(Math.round(inc[0] * 0.04));
    expect((flat.driver as any).firstYear).toBeUndefined();
    // typed on the budget: no first-year rate even though one is on file
    const off = L(generateAnnualLines(coaList, { ...inputs, mgmtFirstYear: { pct: null, start: '2026-08' } }, { ...src, acquisition: { start: '2026-08', firstYearPct: 0.03 } }), '6112');
    expect((off.driver as any).firstYear).toBeUndefined();
  });
});

describe('a shape chosen on the row works on ANY line (Troy 2026-11-09: "Flat + growth over T12 needs to be an option for all lines")', () => {
  const actual: Record<string, Months> = { ...synthetic(), '6332': cal(Array(12).fill(400)) };
  const base = baseInputs(2026, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const flatOn = (gl: string, g: number, extra: Partial<AnnualSources> = {}) => {
    const inp = { ...base, baseline: { ...base.baseline!, glShape: { [gl]: 'flat' as const }, glGrowth: { [gl]: g } } };
    return generateAnnualLines(coaList, inp, { ...src, ...extra });
  };
  const t12 = (gl: string) => sum(actual[gl] || zero12());
  const isFlatAt = (l: BudgetLine, total: number) => {
    expect((l.driver as any).method).toBe('baseline');
    expect((l.driver as any).shape).toBe('flat');
    expect(sum(l.months)).toBeCloseTo(total, 0);
    expect(Math.max(...l.months) - Math.min(...l.months)).toBeLessThan(0.02);
  };

  it('engine-driven lines take it: GPR, loss to lease, vacancy, delinquency, the fee, a corporate-rate line, interest', () => {
    for (const gl of ['4994', '5003', '5031', '5035', '6112', '6108', '7300']) {
      if (!t12(gl)) continue;
      isFlatAt(L(flatOn(gl, 0.04), gl), t12(gl) * 1.04);
    }
    expect(t12('4994')).toBeGreaterThan(0);
    expect(t12('6112')).not.toBe(0);
  });
  it('GPR on a chosen shape is what the % of GPR lines and vacancy read', () => {
    const ls = flatOn('4994', 0.10);
    const gpr = L(ls, '4994').months;
    expect(gpr[0]).toBeCloseTo((t12('4994') / 12) * 1.10, 1);
    const vacPct = (base.vacancyPct || [])[0] || 0;
    expect(sum(L(ls, '5031').months)).toBeCloseTo(-vacPct * sum(gpr), 0);
  });
  it('a wage line on a chosen shape still drives the payroll burden lines', () => {
    const roster = { payrollWages: { '6402': 30000 }, wagesLive: { label: 'c', effective: '2026-01', draft: false } };
    const plain = generateAnnualLines(coaList, base, { ...src, ...roster });
    const shaped = flatOn('6402', 0, roster);
    isFlatAt(L(shaped, '6402'), t12('6402'));                         // the row's T12, not the roster's 30,000
    const ratio = sum(L(plain, '6418').months) / sum(L(plain, '6402').months);
    expect(sum(L(shaped, '6418').months) / sum(L(shaped, '6402').months)).toBeCloseTo(ratio, 3);
  });
  it('flat means flat: no cost drift on a line whose shape was chosen on the row; removing the choice restores the formula', () => {
    const drifting = { ...defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10) };
    const auto = L(generateAnnualLines(coaList, drifting, src), '6332');
    expect((auto.driver as any).drift).toBe(0.03);
    const chosen = L(generateAnnualLines(coaList, { ...drifting, baseline: { ...drifting.baseline!, glShape: { '6332': 'flat' as const }, glGrowth: { '6332': 0.05 } } }, src), '6332');
    expect((chosen.driver as any).drift).toBeUndefined();
    isFlatAt(chosen, 4800 * 1.05);
    expect((L(generateAnnualLines(coaList, base, src), '4994').driver as any).method).toBe('gpr');
  });
});

describe('section increase % (Troy 2026-11-10): typed on a section header, flows to its lines, never over a row\'s own choice', () => {
  const actual: Record<string, Months> = { ...synthetic(), '6332': cal(Array(12).fill(400)), '6334': cal(Array(12).fill(200)), '6920': cal(Array(12).fill(2000)), '6728': cal(Array(12).fill(1000)) };
  const base = baseInputs(2026, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const sectionOf = (gl: string) => coaList.find((a) => a.code === gl)!.section;
  const pctOf = (ls: BudgetLine[], gl: string) => (L(ls, gl).driver as any).pct;
  const withSec = (extra: object = {}) => ({ ...base, baseline: { ...base.baseline!, secGrowth: { [sectionOf('6332')]: 0.07 }, ...extra } });

  it('every history-based line of the section takes it; other sections are untouched', () => {
    expect(sectionOf('6332')).toBe(sectionOf('6334'));
    expect(sectionOf('6920')).not.toBe(sectionOf('6332'));
    const before = generateAnnualLines(coaList, base, src), after = generateAnnualLines(coaList, withSec(), src);
    expect(pctOf(after, '6332')).toBe(0.07);
    expect(pctOf(after, '6334')).toBe(0.07);
    expect(sum(L(after, '6332').months)).toBeCloseTo(4800 * 1.07, 0);
    expect(pctOf(after, '6920')).toBe(pctOf(before, '6920'));          // contract services: not this section
    expect(sum(L(after, '6728').months)).toBeCloseTo(sum(L(before, '6728').months), 2);
  });
  it('a % typed on the row wins over the section; the section wins over the category % and the formula set', () => {
    const rowTyped = generateAnnualLines(coaList, withSec({ glGrowth: { '6334': 0.02 } }), src);
    expect(pctOf(rowTyped, '6334')).toBe(0.02);                        // the row keeps its own
    expect(pctOf(rowTyped, '6332')).toBe(0.07);
    const cat = coaList.find((a) => a.code === '6332')!.pcode!;
    const overCat = generateAnnualLines(coaList, withSec({ growthPct: { [cat]: 0.01 } }), { ...src, rules: { '6332': { method: 'flatT12', factor: 0.25, noThreshold: true } } });
    expect(pctOf(overCat, '6332')).toBe(0.07);
  });
  it('a hand-typed line is not touched when the section % is applied on a recalculation', () => {
    const first = generateAnnualLines(coaList, base, src).map((l) => (l.gl_code === '6334' ? { ...l, override: true, months: cal(Array(12).fill(999)), driver: { method: 'manual' } as any } : l));
    const again = regenerateAnnual(first, coaList, withSec(), src);
    expect(L(again, '6334').months.every((v) => v === 999)).toBe(true);
    expect(L(again, '6334').override).toBe(true);
    expect(pctOf(again, '6332')).toBe(0.07);
  });
  it('a saved formula set carries the resulting per-line factors, and applying a set clears the target\'s own section %', () => {
    const built = generateAnnualLines(coaList, { ...withSec(), rules: {} }, src);
    const set = formulaSetFromBudget(built, { ...withSec(), rules: {} });
    expect(set.rules['6332'].factor).toBe(0.07);
    const target = applyFormulaSet({ ...withSec(), baseline: { ...withSec().baseline!, secGrowth: { other: 0.09 } } }, set, { id: 1, name: 's' });
    expect(target.baseline!.secGrowth).toEqual(withSec().baseline!.secGrowth);   // the set's, not the target's own
  });
});

describe('payroll ratios from another property (Troy 2026-11-10): the % of wages AND its monthly shape are borrowed; wages stay your own', () => {
  const f = (v: number) => cal(Array(12).fill(v));
  // this property: thin, flat history — taxes 10% of wages every month, no bonus line at all
  const own: Record<string, Months> = { ...synthetic(), '6402': f(2000), '6404': f(0), '6418': f(200), '6408': f(0) };
  // the donor: taxes 12% of wages, and a quarterly bonus (Jan / Apr / Jul / Oct) worth 25% of that month's wages
  const donorActual: Record<string, Months> = { '6402': f(5000), '6418': f(600), '6408': cal([1250, 0, 0, 1250, 0, 0, 1250, 0, 0, 1250, 0, 0]) };
  const inputs = baseInputs(2027, 10, own, null, coaList, null, 10);
  const roster = { payrollWages: { '6402': 36000 }, wagesLive: { label: 'c', effective: '2027-01', draft: false, monthly: { '6402': f(3000) } } };
  const src: AnnualSources = { actual: own, budget: null, lastMonth: 10, ...roster };
  const ownRun = generateAnnualLines(coaList, inputs, src);
  const borrowed = generateAnnualLines(coaList, inputs, { ...src, burdenSrc: { code: 'clnd', actual: donorActual, budget: null } });

  it('the ratio comes from the donor, applied to THIS property\'s wages', () => {
    expect(sum(L(ownRun, '6418').months)).toBeCloseTo(0.10 * 36000, 0);
    expect(sum(L(borrowed, '6418').months)).toBeCloseTo(0.12 * 36000, 0);
    expect(L(borrowed, '6418').driver).toMatchObject({ method: 'burdenRatio', from: 'clnd' });
    expect((L(ownRun, '6418').driver as any).from).toBeUndefined();
    expect(sum(L(borrowed, '6402').months)).toBeCloseTo(36000, 0);     // wages untouched
  });
  it('the monthly shape comes with it: the donor\'s quarterly bonus lands in the same months here', () => {
    expect(sum(L(ownRun, '6408').months)).toBe(0);                     // no bonus history of its own
    const b = L(borrowed, '6408').months;
    expect(b[0]).toBeCloseTo(0.25 * 3000, 0);                          // January: 25% of that month's wages
    expect(b[1]).toBe(0);
    expect([b[3], b[6], b[9]].every((v) => Math.abs(v - 750) < 0.5)).toBe(true);
    expect(sum(b)).toBeCloseTo(3000, 0);
  });
  it('a saved formula set carries the choice', () => {
    const set = formulaSetFromBudget(borrowed, { ...inputs, burdenFrom: 'clnd', rules: {} });
    expect(set.settings.burdenFrom).toBe('clnd');
    expect(applyFormulaSet(inputs, set, { id: 1, name: 's' }).burdenFrom).toBe('clnd');
  });
  // Troy 2026-11-12: "take the ratio from Minot or BCND/ECND ... for 401K contributions, as sites like Minot will have
  // annual spikes reflected, whereas FHND wont" — one line from a pooled group, the rest stay on their own history
  it('one line can borrow from a pooled group; the other lines keep this property\'s own ratios', () => {
    // the pooled donors: wages 5,000 + 3,000 a month; the bonus line spikes in January (annual true-up) at both
    const pooled = { '6402': f(8000), '6408': cal([4000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400]) };
    // the borrowed monthly shape (bonuses' even-quarter default turned off to see it)
    const one = generateAnnualLines(coaList, { ...inputs, timing: { '6408': null } }, { ...src, burdenGl: { '6408': { code: 'Minot ND', actual: pooled, budget: null } } });
    const b = L(one, '6408').months;
    expect(b[0]).toBeCloseTo(0.5 * 3000, 0);                            // January: 4,000 / 8,000 of that month's wages
    expect(b[11]).toBeCloseTo(0.05 * 3000, 0);
    expect(b.slice(1, 11).every((v) => v === 0)).toBe(true);
    expect(L(one, '6408').driver).toMatchObject({ method: 'burdenRatio', from: 'Minot ND' });
    expect(L(one, '6418').months).toEqual(L(ownRun, '6418').months);   // taxes: still this property's own 10%
    expect((L(one, '6418').driver as any).from).toBeUndefined();
    // the per-line pick wins over a whole-budget donor for that line only
    const both = generateAnnualLines(coaList, inputs, { ...src, burdenSrc: { code: 'clnd', actual: donorActual, budget: null }, burdenGl: { '6408': { code: 'Minot ND', actual: pooled, budget: null } } });
    expect((L(both, '6408').driver as any).from).toBe('Minot ND');
    expect((L(both, '6418').driver as any).from).toBe('clnd');
    const set = formulaSetFromBudget(one, { ...inputs, burdenFromGl: { '6408': ['clnd', 'tcnd'] }, rules: {} });
    expect(applyFormulaSet(inputs, set, { id: 1, name: 's' }).burdenFromGl).toEqual({ '6408': ['clnd', 'tcnd'] });
  });
});

describe('Summary panel (Troy 2026-11-10): the budget-comps rows, labels and T12 trend windows', () => {
  it('summaryColumn lays the Monarch totals out as the workbook does and ties to NOI', () => {
    // made-up round figures
    const T: Record<string, number> = { '5070': 900000, '5190': 100000, '6170': 180000, '6370': 20000, '6399': 1000, '6470': 120000, '6570': 15000, '6670': 70000, '6770': 14000, '6870': 2000, '6970': 60000, '7070': 30000 };
    const G: Record<string, number> = { '6116': 120000, '6112': 40000, '7300': 250000, '3080': 5000 };
    const c = summaryColumn((k) => T[k] || 0, (k) => G[k] || 0);
    expect(c.fixedLess).toBe(20000);                                   // fixed admin LESS taxes and the fee
    expect(c.admin).toBe(21000);                                       // admin + corporate events
    expect(c.income).toBe(1000000);
    expect(c.expense).toBe(512000);
    expect(c.noi).toBe(488000);
    expect(c.mtg1).toBe(-5000);                                        // principal reduces cash flow
    expect(c.cashFlow).toBe(488000 - 250000 - 5000);
    const twice = sumSummaryCols([c, c, null])!;
    expect(twice.noi).toBe(2 * c.noi);
    expect(sumSummaryCols([null])).toBeNull();
  });
  it('column headers default to the T12 window\'s last month and can be typed over', () => {
    expect(summaryLabels(10, 2026)).toEqual({ t12: 'Oct. 26 T12', t4: 'Oct. T4 Ann.', draft: 'Draft #1' });
    expect(summaryLabels(11, 2023, { t12: 'Nov. 23 T12', draft: 'Draft #2' })).toEqual({ t12: 'Nov. 23 T12', t4: 'Nov. T4 Ann.', draft: 'Draft #2' });
    expect(summaryLabels(null, null).t12).toBe('T12');
    // a new acquisition's column is a T3 (its closing month left out); a typed header still wins
    expect(summaryLabels(11, 2026, null, 3).t4).toBe('Nov. T3 Ann.');
    expect(summaryLabels(11, 2026, { t4: 'Mine' }, 3).t4).toBe('Mine');
  });
  it('trailing12 { back } gives the window that ended earlier — only when every month of it is on file', () => {
    // 14 months on file: Sep 2025 .. Oct 2026, rent rising 100 a month
    const months = Array.from({ length: 14 }, (_, i) => 1000 + i * 100);
    const stmt = { monthCal: [9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], monthYear: [2025, 2025, 2025, 2025, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026], rows: [{ gl: '4994', name: 'GPR', months, total: 0 }] };
    const now = trailing12([stmt])!, prev = trailing12([stmt], { back: 1 })!, prev2 = trailing12([stmt], { back: 2 })!;
    expect(now.period).toBe('Nov 2025-Oct 2026');
    expect(prev.period).toBe('Oct 2025-Sep 2026');
    expect(prev2.period).toBe('Sep 2025-Aug 2026');
    expect(sum(now.cal['4994'])).toBe(sum(months.slice(2)));
    expect(sum(prev.cal['4994'])).toBe(sum(months.slice(1, 13)));
    expect(sum(prev2.cal['4994'])).toBe(sum(months.slice(0, 12)));
    expect(trailing12([stmt], { back: 3 })).toBeNull();                // Aug 2025 is not on file
  });
});

/* Year-1 plan inside the annual budget — made-up figures. */
import { applyY1Plan, clearY1Plan, y1Check, y1MonthsIn, feedsNoi, acqCalendarPlan, acqHistoryShape, postedSinceClosing, applyPlanSlice, uwCheck, uwCocByYear } from '../shared/annual.js';
describe('Year-1 plan in the annual budget', () => {
  const flat = (v: number) => Array(12).fill(v) as Months;
  const coa = ['4994', '5031', '5140', '6305', '6410', '7300'].map((code) => ({ code, name: code, pcode: '1', curve: 'flat', active: true })) as unknown as CoaAccount[];
  // ownership year Aug-26..Jul-27: index 0 = Aug-26, index 5 = Jan-27, index 11 = Jul-27
  const plan = { year: 2026, startMonth: 8, lines: [
    { gl_code: '4994', months: [100, 100, 100, 100, 100, 110, 110, 110, 110, 110, 110, 120] as Months },
    { gl_code: '5031', months: flat(-5) },
    { gl_code: '5140', months: flat(2) },      // income line the annual budget does not carry
    { gl_code: '6305', months: flat(30) },
    { gl_code: '7300', months: flat(40) },     // interest: below NOI, never taken
  ] };
  const line = (gl: string, m: Months, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months: m, driver: { method: 'manual' }, override: false, note: '', ...extra });
  const annual = () => [line('4994', flat(125)), line('5031', flat(-6)), line('6305', flat(33)), line('6410', flat(4)), line('7300', flat(41))];

  it('knows which calendar months are still Year 1 and which GLs feed NOI', () => {
    expect(y1MonthsIn(plan, 2027)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(y1MonthsIn(plan, 2026)).toEqual([7, 8, 9, 10, 11]);
    expect(y1MonthsIn({ year: 2026, startMonth: 9 }, 2027)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(y1MonthsIn(plan, 2028)).toEqual([]);
    expect([feedsNoi('4994'), feedsNoi('5189'), feedsNoi('6101'), feedsNoi('7069'), feedsNoi('7300'), feedsNoi('3080'), feedsNoi('8500')]).toEqual([true, true, true, true, false, false, false]);
  });
  it('takes Jan-Jul from the plan on every line through NOI and leaves Aug-Dec and below-NOI lines alone', () => {
    const out = new Map(applyY1Plan(annual(), coa, plan, 2027).map((l) => [l.gl_code, l]));
    expect(out.get('4994')!.months).toEqual([110, 110, 110, 110, 110, 110, 120, 125, 125, 125, 125, 125]);
    expect(out.get('6305')!.months).toEqual([30, 30, 30, 30, 30, 30, 30, 33, 33, 33, 33, 33]);
    expect(out.get('6410')!.months).toEqual([0, 0, 0, 0, 0, 0, 0, 4, 4, 4, 4, 4]);       // not in the plan: nothing in Year 1
    expect(out.get('5140')!.months).toEqual([2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0]);       // only in the plan: added
    expect(out.get('7300')!.months).toEqual(flat(41));
    expect((out.get('4994')!.driver as any).y1).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect((out.get('7300')!.driver as any).y1).toBeUndefined();
  });
  it('Year 1 lands on the plan NOI, and a locked line shows as variance instead of moving', () => {
    const planNoi = (100 * 5 + 110 * 6 + 120) + 12 * (-5 + 2 - 30);
    const tied = y1Check(applyY1Plan(annual(), coa, plan, 2027), plan, 2027, planNoi);
    expect(tied.planNoi).toBe(planNoi);
    expect(tied.y1Noi).toBe(planNoi);
    expect(tied.variance).toBe(0);
    expect(tied.planBefore + tied.planIn).toBe(planNoi);
    const locked = annual(); locked[2] = line('6305', flat(33), { override: true });
    const chk = y1Check(applyY1Plan(locked, coa, plan, 2027), plan, 2027, planNoi);
    expect(chk.locked).toEqual([{ gl: '6305', diff: 21 }]);
    expect(chk.variance).toBe(-21);
    // not applied at all: the gap is the whole difference between the two budgets over Jan-Jul
    expect(y1Check(annual(), plan, 2027, planNoi).variance).toBe(7 * (125 - 6 - 33 - 4) - (110 * 6 + 120 + 7 * (-5 + 2 - 30)));
  });
  it('the Year-1 months already completed count as posted, not as planned (Troy 2026-11-12: "part of Y1 was already completed")', () => {
    const planNoi = (100 * 5 + 110 * 6 + 120) + 12 * (-5 + 2 - 30);
    // T12 Nov-25..Oct-26: Aug-Oct 2026 owned and posted; rent came in at 90 (plan 100), vacancy −5, R&M 30
    const cal = { '4994': [0, 0, 0, 0, 0, 0, 0, 90, 90, 90, 0, 0] as Months, '6305': [0, 0, 0, 0, 0, 0, 0, 30, 30, 30, 0, 0] as Months, '5031': [0, 0, 0, 0, 0, 0, 0, -5, -5, -5, 0, 0] as Months };
    const owned = [8, 9, 10].map((month) => ({ month, year: 2026 }));
    const chk = y1Check(applyY1Plan(annual(), coa, plan, 2027), plan, 2027, planNoi, { cal, owned });
    expect(chk.actualMonths).toBe(3);
    expect(chk.actualNoi).toBe(3 * (90 - 5 - 30));
    expect(chk.planForActual).toBe(3 * (100 - 5 + 2 - 30));
    expect(chk.variance).toBe(3 * (90 - 5 - 30) - 3 * (100 - 5 + 2 - 30));   // the shortfall shows; nothing is moved to cover it
    // a month posted before ownership began is not Year 1
    expect(y1Check(applyY1Plan(annual(), coa, plan, 2027), plan, 2027, planNoi, { cal, owned: [{ month: 7, year: 2026 }] }).actualMonths).toBe(0);
  });
  describe('the whole year from the acquisition plan (Troy 2026-11-12)', () => {
    // categories: 1 = GPR, 13 = R&M (6702 a turn GL), 12 = utilities
    const coa2 = [
      { code: '4994', pcode: '1' }, { code: '6702', pcode: '13' }, { code: '6720', pcode: '13' }, { code: '6620', pcode: '12' }, { code: '7300', pcode: '' },
    ].map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
    // Sep-26..Aug-27: index 0 = Sep-26, 4 = Jan-27, 11 = Aug-27
    const plan2 = { year: 2026, startMonth: 9, lines: [
      { gl_code: '4994', months: [100, 100, 100, 100, 110, 110, 110, 110, 110, 110, 110, 110] as Months },
      { gl_code: '6702', months: flat(20) },
      { gl_code: '6720', months: flat(30) },
      { gl_code: '6620', months: [50, 60, 70, 80, 90, 80, 70, 60, 50, 40, 40, 40] as Months },
      { gl_code: '7300', months: flat(40) },
    ] };
    const uw = { y1: { '1': 1280, '13': 600, '12': 730 }, years: { y2: { '1': 1280 * 1.04, '13': 600 * 1.03, '12': 730 } } };
    const noi = (m: Map<string, Months>, idx: number[]) => [...m].reduce((a, [gl, v]) => a + (gl < '6000' ? 1 : -1) * idx.reduce((x, i) => x + v[i], 0), 0);

    const tot = (m: Months | undefined, idx: number[]) => idx.reduce((a, i) => a + (m ? m[i] : 0), 0);
    it('weighted between Years 1 and 2 by months (Troy 2026-11-12): 8/12 of Year 1, then 4/12 of Year 1 on the UW Year-2 trend; the plan\'s months are not copied', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw });
      expect(ap.y1Idx).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(ap.afterIdx).toEqual([8, 9, 10, 11]);
      expect(ap.trendFrom).toBe('uw');
      expect(ap.trend['1']).toBeCloseTo(0.04, 9);
      // rent: Year 1 = 1,280 → Jan-Aug 853 (not the plan's 8 × 110 = 880), Sep-Dec 1,280 × 1.04 × 4/12 = 444
      const g = ap.target.get('4994')!;
      expect(tot(g, ap.y1Idx)).toBe(853);
      expect(tot(g, ap.afterIdx)).toBe(444);
      expect(Math.max(...g.slice(0, 8)) - Math.min(...g.slice(0, 8))).toBeLessThanOrEqual(1);   // the plan's own pattern (flat 110s)
      // utilities: no history on file → the plan's pattern; 730 × 8/12 and 730 × 4/12 (0% trend)
      const u = ap.target.get('6620')!;
      expect(tot(u, ap.y1Idx)).toBe(487);
      expect(tot(u, ap.afterIdx)).toBe(243);
      expect(u[0]).toBeGreaterThan(u[7]);                                                // Jan above Aug, as planned
      expect(ap.target.has('7300')).toBe(false);
      expect(ap.cal).toEqual(ap.target);                                                 // nothing posted: no fit
      expect(ap.shaped).toEqual({});
    });
    it('no UW Year-2 column: carried flat, and says so', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw: { y1: uw.y1 } });
      expect(ap.trendFrom).toBe('none');
      expect(tot(ap.target.get('4994'), ap.afterIdx)).toBe(427);                         // 1,280 × 4/12
    });
    it('the monthly pattern comes from the property\'s past financials: posted months since closing, the seller T12 for the rest (Troy 2026-11-12: "Everything is dead flat")', () => {
      // a flat plan for utilities; the seller's utilities run heavy in winter; Sep-Oct 2026 posted at twice the seller's level
      const flatPlan = { ...plan2, lines: plan2.lines.map((l) => (l.gl_code === '6620' ? { ...l, months: flat(60) } : l)) };
      const seller = { '12': [200, 180, 150, 100, 80, 60, 60, 60, 70, 100, 150, 190] as Months };
      const postedCal = { '6620': [0, 0, 0, 0, 0, 0, 0, 0, 140, 200, 0, 0] as Months };
      const ap = acqCalendarPlan({ plan: flatPlan, calYear: 2027, coaList: coa2, uw, history: { seller, postedCal, ownedIdx: [8, 9] } });
      const u = ap.target.get('6620')!;
      expect(ap.shaped['12']).toBe('posted+seller');
      expect(u[0]).toBeGreaterThan(2 * u[6]);                                            // January well above July
      expect(tot(u, ap.y1Idx)).toBe(480);                                                // level unchanged: 720 × 8/12
      expect(tot(u, ap.afterIdx)).toBe(240);
      // only the seller on file: still shaped; rent is never shaped from history
      const s2 = acqCalendarPlan({ plan: flatPlan, calYear: 2027, coaList: coa2, uw, history: { seller } });
      expect(s2.shaped['12']).toBe('seller');
      expect(s2.shaped['1']).toBeUndefined();
      // nothing on file: the plan's flat pattern
      expect(acqCalendarPlan({ plan: flatPlan, calYear: 2027, coaList: coa2, uw }).target.get('6620')!.slice(0, 8)).toEqual(flat(60).slice(0, 8));
    });
    it('the seller\'s missed / catch-up billing is smoothed before it shapes anything', () => {
      const r = acqHistoryShape('12', ['6620'], 1, { seller: { '12': [100, 100, 0, 300, 100, 100, 100, 100, 100, 100, 100, 100] as Months } })!;
      expect(r.shape[2]).toBeGreaterThan(0);
      expect(r.shape.reduce((a, v) => a + v, 0)).toBeCloseTo(1, 9);
      expect(acqHistoryShape('12', ['6620'], 1, { postedCal: { '6620': flat(10) }, ownedIdx: [9, 10] })).toBeNull();   // two months alone: not enough
    });
    it('posted actuals move the GL mix inside a category; category totals per segment, Year-1 NOI and calendar NOI hold', () => {
      // since closing R&M posted 90% on 6702, 10% on 6720 (plan: 40 / 60)
      const posted = { '6702': 90, '6720': 10, '6620': 120, '4994': 200 };
      const base = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw });
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw, posted, fit: 0.5 });
      const segSum = (m: Map<string, Months>, gls: string[], idx: number[]) => gls.reduce((a, gl) => a + idx.reduce((x, i) => x + (m.get(gl) || zero12())[i], 0), 0);
      for (const idx of [ap.y1Idx, ap.afterIdx]) expect(segSum(ap.cal, ['6702', '6720'], idx)).toBe(segSum(base.target, ['6702', '6720'], idx));
      // share of 6702 in Year-1 months: halfway between 40% planned and 90% posted = 65%
      expect(segSum(ap.cal, ['6702'], ap.y1Idx) / segSum(ap.cal, ['6702', '6720'], ap.y1Idx)).toBeCloseTo(0.65, 2);
      expect(noi(ap.cal, ap.y1Idx)).toBe(noi(base.target, ap.y1Idx));
      expect(noi(ap.cal, [...Array(12).keys()])).toBe(noi(base.target, [...Array(12).keys()]));
      expect(ap.fitted).toContain('13');
      for (const m of ap.cal.values()) for (const v of m) expect(Number.isInteger(v)).toBe(true);
    });
    it('turn lines follow the turn curve inside each segment; their segment totals do not move', () => {
      const turns = [0, 0, 0, 0, 10, 30, 30, 10, 0, 5, 5, 0] as Months;   // expirations + 1 month
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw, turns, turnGls: new Set(['6702']) });
      const t = ap.cal.get('6702')!;
      expect(t.slice(0, 4)).toEqual([0, 0, 0, 0]);
      expect(t[5]).toBeGreaterThan(t[4]);
      expect(t.slice(0, 8).reduce((a, v) => a + v, 0)).toBe(8 * 20);
      expect(t.slice(8).reduce((a, v) => a + v, 0)).toBe(82);                          // 240 × 1.03 × 4/12
      expect(ap.cal.get('6720')).toEqual(ap.target.get('6720'));       // not a turn GL: its own pattern
      expect(ap.turnGls).toEqual(['6702']);
    });
    it('a GL posted but not planned joins its category; a fit of 0 keeps the plan\'s mix', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: [...coa2, { code: '6730', pcode: '13', name: '6730', kind: 'detail', curve: 'flat', active: true } as any], uw, posted: { '6702': 40, '6720': 40, '6730': 20 }, fit: 1 });
      expect(ap.cal.get('6730')!.reduce((a, v) => a + v, 0)).toBeGreaterThan(0);
      const none = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw, posted: { '6702': 90, '6720': 10 }, fit: 0 });
      expect(none.cal).toEqual(none.target);
    });
    it('the UW scorecard: targets for the calendar year, CoC weighted between UW Years 1 and 2 by months (Troy 2026-11-12)', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw });
      const target = Object.fromEntries(ap.target);
      const asLines = (m: Map<string, Months>) => [...m].map(([gl, months]) => line(gl, months));
      const on = uwCheck({ lines: asLines(ap.target), target, y1Idx: ap.y1Idx, afterIdx: ap.afterIdx, y1: { y1Noi: 1000, uwNoi: 1000, variance: 0 }, capital: 1000, cashFlow: 85,
        uw: { coc: { y1: 0.08, y2: 0.09 } }, toDate: { label: 'Sep–Oct 2026', actualNoi: 96, planNoi: 100 } });
      expect(on.kind).toBe('uw');
      expect(on.growth.noi).toBeCloseTo(0, 9);
      const coc = on.items.find((i) => i.key === 'coc')!;
      expect(on.coc!.uw).toBeCloseTo((8 * 0.08 + 4 * 0.09) / 12, 9);      // 8 months of Year 1 + 4 of Year 2
      expect(coc.target).toBe('UW 8.33% = 8/12 × 8.00% + 4/12 × 9.00%');
      expect(coc.status).toBe('ok');                                        // 8.50% ≥ 8.33%
      expect(on.items.find((i) => i.key === 'todate')!.status).toBe('check');   // −4% vs plan
      expect(on.items.find((i) => i.key === 'noi')!.target).toMatch(/\(8 mo Year 1 \+ 4 mo Year 2\)/);
      // NOI short of UW is a must-hold miss
      const short = asLines(ap.target).map((l) => (l.gl_code === '4994' ? { ...l, months: l.months.map((v) => v - 10) as Months } : l));
      expect(uwCheck({ lines: short, target, y1Idx: ap.y1Idx, afterIdx: ap.afterIdx, y1: null, capital: 0, cashFlow: 0, uw: {} }).items.find((i) => i.key === 'noi')!.status).toBe('bad');
    });
    it('UW cash-on-cash: the book\'s rows, else NOI less interest-only debt service (actual/360) over capital', () => {
      expect(uwCocByYear({ coc: { y1: 0.0801, y2: 0.0868 } })).toEqual({ y1: 0.0801, y2: 0.0868 });
      // River Ridge: NOI 1,910,039 / 1,959,762; loan 22.4M at 5.79%; capital 7,425,000 → the book's 8.01% / 8.68%
      const r = uwCocByYear({ noi: { y1: 1910039.22, y2: 1959762.39 }, loan: 22400000, rate: 0.0579, capital: 7425000 });
      expect(r.y1).toBeCloseTo(0.0801, 4);
      expect(r.y2).toBeCloseTo(0.0868, 4);
    });
    it('posted since closing: only the trailing-12 months on or after the ownership start', () => {
      const cal = { '6702': [1, 1, 1, 1, 1, 1, 1, 1, 5, 7, 1, 1] as Months };   // T12 Nov-25..Oct-26
      expect(postedSinceClosing(cal, { month: 10, year: 2026 }, '2026-09')).toMatchObject({ byGl: { '6702': 12 }, months: 2 });
      expect(postedSinceClosing(cal, { month: 10, year: 2026 }, '2026-09-15')).toMatchObject({ byGl: { '6702': 12 }, months: 2, owned: [{ month: 9, year: 2026 }, { month: 10, year: 2026 }] });
      expect(postedSinceClosing(cal, { month: 10, year: 2026 }, '2027-01')).toBeNull();
      expect(postedSinceClosing(cal, { month: 10, year: 2026 }, null)).toBeNull();
    });
    it('GLs on the skip list keep their own months: a rent-roll GPR keeps its February step (Troy 2026-11-12)', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw });
      const stepped = [100, 103, 103, 103, 103, 103, 103, 103, 103, 103, 103, 103] as Months;
      const out = new Map(applyPlanSlice([line('4994', stepped), line('6720', flat(1))], coa2, ap.cal, [...Array(12).keys()], undefined, new Set(['4994'])).map((l) => [l.gl_code, l]));
      expect(out.get('4994')!.months).toEqual(stepped);
      expect(out.get('6720')!.months).toEqual(ap.cal.get('6720'));
    });
    it('the overlay takes every month, marks the lines, and never moves a locked one', () => {
      const ap = acqCalendarPlan({ plan: plan2, calYear: 2027, coaList: coa2, uw });
      const ls = [line('4994', flat(125)), line('6702', flat(7), { override: true }), line('7300', flat(41))];
      const out = new Map(applyPlanSlice(ls, coa2, ap.cal, [...Array(12).keys()], () => ({ after: ap.afterIdx })).map((l) => [l.gl_code, l]));
      expect(out.get('4994')!.months).toEqual(ap.cal.get('4994'));
      expect((out.get('4994')!.driver as any).acq).toEqual({ after: [8, 9, 10, 11] });
      expect(out.get('6702')!.months).toEqual(flat(7));
      expect(out.get('7300')!.months).toEqual(flat(41));
      expect(out.get('6720')!.months).toEqual(ap.cal.get('6720'));     // only the plan has it: added
    });
  });
  it('turning it off removes what only the plan had put there', () => {
    const on = applyY1Plan(annual(), coa, plan, 2027);
    const off = new Map(clearY1Plan(on).map((l) => [l.gl_code, l]));
    expect(off.get('5140')!.months).toEqual(zero12());
    expect((off.get('5140')!.driver as any).y1).toBeUndefined();
    // applying twice is the same as once
    expect(applyY1Plan(on, coa, plan, 2027)).toEqual(on);
  });
});

/* Section formulas copied to another budget. */
import { copyFormulas, sectionFormulaSource } from '../shared/annual.js';
describe('copying section formulas to another budget', () => {
  const acct = (code: string, section: string, kind = 'detail') => ({ code, name: code, kind, section, pcode: '13', curve: 'flat', active: true }) as unknown as CoaAccount;
  const coa = [acct('6900', 'contract_services', 'header'), acct('6908', 'contract_services'), acct('6910', 'contract_services'), acct('6912', 'contract_services'), acct('6914', 'contract_services'), acct('6702', 'in_house_maint'), acct('6704', 'in_house_maint')];
  const srcRules = { '6908': { method: 'wavg', factor: 0.05, mround: 25 }, '6910': { method: 'wavg', factor: 0.02 }, '6702': { method: 'same' }, '6704': { method: 'flatT12' } } as any;

  it('a section built one way hands that formula to its other GLs; a mixed section hands over only its own', () => {
    const one = sectionFormulaSource(srcRules, coa, ['contract_services']);
    expect(one.gls.sort()).toEqual(['6908', '6910', '6912', '6914']);
    expect(one.fill.sort()).toEqual(['6912', '6914']);
    expect(one.rules['6912']).toEqual({ method: 'wavg' });
    const mixed = sectionFormulaSource(srcRules, coa, ['in_house_maint']);
    expect(mixed.gls.sort()).toEqual(['6702', '6704']);
    expect(mixed.fill).toEqual([]);
  });
  it('changes only the chosen GLs, keeps each line\'s own % unless asked, and drops the row choices it replaces', () => {
    const target = {
      rules: { '6908': { method: 'flatT12', factor: 0.03 }, '6912': { method: 'corpRate' }, '6702': { method: 'flatT12' }, '6305': { method: 'last' } },
      baseline: { glShape: { '6910': 'flat', '6702': 'flat' }, glGrowth: { '6908': 0.1 }, glMround: { '6910': 50 }, secGrowth: { contract_services: 0.04, admin: 0.02 } },
    } as any;
    const src = sectionFormulaSource(srcRules, coa, ['contract_services']);
    const { inputs, changed } = copyFormulas(target, { rules: src.rules, secGrowth: { contract_services: 0.07 } }, src.gls, ['contract_services'], { fill: src.fill });
    const r = inputs.rules as any, bl = inputs.baseline as any;
    expect(r['6908']).toEqual({ method: 'wavg', mround: 25, factor: 0.03 });   // shape + rounding copied, the target's own factor kept
    expect(r['6910']).toEqual({ method: 'wavg' });                            // no factor on the target before: none now
    expect(r['6912']).toEqual({ method: 'corpRate' });                        // the engine builds this one: a fill never takes it
    expect(r['6914']).toEqual({ method: 'wavg' });                            // filled
    expect(r['6702']).toEqual({ method: 'flatT12' });                         // another section: untouched
    expect(r['6305']).toEqual({ method: 'last' });
    expect(bl.glShape).toEqual({ '6702': 'flat' });
    expect(bl.glMround).toEqual({});
    expect(bl.glGrowth).toEqual({ '6908': 0.1 });                             // % not asked for: the row's own % stays
    expect(bl.secGrowth).toEqual({ contract_services: 0.04, admin: 0.02 });
    expect(changed.sort()).toEqual(['6908', '6910', '6914']);
    expect(target.baseline.glShape['6910']).toBe('flat');                     // the input object is not mutated

    const withPct = copyFormulas(target, { rules: src.rules, secGrowth: { contract_services: 0.07 } }, src.gls, ['contract_services'], { fill: src.fill, pct: true }).inputs as any;
    expect(withPct.rules['6908']).toEqual({ method: 'wavg', factor: 0.05, mround: 25 });
    expect(withPct.baseline.glGrowth).toEqual({});
    expect(withPct.baseline.secGrowth).toEqual({ contract_services: 0.07, admin: 0.02 });
  });
  it('a budget from before formula sets keeps the fallback table for every other GL', () => {
    const src = sectionFormulaSource(srcRules, coa, ['contract_services']);
    const out = copyFormulas({ baseline: {} } as any, { rules: src.rules }, src.gls, ['contract_services'], { fill: src.fill, fallbackRules: { '6305': { method: 'last' }, '6908': { method: 'flatT12' } } as any }).inputs.rules as any;
    expect(out['6305']).toEqual({ method: 'last' });
    expect(out['6908'].method).toBe('wavg');
  });
});

describe('history-based lines never budget a negative month', () => {
  const coa = coaList;
  const bi = baseInputs(2027, 100, null, null, coa); const inputs = { ...bi, rules: {}, baseline: { ...bi.baseline, glShape: { '6630': 'actual', '5024': 'actual' }, glGrowth: { '6630': 0, '5024': 0 } } } as any;
  it('an expense with a credit month in its history: that month is zero, the total is kept; a contra line stays negative', () => {
    const actual = { '6630': [900, 900, -400, 900, 900, 900, 900, 900, 900, 900, 900, 900] as Months, '5024': [-300, -300, -300, 200, -300, -300, -300, -300, -300, -300, -300, -300] as Months };
    const lines = new Map(generateAnnualLines(coa, inputs, { actual, budget: null, lastMonth: 10, rules: {} }).map((l) => [l.gl_code, l]));
    const exp = lines.get('6630')!;
    expect(exp.months.every((v) => v >= 0)).toBe(true);
    expect(exp.months[2]).toBe(0);
    expect((exp.driver as any).folded).toBe(1);
    const plain = sum(generateAnnualLines(coa, inputs, { actual: { '6630': actual['6630'].map((v) => Math.abs(v) === 400 ? 0 : v) as Months }, budget: null, lastMonth: 10, rules: {} }).find((l) => l.gl_code === '6630')!.months);
    expect(sum(exp.months)).toBeLessThan(plain);                       // the credit still lowers the year
    const con = lines.get('5024')!;
    expect(con.months.every((v) => v <= 0)).toBe(true);
    expect(sum(con.months)).toBeLessThan(0);
  });
});

describe('real estate taxes grow 3% by default', () => {
  const actual = { '6116': Array(12).fill(10000) as Months };
  const inputs = { ...baseInputs(2027, 100, null, null, coaList), rules: {} } as any;
  const tax = (inp: any, rules: any = {}) => sum(generateAnnualLines(coaList, { ...inp, rules }, { actual, budget: null, lastMonth: 10, rules }).find((l) => l.gl_code === '6116')!.months);
  it('T12 x 1.03 with nothing typed, also when a saved set carries the old 0%', () => {
    expect(tax(inputs)).toBeCloseTo(123600, 0);
    expect(tax(inputs, { '6116': { method: 'fixedAnnual', factor: 0 } })).toBeCloseTo(123600, 0);
  });
  it('a % typed on the row wins, including 0', () => {
    expect(tax({ ...inputs, baseline: { ...inputs.baseline, glGrowth: { '6116': 0 } } })).toBeCloseTo(120000, 0);
    expect(tax({ ...inputs, baseline: { ...inputs.baseline, glGrowth: { '6116': 0.05 } } })).toBeCloseTo(126000, 0);
    expect(tax(inputs, { '6116': { method: 'fixedAnnual', factor: 0.04 } })).toBeCloseTo(124800, 0);
  });
});

import { effectiveRules, followsDefaults, shapeRule, builtinShape } from '../shared/annual.js';
describe('default formulas (shared table)', () => {
  const defaults = { '6905': shapeRule('turns'), '6310': shapeRule('turns'), '6908': shapeRule('flat') } as any;
  it('reach a budget on the defaults, never one on a named saved set', () => {
    expect(followsDefaults({} as any)).toBe(true);
    expect(followsDefaults({ rulesFrom: { id: null, name: 'Template defaults' } } as any)).toBe(true);
    expect(followsDefaults({ rulesFrom: { id: 'grks', name: 'GRKS' } } as any)).toBe(true);
    expect(followsDefaults({ rulesFrom: { id: 4, name: 'Mine' } } as any)).toBe(false);
    const named = { rules: { '6905': { method: 'last' } }, rulesFrom: { id: 4, name: 'Mine' } } as any;
    expect(effectiveRules(named, null, defaults)).toBe(named.rules);
  });
  it('keep the own increase % and rounding of the line, skip engine-built GLs and copied-in formulas', () => {
    const inp = { rules: { '6905': { method: 'flatT12', factor: 0.04, mround: 10 }, '6310': { method: 'corpRate' }, '6908': { method: 'last' } }, rulesOwn: ['6908'] } as any;
    const eff = effectiveRules(inp, null, defaults);
    expect(eff['6905']).toEqual({ method: 'custom', shape: 'turns', factor: 0.04, mround: 10 });
    expect(eff['6310']).toEqual({ method: 'corpRate' });
    expect(eff['6908']).toEqual({ method: 'last' });
    expect(effectiveRules({} as any, { '6905': { method: 'same' } } as any, defaults)['6905']).toEqual({ method: 'custom', shape: 'turns' });
    expect(builtinShape('6905')).toBe('turns');
  });
});

import { annualBaseline as abFit } from '../shared/annual.js';
describe('fit a curve to T12', () => {
  const cal = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 1300] as any;   // T12 = 2,400, December heavy
  const turns = [0, 0, 0, 0, 0, 12, 12, 0, 0, 0, 0, 0] as any;                          // all turns in Jun / Jul
  const tot = (m: number[]) => Math.round(m.reduce((a, v) => a + v, 0));
  it('0 = the pure curve, 100 = the T12 months, 50 = half way; the total never moves', () => {
    const f0 = abFit(cal, { shape: 'turns', turns, fit: 0 });
    const f50 = abFit(cal, { shape: 'turns', turns, fit: 0.5 });
    const f100 = abFit(cal, { shape: 'turns', turns, fit: 1 });
    expect(f0).toEqual(abFit(cal, { shape: 'turns', turns }));
    expect(f0[5]).toBe(1200); expect(f0[11]).toBe(0);
    expect(f100).toEqual(cal);
    expect(f50[5]).toBe(650); expect(f50[11]).toBe(650); expect(f50[0]).toBe(50);
    for (const m of [f0, f50, f100]) expect(tot(m)).toBe(2400);
  });
  it('a credit month in the history counts as zero, never a negative budget month', () => {
    const m = abFit([500, -200, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500] as any, { shape: 'turns', turns, fit: 1 });
    expect(m[1]).toBe(0); expect(m.every((v) => v >= 0)).toBe(true); expect(tot(m)).toBe(5300);
  });
});

/* Small T12 lines (Troy 2026-11-23: "zero out any T12 item under $200 in total, or move all of those balances into
   another GL (or multiple)"). Synthetic property only. */
describe('small T12 lines', () => {
  const actual: Record<string, Months> = { ...synthetic(), '6305': cal([0, 0, 40, 0, 0, 0, 60, 0, 0, 0, 0, 50]), '6306': cal(Array(12).fill(10)) };
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const plain = generateAnnualLines(coaList, inputs, src);

  it('applySmallT12 moves a line onto another GL month by month, zeroes it, and reports both sides', () => {
    const r = applySmallT12(actual, { '6305': '6302', '6306': 'zero' });
    expect(r.actual!['6305']).toEqual(zero12());
    expect(r.actual!['6302'][2]).toBe(140); expect(r.actual!['6302'][0]).toBe(100); expect(sum(r.actual!['6302'])).toBe(1350);
    expect(r.actual!['6306']).toEqual(actual['6306']);           // zero leaves the history as it posted
    expect(r.out['6305']).toEqual({ to: '6302', t12: 150 });
    expect(r.out['6306']).toEqual({ to: null, t12: 120 });
    expect(r.inn['6302']).toEqual({ from: ['6305'], t12: 150 });
    expect(actual['6302'][2]).toBe(100);                          // the source is not mutated
  });
  it('a move onto a GL that is itself moved follows on; a loop or an unknown GL moves nothing', () => {
    const r = applySmallT12(actual, { '6305': '6306', '6306': '6302' });
    expect(sum(r.actual!['6302'])).toBe(1200 + 150 + 120);
    expect(r.actual!['6306']).toEqual(zero12());
    expect(r.inn['6302'].from.sort()).toEqual(['6305', '6306']);
    const loop = applySmallT12(actual, { '6305': '6306', '6306': '6305' });
    expect(loop.out['6305'].to).toBeNull(); expect(sum(loop.actual!['6305'])).toBe(150);
    expect(applySmallT12(actual, { '6305': '9999' }, (gl) => gl !== '9999').out['6305'].to).toBeNull();
    expect(applySmallT12(actual, {}).actual).toBe(actual);
  });
  it('the budget: picked lines carry nothing, the target budgets the moved money on its own formula, nothing else moves', () => {
    expect(sum(L(plain, '6306').months)).toBeGreaterThan(0);
    const b = generateAnnualLines(coaList, { ...inputs, smallT12: { '6305': '6302', '6306': 'zero' } }, src);
    expect(L(b, '6305').months).toEqual(zero12());
    expect((L(b, '6305').driver as any)).toMatchObject({ method: 'zero', small: { to: '6302', t12: 150 } });
    expect(L(b, '6306').months).toEqual(zero12());
    expect((L(b, '6306').driver as any).small).toEqual({ to: null, t12: 120 });
    const t = L(b, '6302'), p = L(plain, '6302');
    expect((t.driver as any).movedIn).toEqual({ from: ['6305'], t12: 150 });
    expect(t.driver.method).toBe(p.driver.method);                // its own formula, on the bigger history
    expect(sum(t.months)).toBeGreaterThan(sum(p.months));
    expect(L(b, '6604').months).toEqual(L(plain, '6604').months);
  });
  it('a formula set saved from the budget does not carry the small-T12 picks', () => {
    const b = generateAnnualLines(coaList, { ...inputs, smallT12: { '6306': 'zero' } }, src);
    const set = formulaSetFromBudget(b, { ...inputs, smallT12: { '6306': 'zero' } } as any) as any;
    expect(set.rules?.['6306']?.method).not.toBe('zero');
  });
});

/* 2027 Budget notes pass (Troy 2026-11-11): one-time T12 items, contracts, the flat-fee package
   schedule and the TPND -> TPNDC journal split. Synthetic property only. */
describe('2027 notes pass', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const plain = generateAnnualLines(coaList, inputs, src);

  it('applyT12Adjust takes a one-time amount off one posted month and reports it per GL', () => {
    const r = applyT12Adjust(actual, [{ gl: '6302', month: 3, amount: 40, note: 'one-off' }, { gl: '6302', month: 4, amount: 10 }, { gl: '6302', month: 13, amount: 99 }]);
    expect(r.actual!['6302'][2]).toBe(60);
    expect(r.actual!['6302'][3]).toBe(90);
    expect(r.byGl['6302']).toBe(50);
    expect(actual['6302'][2]).toBe(100);                       // the source is not mutated
  });
  it('a one-time item moves only the month it sits in (same-month shape) and tags the chip', () => {
    const adj = generateAnnualLines(coaList, { ...inputs, t12Adjust: [{ gl: '6302', month: 3, amount: 40 }] }, src);
    const a = L(adj, '6302'), p = L(plain, '6302');
    expect(a.months[2]).toBeCloseTo(p.months[2] * 0.6, 2);
    expect(a.months[0]).toBe(p.months[0]);
    expect((a.driver as any).oneTime).toBe(40);
    expect((p.driver as any).oneTime).toBeUndefined();
  });
  it('contractMonths: monthly season, season total, annual invoice, per unit, escalator', () => {
    const snow = contractMonths({ vendor: 'Brandoz', gl: '6934', kind: 'monthly', amount: 60000, per: 'total', months: [11, 12, 1, 2, 3, 4] }, 10);
    expect(snow).toEqual([10000, 10000, 10000, 10000, 0, 0, 0, 0, 0, 0, 10000, 10000]);
    const inv = contractMonths({ vendor: 'ButterflyMX', gl: '6331', kind: 'annual', amount: 8040, billMonth: 12 }, 10);
    expect(sum(inv)).toBe(8040); expect(inv[11]).toBe(8040);
    const pu = contractMonths({ vendor: 'SmartRent', gl: '6331', kind: 'perUnit', amount: 60 }, 10);
    expect(pu[0]).toBe(50); expect(sum(pu)).toBe(600);
    const step = contractMonths({ vendor: 'Chevron', gl: '5118', kind: 'monthly', amount: 1000, stepMonth: 8, stepPct: 0.03 }, 10);
    expect(step[6]).toBe(1000); expect(step[7]).toBe(1030);
    // ownership-year order: a budget starting in September puts September in month 0
    expect(contractMonths({ vendor: 'x', gl: '6934', kind: 'annual', amount: 5, billMonth: 9 }, 0, 9)[0]).toBe(5);
  });
  it('contracts replace the line (default) or sit on top of its formula, and feed the fee basis', () => {
    const rep = generateAnnualLines(coaList, { ...inputs, contracts: [{ vendor: 'A', gl: '6620', kind: 'monthly', amount: 100 }, { vendor: 'B', gl: '6620', kind: 'annual', amount: 1200, billMonth: 6 }] }, src);
    const t = L(rep, '6620');
    expect((t.driver as any).method).toBe('contract');
    expect(sum(t.months)).toBe(2400);
    expect(t.months[5]).toBe(1300);
    const add = L(generateAnnualLines(coaList, { ...inputs, contracts: [{ vendor: 'A', gl: '6620', kind: 'monthly', amount: 100, mode: 'add' }] }, src), '6620');
    expect(sum(add.months)).toBeCloseTo(sum(L(plain, '6620').months) + 1200, 2);
    expect((add.driver as any).base.method).toBe('baseline');
    // an income contract raises total income, so the fee follows
    const inc = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, contracts: [{ vendor: 'Chevron', gl: '5118', kind: 'monthly', amount: 10000 }] }, src);
    const base = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04 }, src);
    expect(L(inc, '6112').months[3] - L(base, '6112').months[3]).toBeCloseTo(400, 0);
  });
  it('TPND keeps 58.89% of engine-built split lines; history lines are already net', () => {
    const t = generateAnnualLines(coaList, inputs, { ...src, propertyCode: 'tpnd' });
    const c = generateAnnualLines(coaList, inputs, { ...src, propertyCode: 'clnd' });
    expect(L(t, '6108').months[0]).toBeCloseTo(L(c, '6108').months[0] * (1 - 0.4111), 2);
    expect((L(t, '6108').driver as any).allocOut.to).toBe('tpndc');
    expect(L(t, '6620').months).toEqual(L(c, '6620').months);      // trash from its own (net) history
    // turned off on the budget
    expect(L(generateAnnualLines(coaList, { ...inputs, allocOut: null }, { ...src, propertyCode: 'tpnd' }), '6108').months[0]).toBe(L(c, '6108').months[0]);
  });
  it('a % increase over contract cost keeps the contracts\' billing months (Troy 2026-11-18)', () => {
    const snow = [{ vendor: 'Brandoz', gl: '6934', kind: 'monthly' as const, amount: 60000, per: 'total' as const, months: [11, 12, 1, 2, 3, 4] }];
    const plainC = L(generateAnnualLines(coaList, { ...inputs, contracts: snow }, src), '6934');
    const up = L(generateAnnualLines(coaList, { ...inputs, contracts: snow, contractPct: { '6934': 0.03 } }, src), '6934');
    expect(up.months[0]).toBeCloseTo(plainC.months[0] * 1.03, 2);
    expect(up.months[5]).toBe(0);                                   // a month the contract does not bill stays empty
    expect(sum(up.months)).toBeCloseTo(60000 * 1.03, 2);
    expect((up.driver as any).pct).toBe(0.03);
    expect((up.driver as any).cost[0]).toBe(plainC.months[0]);
    expect((up.driver as any).items[0].byMonth[0]).toBe(10000);    // each contract's own months, for the grid hover
    expect((plainC.driver as any).pct).toBeUndefined();
    // an 'add' contract: only the contract part goes up, the formula under it is as built
    const addC = [{ vendor: 'A', gl: '6620', kind: 'monthly' as const, amount: 100, mode: 'add' as const }];
    const a0 = L(generateAnnualLines(coaList, { ...inputs, contracts: addC }, src), '6620');
    const a1 = L(generateAnnualLines(coaList, { ...inputs, contracts: addC, contractPct: { '6620': 0.1 } }, src), '6620');
    expect(a1.months[0] - a0.months[0]).toBeCloseTo(10, 2);
  });
  it('TPND split covers the Legend landscaping contract (6924): Oct-26 posted $2,768 of $4,700', () => {
    const legend = [{ vendor: 'Legend Lawn Maintenance', gl: '6924', kind: 'monthly' as const, amount: 4700 }];
    const t = L(generateAnnualLines(coaList, { ...inputs, contracts: legend }, { ...src, propertyCode: 'tpnd' }), '6924');
    expect(t.months[0]).toBeCloseTo(4700 * (1 - 0.4111), 2);                       // 2,767.83
    expect((t.driver as any).allocOut.gross).toBe(56400);
    expect(L(generateAnnualLines(coaList, { ...inputs, contracts: legend }, { ...src, propertyCode: 'clnd' }), '6924').months[0]).toBe(4700);
  });
  it('allocFeeIncome: the companion income by budget month, stepping in its calendar month', () => {
    expect(allocFeeIncome({ to: 'tpndc', pct: 0.4111, gls: ['6112'] })).toBeNull();
    const fi = allocFeeIncome({ to: 'tpndc', pct: 0.4111, gls: ['6112'], feeIncome: { monthly: 1000, stepMonth: 8, stepTo: 1030 } }, 1)!;
    expect(fi[6]).toBe(1000); expect(fi[7]).toBe(1030); expect(fi[11]).toBe(1030);
    // an ownership year starting in September: the August step is the last budget month
    const sep = allocFeeIncome({ to: 'tpndc', pct: 0.4111, gls: ['6112'], feeIncome: { monthly: 1000, stepMonth: 8, stepTo: 1030 } }, 9)!;
    expect(sep[10]).toBe(1000); expect(sep[11]).toBe(1030);
  });
  it('TPND fee = rate x (TPND + TPNDC prior-month income), then 41.11% journals to TPNDC', () => {
    const co = 120000;
    const alloc = { to: 'tpndc', pct: 0.4111, gls: ['6112'], feeIncome: { monthly: co } };
    const own = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, allocOut: { to: 'tpndc', pct: 0.4111, gls: ['6112'] } }, { ...src, propertyCode: 'tpnd' });
    const comb = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, allocOut: alloc }, { ...src, propertyCode: 'tpnd' });
    const f0 = L(own, '6112'), f1 = L(comb, '6112');
    expect(f1.months[3] - f0.months[3]).toBeCloseTo(Math.round(0.04 * co) * (1 - 0.4111), 0);
    expect((f1.driver as any).feeExtra[0]).toBe(co);
    expect((f1.driver as any).allocOut.pct).toBe(0.4111);
  });
  it('flatFeeFromSchedule: all on the fee = fee x occupied units; a RUBS remainder converts as leases end', () => {
    const vac = Array(12).fill(0.05) as Months;
    const all = flatFeeFromSchedule({ fees: { '1': 100, '2': 150 }, units: { '1': 5, '2': 5 }, onFlatPct: 1 }, { lastIncome: 900, occLast: 0.9, units: 10, vacPct: vac, year: 2027 })!;
    expect(all.F).toBe(125);
    expect(all.months[0]).toBeCloseTo(10 * 0.95 * 125, 2);
    // half on the fee at the last month: R backed out of 900 / 9 occupied = 100 per unit → R = 75
    const leases = [{ m: 1, r: 1, e: '2027-03-31' }, { m: 1, r: 1, e: '2027-03-31' }, { m: 1, r: 1, e: '2027-09-30' }, { m: 1, r: 1, e: '2028-01-31' }];
    const half = flatFeeFromSchedule({ fees: { '1': 100, '2': 150 }, units: { '1': 5, '2': 5 }, onFlatPct: 0.5, convertFrom: '2026-12' }, { lastIncome: 900, occLast: 0.9, units: 10, vacPct: vac, leases, year: 2027 })!;
    expect(half.R).toBe(75);
    expect(half.share[0]).toBe(0.5);
    expect(half.share[2]).toBe(0.75);                           // 2 of 4 leases ended by March
    expect(half.share[8]).toBe(0.875);
    expect(half.months[0]).toBeCloseTo(10 * 0.95 * 100, 2);
  });
  it('the engine splits the schedule total across reimbursement GLs by last month mix', () => {
    const fees = generateAnnualLines(coaList, { ...inputs, vacancyPct: Array(12).fill(0.05) as Months, utilities: { billing: 'flat', feeSchedule: { fees: { '1': 100 }, units: { '1': 10 }, onFlatPct: 1 } } }, src);
    const u = L(fees, '5170');
    expect((u.driver as any).schedule).toBe(true);
    expect(u.months[0]).toBeCloseTo(10 * 0.95 * 100, 2);       // 5170 is the only reimbursement GL with history
  });
  it('snowContract curve is flat Nov-Apr', () => {
    expect(CURVES.snowContract).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1]);
  });
});

/* 2027 exec-team guidance scorecard (Troy 2026-11-11). Synthetic property only. */
describe('guidanceCheck', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
  const scale = (ls: BudgetLine[], pick: (gl: string) => boolean, k: number) => ls.map((l) => (pick(l.gl_code) ? { ...l, months: l.months.map((v) => v * k) as Months } : l));
  it('reports income / expense / NOI growth against the T12 and the guidance ranges', () => {
    const r = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0 })!;
    const T = (m: Record<string, Months>, c: string) => sum(rollup(new Map(Object.entries(m))).get(c) || zero12());
    const B = (c: string) => sum(rollup(new Map(lines.map((l) => [l.gl_code, l.months]))).get(c) || zero12());
    expect(r.growth.income).toBeCloseTo((B('5500') - T(actual, '5500')) / T(actual, '5500'), 6);
    expect(r.growth.noi).toBeCloseTo((B('7280') - T(actual, '7280')) / Math.abs(T(actual, '7280')), 6);
    expect(r.items[0].key).toBe('noi');                          // NOI first, the most important
    expect(r.items.filter((i) => i.must).map((i) => i.key)).toEqual(expect.arrayContaining(['noi', 'income', 'expense', 'spread', 'march']));
  });
  it("names the guidance T12's own month (Troy 2026-12-07: the criteria stay on the October T12 after a Nov upload)", () => {
    expect(normalizeGuidance({}).t12Month).toBe(10);
    const oct = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0 })!;
    expect(oct.items.find((i) => i.key === 'income')!.label).toBe('Total income vs October T12');
    expect(oct.items.find((i) => i.key === 'march')!.label).toBe('March rental income vs Oct actual');
    // a guidance set on another month's T12 says so
    const sep = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 9, units: 10, capital: 0 })!;
    expect(sep.items.find((i) => i.key === 'noi')!.label).toBe('NOI vs September T12');
    expect(sep.items.find((i) => i.key === 'march')!.label).toBe('March rental income vs Sep actual');
  });
  it('flags NOI below the current budget as bad, and an expense spread over 50 bps', () => {
    const cy = Object.fromEntries(Object.entries(actual).map(([g, m]) => [g, (Number(g) < 6000 ? m.map((v) => v * 1.5) : m) as Months]));
    const r = guidanceCheck({ lines, coaList, t12: actual, cyBudget: cy, lastMonth: 10, units: 10, capital: 0 })!;
    expect(r.items.find((i) => i.key === 'noicy')!.status).toBe('bad');
    const hot = guidanceCheck({ lines: scale(lines, (g) => g >= '6000' && g < '7100', 1.2), coaList, t12: actual, lastMonth: 10, units: 10, capital: 0 })!;
    expect(hot.items.find((i) => i.key === 'spread')!.status).toBe('check');
  });
  it('March rental income vs October, insurance per unit, SP vs capital, quarters', () => {
    const r = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 100000 })!;
    expect(r.items.find((i) => i.key === 'march')).toBeTruthy();
    expect(r.items.find((i) => i.key === 'ins')!.status).toBe('ok');   // 2027 rate is the guidance $275
    // a site whose UW model carries a higher rate (CWND / RRND $360, Troy 2026-11-12) is held to that, not told to cut
    const at360 = lines.map((l: any) => (l.gl_code === '6108' ? { ...l, months: Array(12).fill(300) } : l));   // $360/unit on 10 units
    expect(guidanceCheck({ lines: at360, coaList, t12: actual, lastMonth: 10, units: 10, capital: 100000 })!.items.find((i) => i.key === 'ins')!.status).toBe('check');   // over $275
    const own = guidanceCheck({ lines: at360, coaList, t12: actual, lastMonth: 10, units: 10, capital: 100000, insurancePerUnit: 360 })!.items.find((i) => i.key === 'ins')!;
    expect(own.status).toBe('ok');
    expect(own.target).toBe("$360 or less (this site's UW rate)");
    // only an ELEVATED UW rate counts (flood zone / lender policy): $360 is kept, $285 sites go to the $275 guidance
    expect(elevatedInsuranceRate(360, { insurancePerUnit: 275 })).toBe(360);
    expect(elevatedInsuranceRate(285, { insurancePerUnit: 275 })).toBeNull();
    expect(elevatedInsuranceRate(302.5, null)).toBeNull();               // 10% over is still normal
    expect(elevatedInsuranceRate(null, null)).toBeNull();
    expect(r.items.find((i) => i.key === 'sp')!.status).toBe('check');  // nothing budgeted
    expect(r.quarters.length).toBe(4);
    expect(guidanceCheck({ lines, coaList, t12: null, lastMonth: 10, units: 10, capital: 0 })).toBeNull();
  });
});

/* Fit to T12 on ANY line (Troy 2026-11-11: "It should be usable for any GL and any category") */
describe('fit to T12 on any line', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const withFit = (glFit: Record<string, number>, extra: any = {}) => generateAnnualLines(coaList, { ...inputs, ...extra, baseline: { ...inputs.baseline!, ...(extra.baseline || {}), glFit } }, src);
  it('fitToT12 keeps the total and moves the months toward the history', () => {
    const flat = Array(12).fill(100) as Months;
    const hist = cal([300, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const half = fitToT12(flat, hist, 0.5)!;
    expect(sum(half)).toBeCloseTo(1200, 2);
    expect(half[0]).toBeCloseTo(650, 2);                        // 50 + 600
    expect(half[1]).toBeCloseTo(50, 2);
    expect(fitToT12(flat, hist, 1)![0]).toBeCloseTo(1200, 2);
    expect(fitToT12(flat, zero12(), 0.5)).toBeNull();           // no history: nothing to fit
  });
  it('works on a flat (T12 ÷ 12) line, keeping its year total', () => {
    const base = generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6604': 'flat' } } }, src);
    const fit = withFit({ '6604': 1 }, { baseline: { glShape: { '6604': 'flat' } } });
    const b = L(base, '6604'), f = L(fit, '6604');
    expect(sum(f.months)).toBeCloseTo(sum(b.months), 2);
    expect(f.months[0]).toBeGreaterThan(f.months[5]);           // January heavier than June, like its T12
    expect((f.driver as any).fitT12).toBe(1);
  });
  it('works on engine lines (% of GPR, corporate rate) and on income', () => {
    const base = generateAnnualLines(coaList, inputs, src);
    const fit = withFit({ '5035': 0.5, '6108': 0.5 });
    // 5035 delinquency is % of net rental income: total kept, months moved toward its T12 (flat here → unchanged shape)
    expect(sum(L(fit, '5035').months)).toBeCloseTo(sum(L(base, '5035').months), 2);
    // 6108 insurance has no T12 in the synthetic property: left alone
    expect(L(fit, '6108').months).toEqual(L(base, '6108').months);
    expect((L(fit, '6108').driver as any).fitT12).toBeUndefined();
  });
  it('a curve line keeps its own blend (no second fit), contracts are never fitted', () => {
    const c = withFit({ '6620': 0.5 }, { contracts: [{ vendor: 'x', gl: '6620', kind: 'monthly', amount: 100 }] });
    expect(L(c, '6620').months).toEqual(Array(12).fill(100));
  });
});

/* Quarter shift (Troy 2026-11-11): move NOI share between quarters on the lines picked; year totals kept. */
describe('quarter shift', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const base = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04 }, src);
  const N0 = noiQuarters(base);
  const yearNoi = N0.reduce((a, b) => a + b, 0);
  it('qShiftTargets: typed shares stand, blank quarters split the rest in proportion', () => {
    const t = qShiftTargets([0.2, null, null, 0.3], [25, 25, 25, 25])!;
    expect(t[0]).toBe(0.2); expect(t[3]).toBe(0.3);
    expect(t[1]).toBeCloseTo(0.25, 6); expect(t[2]).toBeCloseTo(0.25, 6);
    expect(qShiftTargets([0.2, 0.2, 0.2, 0.2], [1, 1, 1, 1])).toBeNull();   // all typed, not 100%
  });
  it('expense levers move NOI from Q1 into Q4; NOI for the year and each lever total unchanged', () => {
    const q1 = N0[0] / yearNoi - 0.01, q4 = N0[3] / yearNoi + 0.01;
    const sh = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, qShift: { targets: [q1, null, null, q4], gls: ['6302', '6604', '6620', '6702'] } }, src);
    const N1 = noiQuarters(sh);
    expect(N1.reduce((a, b) => a + b, 0)).toBeCloseTo(yearNoi, 0);
    expect(N1[0] / yearNoi).toBeCloseTo(q1, 3);
    expect(N1[3] / yearNoi).toBeCloseTo(q4, 3);
    for (const gl of ['6302', '6604', '6620', '6702']) expect(sum(L(sh, gl).months)).toBeCloseTo(sum(L(base, gl).months), 2);
    expect((L(sh, '6604').driver as any).qShift.capped).toBe(false);
    expect((L(sh, '6402').driver as any).qShift).toBeUndefined();   // not picked: untouched
    expect(L(sh, '6402').months).toEqual(L(base, '6402').months);
  });
  it('fixed-schedule lines never carry the shift, even when picked: RE taxes, insurance, payroll (Troy 2026-11-11)', () => {
    const q1 = N0[0] / yearNoi - 0.01, q4 = N0[3] / yearNoi + 0.01;
    const fixed = coaList.filter((a) => a.kind === 'detail' && ['6', '8', '10'].includes(String(a.pcode))).map((a) => a.code);
    const sh = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, qShift: { targets: [q1, null, null, q4], gls: ['6302', '6604', '6620', '6702', ...fixed] } }, src);
    let seen = 0;
    for (const gl of fixed) {
      const was = base.find((l) => l.gl_code === gl); const now = sh.find((l) => l.gl_code === gl);
      if (!was || !now || !sum(was.months)) continue;
      seen++;
      expect((now.driver as any).qShift).toBeUndefined();
      expect(now.months).toEqual(was.months);
    }
    expect(seen).toBeGreaterThan(0);
    expect((L(sh, '6604').driver as any).qShift).toBeTruthy();   // the shiftable lines still carry it
  });
  it('vacancy timing moves income; the fee follows; year NOI kept', () => {
    const q1 = N0[0] / yearNoi - 0.005;
    const sh = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, qShift: { targets: [q1, null, null, null], vacancy: true } }, src);
    const N1 = noiQuarters(sh);
    expect(sum(L(sh, '5031').months)).toBeCloseTo(sum(L(base, '5031').months), 2);
    expect(N1[0] / yearNoi).toBeCloseTo(q1, 3);
    expect(Math.abs(N1.reduce((a, b) => a + b, 0) - yearNoi)).toBeLessThan(Math.abs(yearNoi) * 0.001);
  });
  it('a shift too big for the picked lines stops at the floor and says so', () => {
    const sh = generateAnnualLines(coaList, { ...inputs, mgmtPct: 0.04, qShift: { targets: [0.05, null, null, 0.45], gls: ['6302'] } }, src);
    const d = L(sh, '6302').driver as any;
    expect(d.qShift.capped).toBe(true);
    const Q = [0, 1, 2, 3].map((q) => L(sh, '6302').months.slice(q * 3, q * 3 + 3).reduce((a, b) => a + b, 0));
    const Qb = [0, 1, 2, 3].map((q) => L(base, '6302').months.slice(q * 3, q * 3 + 3).reduce((a, b) => a + b, 0));
    for (let q = 0; q < 4; q++) expect(Q[q]).toBeGreaterThanOrEqual(Qb[q] * 0.5 - 0.05);
  });
});

/* HAP is rent (Troy 2026-11-11: "HAP + GPR should equal rent roll GPR… It should not be offset by LTL"). */
describe('HAP inside GPR', () => {
  const actual = { ...synthetic(), '4996': cal(Array(12).fill(700)) };
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const roll = { ...inputs, gpr: { baseMonthly: 12000, growthPct: [0, 0, 0.01, 0, 0, 0, 0, 0, 0, 0, 0, 0] as Months } };
  const leases = [{ m: 1200, r: 300, e: '2027-06-30', s: 800 }, { m: 1200, r: 1150, e: '2027-03-31' }];
  it('GPR off the rent roll: 4994 + 4996 = the rent roll GPR every month; LTL excludes HAP', () => {
    const ls = generateAnnualLines(coaList, roll, { actual, budget: null, lastMonth: 10, leases, charges: { subsidy: 800 } });
    const g = L(ls, '4994').months, h = L(ls, '4996').months;
    expect(h[0]).toBe(800);                                         // the roll's HAP charge
    expect(r2n(g[0] + h[0])).toBe(12000);
    expect(r2n(g[5] + h[5])).toBeCloseTo(12120, 2);                  // the market step, on the rent roll GPR
    expect((L(ls, '4994').driver as any).hap).toBe(800);
    expect(L(ls, '5003').months[0]).toBe(-(100 + 50));               // (1200−300−800) + (1200−1150)
  });
  it('LTL market growth is the rent roll GPR %, not 4994 net of HAP (AGMO, 2026-11-19)', () => {
    // a 1% step in March on the roll, nothing burns (all renew at 0%): each lease's gap deepens 1% of its market
    const hold = { ...roll, ltl: { ...roll.ltl, mode: 'leases' as const, renewalPct: 1, burnoffRenew: 0, burnoffNew: 0, followGpr: true } };
    const l = L(generateAnnualLines(coaList, hold, { actual, budget: null, lastMonth: 10, leases, charges: { subsidy: 800 } }), '5003');
    expect(l.months[2]).toBeCloseTo(-(150 + 0.01 * 2400), 2);      // not (12120 − 800) / (12000 − 800) − 1 = 1.07%
  });
  it('GPR off the last actual month is already net of HAP: nothing comes out', () => {
    const ls = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
    expect(L(ls, '4994').months[0]).toBe(10000);
    expect((L(ls, '4994').driver as any).hap).toBeUndefined();
  });
  /* Vacancy base = GPR + HAP (Kara's "GPR + HAP" note, Troy 2026-11-25): the % is of 4994 + the HAP lines, the same base
     as the "VACANCY % OF GPR" row and a typed month, so the row reads what was input. */
  const vacOn = (ls: ReturnType<typeof generateAnnualLines>) => {
    const v = L(ls, '5031'), g = L(ls, '4994').months, h = L(ls, '4996').months, p = (v.driver as any).pcts as number[];
    for (let i = 0; i < 12; i++) expect(Math.abs(v.months[i] + p[i] * (g[i] + h[i]))).toBeLessThan(1);   // cents of rounding
    return v;
  };
  it('vacancy is a % of GPR + HAP: off the rent roll (the roll gross)', () => {
    const ls = generateAnnualLines(coaList, roll, { actual, budget: null, lastMonth: 10, leases, charges: { subsidy: 800 } });
    const v = vacOn(ls);
    expect((v.driver as any).hapBase).toBe(9600);                   // 800 x 12 in the base
  });
  it('vacancy is a % of GPR + HAP: off the last actual month (4994 net + the HAP line held)', () => {
    const ls = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
    const v = vacOn(ls);
    expect((v.driver as any).hapBase).toBe(8400);                   // 700 x 12
  });
  it('the T12 default vacancy % is of GPR + HAP', () => {
    const noHap = baseInputs(2027, 10, synthetic(), null, coaList, null, 10);
    expect(inputs.vacancyPct![0]).toBeLessThan(noHap.vacancyPct![0]);
  });
});
const r2n = (v: number) => Math.round(v * 100) / 100;

describe('LTL typed first month (template burnoff, no leases)', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  it('starts at the typed month and runs on from it', () => {
    const base = L(generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 }), '5003');
    const typed = L(generateAnnualLines(coaList, { ...inputs, ltl: { ...inputs.ltl, month0: -800 } }, { actual, budget: null, lastMonth: 10 }), '5003');
    expect(typed.months[0]).toBe(-800);
    expect(base.months[0]).toBe(-500);
    expect(typed.months[11]).not.toBe(base.months[11]);         // the rest of the year runs off the new start
    expect((typed.driver as any).method).toBe('ltl');           // still a live formula, not a typed row
  });
});

describe('guidance as single numbers', () => {
  it('old range settings become one number each (low end; payroll the middle)', () => {
    const g = normalizeGuidance({ incomeMin: 0.031, incomeMax: 0.04, payrollMin: 0.03, payrollMax: 0.04, noiMin: 0.02 });
    expect(g.incomePct).toBe(0.031); expect(g.payrollPct).toBeCloseTo(0.035, 6); expect(g.noiPct).toBe(0.02);
    expect(g.expensePct).toBe(0.03); expect(g.tolerance).toBe(0.0025);
  });
  it('income is a floor and expenses a ceiling (Troy 2026-11-12: "above rental income... green, not red. Reverse is true for expenses")', () => {
    const actual = synthetic();
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const lines = generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 });
    const r = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0, guidance: { incomePct: 0.5 } })!;
    expect(r.items.find((i) => i.key === 'income')!.status).toBe('check');          // below a 50% floor
    expect(r.items.find((i) => i.key === 'income')!.target).toBe('+50.0% or better');
    const growth = r.growth.income!, exp = r.growth.expense!;
    // income well ABOVE its number is on target (it used to be flagged for missing a ± band)
    const over = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0, guidance: { incomePct: growth - 0.05 } })!;
    expect(over.items.find((i) => i.key === 'income')!.status).toBe('ok');
    // expenses well BELOW their number are on target; above it they are not
    const under = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0, guidance: { expensePct: exp + 0.05 } })!;
    expect(under.items.find((i) => i.key === 'expense')!.status).toBe('ok');
    const above = guidanceCheck({ lines, coaList, t12: actual, lastMonth: 10, units: 10, capital: 0, guidance: { expensePct: exp - 0.05 } })!;
    expect(above.items.find((i) => i.key === 'expense')!.status).toBe('check');
  });
});

describe('quarter shift — phase in the expense increases', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const base = generateAnnualLines(coaList, inputs, src);
  const N0 = noiQuarters(base); const yr = N0.reduce((a, b) => a + b, 0);
  it('a lighter Q1 increase lifts Q1 NOI; every line keeps its total and stays at or above its T12', () => {
    const q1 = N0[0] / yr + 0.002;
    const sh = generateAnnualLines(coaList, { ...inputs, qShift: { targets: [q1, null, null, null], increases: true } }, src);
    const N1 = noiQuarters(sh);
    expect(N1[0] / yr).toBeCloseTo(q1, 3);
    expect(N1.reduce((a, b) => a + b, 0)).toBeCloseTo(yr, 0);
    const moved = sh.filter((l) => (l.driver as any)?.qShift);
    expect(moved.length).toBeGreaterThan(0);
    for (const l of moved) {
      const b = L(base, l.gl_code);
      expect(sum(l.months)).toBeCloseTo(sum(b.months), 2);
      l.months.forEach((v, i) => expect(v).toBeGreaterThanOrEqual(Math.min(b.months[i], Math.max(0, actual[l.gl_code]?.[i] || 0)) - 0.01));
    }
  });
});

describe('refollowMgmtFee (fee follows a hand-edited income line)', () => {
  const inc = Array(12).fill(100000) as any;
  it('prior-month fee: each month re-applies its own rate to the new prior-month income', () => {
    const fee = [3000, 3000, 3000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000, 4000] as any; // Jan fixed by CY budget; first-year 3% then 4%
    const next = inc.slice(); next[2] = 110000;                    // March income up 10%
    const out = refollowMgmtFee(fee, inc, next as any, { priorMonth: true, month0Fixed: true });
    expect(out[3]).toBe(4400);                                     // April runs on March
    expect(out[2]).toBe(3000);                                     // March runs on February — unchanged
    expect(out.reduce((a: number, v: number) => a + v, 0)).toBe(fee.reduce((a: number, v: number) => a + v, 0) + 400);
  });
  it('January follows its own income only when there is no current-year budget', () => {
    const fee = Array(12).fill(4000) as any;
    const next = inc.slice(); next[0] = 120000;
    expect(refollowMgmtFee(fee, inc, next as any, { priorMonth: true, month0Fixed: true })[0]).toBe(4000);
    expect(refollowMgmtFee(fee, inc, next as any, { priorMonth: true, month0Fixed: false })[0]).toBe(4800);
  });
  it('same-month fee (acquisition budgets) follows that month', () => {
    const fee = Array(12).fill(3000) as any;
    const next = inc.slice(); next[5] = 90000;
    const out = refollowMgmtFee(fee, inc, next as any, { priorMonth: false, month0Fixed: false });
    expect(out[5]).toBe(2700); expect(out[6]).toBe(3000);
  });
});

describe('T12 fit travels with formula sets (Troy 2026-11-12)', () => {
  const m = Array(12).fill(100) as any;
  const lines: any[] = [
    { gl_code: '5019', months: m, override: false, driver: { method: 'pctGpr', pct: 0.001, fitT12: 0.5 } },
    { gl_code: '6920', months: m, override: false, driver: { method: 'baseline', shape: 'flat', pct: 0.03, fitT12: 0.25 } },
    { gl_code: '6112', months: m, override: false, driver: { method: 'mgmtPct', pct: 0.04 } },
    { gl_code: '6450', months: m, override: true, driver: { method: 'corpRate', fitT12: 0.4 } },
    { gl_code: '6910', months: m, override: false, driver: { method: 'contract', fitT12: 0.4 } },
  ];
  const inputs: any = { baseline: { glFit: { '5019': 0.5, '6920': 0.25 } } };
  it('a saved set keeps fit on engine lines and on the rule of history lines', () => {
    const set = formulaSetFromBudget(lines, inputs);
    expect(set.fit).toEqual({ '5019': 0.5 });            // overridden and contract lines never carry one
    expect(set.rules['6920'].fit).toBe(0.25);
  });
  it('applying the set puts the engine-line fit back on the budget', () => {
    const set = formulaSetFromBudget(lines, inputs);
    const out = applyFormulaSet({ baseline: { glFit: { '9999': 1 } } } as any, set, { id: 1, name: 'x' });
    expect((out.baseline as any).glFit).toEqual({ '5019': 0.5 });
  });
  it('a section copy hands engine-line fit to the target', () => {
    const out = copyFormulas({ rules: {}, baseline: { glFit: {} } } as any, { rules: {} }, [], ['contra'], { fit: { '5019': 0.5 } });
    expect((out.inputs.baseline as any).glFit['5019']).toBe(0.5);
    expect(out.changed).toContain('5019');
  });
});

describe('row picks travel with formula sets (Troy 2026-11-12)', () => {
  const m = Array(12).fill(100) as any;
  const lines: any[] = [
    { gl_code: '6410', months: m, override: false, driver: { method: 'baseline', shape: 'flat', pct: 0.05 } },
    { gl_code: '6420', months: m, override: true, driver: { method: 'manual' } },
  ];
  it('payroll raise / shape / MROUND picked on a row survive save → apply; hard-coded rows do not', () => {
    const set = formulaSetFromBudget(lines, { baseline: { glGrowth: { '6410': 0.05, '6420': 0.09 }, glShape: { '6410': 'flat' }, glMround: { '6410': 50 } } } as any);
    const out = applyFormulaSet({ baseline: { glGrowth: { '6410': 0.035 } } } as any, set, { id: 1, name: 'x' });
    const bl = out.baseline as any;
    expect(bl.glGrowth).toEqual({ '6410': 0.05 });
    expect(bl.glShape).toEqual({ '6410': 'flat' });
    expect(bl.glMround).toEqual({ '6410': 50 });
  });
});

import { foldHapCal, foldHapLines } from '../shared/annual.js';
describe('HAP is GPR (Troy 2026-11-12: "back out HAP, just combine all of the market rents")', () => {
  const m = (v: number) => Array(12).fill(v) as Months;
  const ln = (gl: string, months: Months, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' } as any, override: false, note: '', ...extra });
  it('the budget: 4994 carries every unit at market rent, the HAP lines budget nothing, income does not move', () => {
    const out = new Map(foldHapLines([ln('4994', m(488149), { driver: { method: 'gpr', hap: 1101, gross: 5957233 } as any }), ln('4996', m(1101)), ln('4995', m(50)), ln('5003', m(-27000))]).map((l) => [l.gl_code, l]));
    expect(out.get('4994')!.months[0]).toBe(489300);
    expect((out.get('4994')!.driver as any)).toMatchObject({ method: 'gpr', hapIn: 1151 });
    expect((out.get('4994')!.driver as any).hap).toBeUndefined();
    expect(out.get('4996')!.months).toEqual(m(0));
    expect((out.get('4996')!.driver as any).hapInGpr).toBe(true);
    expect(out.get('5003')!.months[0]).toBe(-27000);                 // loss to lease untouched
  });
  it('locked lines never move; no HAP = nothing changes', () => {
    const locked = foldHapLines([ln('4994', m(100)), ln('4996', m(10), { override: true })]);
    expect(locked.find((l) => l.gl_code === '4996')!.months[0]).toBe(10);
    const g = foldHapLines([ln('4994', m(100), { override: true }), ln('4996', m(10))]);
    expect(g.find((l) => l.gl_code === '4996')!.months[0]).toBe(10);
    const none = [ln('4994', m(100))];
    expect(foldHapLines(none)).toBe(none);
  });
  it('the reference columns fold the same way (T12, CY budget, the acquisition plan)', () => {
    const cal = foldHapCal({ '4994': m(1000), '4996': m(25), '5003': m(-5) })!;
    expect(cal['4994'][0]).toBe(1025);
    expect(cal['4996']).toBeUndefined();
    expect(cal['5003'][0]).toBe(-5);
    expect(foldHapCal(null)).toBeNull();
  });
});

import { sellerFillT12 } from '../shared/annual.js';
describe('a new acquisition\'s T12 and pace (Troy 2026-11-12: "T12 actuals ... flat and confusing" / "everything is 0% from UW")', () => {
  const pc = (gl: string) => ({ '6614': '12', '6116': '8' } as Record<string, string>)[gl] || '';
  it('the months before ownership follow the seller\'s pattern at the posted level; live months and flat categories stay', () => {
    const avg = 6973;
    const cal = { '6614': [avg, avg, avg, avg, avg, avg, avg, avg, 5243, 8704, avg, avg] as Months, '6116': Array(12).fill(32976) as Months };
    const seller = { '12': [9000, 8500, 7500, 7000, 6500, 6000, 6000, 6200, 6500, 7000, 8000, 9000] as Months, '8': [0, 0, 0, 0, 0, 200000, 0, 0, 0, 0, 0, 200000] as Months };
    const filled = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11];
    const f = sellerFillT12(cal, filled, seller, pc);
    const u = f.cal['6614'];
    expect(u[8]).toBe(5243); expect(u[9]).toBe(8704);                    // posted months untouched
    expect(u[0]).toBeGreaterThan(u[6]);                                    // January above July, as the seller ran
    expect(u[0]).toBeCloseTo(((5243 + 8704) / 2) * (9000 / ((6500 + 7000) / 2)), 0);
    expect(f.cal['6116']).toEqual(cal['6116']);                            // taxes: flat, as budgeted
    expect(f.shaped).toEqual(['12']);
    expect(sellerFillT12(cal, filled, null, pc).cal).toBe(cal);
  });
  it('the pace since closing moves a category\'s level by the fit %; the UW target does not move', () => {
    const coa3 = [{ code: '4994', pcode: '1' }, { code: '6620', pcode: '12' }].map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
    const plan3 = { year: 2026, startMonth: 9, lines: [{ gl_code: '4994', months: Array(12).fill(1000) as Months }, { gl_code: '6620', months: Array(12).fill(100) as Months }] };
    // Sep-Oct 2026 posted: utilities 240 against 200 planned (pace 1.2), rent on plan
    const postedCal = { '6620': [0, 0, 0, 0, 0, 0, 0, 0, 120, 120, 0, 0] as Months, '4994': [0, 0, 0, 0, 0, 0, 0, 0, 1000, 1000, 0, 0] as Months };
    const ap = acqCalendarPlan({ plan: plan3, calYear: 2027, coaList: coa3, uw: { y1: { '1': 12000, '12': 1200 } }, fit: 0.5, posted: { '6620': 240, '4994': 2000 }, history: { postedCal, ownedIdx: [8, 9] } });
    expect(ap.pace['12']).toBeCloseTo(1.2, 4);
    expect(ap.pace['1']).toBeCloseTo(1, 4);
    const T = (m: Months | undefined) => (m || []).reduce((a, v) => a + v, 0);
    expect(T(ap.target.get('6620'))).toBe(1200);                           // UW for the year
    expect(T(ap.cal.get('6620'))).toBe(1320);                              // halfway to the pace: 1,200 × 1.1
    expect(T(ap.cal.get('4994'))).toBe(12000);
    // one posted month is not a pace
    expect(acqCalendarPlan({ plan: plan3, calYear: 2027, coaList: coa3, uw: { y1: { '1': 12000, '12': 1200 } }, fit: 0.5, history: { postedCal, ownedIdx: [9] } }).pace).toEqual({});
  });
});

import { dqChain } from '../shared/annual.js';
describe('the delinquency chain (Troy 2026-11-12: PPC on DQ; recovery on 60-day uncollected; collection fee 50% of recovery)', () => {
  const ln = (gl: string, months: Months, driver: any, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver, override: false, note: '', ...extra });
  const dq = [-1000, -1200, -800, -1000, -1000, -1000, -1000, -1000, -1000, -1000, -1000, -1000] as Months;
  const base = () => [
    ln('5035', dq, { method: 'wavg' }),                                   // DQ on any formula (weighted average here)
    ln('5036', Array(12).fill(0) as Months, { method: 'collections', pct: 0.6, startDq: 900 }),
    ln('5110', Array(12).fill(0) as Months, { method: 'badDebtRecovery', pct: 0.25, startDq: 900, lastPpc: 500 }),
    ln('6309', Array(12).fill(0) as Months, { method: 'collectionFee', pct: 0.5 }),
  ];
  it('PPC = rate × the previous month\'s DQ; recovery = rate × (DQ two months back − PPC one month back); fee = 50% of recovery', () => {
    const out = new Map(dqChain(base()).map((l) => [l.gl_code, l.months]));
    expect(out.get('5036')!.slice(0, 3)).toEqual([540, 600, 720]);          // 0.6 × 900, × 1000, × 1200
    // Jan: 900 − 500 (before the year); Feb: 900 − PPC Jan 540; Mar: DQ Jan 1000 − PPC Feb 600; Apr: 1200 − 720
    expect(out.get('5110')!.slice(0, 4)).toEqual([100, 90, 100, 120]);
    expect(out.get('6309')!.slice(0, 4)).toEqual([50, 45, 50, 60]);
  });
  it('change DQ and everything downstream follows; a typed line or another formula is left alone', () => {
    const b = base(); b[0] = { ...b[0], months: dq.map((v) => v * 2) as Months };
    expect(new Map(dqChain(b).map((l) => [l.gl_code, l.months])).get('5036')![1]).toBe(1200);
    const locked = base(); locked[1] = { ...locked[1], override: true, months: Array(12).fill(7) as Months };
    const o = new Map(dqChain(locked).map((l) => [l.gl_code, l.months]));
    expect(o.get('5036')![0]).toBe(7);
    expect(o.get('5110')![2]).toBe(r2n(0.25 * (1000 - 7)));                 // recovery reads the typed collections
    const other = base(); other[3] = { ...other[3], driver: { method: 'baseline' } as any, months: Array(12).fill(3) as Months };
    expect(new Map(dqChain(other).map((l) => [l.gl_code, l.months])).get('6309')![0]).toBe(3);
  });
});

describe('the T12 before closing = the seller\'s own dollars by our GLs (Troy 2026-11-12: "the UW workbooks ... have all of the prior year seller financials")', () => {
  const pc = (gl: string) => ({ '6614': '12', '6622': '12', '6620': '12', '6116': '8', '5003': 'loss' } as Record<string, string>)[gl] || '';
  it('seller category month × our GL\'s share of that category in the tied-out 2026 budget; posted months stay', () => {
    const cal = { '6614': [7000, 7000, 7000, 7000, 7000, 7000, 7000, 7000, 5243, 8704, 7000, 7000] as Months };
    const seller = { '12': [30663, 32297, 27851, 26301, 26656, 20251, 19465, 21877, 23136, 20639, 26772, 31881] as Months, 'loss': Array(12).fill(-1000) as Months };
    const yr = (t: number) => Array(12).fill(t / 12) as Months;
    const plan = { '6614': yr(90000), '6622': yr(60000), '6620': yr(150000), '5003': yr(-12000) };    // utilities: sewer 30%, water 20%
    const filled = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11];
    const f = sellerFillT12(cal, filled, seller, pc, plan);
    expect(f.dollars).toBe(true);
    expect(f.cal['6614'][0]).toBe(r2n(30663 * 0.3));
    expect(f.cal['6622'][0]).toBe(r2n(30663 * 0.2));                          // budgeted, never posted: still on the T12
    expect(f.cal['6614'][8]).toBe(5243);                                       // posted months untouched
    expect(f.cal['5003'][0]).toBe(-1000);                                      // contra lines keep their sign
    const util = (m: number) => ['6614', '6622', '6620'].reduce((a, gl) => a + f.cal[gl][m], 0);
    expect(util(0)).toBeCloseTo(30663, 0);                                     // the seller's utilities that month
    expect(f.shaped.sort()).toEqual(['12', 'loss']);
  });
  it('the split follows the 2026 budget month by month: snow only takes R&M dollars where the budget has snow', () => {
    const pc2 = (gl: string) => ({ '6934': '13', '6720': '13' } as Record<string, string>)[gl] || '';
    const snow = [1000, 1000, 500, 0, 0, 0, 0, 0, 0, 0, 500, 1000] as Months, other = Array(12).fill(1000) as Months;
    const f = sellerFillT12({}, [0, 6], { '13': Array(12).fill(4000) as Months }, pc2, { '6934': snow, '6720': other });
    expect(f.cal['6934'][0]).toBe(2000);                                       // January: half of R&M
    expect(f.cal['6934'][6]).toBe(0);                                          // July: no snow
    expect(f.cal['6720'][6]).toBe(4000);
  });
});

import { acqDelinquency } from '../shared/annual.js';
describe('a new acquisition\'s delinquency from what has posted (Troy 2026-11-13: "Not pulling any DQ ... collections is all in one month")', () => {
  const coaD = [{ code: '4994', pcode: '1' }, { code: '5003', pcode: 'loss' }, { code: '5031', pcode: '3' }, { code: '5035', pcode: '3' }, { code: '5036', pcode: '3' }, { code: '5110', pcode: '5' }, { code: '6309', pcode: '9' }]
    .map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
  const at = (vals: Record<number, number>) => Array.from({ length: 12 }, (_, i) => vals[i] || 0) as Months;
  // CWND: Sep / Oct 2026 posted
  const actual = { '4994': at({ 8: 430000, 9: 430000 }), '5003': at({ 8: -26000, 9: -26000 }), '5031': at({ 8: -15487, 9: -12149 }), '5035': at({ 8: -6371, 9: -7125 }), '5036': at({ 8: 263, 9: 4806 }) };
  const ln = (gl: string, months: Months, driver: any = { method: 'manual' }): BudgetLine => ({ gl_code: gl, months, driver, override: false, note: '' });
  const lines = () => [ln('4994', Array(12).fill(432000) as Months), ln('5003', Array(12).fill(-26000) as Months), ln('5031', Array(12).fill(-14000) as Months),
    ln('5035', zero12(), { method: 'pctGpr', acq: {} }), ln('5036', at({ 0: 2676 }), { method: 'collections', pct: 0.6, startDq: 7125, acq: {} }), ln('5110', at({ 0: 1379, 1: 2646 }), { method: 'badDebtRecovery', pct: 0.59 }), ln('6309', zero12(), { method: 'collectionFee', pct: 0.5 })];
  it('DQ every month at the posted rate; collections follow the previous month at Oct ÷ Sep; recovery only on what stays uncollected', () => {
    const out = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 6000).map((l) => [l.gl_code, l]));
    const dq = out.get('5035')!.months, ppc = out.get('5036')!.months, rec = out.get('5110')!.months, fee = out.get('6309')!.months;
    const rate = (6371 + 7125) / (2 * 430000 - 2 * 26000 - 15487 - 12149);
    expect(dq[0]).toBeCloseTo(-rate * (432000 - 26000 - 14000), 0);                 // every month, not zero
    expect(dq.every((v) => v < 0)).toBe(true);
    const cr = (out.get('5036')!.driver as any).pct;
    expect(cr).toBeCloseTo(4806 / 6371, 4);                                           // October collected September
    expect(ppc[0]).toBeCloseTo(cr * 7125, 0);                                         // January collects October's delinquency
    expect(ppc[1]).toBeCloseTo(cr * Math.abs(dq[0]), 0);                              // every month on the month before
    expect(rec.reduce((a, v) => a + v, 0)).toBeCloseTo(6000, -1);                     // the plan's recovery, tied to bad debt
    expect(rec.some((v) => v > 0)).toBe(true);
    expect(fee.map((v) => Math.round(v))).toEqual(rec.map((v) => Math.round(v * 0.5)));
  });
  it('no bad debt (everything collected) = no recovery; nothing posted = lines left as they are; a typed line is never moved', () => {
    const allIn = { ...actual, '5036': at({ 8: 263, 9: 7000 }) };                     // Oct collected more than Sep's delinquency
    const out = new Map(acqDelinquency(lines(), coaD, allIn, [8, 9], 6000).map((l) => [l.gl_code, l]));
    expect((out.get('5036')!.driver as any).pct).toBe(1);
    expect(out.get('5110')!.months.every((v) => v === 0)).toBe(true);                 // collections cover the delinquency: no bad debt
    const same = lines();
    expect(acqDelinquency(same, coaD, actual, [], 6000)).toBe(same);
    const locked = lines(); locked[3] = { ...locked[3], override: true, months: Array(12).fill(-100) as Months };
    expect(new Map(acqDelinquency(locked, coaD, actual, [8, 9], 6000).map((l) => [l.gl_code, l])).get('5035')!.months[0]).toBe(-100);
  });
  it('typed rates win over the posted ones and the chain stays connected (Troy 2026-11-13: "Why cant I change CWND\'s DQ assumptions at all")', () => {
    const out = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 6000, { dqPct: 0.02, collectPct: 0.4, recoveryPct: 0.3, feePct: 0.25 }).map((l) => [l.gl_code, l]));
    const dq = out.get('5035')!.months, ppc = out.get('5036')!.months, rec = out.get('5110')!.months, fee = out.get('6309')!.months;
    expect((out.get('5035')!.driver as any).pct).toBe(-0.02);                        // typed as a positive %, still a loss
    expect((out.get('5035')!.driver as any).basis).toBe('typed');
    expect(dq[0]).toBeCloseTo(-0.02 * 432000, 0);                                     // a typed % is of GPR, as the box says
    expect((out.get('5036')!.driver as any).pct).toBe(0.4);
    expect(ppc[1]).toBeCloseTo(0.4 * Math.abs(dq[0]), 0);                              // still on the month before
    expect((out.get('5110')!.driver as any).pct).toBe(0.3);
    expect(rec.some((v) => v > 0)).toBe(true);
    expect(fee.map((v) => Math.round(v))).toEqual(rec.map((v) => Math.round(v * 0.25)));
    // a typed rate works with nothing posted yet
    const none = new Map(acqDelinquency(lines(), coaD, actual, [], 6000, { dqPct: 0.015 }).map((l) => [l.gl_code, l]));
    expect(none.get('5035')!.months[0]).toBeCloseTo(-0.015 * 432000, 0);
  });
});

import { uwDqBundle, fillCalMonths } from '../shared/annual.js';
describe('a new acquisition\'s CY budget reference carries the months before closing (Troy 2026-11-16: "Jan-Aug pulled into the 2026 budget comparison")', () => {
  it('months before the budget start come from the T12 by GL; the budget\'s own months stay; GLs only on one side are kept', () => {
    const at = (vals: Record<number, number>) => Array.from({ length: 12 }, (_, i) => vals[i] || 0) as Months;
    const bud = { '4994': at({ 8: 430000, 9: 431000, 10: 432000, 11: 433000 }), '6601': at({ 9: 500 }) };
    const t12 = { '4994': at({ 0: 410000, 7: 420000, 8: 999, 10: 1 }), '6116': at({ 0: 20000, 7: 20000 }) };
    const out = fillCalMonths(bud, t12, [0, 1, 2, 3, 4, 5, 6, 7]);
    expect(out['4994'][0]).toBe(410000);
    expect(out['4994'][7]).toBe(420000);
    expect(out['4994'][8]).toBe(430000);                                              // the budget's own month
    expect(out['4994'][10]).toBe(432000);
    expect(out['6116'][0]).toBe(20000);                                               // a GL only the T12 has
    expect(out['6116'][9]).toBe(0);
    expect(out['6601'][9]).toBe(500);
    expect(bud['4994'][0]).toBe(0);                                                   // the engine's own calendar untouched
  });
});
describe('a new acquisition\'s DQ defaults to the UW vacancy + DQ less the budget\'s vacancy (Troy 2026-11-16)', () => {
  const coaD = [{ code: '4994', pcode: '1' }, { code: '4996', pcode: '1' }, { code: '5003', pcode: 'loss' }, { code: '5031', pcode: '3' }, { code: '5035', pcode: '3' }, { code: '5036', pcode: '3' }, { code: '5110', pcode: '5' }, { code: '6309', pcode: '9' }]
    .map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
  const at = (vals: Record<number, number>) => Array.from({ length: 12 }, (_, i) => vals[i] || 0) as Months;
  const actual = { '4994': at({ 8: 430000, 9: 430000 }), '5031': at({ 8: -15487, 9: -12149 }), '5035': at({ 8: -6371, 9: -7125 }), '5036': at({ 8: 263, 9: 4806 }) };
  const ln = (gl: string, months: Months, driver: any = { method: 'manual' }): BudgetLine => ({ gl_code: gl, months, driver, override: false, note: '' });
  // GPR 400k + HAP 20k a month; vacancy 4% of that
  const lines = () => [ln('4994', Array(12).fill(400000) as Months), ln('4996', Array(12).fill(20000) as Months), ln('5003', Array(12).fill(-26000) as Months),
    ln('5031', Array(12).fill(-16800) as Months), ln('5035', zero12(), { method: 'pctGpr', acq: {} }), ln('5036', zero12(), { method: 'collections', pct: 0.6, acq: {} })];
  it('the UW share blends Year 1 and Year 2 by the months in each (basis first, else category 3 / GPR)', () => {
    const uw = { y1: { '1': 1000000, '3': -60000 }, years: { y2: { '1': 1030000, '3': -51500 } } };
    expect(uwDqBundle(uw, 12)!.pct).toBeCloseTo(0.06, 6);
    expect(uwDqBundle(uw, 0)!.pct).toBeCloseTo(0.05, 6);
    expect(uwDqBundle(uw, 3)!.pct).toBeCloseTo((3 * 0.06 + 9 * 0.05) / 12, 6);     // CWND-style: Jan–Mar in Year 1
    expect(uwDqBundle({ ...uw, basis: { '3': { y1: { kind: 'pctGpr', value: 0.055 }, y2: { kind: 'pctGpr', value: 0.05 } } } } as any, 6)!.pct).toBeCloseTo(0.0525, 6);
    expect(uwDqBundle({ y1: { '1': 1000000, '3': -50000 } }, 4)!.pct).toBeCloseTo(0.05, 6);   // no Year 2: Year 1 throughout
    expect(uwDqBundle({ y1: {} }, 4)).toBeNull();
  });
  it('5% UW less 4% vacancy = 1% DQ of GPR (HAP included) every month, and collections follow it every month', () => {
    const out = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 0, { uwBundle: { pct: 0.05, p1: 0.05, p2: 0.05, n1: 12 } }).map((l) => [l.gl_code, l]));
    const dq = out.get('5035')!.months, ppc = out.get('5036')!.months;
    expect(dq.every((v) => Math.abs(v + 4200) < 0.01)).toBe(true);                  // 1% × 420,000
    expect((out.get('5035')!.driver as any)).toMatchObject({ basis: 'uw', of: 'gpr', vac: 0.04, pct: -0.01 });
    expect(ppc.slice(1).every((v) => v > 0)).toBe(true);                             // not only January
    expect(ppc[1]).toBeCloseTo((4806 / 6371) * 4200, 0);
  });
  it('a typed % wins over the UW default; vacancy at or above the UW share = no DQ', () => {
    const typed = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 0, { dqPct: 0.02, uwBundle: { pct: 0.05, p1: 0.05, p2: 0.05, n1: 12 } }).map((l) => [l.gl_code, l]));
    expect(typed.get('5035')!.months[0]).toBeCloseTo(-0.02 * 420000, 0);
    expect((typed.get('5035')!.driver as any).basis).toBe('typed');
    const high = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 0, { uwBundle: { pct: 0.03, p1: 0.03, p2: 0.03, n1: 12 } }).map((l) => [l.gl_code, l]));
    expect(high.get('5035')!.months.every((v) => v === 0)).toBe(true);
  });
});

import { taxAccrual, taxYearBase } from '../shared/annual.js';
describe('RE tax accrual (Troy 2026-11-13: "revisit taxes as a whole for all formats")', () => {
  const T = (m: number[]) => m as unknown as Months;
  it('the most recent month that repeats: a step-up mid-year, a true-up month skipped, nothing steady = null', () => {
    // WYND: Nov-Dec 27,424, Jan-Mar 33,149, Apr-Oct 41,728 (calendar order, last posted = Oct)
    expect(taxAccrual(T([33149, 33149, 33149, 41728, 41728, 41728, 41728, 41728, 41728, 41728, 27424, 27424]), 10)).toBe(41728);
    // CWND (seller months before closing): Sep / Oct posted 32,976; the seller's December true-up never counts
    expect(taxAccrual(T([25925, 25925, 25925, 17713, 23872, 23872, 30922, 30922, 32976, 32976, 30922, -45255]), 10)).toBe(32976);
    // a true-up in the last month: the month before it that repeats
    expect(taxAccrual(T([500, 500, 500, 500, 500, 500, 500, 500, 500, 2400, 500, 500]), 10)).toBe(500);
    expect(taxAccrual(T([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 10)).toBeNull();
  });
  it('the year\'s cost: a January step = accrual × 12; a mid-year catch-up keeps what was booked; an acquisition = accrual × 12', () => {
    // CLND: 42,020 from January
    expect(taxYearBase(T([42020, 42020, 42020, 42020, 42020, 42020, 42020, 42020, 42020, 42020, 33931, 33931]), 10, 42020, true)).toBe(504240);
    // WYND: Jan–Mar 33,149, Apr–Oct 41,728 → 474,999 (not 41,728 × 12 = 500,736)
    expect(taxYearBase(T([33149, 33149, 33149, 41728, 41728, 41728, 41728, 41728, 41728, 41728, 27424, 27424]), 10, 41728, true)).toBe(474999);
    // CWND: Jan–Aug are the seller's: the accrual × 12
    expect(taxYearBase(T([25925, 25925, 25925, 17713, 23872, 23872, 30922, 30922, 32976, 32976, 30922, -45255]), 10, 32976, false)).toBe(395712);
  });
});

import { reTaxFromInputs, RE_TAX_INPUTS } from '../shared/annual.js';
describe('RE tax from the bill (change spec 2026-11-13 §2: "when two methods disagree, the more conservative (higher) one wins")', () => {
  // the spec's Expected table, rounded to the dollar
  const expected: Record<string, [string, number]> = {
    clnd: ['A', 536670], spnd: ['A', 232151], tcnd: ['A', 184788], tpnd: ['A', 158622], wynd: ['A', 524771], bcnd: ['A', 499991],
    ecnd: ['A', 196896], fhnd: ['B', 350131], phnd: ['B', 179278], cwnd: ['UW', 417083], lhnd: ['UW', 218612], drnd: ['UW', 336259],
  };
  it('every site lands on the Expected table within $5, on the branch it says', () => {
    let total = 0;
    for (const [site, [branch, tax]] of Object.entries(expected)) {
      const r = reTaxFromInputs(RE_TAX_INPUTS[site])!;
      expect(r.branch, site).toBe(branch);
      expect(Math.abs(r.tax - tax), `${site} ${r.tax}`).toBeLessThanOrEqual(5);
      total += r.tax;
    }
    expect(Math.abs(total - 3835252)).toBeLessThanOrEqual(12);
  });
  it('branch B is the sale reassessed at 90.5% on the 2025 ad valorem rate less 5%, plus specials, × 1.03; the higher of A and B wins', () => {
    const f = reTaxFromInputs(RE_TAX_INPUTS.fhnd)!;
    expect(f.b! / 1.03).toBeCloseTo(38750000 * 0.905 * (302504 / 30135760) * 0.95 + 5513, 0);   // 339,933 before growth
    expect(f.a!).toBeCloseTo(325756 * 1.03, 0);
    expect(f.tax).toBe(f.b);
    // TPND: the MF share of the whole property's A
    expect(reTaxFromInputs(RE_TAX_INPUTS.tpnd)!.tax).toBeCloseTo(261507 * 1.03 * (157006 / 266609), 0);
    // no Riley estimate given: bill2025 × value2026 / value2025
    expect(reTaxFromInputs({ year: 2027, saleOnRoll: true, bill2025: 100, value2025: 1000, value2026: 1100 })!.tax).toBeCloseTo(113.3, 2);
  });
  it('the ND East stress case is stored, never applied; nothing to price = null (the accrual rule stays)', () => {
    expect(reTaxFromInputs(RE_TAX_INPUTS.cwnd)!.tax).toBe(417083);
    expect(RE_TAX_INPUTS.cwnd.stress).toBe(509645);
    expect(reTaxFromInputs({ year: 2027, saleOnRoll: true })).toBeNull();
    expect(reTaxFromInputs(null)).toBeNull();
  });
});

describe('first-year management fee (change spec 2026-11-13 §3)', () => {
  it('FHND / PHND: closed 4/16/2026 → 3% on income Apr-26..Mar-27 = fees billed Jan–Apr 2027, then 4%', () => {
    const r = mgmtFeeRates(2027, 1, 0.04, { pct: 0.03, start: '2026-04' });
    expect(r.rates).toEqual([0.03, 0.03, 0.03, 0.03, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04]);
    expect(r.firstMonths).toBe(4);
    expect(r.through).toBe('Mar 2027');
  });
  it('ND East: closed 8/11/2026 → 3% on income Aug-26..Jul-27 = fees billed Jan–Aug 2027, then 4% (Sep = 4% × August income)', () => {
    const r = mgmtFeeRates(2027, 1, 0.04, { pct: 0.03, start: '2026-08' });
    expect(r.rates.slice(0, 8)).toEqual(Array(8).fill(0.03));
    expect(r.rates.slice(8)).toEqual([0.04, 0.04, 0.04, 0.04]);
    expect(r.through).toBe('Jul 2027');
  });
  it('the same rate for both = no first-year step (why FHND / PHND never got one: their acquisition rate equals the regular one)', () => {
    expect(mgmtFeeRates(2027, 1, 0.03, { pct: 0.03, start: '2026-04' }).firstMonths).toBe(0);
  });
});

import { reshapeToCurve, perOccupiedMonths } from '../shared/annual.js';
describe('months from another property\'s curve (change spec 2026-11-13 §4: "curve, not value")', () => {
  // ECND's 6604 share from the 11/13 draft (%), Jan..Dec
  const ecnd6604 = [20.1, 12.3, 8.4, 10.7, 8.7, 9.0, 4.6, 2.2, 3.7, 3.4, 8.4, 8.4] as Months;
  it('the year total is unchanged, every month follows the donor share, December takes the rounding', () => {
    const own = Array(12).fill(1000.37) as Months;                          // a flat line, 12,004.44 for the year
    const out = reshapeToCurve(own, ecnd6604, 1)!;
    expect(out.reduce((a, v) => a + v, 0)).toBeCloseTo(12004.44, 2);
    const tot = ecnd6604.reduce((a, v) => a + v, 0);
    expect(out[0]).toBeCloseTo(12004.44 * 20.1 / tot, 1);                    // January = 20.1% of the pooled curve
    expect(out[7]).toBeCloseTo(12004.44 * 2.2 / tot, 1);
    // MROUND: every month but December on the multiple; December absorbs the rest so the year is exact
    const m5 = reshapeToCurve(own, ecnd6604, 1, 5)!;
    for (let i = 0; i < 11; i++) expect(m5[i] % 5).toBe(0);
    expect(m5.reduce((a, v) => a + v, 0)).toBeCloseTo(12004.44, 2);
    // a donor with nothing posted: nothing to shape with
    expect(reshapeToCurve(own, zero12(), 1)).toBeNull();
  });
  it('the engine re-spreads the line after its formula, and leaves a locked line alone', () => {
    const actual = synthetic();
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
    const plain = L(generateAnnualLines(coaList, inputs, src), '6604');
    const shaped = L(generateAnnualLines(coaList, inputs, { ...src, shapeGl: { '6604': { code: 'ECND', months: ecnd6604 } } }), '6604');
    expect(sum(shaped.months)).toBeCloseTo(sum(plain.months), 2);
    expect((shaped.driver as any).shapeFrom).toBe('ECND');
    expect(shaped.months[0]).toBeGreaterThan(shaped.months[7]);              // January above August on the ECND curve
  });
});
describe('per occupied unit (change spec 2026-11-13 §5.2: the pest fee at $5 × occupied units)', () => {
  it('rate × units × occupancy each month, × the flat-fee share where it converts with the package', () => {
    // BCND ≈ 5 × 558 × 12 × 0.955 = 31,973; ECND ≈ 5 × 360 × 12 × 0.96 = 20,736
    expect(perOccupiedMonths(5, 558, Array(12).fill(0.045) as Months).reduce((a, v) => a + v, 0)).toBeCloseTo(31973.4, 0);
    expect(perOccupiedMonths(5, 360, Array(12).fill(0.04) as Months).reduce((a, v) => a + v, 0)).toBeCloseTo(20736, 0);
    const half = perOccupiedMonths(5, 100, zero12(), Array(12).fill(0.5) as Months);
    expect(half[0]).toBe(250);
  });
});

import { scalePlanLines, taxFloor } from '../shared/annual.js';
describe('taxes never go down (Troy 2026-11-13: "Taxes should have a minimum 3% increase over T12. It should never decrease.")', () => {
  const ln = (gl: string, months: Months, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver: { method: 'baseline', reTax: { branch: 'A' } } as any, override: false, note: '', ...extra });
  const flat = (v: number) => Array(12).fill(v) as Months;
  // ECND: the bill rule came to 196,920 on a T12 of 245,737
  const t12 = { '6116': flat(245737 / 12), '6117': flat(100), '6113': zero12() };
  it('a tax line under the T12 x 1.03 is raised to it, flat stays flat, never under after rounding', () => {
    const out = taxFloor([ln('6116', flat(16410), { round: 5 })], t12)[0];
    expect(sum(out.months)).toBeGreaterThanOrEqual(245737 * 1.03 - 0.01);
    expect(sum(out.months) - 245737 * 1.03).toBeLessThan(12 * 5);
    expect(new Set(out.months).size).toBe(1);
    expect(out.months[0] % 5).toBe(0);
    expect((out.driver as any).taxFloor).toMatchObject({ t12: 245737, was: 196920, pct: 0.03 });
    expect((out.driver as any).reTax).toEqual({ branch: 'A' });                         // the formula's own driver kept
  });
  it('a shaped line keeps its pattern; lines at or above the floor, locked lines and lines with no T12 are left alone', () => {
    const shaped = taxFloor([ln('6117', [0, 0, 600, 0, 0, 0, 0, 0, 600, 0, 0, 0] as Months)], t12)[0];
    expect(shaped.months[2]).toBe(shaped.months[8]);
    expect(shaped.months[0]).toBe(0);
    expect(sum(shaped.months)).toBeCloseTo(1236, 1);
    const above = ln('6116', flat(30000));
    expect(taxFloor([above], t12)[0]).toBe(above);
    const locked = ln('6116', flat(100), { override: true });
    expect(taxFloor([locked], t12)[0].months[0]).toBe(100);
    const none = ln('6113', flat(10));
    expect(taxFloor([none], t12)[0]).toBe(none);
    expect(taxFloor([none], null)[0]).toBe(none);
  });
  it('a stale floor mark is dropped when the formula clears the floor on its own', () => {
    const was = ln('6116', flat(30000), { driver: { method: 'baseline', taxFloor: { t12: 1, floor: 1, was: 0 } } as any });
    expect((taxFloor([was], t12)[0].driver as any).taxFloor).toBeUndefined();
  });
});
describe('a category tied to UW on the acquisition plan (Troy 2026-11-13: "or tie any categories to UW")', () => {
  const coaT = [{ code: '6601', pcode: '13' }, { code: '6602', pcode: '13' }, { code: '6603', pcode: '13' }, { code: '6101', pcode: '9' }]
    .map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
  const pc = (gl: string) => String(coaT.find((a) => a.code === gl)?.pcode || '');
  const ln = (gl: string, v: number, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months: Array(12).fill(v) as Months, driver: { method: 'baseline' } as any, override: false, note: '', ...extra });
  const before = [ln('6601', 100), ln('6602', 50, { override: true }), ln('6603', 40, { driver: { method: 'contract' } as any }), ln('6101', 200)];
  const slice = new Map<string, Months>([['6601', Array(12).fill(120) as Months], ['6602', Array(12).fill(70) as Months], ['6603', Array(12).fill(60) as Months], ['6101', Array(12).fill(210) as Months]]);
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  it('only the tied category\'s plan lines move; locked, contract and other categories keep their numbers', () => {
    const laid = applyPlanSlice(before, coaT, slice, all, () => ({}));
    const out = new Map(scalePlanLines(before, laid, pc, { '13': 1.1 }).map((l) => [l.gl_code, l]));
    expect(out.get('6601')!.months[0]).toBe(132);                                       // 120 on the plan × 1.1
    expect((out.get('6601')!.driver as any).acq.tie).toBe(1.1);
    expect(out.get('6602')!.months[0]).toBe(50);                                        // locked
    expect(out.get('6603')!.months[0]).toBe(40);                                        // contract
    expect(out.get('6101')!.months[0]).toBe(210);                                       // another category: plan level
    expect(scalePlanLines(before, laid, pc, {})).toBe(laid);
  });
  it('a line off the plan (skipped by the overlay) is never scaled', () => {
    const laid = applyPlanSlice(before, coaT, slice, all, () => ({}), new Set(['6601']));
    const out = new Map(scalePlanLines(before, laid, pc, { '13': 2 }).map((l) => [l.gl_code, l]));
    expect(out.get('6601')!.months[0]).toBe(100);
  });
});

import { mgmtFeeOnIncome } from '../shared/annual.js';
describe('the fee on the final prior-month income (Troy 2026-11-16: "Management fee needs to be adjusted to prior month income")', () => {
  const coaF = [{ code: '4994', pcode: '1' }, { code: '5035', pcode: '3' }, { code: '6112', pcode: '7' }]
    .map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
  void coaF;
  const ln = (gl: string, months: Months, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' } as any, override: false, note: '', ...extra });
  const inc = Array.from({ length: 12 }, (_, i) => 100000 + i * 1000) as Months;
  const fee = (extra: Partial<BudgetLine> = {}) => ln('6112', Array(12).fill(1) as Months, { driver: { method: 'mgmtPct', pct: 0.04, priorMonth: true } as any, ...extra });
  it('each month = its rate x the month before\'s income; the first month on the CY budget\'s December', () => {
    const out = mgmtFeeOnIncome([ln('4994', inc), fee()], Array(12).fill(0.04), 98000).find((l) => l.gl_code === '6112')!;
    expect(out.months[0]).toBe(3920);                                                 // 4% of December's 98,000
    expect(out.months[1]).toBe(4000);                                                 // 4% of January's 100,000
    expect(out.months[11]).toBe(Math.round(0.04 * 110000));
  });
  it('a first-year rate per month, a standing MROUND, no December = its own January; locked or non-% fees untouched', () => {
    const rates = [0.03, 0.03, 0.03, ...Array(9).fill(0.04)];
    const out = mgmtFeeOnIncome([ln('4994', inc), fee({ round: 50 })], rates, null).find((l) => l.gl_code === '6112')!;
    expect(out.months[0]).toBe(3000);                                                 // 3% of its own 100,000
    expect(out.months[3]).toBe(Math.round(0.04 * 102000 / 50) * 50);
    const locked = [ln('4994', inc), fee({ override: true })];
    expect(mgmtFeeOnIncome(locked, rates, null)).toBe(locked);
    const flat = [ln('4994', inc), ln('6112', Array(12).fill(5) as Months)];
    expect(mgmtFeeOnIncome(flat, rates, null)).toBe(flat);
  });
  it('keeps the journal split and the companion income (TPND: without them the rebuilt fee was the full 8.44%)', () => {
    const split = fee({ driver: { method: 'mgmtPct', pct: 0.04, priorMonth: true, allocOut: { to: 'tpndc', pct: 0.4111, gross: 0, out: 0 }, feeExtra: Array(12).fill(120000) } as any });
    const out = mgmtFeeOnIncome([ln('4994', inc), split], Array(12).fill(0.04), 98000).find((l) => l.gl_code === '6112')!;
    expect(out.months[0]).toBeCloseTo(Math.round(0.04 * (98000 + 120000)) * (1 - 0.4111), 2);
    expect(out.months[1]).toBeCloseTo(Math.round(0.04 * (100000 + 120000)) * (1 - 0.4111), 2);
    expect((out.driver as any).allocOut.out).toBeCloseTo(sum(out.months) / (1 - 0.4111) * 0.4111, 0);
  });
});

describe('a new acquisition\'s collection rate with nothing collected since closing (Troy 2026-11-16: "NRND now just has 1.7% DQ w no budgeted collections")', () => {
  const coaD = [{ code: '4994', pcode: '1' }, { code: '5031', pcode: '3' }, { code: '5035', pcode: '3' }, { code: '5036', pcode: '3' }]
    .map((a) => ({ ...a, name: a.code, kind: 'detail', curve: 'flat', active: true })) as unknown as CoaAccount[];
  const at = (vals: Record<number, number>) => Array.from({ length: 12 }, (_, i) => vals[i] || 0) as Months;
  const ln = (gl: string, months: Months, driver: any = { method: 'manual' }): BudgetLine => ({ gl_code: gl, months, driver, override: false, note: '' });
  const lines = () => [ln('4994', Array(12).fill(100000) as Months), ln('5031', Array(12).fill(-3000) as Months), ln('5035', zero12(), { method: 'pctGpr', acq: {} }), ln('5036', zero12(), { method: 'collections', acq: {} })];
  const ub = { uwBundle: { pct: 0.047, p1: 0.047, p2: 0.047, n1: 12 } };
  it('posted months with no DQ and no collections: the T12 rate (seller months included), then the plan\'s', () => {
    // seller months Jan-Aug carry DQ and collections; Sep / Oct posted nothing in 5035 / 5036
    const actual = { '4994': at({ 8: 100000, 9: 100000 }), '5035': at({ 0: -2000, 1: -2000, 2: -2000 }), '5036': at({ 1: 1500, 2: 1500, 3: 1500 }) };
    const out = new Map(acqDelinquency(lines(), coaD, actual, [8, 9], 0, ub).map((l) => [l.gl_code, l]));
    const d = out.get('5036')!.driver as any;
    expect(d.basis).toBe('t12');
    expect(d.pct).toBe(0.75);
    expect(out.get('5036')!.months.slice(1).every((v) => v > 0)).toBe(true);        // collections every month
    expect(out.get('5036')!.months[0]).toBeCloseTo(0.75 * Math.abs(out.get('5035')!.months[0]), 0);   // January on the budget's own DQ
    const none = { '4994': at({ 8: 100000, 9: 100000 }) };
    const plan = new Map(acqDelinquency(lines(), coaD, none, [8, 9], 0, { ...ub, planCollect: 0.6 }).map((l) => [l.gl_code, l]));
    expect((plan.get('5036')!.driver as any)).toMatchObject({ basis: 'plan', pct: 0.6 });
    const nothing = new Map(acqDelinquency(lines(), coaD, none, [8, 9], 0, ub).map((l) => [l.gl_code, l]));
    expect((nothing.get('5036')!.driver as any).basis).toBe('none');
  });
});

import { vacancyMonthOverride } from '../shared/annual.js';
describe('a vacancy % typed for a month overrides the formula (Troy 2026-11-16: "I would like an option to input a % for any given month")', () => {
  const pc = (gl: string) => (gl === '4994' || gl === '4996' ? '1' : gl === '5031' ? '3' : '');
  const ln = (gl: string, months: Months, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver: { method: 'vacancy', avg: 0.05 } as any, override: false, note: '', ...extra });
  const base = () => [ln('4994', Array(12).fill(95000) as Months, { driver: { method: 'manual' } as any }), ln('4996', Array(12).fill(5000) as Months, { driver: { method: 'manual' } as any }), ln('5031', Array(12).fill(-5000) as Months)];
  it('only the typed months move, to % x GPR (HAP included); the rest stay as built', () => {
    const pcts: (number | null)[] = Array(12).fill(null); pcts[2] = 0.03; pcts[7] = 0.065;
    const v = vacancyMonthOverride(base(), pc, pcts).find((l) => l.gl_code === '5031')!;
    expect(v.months[2]).toBe(-3000);
    expect(v.months[7]).toBe(-6500);
    expect(v.months[0]).toBe(-5000);
    expect((v.driver as any).vacMonths).toEqual({ 2: 0.03, 7: 0.065 });
    expect((v.driver as any).method).toBe('vacancy');                                 // the formula stays the line's formula
  });
  it('wins on a hand-typed line too (that month leaves the hard list); nothing typed = the lines as they were', () => {
    const ls = base(); ls[2] = { ...ls[2], override: true, driver: { method: 'vacancy', revised: true, hard: [2, 3] } as any };
    const pcts: (number | null)[] = Array(12).fill(null); pcts[2] = 0.04;
    const v = vacancyMonthOverride(ls, pc, pcts).find((l) => l.gl_code === '5031')!;
    expect(v.months[2]).toBe(-4000);
    expect((v.driver as any).hard).toEqual([3]);
    const same = base();
    expect(vacancyMonthOverride(same, pc, null)).toBe(same);
    expect(vacancyMonthOverride(same, pc, Array(12).fill(null))).toBe(same);
  });
});

import { fillDeadMonths, capUtilityRecovery } from '../shared/annual.js';
describe('no $0 month on a line that posts every month (Troy 2026-11-16, audit rule 7)', () => {
  const pcode: Record<string, string> = { '6604': '12', '6606': '12', '6802': '13', '6112': '7', '5110': '5' };
  const at = (vals: Record<number, number>) => Array.from({ length: 12 }, (_, i) => vals[i] || 0) as Months;
  const ln = (gl: string, months: Months, driver: any = { method: 'baseline', shape: 'actual' }, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months, driver, override: false, note: '', ...extra });
  // RRND-like: closed in September; Sep / Oct posted; the T12's Nov–Aug are filled from the seller's categories
  const posted = { '6604': at({ 0: 2000, 1: 1900, 2: 1500, 3: 1200, 4: 900, 5: 800, 6: 800, 7: 800, 8: 900, 9: 1100, 10: 1500, 11: 1900 }), '6606': at({ 8: 700, 9: 960 }), '6802': at({ 8: 4000 }) };
  const opts = { posted, liveIdx: [8, 9], filledIdx: [0, 1, 2, 3, 4, 5, 6, 7, 10, 11], pcodeOf: (gl: string) => pcode[gl] || '', curveOf: () => null };
  const elec = () => ln('6604', posted['6604'].map((v) => v * 1.05) as Months);
  it('electric-vacants: the missing months filled on electric-common\'s pattern at its own level', () => {
    const out = new Map(fillDeadMonths([elec(), ln('6606', at({ 8: 735, 9: 1008 }))], opts).map((l) => [l.gl_code, l]));
    const v = out.get('6606')!.months;
    expect(v.every((x) => x > 0)).toBe(true);                                          // never $0
    expect(v[8]).toBe(735); expect(v[9]).toBe(1008);                                   // its own months stay
    const level = (735 + 1008) / (900 * 1.05 + 1100 * 1.05);
    expect(v[0]).toBeCloseTo(level * 2000 * 1.05, 0);                                 // January on electric-common's January
    expect(v[0]).toBeGreaterThan(v[6]);                                               // winter vacants draw the most
    expect((out.get('6606')!.driver as any).deadFill).toMatchObject({ from: '6604', keptTotal: false });
  });
  it('a plan line keeps its year total; one-off, locked and whole-year-zero lines and a mature budget are left alone', () => {
    const plan = ln('6606', at({ 8: 1000, 9: 1000 }), { method: 'manual', acq: {} });
    plan.driver = { method: 'baseline', acq: {} } as any;
    const p = fillDeadMonths([elec(), plan], opts).find((l) => l.gl_code === '6606')!;
    expect(sum(p.months)).toBeCloseTo(2000, 0);
    expect(p.months.every((x) => x > 0)).toBe(true);
    const oneOff = ln('6802', at({ 8: 4200 }));                                        // concrete: posted once, not recurring
    expect(fillDeadMonths([oneOff], opts)[0]).toBe(oneOff);
    const locked = ln('6606', at({ 8: 735 }), undefined, { override: true });
    expect(fillDeadMonths([locked], opts)[0]).toBe(locked);
    const zero = ln('6606', zero12());
    expect(fillDeadMonths([zero], opts)[0]).toBe(zero);
    const mature = [elec(), ln('6606', at({ 8: 735, 9: 1008 }))];
    expect(fillDeadMonths(mature, { ...opts, filledIdx: [] })).toBe(mature);
  });
});

describe('utility recovery by group, never over 100% (Troy 2026-11-16, audit rule 1)', () => {
  const flat = (v: number) => Array(12).fill(v) as Months;
  const ln = (gl: string, v: number, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: gl, months: flat(v), driver: { method: 'baseline', acq: {} } as any, override: false, note: '', ...extra });
  // RRND-like: water 90%, trash 300% (never capped), gas group 52.9%, sewer 105.8%
  const lines = () => [ln('6622', 2000), ln('5174', 1800), ln('6620', 1100), ln('5169', 3300), ln('6608', 1000), ln('6604', 600), ln('6606', 100), ln('5171', 900), ln('6614', 1925), ln('5167', 2036.65)];
  it('a group over 100% is reset to 90% of its expense; the rest are untouched; trash is in no group (Kara 2026-11-23)', () => {
    const r = capUtilityRecovery(lines());
    const g = Object.fromEntries(r.groups.map((x) => [x.key, x]));
    expect(g.sewer.reset).toBe(true);
    expect(g.sewer.ratio).toBeCloseTo(1.058, 3);
    expect(g.water.reset).toBe(false); expect(g.trash).toBeUndefined(); expect(g.gas.reset).toBe(false);
    expect(g.all.reset).toBe(false);                                                   // trash's margin is not in "all" either
    const sewer = r.lines.find((l) => l.gl_code === '5167')!;
    expect(sum(sewer.months)).toBeCloseTo(0.9 * 1925 * 12, 0);
    expect((sewer.driver as any).recoveryCap).toMatchObject({ group: 'sewer', to: 0.9 });
    expect(r.lines.find((l) => l.gl_code === '5174')!.months[0]).toBe(1800);
    expect(r.lines.find((l) => l.gl_code === '5169')!.months[0]).toBe(3300);           // trash income kept at 300%
  });
  it('a typed recovery target sets the group to that share of its expense, above 90% included (Kara 2026-11-23)', () => {
    const r = capUtilityRecovery(lines(), { targets: { sewer: 0.95, water: 0.95 } });
    const sewer = r.lines.find((l) => l.gl_code === '5167')!, water = r.lines.find((l) => l.gl_code === '5174')!;
    expect(sum(sewer.months)).toBeCloseTo(0.95 * 1925 * 12, 0);                        // down from 105.8% to 95%, not 90%
    expect(sum(water.months)).toBeCloseTo(0.95 * 2000 * 12, 0);                        // up from 90% to 95%
    expect((sewer.driver as any).recoveryTarget).toMatchObject({ group: 'sewer', to: 0.95 });
    expect((sewer.driver as any).recoveryCap).toBeUndefined();
    expect(r.groups.find((x) => x.key === 'water')!.target).toBe(0.95);
    // a target above 100% is honoured too (the site is allowed to bill more than the bill); no target = the old reset
    expect(sum(capUtilityRecovery(lines(), { targets: { sewer: 1.1 } }).lines.find((l) => l.gl_code === '5167')!.months)).toBeCloseTo(1.1 * 1925 * 12, 0);
    expect(sum(capUtilityRecovery(lines(), { targets: { water: null } }).lines.find((l) => l.gl_code === '5167')!.months)).toBeCloseTo(0.9 * 1925 * 12, 0);
  });
  it('a locked reimbursement is never moved; no expense = no test', () => {
    const ls = lines().map((l) => (l.gl_code === '5167' ? { ...l, override: true } : l));
    const r = capUtilityRecovery(ls);
    expect(r.groups.find((x) => x.key === 'sewer')!.locked).toBe(true);
    expect(r.lines.find((l) => l.gl_code === '5167')!.months[0]).toBe(2036.65);
    expect(capUtilityRecovery([ln('5167', 500)]).groups.find((x) => x.key === 'sewer')!.ratio).toBeNull();
  });
});

describe('flat-fee properties: one recovery group, trash and pest left out (Troy 2026-11-16)', () => {
  const flat = (v: number) => Array(12).fill(v) as Months;
  const ln = (gl: string, v: number): BudgetLine => ({ gl_code: gl, months: flat(v), driver: { method: 'flatFee' } as any, override: false, note: '' });
  it('trash and pest may earn a margin; the bundled util reim is tested against the remaining utilities together', () => {
    // 5170 bundles water / sewer / gas: 4,300 against 2,000 + 1,500 + 800 = 4,300 (100%); trash reim far above trash expense
    const ok = capUtilityRecovery([ln('5170', 4300), ln('6622', 2000), ln('6614', 1500), ln('6608', 800), ln('5169', 3000), ln('6620', 1000), ln('5158', 900)], { flatFee: true });
    expect(ok.groups).toHaveLength(1);
    expect(ok.groups[0].reset).toBe(false);
    expect(ok.lines.find((l) => l.gl_code === '5169')!.months[0]).toBe(3000);       // trash untouched at 300%
    const over = capUtilityRecovery([ln('5170', 5000), ln('6622', 2000), ln('6614', 1500), ln('6608', 800), ln('5169', 3000), ln('6620', 1000)], { flatFee: true });
    expect(sum(over.lines.find((l) => l.gl_code === '5170')!.months)).toBeCloseTo(0.9 * 4300 * 12, 0);
    expect(over.lines.find((l) => l.gl_code === '5169')!.months[0]).toBe(3000);
  });
});

import { applyShapeFrom } from '../shared/annual.js';
describe('another property\'s curve on every formula (Troy 2026-11-17: "Half the formulas break it")', () => {
  const curve = [12, 11, 10, 8, 6, 5, 5, 5, 6, 8, 10, 14] as Months;               // winter-heavy donor (sums to 100)
  const sg = { '6604': { code: 'ECND', months: curve } };
  const ln = (driver: any, extra: Partial<BudgetLine> = {}): BudgetLine => ({ gl_code: '6604', months: Array(12).fill(1000) as Months, driver, override: false, note: '', ...extra });
  it('a formula line keeps its total on the curve; a locked line keeps its typed months and spreads the rest', () => {
    const f = applyShapeFrom([ln({ method: 'baseline', shape: 'flat' })], sg, 1)[0];
    expect(sum(f.months)).toBeCloseTo(12000, 2);
    expect(f.months[0]).toBeCloseTo(1440, 0);                                         // 12% of the year in January
    expect((f.driver as any).shapeFrom).toBe('ECND');
    const typed = applyShapeFrom([ln({ method: 'baseline', revised: true, hard: [6] }, { override: true, months: [1000, 1000, 1000, 1000, 1000, 1000, 2500, 1000, 1000, 1000, 1000, 1000] as Months })], sg, 1)[0];
    expect(typed.months[6]).toBe(2500);                                               // the typed July stays
    expect(sum(typed.months)).toBeCloseTo(13500, 2);
    expect(typed.months[0]).toBeGreaterThan(typed.months[5]);                         // the rest follows the curve
    const smooth = applyShapeFrom([ln({ method: 'baseline', smooth: { passes: 1 } }, { override: true })], sg, 1)[0];
    expect((smooth.driver as any).shapeFrom).toBe('ECND');
  });
  it('left alone: a locked line with no record of what was typed, contracts, the chain, a quarter shift', () => {
    for (const l of [ln({ method: 'baseline' }, { override: true }), ln({ method: 'contract' }), ln({ method: 'collections' }), ln({ method: 'baseline', qShift: { targets: [] } })]) {
      expect(applyShapeFrom([l], sg, 1)[0]).toBe(l);
    }
  });
  it('a formula set carries the curve picks and gives them to the budget it is applied to', () => {
    const set = formulaSetFromBudget([ln({ method: 'baseline', shape: 'actual', pct: 0.03 })], { shapeFromGl: { '6604': ['ecnd'], '9999': ['ecnd'] } } as any);
    expect(set.shapeFromGl).toEqual({ '6604': ['ecnd'] });
    expect((applyFormulaSet({} as any, set, { id: 1, name: 'x' }) as any).shapeFromGl).toEqual({ '6604': ['ecnd'] });
    expect((applyFormulaSet({ shapeFromGl: { '6620': ['bcnd'] } } as any, { rules: {}, settings: {} }, { id: 2, name: 'y' }) as any).shapeFromGl).toEqual({ '6620': ['bcnd'] });
  });
});

describe('the borrowed curve fills only the months a newly bought property does not have (Troy 2026-11-17: "seasonality for the 7 months we do not have")', () => {
  const curve = [12, 11, 10, 8, 6, 5, 5, 5, 6, 8, 10, 14] as Months;
  const sg = { '6604': { code: 'ECND', months: curve } };
  // PHND-like: owned from May; Jan–Apr and Nov–Dec are fills at the summer average
  const own = [4, 5, 6, 7, 8, 9];
  const months = [800, 800, 800, 800, 600, 500, 500, 500, 600, 800, 800, 800] as Months;
  it('own months stay; the missing months follow the curve at the property\'s own level', () => {
    const out = applyShapeFrom([{ gl_code: '6604', months, driver: { method: 'baseline' } as any, override: false, note: '' }], sg, 1, { liveIdx: own })[0];
    expect(own.map((i) => out.months[i])).toEqual([600, 500, 500, 500, 600, 800]);
    const level = (600 + 500 + 500 + 500 + 600 + 800) / (6 + 5 + 5 + 5 + 6 + 8);
    expect(out.months[0]).toBeCloseTo(level * 12, 1);                                // a winter-sized January
    expect(out.months[11]).toBeCloseTo(level * 14, 1);
    expect((out.driver as any).shapeMissing).toEqual([0, 1, 2, 3, 10, 11]);
  });
  it('a full year of its own: the whole year re-spread as before', () => {
    const out = applyShapeFrom([{ gl_code: '6604', months, driver: { method: 'baseline' } as any, override: false, note: '' }], sg, 1, { liveIdx: null })[0];
    expect(sum(out.months)).toBeCloseTo(sum(months), 2);
    expect((out.driver as any).shapeMissing).toBeUndefined();
  });
});

describe('gutter contracts bill in March and November (Troy 2026-11-17: "March and November for gutters")', () => {
  it('spring goes to March, fall to November, whatever months were entered; other contracts untouched', () => {
    const spring = contractMonths({ vendor: "Ken's Gutters, spring", gl: '6808', kind: 'annual', amount: 4463, billMonth: 4 } as any, 0, 1);
    expect(spring[2]).toBe(4463); expect(spring[3]).toBe(0);
    const fall = contractMonths({ vendor: "Ken's Gutters, fall", gl: '6808', kind: 'annual', amount: 4463, billMonth: 10 } as any, 0, 1);
    expect(fall[10]).toBe(4463); expect(fall[9]).toBe(0);
    const both = contractMonths({ vendor: 'Gutter cleaning', gl: '6965', kind: 'monthly', per: 'total', amount: 9000, months: [4, 10] } as any, 0, 1);
    expect(both.map((v, i) => (v ? i + 1 : 0)).filter(Boolean)).toEqual([3, 11]);
    expect(both[2]).toBe(4500);
    const snow = contractMonths({ vendor: 'Snow removal', gl: '6818', kind: 'annual', amount: 1000, billMonth: 4 } as any, 0, 1);
    expect(snow[3]).toBe(1000);
  });
});

describe('formula sets carry everything a budget was built with (Troy 2026-11-18: CWND to RRND)', () => {
  const actual = { ...synthetic(), '6332': cal(Array(12).fill(400)), '6622': cal(Array(12).fill(3000)), '6920': cal(Array(12).fill(2000)) };
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  const base = defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10);
  const srcInputs: any = { ...base, rules: {}, baseline: { ...base.baseline!, glShape: { '6332': 'flat' as const }, glGrowth: { '6332': 0.04 } },
    vacancyPct: Array(12).fill(0.06), vacancyMonthPct: [null, 0.09, ...Array(10).fill(null)], pctGpr: { '5035': 0.012 }, collectPct: 0.4, recoveryPct: 0.2, collectionFeePct: 0.5, acqFit: 0.25,
    growthTargets: { noi: 0.02, '9': 0.01 } };
  const built = generateAnnualLines(coaList, srcInputs, src).map((l) => {
    if (l.gl_code === '6332') return { ...l, override: true, months: cal(Array(12).fill(410)), driver: { ...(l.driver as any), smooth: { passes: 1, mult: 5 } } };
    if (l.gl_code === '6622') return { ...l, override: true, driver: { method: 'wavg', pct: 0.03, mult: 0, srcType: 'comp', srcName: '6622 Minot', hard: [] } as any };
    if (l.gl_code === '6920') return { ...l, override: true, driver: { method: 'linkLine', src: '6622', srcName: 'x', weight: 0.5 } as any };
    return l;
  });
  const set = formulaSetFromBudget(built, srcInputs);

  it('a smoothed formula line keeps its formula AND its smoothing', () => {
    expect(set.rules['6332']).toMatchObject({ method: 'flatT12', factor: 0.04 });
    expect(set.lines?.['6332']).toEqual({ smooth: 1 });
    expect(set.row?.glGrowth?.['6332']).toBe(0.04);
  });
  it('row-tool lines and links to another GL travel as recipes (no months, no typed cells)', () => {
    expect(set.lines?.['6622']).toEqual({ recipe: { method: 'wavg', pct: 0.03, mult: 0, srcType: 'comp', srcName: '6622 Minot' } });
    expect(set.lines?.['6920']).toEqual({ link: { src: '6622', weight: 0.5, srcName: 'x' } });
    expect(set.rules['6622']).toBeUndefined();
  });
  it('a line typed over since is a hard code: nothing travels', () => {
    const typed = built.map((l) => (l.gl_code === '6622' ? { ...l, driver: { ...(l.driver as any), revised: true } } : l.gl_code === '6332' ? { ...l, driver: { ...(l.driver as any), hard: [3] } } : l));
    const s2 = formulaSetFromBudget(typed, srcInputs);
    expect(s2.lines?.['6622']).toBeUndefined();
    expect(s2.lines?.['6332']).toBeUndefined();
    expect(s2.rules['6332']).toBeUndefined();
  });
  it('vacancy, DQ, collections, recovery, fee, plan fit and targets travel and are applied', () => {
    expect(set.assume).toMatchObject({ pctGpr: { '5035': 0.012 }, collectPct: 0.4, recoveryPct: 0.2, collectionFeePct: 0.5, acqFit: 0.25, growthTargets: { noi: 0.02, '9': 0.01 } });
    const t: any = applyFormulaSet({ ...base, pctGpr: { '5002': 0.01 } } as any, set, { id: 1, name: 'CWND' });
    expect(t.vacancyPct[0]).toBe(0.06);
    expect(t.vacancyMonthPct[1]).toBe(0.09);
    expect(t.pctGpr).toEqual({ '5002': 0.01, '5035': 0.012 });
    expect([t.collectPct, t.recoveryPct, t.collectionFeePct, t.acqFit]).toEqual([0.4, 0.2, 0.5, 0.25]);
    const off: any = applyFormulaSet({ ...base } as any, set, { id: 1, name: 'CWND' }, { assume: false });
    expect(off.collectPct).toBe((base as any).collectPct);
    expect(off.pctGpr).toEqual(base.pctGpr);
  });
  it('formulaOverride: row tools, links, zeros and smoothed formula lines yes; hand-typed no', () => {
    const L0 = { gl_code: '6622', months: zero12(), override: true, note: '' } as any;
    expect(formulaOverride({ ...L0, driver: { method: 'wavg' } })).toBe(true);
    expect(formulaOverride({ ...L0, driver: { method: 'linkLine', src: '1' } })).toBe(true);
    expect(formulaOverride({ ...L0, driver: { method: 'baseline', smooth: { passes: 1 } } })).toBe(true);
    expect(formulaOverride({ ...L0, driver: { method: 'manual' } })).toBe(false);
    expect(formulaOverride({ ...L0, driver: { method: 'wavg', hard: [2] } })).toBe(false);
    expect(formulaOverride({ ...L0, driver: { method: 'smooth', passes: 1 } })).toBe(false);
    expect(formulaOverride({ ...L0, override: false, driver: { method: 'wavg' } })).toBe(false);
  });
  it("compare-card ties travel as tie keys, never as the source's factors", () => {
    expect(acqTieKeysOf({ ...base, acqTieKeys: { '9': 0.01, opex: 0 } } as any)).toEqual([{ key: '9', pct: 0.01 }, { key: 'opex', pct: 0 }]);
    const all = Object.fromEntries(['6', '8', '9', '10', '11', '12', '13', '14'].map((p) => [p, 0.97]));
    expect(acqTieKeysOf({ ...base, acqTie: { ...all, '3': 1.1 }, growthTargets: { opex: 0.01 } } as any)).toEqual([{ key: 'opex', pct: 0.01 }, { key: '3', pct: 0 }]);
    expect(acqTieKeysOf({ ...base, acqTie: { '9': 0.9, '11': 1 }, growthTargets: { '9': -0.02 } } as any)).toEqual([{ key: '9', pct: -0.02 }]);
    expect(acqTieKeysOf(base)).toEqual([]);
    expect(formulaSetFromBudget(built, { ...srcInputs, acqTieKeys: { '13': 0 } }).ties).toEqual([{ key: '13', pct: 0 }]);
  });
});

describe('corporate guidance lines stay off the acquisition plan (Troy 2026-11-18: accounting fees overwritten)', () => {
  const L = (gl: string, method: string, extra: Record<string, any> = {}) => ({ gl_code: gl, months: Array(12).fill(100) as Months, driver: { method }, override: false, note: '', ...extra } as any);
  it('corporate rates, BudgetSuggestions lines and template zero-outs are guidance; plan / formula lines are not', () => {
    expect(corpGuidanceLine(L('6102', 'suggested'))).toBe(true);        // accounting
    expect(corpGuidanceLine(L('6310', 'corpRate'))).toBe(true);         // IT allocations
    expect(corpGuidanceLine(L('6451', 'zero'))).toBe(true);             // folded into 6310
    expect(corpGuidanceLine(L('6720', 'zero'))).toBe(false);            // a zero-out on the row is not guidance
    expect(corpGuidanceLine(L('6702', 'baseline'))).toBe(false);
    expect(corpGuidanceLine(L('6102', 'suggested', { override: true }))).toBe(false);
  });
  it('insurance is guidance at a normal site; an elevated UW rate (CWND / RRND) stays on the plan', () => {
    expect(corpGuidanceLine(L('6108', 'corpRate'))).toBe(true);
    expect(corpGuidanceLine(L('6108', 'corpRate'), { elevatedInsurance: true })).toBe(false);
    expect(corpGuidanceLine(L('6310', 'corpRate'), { elevatedInsurance: true })).toBe(true);
  });
  it('on the skip list, the plan leaves the guidance months alone and lays over the rest', () => {
    const coaX = [{ code: '6102', pcode: '9', kind: 'detail' }, { code: '6702', pcode: '9', kind: 'detail' }] as any;
    const slice = new Map<string, Months>([['6102', Array(12).fill(900) as Months], ['6702', Array(12).fill(50) as Months]]);
    const ls = [L('6102', 'suggested'), L('6702', 'baseline')];
    const skip = new Set(ls.filter((l) => corpGuidanceLine(l)).map((l) => l.gl_code));
    const out = new Map(applyPlanSlice(ls, coaX, slice, [...Array(12).keys()], () => ({}), skip).map((l) => [l.gl_code, l]));
    expect(out.get('6102')!.months).toEqual(Array(12).fill(100));
    expect((out.get('6102')!.driver as any).acq).toBeUndefined();
    expect(out.get('6702')!.months).toEqual(Array(12).fill(50));
  });
});

import { kpis, companionNoiOf } from '../shared/domain.js';
describe('cash on cash with a companion NOI (Troy 2026-11-18: "TPND COC return needs to reflect commercial income")', () => {
  it('the companion NOI goes into cash on cash only; the property\'s own cash flow leaves it out', () => {
    const lines = new Map<string, Months>([['5101', Array(12).fill(10000) as Months], ['6302', Array(12).fill(4000) as Months]]);
    const own = kpis(lines, 1000000);
    const both = kpis(lines, 1000000, companionNoiOf({ allocOut: { to: 'tpndc', pct: 0.4111, gls: [], cocNoi: 100000 } }));
    expect(both.cashFlow).toBe(own.cashFlow);
    expect(both.companionNoi).toBe(100000);
    expect(both.coc!).toBeCloseTo(own.coc! + 0.1, 6);
    expect(companionNoiOf({})).toBe(0);
  });
});

import { spikeShare, retimeOnce, evenQuarters, smoothBills, timingFor, timingDefaultsFromRules, TIMING_DEFAULTS } from '../shared/annual.js';
describe('review-checklist defaults (Troy 2026-11-18: "If one time, I would like for it to say in which month")', () => {
  it('spikeShare: a once-a-year amount is all one-time, a steady line none of it', () => {
    expect(spikeShare([0, 0, 0, 0, 0, 0, 0, 0, 0, 1200, 0, 0])).toBe(1);
    expect(spikeShare(Array(12).fill(100))).toBe(0);
    expect(spikeShare([100, 100, 100, 100, 100, 100, 100, 100, 100, 700, 100, 100])).toBeCloseTo(600 / 1800, 6);
  });
  it('only the largest spike is one-time: a second event stays where it posted (Kara 2026-11-23, Aug / Dec parties)', () => {
    const m = [100, 100, 100, 100, 100, 100, 100, 400, 100, 100, 700, 100] as Months;   // August party, November gift cards
    expect(spikeShare(m)).toBeCloseTo(600 / 2100, 6);
    const out = retimeOnce(m, 11, 1, spikeShare(m))!;
    expect(out.months[7]).toBe(400);                  // August keeps its party
    expect(out.months[10]).toBe(700);
    expect(sum(out.months)).toBe(2100);
  });
  it('the timing defaults come from the region\'s review checklist (Kara 2026-11-23: KC months differ)', () => {
    const d = timingDefaultsFromRules([{ gl: '5178', kind: 'peak', month: 3 }, { gl: '6408', kind: 'quarterlySame' }, { gl: '6116', kind: 'pctOverT12' }]);
    expect(d).toEqual({ '5178': { kind: 'once', month: 3 }, '6408': { kind: 'quarters' } });
    expect(timingFor({}, '5178', d)).toEqual({ kind: 'once', month: 3 });
    expect(timingFor({}, '6324', d)).toBeNull();                               // no rule = no default in that region
    expect(timingFor({ timing: { '6324': { kind: 'once', month: 5 } } }, '6324', d)).toEqual({ kind: 'once', month: 5 });
    expect(timingDefaultsFromRules([])).toEqual(TIMING_DEFAULTS);
  });
  it('a formula picked on the row keeps its own months unless the month is typed for the line', () => {
    const actual = synthetic();
    actual['6324'] = [50, 50, 50, 900, 50, 50, 50, 50, 50, 50, 50, 50] as Months;   // dues posted in April
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
    const def = L(generateAnnualLines(coaList, inputs, src), '6324');
    expect((def.driver as any).timing).toMatchObject({ kind: 'once', month: 2 });              // the built-in default moves it to February
    const same = L(generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6324': 'actual' } } }, src), '6324');
    expect((same.driver as any).timing).toBeUndefined();                                       // "same month" picked on the row: April stays
    expect(same.months[3]).toBeGreaterThan(same.months[1]);
    const typed = L(generateAnnualLines(coaList, { ...inputs, timing: { '6324': { kind: 'once', month: 6 } }, baseline: { ...inputs.baseline!, glShape: { '6324': 'actual' } } }, src), '6324');
    expect((typed.driver as any).timing).toMatchObject({ kind: 'once', month: 6 });            // a month typed on the line still wins
    const region = L(generateAnnualLines(coaList, inputs, { ...src, timingDefaults: { '6324': { kind: 'once', month: 4 } } }), '6324');
    expect((region.driver as any).timing).toMatchObject({ kind: 'once', month: 4 });
  });
  it('retimeOnce: the one-time part lands in its month, the rest keeps its pattern, the total to the cent', () => {
    const m = [100, 100, 100, 100, 100, 100, 100, 100, 100, 700, 100, 100] as Months;   // calendar = budget (start Jan)
    const out = retimeOnce(m, 2, 1, spikeShare(m))!;
    expect(out.amount).toBe(600);
    expect(out.months[1]).toBe(700);                  // February: its 100 + the 600
    expect(out.months[9]).toBe(100);                  // October back to the run rate
    expect(sum(out.months)).toBe(1800);
    // a September-start budget: February is budget month 5
    expect(retimeOnce(m, 2, 9, 1)!.months[5]).toBe(1800);
  });
  it('evenQuarters: the same each calendar quarter, inside a quarter on the average pattern', () => {
    const m = [0, 0, 900, 0, 0, 300, 0, 0, 600, 0, 0, 200] as Months;
    const q = evenQuarters(m, 1)!;
    expect([0, 1, 2, 3].map((k) => q[k * 3] + q[k * 3 + 1] + q[k * 3 + 2])).toEqual([500, 500, 500, 500]);
    expect(q[2]).toBe(500); expect(q[0]).toBe(0);     // paid in the quarter's last month, as the history
  });
  it('smoothBills: a missed bill and the double one after it are spread back, total kept (GRKS sewer)', () => {
    // calendar months; the T12 runs Nov..Oct (last month 10): Nov missed, Dec came in double
    const cal = [4177, 4177, 4381, 4381, 4381, 4381, 4381, 4381, 4381, 4381, 0, 8708] as Months;
    const r = smoothBills(cal, 10, '6614')!;
    expect(r.cal[10]).toBe(4327);                       // Nov gets Dec's excess
    expect(r.cal[11]).toBe(4381);                       // Dec back to the usual bill
    expect(r.spread).toEqual([{ from: 12, to: [11], amount: 4327 }]);
    expect(r.filled).toEqual([]);
    expect(r.refill).toBe(0);
    expect(sum(r.cal)).toBe(sum(cal));
  });
  it('smoothBills: the catch-up looks back in TIME order, across the calendar year end', () => {
    // last month March: Apr..Mar. Jan missed, Feb double; Dec (time-before Jan) stays a normal bill
    const cal = [0, 200, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100] as Months;
    const r = smoothBills(cal, 3, '6622')!;
    expect(r.cal[0]).toBe(100); expect(r.cal[1]).toBe(100);
    expect(sum(r.cal)).toBe(1200);
  });
  it('smoothBills: a month nothing caught up is brought up from the other months (nothing added); a credit is netted; quarterly / clean lines untouched', () => {
    const cal = [100, 100, 100, 100, 100, 100, 100, 100, 0, 0, 120, 100] as Months;
    const miss = smoothBills(cal, 12, '6614')!;
    expect(miss.filled).toEqual([9, 10]);
    expect(miss.cal[8]).toBeGreaterThan(80);
    expect(miss.refill).toBe(200);                      // up to the typical $100 each, never the $110 average
    expect(sum(miss.cal)).toBe(sum(cal));               // no money added
    // CLND gas: a January refund bigger than the bill; January ends up near the months around it, not at $0
    const gas = [-2586, 4262, 4122, 3441, 2688, 2297, 2135, 1961, 2006, 2251, 1288, 2109] as Months;
    const cr = smoothBills(gas, 10, '6608')!;
    expect(cr.credits[0].at).toBe(1);
    expect(cr.filled).toEqual([1]);
    expect(cr.cal.every((v) => v >= 0)).toBe(true);
    expect(cr.cal[0]).toBeGreaterThan(1500);
    expect(sum(cr.cal)).toBe(sum(gas));
    expect(smoothBills([300, 0, 0, 300, 0, 0, 300, 0, 0, 300, 0, 0] as Months, 12, '6614')).toBeNull();
    expect(smoothBills(Array(12).fill(100) as Months, 12, '6614')).toBeNull();
    // a seasonal top is not a catch-up bill: its neighbours are high too
    expect(smoothBills([300, 260, 200, 150, 100, 80, 80, 80, 100, 150, 220, 280] as Months, 12, '6608')).toBeNull();
  });
  it('the defaults: rebates January, dues and 401(k) February, gift cards November, bonuses even quarters; null turns one off', () => {
    expect(timingFor({}, '5178')).toEqual({ kind: 'once', month: 1 });
    expect(timingFor({}, '6421')).toEqual({ kind: 'once', month: 2 });
    expect(timingFor({}, '6408')).toEqual({ kind: 'quarters' });
    expect(timingFor({ timing: { '6318': null } }, '6318')).toBeNull();
    expect(timingFor({ timing: { '6318': { kind: 'once', month: 12 } } }, '6318')).toEqual({ kind: 'once', month: 12 });
  });
});

describe('November gift cards (Troy 2026-11-18: "$500 per employee * allocation for november")', () => {
  const actual = synthetic();
  actual['6318'] = [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 1500] as Months;   // last year's gift cards in December
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  it('$500 x the allocated employees in November; the rest of the line on its own months, last year\'s spike out', () => {
    const l = L(generateAnnualLines(coaList, inputs, { ...src, staffHeads: 6.5 }), '6318');
    const g = (l.driver as any).giftCards;
    expect(g).toMatchObject({ perEmployee: 500, heads: 6.5, amount: 3250, month: 11 });
    expect(l.months[11]).toBeLessThan(200);                               // December back to the run rate
    expect(l.months[10]).toBeGreaterThan(3250);                           // November: the run rate + 3,250
    expect(sum(l.months) - 3250).toBeCloseTo(sum(L(generateAnnualLines(coaList, { ...inputs, giftCards: false, timing: { '6318': null } }, src), '6318').months) - g.replaced, 0);
  });
  it('a typed $ per employee wins; no roster falls back to moving the spike; false turns it off', () => {
    expect((L(generateAnnualLines(coaList, { ...inputs, giftCards: { perEmployee: 400 } }, { ...src, staffHeads: 2 }), '6318').driver as any).giftCards.amount).toBe(800);
    const noRoster = L(generateAnnualLines(coaList, inputs, src), '6318');
    expect((noRoster.driver as any).giftCards).toBeUndefined();
    expect((noRoster.driver as any).timing).toMatchObject({ kind: 'once', month: 11 });
    expect((L(generateAnnualLines(coaList, { ...inputs, giftCards: false }, { ...src, staffHeads: 2 }), '6318').driver as any).giftCards).toBeUndefined();
  });
});

describe('corporate formulas never take a curve (Troy 2026-11-18)', () => {
  const ln = (gl: string, method: string): BudgetLine => ({ gl_code: gl, months: Array(12).fill(1000) as Months, driver: { method } as any, override: false, note: '' });
  const curve = { code: 'ecnd', months: [2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 2] as Months };
  it('another property\'s curve leaves corporate rates and suggestions flat, and reshapes a history line', () => {
    const out = applyShapeFrom([ln('6108', 'corpRate'), ln('6102', 'suggested'), ln('6302', 'baseline')], { '6108': curve, '6102': curve, '6302': curve }, 1);
    expect(out[0].months.every((v) => v === 1000)).toBe(true);
    expect((out[0].driver as any).shapeFrom).toBeUndefined();
    expect(out[1].months.every((v) => v === 1000)).toBe(true);
    expect(out[2].months[0]).toBeGreaterThan(out[2].months[5]);
  });
  it('fit to T12 is not applied to a corporate rate', () => {
    const actual = synthetic();
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
    const plain = generateAnnualLines(coaList, inputs, src);
    const corp = plain.find((l) => (l.driver as any)?.method === 'corpRate' && l.months.some((v) => v))!;
    const fitted = L(generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glFit: { [corp.gl_code]: 1 } } }, src), corp.gl_code);
    expect(fitted.months).toEqual(corp.months);
  });
});

describe('TPND review fixes (2026-11-19)', () => {
  const ln = (gl: string, total: number): BudgetLine => ({ gl_code: gl, months: Array(12).fill(total / 12) as Months, driver: { method: 'baseline' } as any, override: false, note: '' });
  it('the utility recovery cap tests a split property against the whole bill, not its share after the journal', () => {
    // TPND: sewer reimbursement 11,930 on a 58.89% share of 10,713 — 111% of the share, 66% of the bill
    const lines = [ln('5167', 11930), ln('6614', 10713)];
    const plain = capUtilityRecovery(lines);
    expect(sum(plain.lines.find((l) => l.gl_code === '5167')!.months)).toBeLessThan(11930);   // capped at 90% of the share
    const split = capUtilityRecovery(lines, { split: { pct: 0.4111, gls: ['6604', '6614', '6620', '6622'] } });
    expect(sum(split.lines.find((l) => l.gl_code === '5167')!.months)).toBeCloseTo(11930, 2);   // left alone
  });
  it('"last month, flat" whose last month had no bill budgets the T12 months (auto insurance $600 billed once)', () => {
    const actual = synthetic();
    actual['6104'] = [0, 0, 0, 0, 0, 0, 0, 600, 0, 0, 0, 0] as Months;   // August bill, October (the last month) empty
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const l = L(generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10 }), '6104');
    expect(sum(l.months)).toBeGreaterThan(0);
    expect(l.months[7]).toBeGreaterThan(0);
    expect((l.driver as any).lastEmpty).toBe(true);
  });
  it('the RE tax from the bill carries the property\'s share of a whole-property bill (TPND 58.89%)', () => {
    const actual = synthetic();
    actual['6116'] = Array(12).fill(13000) as Months;
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const l = L(generateAnnualLines(coaList, inputs, { actual, budget: null, lastMonth: 10, propertyCode: 'tpnd' }), '6116');
    const t = (l.driver as any).reTax;
    if (t) { expect(t.mfShare).toBeCloseTo(157006 / 266609, 4); expect(t.tax).toBeLessThan(t.a); }
  });
});

describe('a contract line is never fitted (Troy 2026-11-19)', () => {
  it('an add-contract on a turnover-curve line keeps the formula\'s own months (no fit to the T12)', () => {
    const actual = synthetic();
    const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
    const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
    const gl = '6302';
    const shaped = { ...inputs, baseline: { ...inputs.baseline!, glShape: { [gl]: 'curve' as const }, glFit: { [gl]: 1 } } };
    const plain = L(generateAnnualLines(coaList, { ...shaped, baseline: { ...shaped.baseline!, glFit: {} } }, src), gl);
    const withContract = L(generateAnnualLines(coaList, { ...shaped, contracts: [{ vendor: 'X', gl, kind: 'monthly' as const, amount: 10, mode: 'add' as const }] }, src), gl);
    withContract.months.forEach((v, i) => expect(v).toBeCloseTo(plain.months[i] + 10, 2));
  });
});

describe('the FY budget statement (Troy 2026-11-19: NOI vs the 2026 FY budget, not the Nov-25–Oct-26 window)', () => {
  it('a Jan..Dec statement of that year is the FY budget; a trailing-12 window is not', async () => {
    const { isFyBudgetStmt } = await import('../shared/annual.js');
    const cal = Array.from({ length: 12 }, (_, i) => i + 1);
    const fy = { monthCal: cal, monthYear: Array(12).fill(2026), rows: [] };
    const t12win = { monthCal: [11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], monthYear: [2025, 2025, ...Array(10).fill(2026)], rows: [] };
    expect(isFyBudgetStmt(fy, 'Jan 2026-Dec 2026', 2026)).toBe(true);
    expect(isFyBudgetStmt(fy, 'Jan 2026-Dec 2026', 2025)).toBe(false);
    expect(isFyBudgetStmt(t12win, 'Nov 2025-Oct 2026', 2026)).toBe(false);
    // no column years on file: the period says it
    expect(isFyBudgetStmt({ monthCal: cal, rows: [] }, 'Jan 2026-Dec 2026', 2026)).toBe(true);
    expect(isFyBudgetStmt({ monthCal: cal, rows: [] }, 'Nov 2025-Oct 2026', 2026)).toBe(false);
    expect(isFyBudgetStmt(null, 'Jan 2026-Dec 2026', 2026)).toBe(false);
  });
});

describe('5157 admin fee = move-ins × setup fee + VCR admin fees (Troy 2026-11-19, the 2027 template)', () => {
  const tplWith = (vcrAdmin: any) => ({ lastActual: { month: 10, year: 2025 }, units: 100, leaseExpirations: cal([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0]), renewalPct: 0.5, vcrAdmin } as any);
  const run = (tpl: any, patch: Record<string, any> = {}) => {
    const actual = synthetic();
    const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
    return L(generateAnnualLines(coaList, { ...b, ...patch, ltl: { ...b.ltl, renewalPct: 0.5 } }, { actual, budget: null, lastMonth: 10, template: tpl }), '5157');
  };
  it('defaults to $150 per new move-in plus last year\'s VCR count × the current fee', () => {
    const counts = cal([1, -1, 3, 4, 5, 6, 10, 6, 4, 1, 1, 1]);
    const l = run(tplWith({ counts, fee: 50, cap: null }));
    expect((l.driver as any).admin).toBe(true);
    expect((l.driver as any).amount).toBe(150);
    // 5 move-ins in March × $150 + 3 VCR × $50
    expect(l.months[2]).toBeCloseTo(5 * 150 + 3 * 50, 2);
    expect(l.months[1]).toBeCloseTo(-50, 2);                   // the template keeps a negative count as it is
    expect(sum(l.months)).toBeCloseTo(750 + sum(counts) * 50, 2);
  });
  it('a typed setup fee and a VCR increase apply; the increase is held to the cap', () => {
    const counts = cal([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const l = run(tplWith({ counts, fee: 10, cap: 12 }), { turnFees: { '5157': 200 }, vcrFeeIncrease: 5 });
    expect(l.months[2]).toBeCloseTo(5 * 200, 2);
    expect(l.months[0]).toBeCloseTo(2 * 12, 2);                // $10 + $5 capped at $12
    expect((l.driver as any).vcr.fee).toBe(12);
  });
  it('no VcrAdmin on the template: setup fees only, and the driver says so', () => {
    const l = run(tplWith(null));
    expect(sum(l.months)).toBeCloseTo(5 * 150, 2);
    expect((l.driver as any).vcr).toBeNull();
  });
});

describe('management fee by quarterly return (Troy 2026-11-19)', () => {
  // CLND's 2027 matrix: 4% through the 12% column, 5% from 13%, 6% at 17%
  const matrix: Record<string, number> = { '5%': 0.04, '6%': 0.04, '7%': 0.04, '8%': 0.04, '9%': 0.04, '10%': 0.04, '11%': 0.04, '12%': 0.04, '13%': 0.05, '14%': 0.05, '15%': 0.05, '16%': 0.05, '17%': 0.06 };
  it('reads the matrix like the template: a column covers the returns above the one before it', () => {
    expect(mgmtFeeFromMatrix(matrix, 0.12)).toBe(0.04);
    expect(mgmtFeeFromMatrix(matrix, 0.125)).toBe(0.05);
    expect(mgmtFeeFromMatrix(matrix, 0.16)).toBe(0.05);
    expect(mgmtFeeFromMatrix(matrix, 0.165)).toBe(0.06);
    expect(mgmtFeeFromMatrix(matrix, 0.30)).toBe(0.06);
    expect(mgmtFeeFromMatrix(matrix, 0.02)).toBe(0.04);
    expect(mgmtFeeFromMatrix({}, 0.15)).toBeNull();
  });
  const actual = synthetic();
  const tpl = { lastActual: { month: 10, year: 2025 }, units: 10, mgmtFee: { actualPct: 0.04, actualFee: 0, actualIncome: 0, matrix, override: null, notes: '' } } as any;
  const run = (patch: Record<string, any>, t: any = tpl) => {
    const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
    return L(generateAnnualLines(coaList, { ...b, mgmtPct: 0.04, ...patch }, { actual, budget: null, lastMonth: 10, template: t }), '6112');
  };
  it("a quarter's return sets the fee on the income from the month after that quarter ends: the fee moves the 2nd month after; a blank quarter keeps the fee %", () => {
    const base = run({});
    const l = run({ mgmtReturns: [0.16, null, 0.18, 0.10] });
    const ratio = (i: number) => l.months[i] / base.months[i];
    // Troy 2026-11-30: "if I go from 11% in Q1 to 13% in Q2, then the increased management fee should begin to take
    // effect in July" — on July's income, so the fee moves in August (Troy 2026-12-07: "2nd month", as a new
    // acquisition's first-year rate). Jan-Apr at the fee %, Q1's tier May-Jul, Q2's Aug-Oct, Q3's Nov-Dec.
    for (const i of [0, 1, 2, 3]) expect(l.months[i]).toBe(base.months[i]);       // Jan-Apr → the fee %
    for (const i of [4, 5, 6]) expect(ratio(i)).toBeCloseTo(0.05 / 0.04, 2);       // May-Jul ← Q1 at 16% → 5%
    for (const i of [7, 8, 9]) expect(l.months[i]).toBe(base.months[i]);          // Aug-Oct ← Q2 blank → 4%
    for (const i of [10, 11]) expect(ratio(i)).toBeCloseTo(0.06 / 0.04, 2);       // Nov-Dec ← Q3 at 18% → 6%
    expect((l.driver as any).byQuarter[0]).toEqual({ ret: 0.16, pct: 0.05 });
    expect((l.driver as any).byQuarter[1]).toBeNull();
  });
  it('11% in Q1 then 13% in Q2: the higher tier is on July income, so the fee moves in August, not before', () => {
    const r = (v: number) => mgmtFeeFromMatrix(matrix, v);
    const l = run({ mgmtReturns: [0.11, 0.13, 0.13, 0.13] });
    const rates = (l.driver as any).rates as number[];
    expect(rates.slice(4, 7).every((x) => x === r(0.11))).toBe(true);
    expect(rates.slice(7).every((x) => x === r(0.13))).toBe(true);
  });
  it('no matrix on the template: the fee % stands and the driver says so', () => {
    const l = run({ mgmtReturns: [0.16, 0.16, 0.16, 0.16] }, { ...tpl, mgmtFee: { ...tpl.mgmtFee, matrix: {} } });
    expect(sum(l.months)).toBeCloseTo(sum(run({}).months), 2);
    expect((l.driver as any).noMatrix).toBe(true);
  });
  it("the fee picked for a quarter (Troy 2026-12-02) bills that quarter's own months and wins over first year and returns", () => {
    const base = run({});
    // FHND: 3% Jan-Jun, 4% Jul-Dec, picked outright
    const l = run({ mgmtQuarterPct: [0.03, 0.03, 0.04, 0.04] });
    const rates = (l.driver as any).rates as number[];
    expect(rates).toEqual([0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04]);
    for (const i of [0, 4]) expect(Math.abs(l.months[i] - base.months[i] * 0.75)).toBeLessThanOrEqual(1);
    expect(l.months[8]).toBe(base.months[8]);
    expect((l.driver as any).picked).toEqual([0.03, 0.03, 0.04, 0.04]);
    // a picked quarter beats a return's tier and the first-year rate; an Auto quarter keeps them
    const mix = run({ mgmtQuarterPct: [null, 0.035, null, null], mgmtReturns: [0.16, 0.16, 0.16, 0.16], mgmtFirstYear: { pct: 0.03, start: '2025-03' } });
    const mr = (mix.driver as any).rates as number[];
    expect(mr.slice(0, 3)).toEqual([0.03, 0.03, 0.03]);           // Auto: the first year (owned from Mar 2025: income through Feb 2026)
    expect(mr.slice(3, 6)).toEqual([0.035, 0.035, 0.035]);        // picked
    expect(mr.slice(6, 9)).toEqual([0.05, 0.05, 0.05]);           // Auto: Q2's 16% return → 5%
    expect((mix.driver as any).autoRates.slice(3, 6)).toEqual([0.04, 0.05, 0.05]);   // what Auto would have been: April on the fee %, then Q1's tier (billed a month in arrears)
    // nothing picked: no marker, same months
    const none = run({ mgmtQuarterPct: [null, null, null, null] });
    expect((none.driver as any).picked).toBeUndefined();
    expect(none.months).toEqual(base.months);
  });
});

/* ---------------------------------------------------------------------------------------------------------------
   Kara Garrison / Riley Combs notes, 2026-11-23/24 (the "Claude Budget Tool Notes" thread)
   --------------------------------------------------------------------------------------------------------------- */
describe('budget tool notes thread (Kara / Riley, 2026-11-23/24)', () => {
  const actual = synthetic();
  const inputs = baseInputs(2027, 10, actual, null, coaList, null, 10);
  const src: AnnualSources = { actual, budget: null, lastMonth: 10 };
  it('a shape picked on the row wins over a formula set\'s zero-out (Kara: "T12 / 12 * growth" on a zeroed category)', () => {
    const zsrc = { ...src, rules: { '6302': { method: 'zero' as const } } };
    const zeroed = L(generateAnnualLines(coaList, inputs, zsrc), '6302');
    expect(zeroed.months.every((v) => v === 0)).toBe(true);
    const back = L(generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6302': 'flat' }, glGrowth: { '6302': 0.03 } } }, zsrc), '6302');
    expect(sum(back.months)).toBeCloseTo(1200 * 1.03, 1);
    expect((back.driver as any).shape).toBe('flat');
    // a small-T12 zero is not undone by a row shape
    const small = L(generateAnnualLines(coaList, { ...inputs, smallT12: { '6302': 'zero' }, smallT12Limit: 2000, baseline: { ...inputs.baseline!, glShape: { '6302': 'flat' } } } as any, src), '6302');
    expect(small.months.every((v) => v === 0)).toBe(true);
  });
  it('collection fees = a typed % of bad debt recovery even with the delinquency chain off (Kara)', () => {
    const off = generateAnnualLines(coaList, inputs, src);
    expect((L(off, '5110').driver as any).method).not.toBe('badDebtRecovery');
    expect((L(off, '6309').driver as any).method).not.toBe('collectionFee');
    const on = generateAnnualLines(coaList, { ...inputs, collectionFeePct: 0.5 }, src);
    const rec = L(on, '5110'), fee = L(on, '6309');
    expect((fee.driver as any)).toMatchObject({ method: 'collectionFee', pct: 0.5, of: (rec.driver as any).method });
    fee.months.forEach((v, i) => expect(v).toBeCloseTo(0.5 * rec.months[i], 2));
  });
  it('loss to lease as a % of GPR (Riley: "isn\'t calculating off GPR"): the T12 ratio, or a typed share, on every month', () => {
    const steps = zero12(); steps[1] = 0.03;
    const t12 = L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps }, ltl: { ...inputs.ltl, mode: 'pct' } }, src), '5003');
    expect((t12.driver as any)).toMatchObject({ method: 'ltl', basis: 't12' });
    expect(t12.months[0]).toBeCloseTo(-500, 2);                       // 5% of 10,000 (the T12 ratio)
    expect(t12.months[1]).toBeCloseTo(-500 * 1.03, 2);                // follows the February step
    const typed = L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps }, ltl: { ...inputs.ltl, mode: 'pct', pct: 0.04 } }, src), '5003');
    expect(typed.months[0]).toBeCloseTo(-400, 2);
    expect((typed.driver as any).basis).toBe('typed');
  });
  it('a January GPR typed on the row: the first month is the typed figure and the steps run on from it (Kara / Riley)', () => {
    const steps = zero12(); steps[0] = 0.02; steps[2] = 0.03;
    const roll = L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps } }, src), '4994');
    expect(roll.months[0]).toBeCloseTo(10200, 2);
    const typed = L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps, month0: 11000 } }, src), '4994');
    expect(typed.months[0]).toBe(11000);                              // January as typed (the January step is inside it)
    expect(typed.months[1]).toBe(11000);
    expect(typed.months[2]).toBeCloseTo(11000 * 1.03, 2);             // the March step runs on from it
    expect((typed.driver as any).month0).toBe(11000);
    // the % of GPR lines follow the typed January
    expect(L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps, month0: 11000 } }, src), '5019').months[0]).toBeCloseTo(-60 * 11000 / 10000, 1);
    // 0 / null = the roll
    expect(L(generateAnnualLines(coaList, { ...inputs, gpr: { baseMonthly: 10000, growthPct: steps, month0: 0 } }, src), '4994').months[0]).toBeCloseTo(10200, 2);
  });
  it('fit toward a flat month instead of the T12 months (Kara: "a % of flat vs turns")', () => {
    const c = cal([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200]);
    const turns = cal([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7800]);          // every expiration in December
    const pure = annualBaseline(c, { pct: 0, shape: 'turns', turns, fit: 0 });
    expect(pure[11]).toBeCloseTo(7800, 1);
    const half = annualBaseline(c, { pct: 0, shape: 'turns', turns, fit: 0.5, fitFlat: true });
    expect(half[11]).toBeCloseTo(7800 / 2 + 7800 / 24, 1);               // half the curve, half flat
    expect(half[0]).toBeCloseTo(7800 / 24, 1);
    expect(sum(half)).toBeCloseTo(7800, 1);
    const line = L(generateAnnualLines(coaList, { ...inputs, baseline: { ...inputs.baseline!, glShape: { '6302': 'flat' }, glFit: { '6302': 1 }, glFitTo: { '6302': 'flat' } } }, src), '6302');
    expect((line.driver as any).fitTo).toBe('flat');
    expect(new Set(line.months.map((v) => Math.round(v))).size).toBe(1);   // all the way to flat
  });
  it('vacancy: the anchor on the last actual month holds the early months; unanchored, every month scales with the average (Riley)', () => {
    const exp = cal([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
    const g = cal(Array(12).fill(10000));
    const anchored = (avg: number) => vacancyByMonth(Array(12).fill(avg), exp, g, 1, { startPct: 0.10, lastMonth: 10 }).pcts;
    const aR = anchored(0.06).map((v, i) => v / anchored(0.04)[i]);
    expect(aR[0]).toBeLessThan(aR[11]);                                 // January barely moves, December carries the change
    const free = (avg: number) => vacancyByMonth(Array(12).fill(avg), exp, g, 1, { startPct: null, lastMonth: 10 }).pcts;
    const fR = free(0.06).map((v, i) => v / free(0.04)[i]);
    fR.forEach((r) => expect(r).toBeCloseTo(1.5, 3));                   // every month x 1.5
    const line = L(generateAnnualLines(coaList, { ...inputs, vacancyStart: 'steady', expirations: exp }, src), '5031');
    expect((line.driver as any).anchor).toBe('steady');
    expect((line.driver as any).startPct).toBeUndefined();
  });
  it('principal from the template\'s debt schedule lands on each loan\'s own GL (Kara: the CSV carried interest, not principal)', () => {
    const tpl = { lastActual: { month: 10, year: 2026 }, units: 10, debt: { interest: Array(12).fill(1000), principal: Array(12).fill(-900), principalGl: '3090', loans: ['a', 'b'],
      principalByGl: { '3080': Array(12).fill(-600), '3090': Array(12).fill(-300) } } } as any;
    const lines = generateAnnualLines(coaList, inputs, { ...src, template: tpl });
    expect(L(lines, '3080').months[0]).toBe(-600);
    expect(L(lines, '3090').months[0]).toBe(-300);
    expect((L(lines, '3090').driver as any)).toMatchObject({ method: 'debtService', kind: 'principal' });
    // an older template without the split: the summed series on the one GL
    const one = generateAnnualLines(coaList, inputs, { ...src, template: { ...tpl, debt: { ...tpl.debt, principalByGl: undefined } } });
    expect(L(one, '3090').months[0]).toBe(-900);
    expect(L(one, '3080').months[0]).toBe(0);
  });
});

describe('reset to engine formula (Troy 2026-11-30: "Cant reset the formula for Management fee if changed")', () => {
  const actual = synthetic();
  it("a shape picked on the fee row is cleared, so the fee is back on % of income; the row's % and rounding stay", () => {
    const b = baseInputs(2026, 10, actual, null, coaList, null, 10);
    const tpl = { lastActual: { month: 10, year: 2025 }, units: 10, mgmtFee: { actualPct: 0.04, actualFee: 0, actualIncome: 0, matrix: {}, override: null, notes: '' } } as any;
    const shaped = { ...b, mgmtPct: 0.04, baseline: { ...(b.baseline || {}), glShape: { '6112': 'flat', '6702': 'flat' }, glFit: { '6112': 0.5 }, glGrowth: { '6112': 0.03 }, glMround: { '6112': 10 } } } as any;
    const gen = (inp: any) => L(generateAnnualLines(coaList, inp, { actual, budget: null, lastMonth: 10, template: tpl }), '6112');
    expect((gen(shaped).driver as any).method).toBe('baseline');
    const r = clearRowFormula(shaped, '6112');
    expect(r.changed).toBe(true);
    expect((r.inputs.baseline as any).glShape).toEqual({ '6702': 'flat' });   // only this row
    expect((r.inputs.baseline as any).glFit).toEqual({});
    expect((r.inputs.baseline as any).glGrowth).toEqual({ '6112': 0.03 });
    expect((r.inputs.baseline as any).glMround).toEqual({ '6112': 10 });
    expect((gen(r.inputs).driver as any).method).toBe('mgmtPct');
    expect(clearRowFormula(r.inputs, '6112').changed).toBe(false);
  });
});

import { monthStatement, monthKey } from '../shared/annual.js';
describe('one published month for every budget + the T12 end (Troy 2026-12-02)', () => {
  // a Jan-Dec 2026 export pulled in November (Jan-Oct posted) + last year's Jan-Dec 2025
  const yr = (y: number, upTo: number, base: number) => ({
    monthCal: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], monthYear: Array(12).fill(y),
    rows: [{ gl: '4994', name: 'GPR', months: Array.from({ length: 12 }, (_, i) => (i < upTo ? base + i : 0)), total: 0 },
           { gl: '6170', name: 'Repairs', months: Array.from({ length: 12 }, (_, i) => (i < upTo ? 10 : 0)), total: 0 }],
  });
  const cy = yr(2026, 10, 1000), py = yr(2025, 12, 900);
  const cmp = [
    { gl: '4994', name: 'TENANT GROSS POTENTIAL', actual: { clnd: 1500, spnd: 700 } },
    { gl: '5004', name: 'TOTAL NET GROSS POTENTIAL RENT', actual: { clnd: 1500, spnd: 700 } },
    { gl: '6170', name: 'REPAIRS', actual: { clnd: 25, spnd: 0 } },
    { gl: '5006', name: 'TENANT RENT', actual: { clnd: 3, spnd: 0 } },
  ];
  const detail = new Set(['4994', '6170']);
  it('monthStatement: the property\'s Actual column on the chart\'s detail GLs, subtotals and zeros left out', () => {
    const m = monthStatement(cmp, 'clnd', 2026, 11, detail);
    expect(m.stmt).toMatchObject({ monthCal: [11], monthYear: [2026], source: 'month' });
    expect(m.stmt.rows.map((r) => [r.gl, r.months[0]])).toEqual([['4994', 1500], ['6170', 25]]);
    expect(m.outside).toEqual(['5006']);
    expect(monthStatement(cmp, 'spnd', 2026, 11, detail).stmt.rows.map((r) => r.gl)).toEqual(['4994']);
  });
  it('the dropped-in month extends the T12 to Nov 2026 and wins its month over another statement', () => {
    const before = trailing12([cy, py])!;
    expect(before.period).toBe('Nov 2025-Oct 2026');
    const nov = monthStatement(cmp, 'clnd', 2026, 11, detail).stmt;
    const after = trailing12([nov, cy, py])!;
    expect(after.period).toBe('Dec 2025-Nov 2026');
    expect(after.lastMonth).toBe(11);
    expect(after.cal['4994'][10]).toBe(1500);          // Nov 2026, not Nov 2025's 910
    expect(after.cal['6170'][10]).toBe(25);
    // a statement that already had Nov 2026 gives way when the month statement comes first (composeT12's order)
    const cyFull = yr(2026, 11, 1000);
    expect(trailing12([nov, cyFull, py])!.cal['4994'][10]).toBe(1500);
  });
  it('through: the T12 pinned to Oct 2026 keeps Nov 2025 after Nov 2026 is on file', () => {
    const nov = monthStatement(cmp, 'clnd', 2026, 11, detail).stmt;
    expect(monthKey('2026-10')).toBe(2026 * 12 + 9);
    expect(monthKey('2026-13')).toBeNull();
    const pinned = trailing12([nov, cy, py], { through: monthKey('2026-10') })!;
    expect(pinned.period).toBe('Nov 2025-Oct 2026');
    expect(pinned.lastMonth).toBe(10);
    expect(pinned.cal['4994'][10]).toBe(910);           // Nov 2025
    expect(pinned).toEqual(trailing12([cy, py]));
    // a cap at or after the latest month changes nothing
    expect(trailing12([nov, cy, py], { through: monthKey('2027-03') })).toEqual(trailing12([nov, cy, py]));
  });
});

import { t12ReviewRows, monthKeepReason } from '../shared/annual.js';
describe('the T12 review lists the lines a newer T12 changes (Troy 2026-12-02)', () => {
  const L = (gl: string, v: number, driver: any = { method: 'baseline' }, extra: any = {}) => ({ gl_code: gl, months: Array(12).fill(v), driver, override: false, note: null, round: 0, ...extra });
  const cal = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([gl, v]) => [gl, Array(12).fill(v)])) as any;
  it('a line whose own T12 moved is its own decision; a fee that moves with it follows; protected lines are kept', () => {
    const saved = [
      L('6170', 100), L('6112', 40, { method: 'mgmtPct' }),
      L('6102', 50, { method: 'suggested' }), L('5141', 30, { method: 'flatFee' }),
      L('6401', 70, { method: 'manual', hard: [0, 1] }, { override: true }), L('6116', 300, { method: 'baseline', rule: 'fixedAnnual' }),
      L('6402', 900, { method: 'payrollModel' }), L('6380', 25),
    ];
    const without = saved.map((l) => ({ ...l }));
    without.find((l) => l.gl_code === '6402')!.months = Array(12).fill(950);   // a roster change since the save: not the T12's doing
    const withT12 = without.map((l) => (['6170', '6112'].includes(l.gl_code) ? { ...l, months: l.months.map((v: number) => v + 10) } : l));
    const before = cal({ 6170: 8, 6112: 3, 6102: 4, 5141: 2, 6401: 6, 6116: 25, 6402: 70, 6380: 2 });
    const after = { ...before, ...cal({ 6170: 9, 6102: 5, 5141: 3, 6401: 7, 6116: 26, 6380: 2 }) };
    const r = t12ReviewRows(saved, without, withT12, before, after, { min: 0 });
    expect(r.rows.map((x) => [x.gl, x.follows, x.from[0], x.to[0], x.t12From, x.t12To])).toEqual([
      ['6170', false, 100, 110, 96, 108], ['6112', true, 40, 50, 36, 36]]);
    expect(r.kept).toEqual([
      { gl: '6102', reason: 'corporate suggestion' }, { gl: '5141', reason: 'flat fee' },
      { gl: '6401', reason: 'hard-coded cells' }, { gl: '6116', reason: 'fixed annual amount' }]);
  });
  it('nothing listed when the newer T12 changes no line', () => {
    const saved = [L('6170', 100)];
    expect(t12ReviewRows(saved, saved, saved, cal({ 6170: 1 }), cal({ 6170: 2 }))).toEqual({ rows: [], kept: [], small: [] });
  });
  it('only a line whose year moves by more than $1,000 either way is listed; the rest are counted (t12ReviewBuild moves them)', () => {
    const saved = [L('6170', 1000), L('6380', 1000), L('6402', 1000)];
    const withT12 = [L('6170', 1100), L('6380', 1083), L('6402', 900)];   // +1,200 / +996 / -1,200 a year
    const before = cal({ 6170: 10, 6380: 10, 6402: 10 }), after = cal({ 6170: 11, 6380: 11, 6402: 9 });
    const r = t12ReviewRows(saved, saved, withT12, before, after);
    expect(r.rows.map((x) => x.gl)).toEqual(['6170', '6402']);
    expect(r.small).toEqual([{ gl: '6380', change: 996, follows: false }]);
    // the dropdown's T12 months on both T12s
    expect(r.rows[0].t12FromM).toEqual(Array(12).fill(10));
    expect(r.rows[0].t12ToM).toEqual(Array(12).fill(11));
  });
  it('monthKeepReason names what is protected', () => {
    expect(monthKeepReason(L('6102', 1, { method: 'corpRate' }) as any)).toBe('corporate rate');
    expect(monthKeepReason(L('6170', 1, { method: 'baseline', reTax: { tax: 1 } }) as any)).toBe('RE tax from the tax inputs');
    expect(monthKeepReason(L('6170', 1, { method: 'baseline', imported: { months: [1] } }, { override: true }) as any)).toBe('import revision');
    expect(monthKeepReason(L('6170', 1) as any)).toBeNull();
  });
});

describe('rebaseT12 (a new base T12 without moving any line)', () => {
  it('lines on Oct with most GLs moved to Nov: Nov becomes the base, the Oct GLs are one-offs', async () => {
    const { rebaseT12, t12EndOf } = await import('../shared/annual.js');
    const s = { calc: '2026-10', thr: { '6602': '2026-11', '6604': '2026-11' } };
    expect(t12EndOf('6602', s, '2026-11')).toBe('2026-11');
    expect(t12EndOf('5033', s, '2026-11')).toBe('2026-10');
    expect(rebaseT12(['6602', '6604', '5033'], s, '2026-11', '2026-11', null)).toEqual({ t12CalcThrough: null, t12GlThrough: { '5033': '2026-10' } });
  });
  it('every GL on Nov: nothing left to list', async () => {
    const { rebaseT12 } = await import('../shared/annual.js');
    expect(rebaseT12(['6602'], { calc: '2026-10', thr: { '6602': '2026-11' } }, '2026-11', '2026-11', null)).toEqual({ t12CalcThrough: null, t12GlThrough: null });
  });
  it('back to an Oct base keeps the Nov GLs on Nov', async () => {
    const { rebaseT12 } = await import('../shared/annual.js');
    expect(rebaseT12(['6602', '5033'], { thr: { '5033': '2026-10' } }, '2026-11', '2026-11', '2026-10')).toEqual({ t12CalcThrough: '2026-10', t12GlThrough: { '6602': '2026-11' } });
  });
  it('a month imported: the lines stay on the end they had, as one-offs on the new base', async () => {
    const { rebaseT12 } = await import('../shared/annual.js');
    expect(rebaseT12(['6602', '5033'], { thr: { '5033': '2026-10' } }, '2026-11', '2026-12', null)).toEqual({ t12CalcThrough: null, t12GlThrough: { '6602': '2026-11', '5033': '2026-10' } });
  });
  it('compared to an earlier T12: no GL is past it', async () => {
    const { rebaseT12 } = await import('../shared/annual.js');
    expect(rebaseT12(['6602', '5033'], { thr: { '5033': '2026-10' } }, '2026-11', '2026-10', null)).toEqual({ t12CalcThrough: null, t12GlThrough: null });
  });
});

/* The TPNDC statement grid's history comparison (Troy 2026-12-07: "compare this budget draft to historical before
   generating … an exclusion toggle for the December, which would move any totals to T11 … or use Dec '26 Budget").
   T12 as posted, T11 against the budget less its December, T11 + next December's budget. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { companionHistCompare, histStmtOf, type HistStmt } from '../shared/companion.js';
import { type BudgetLine, type Months } from '../shared/domain.js';

const M = (v: number | number[]): Months => (Array.isArray(v) ? v : Array(12).fill(v)) as Months;
const line = (gl: string, months: Months): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' }, override: true, note: '', round: 0 } as BudgetLine);
// a T12 Dec 2025 – Nov 2026: columns in posting order, December first
const T12_CAL = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], T12_YR = [2025, ...Array(11).fill(2026)];
const stmt = (rows: [string, number[]][], cal = T12_CAL, yr = T12_YR) => ({ monthCal: cal, monthYear: yr, rows: rows.map(([gl, months]) => ({ gl, months })) });
// December (the first column) carries a one-off
const t12: HistStmt = histStmtOf('TPNDC T12', 'Dec 2025-Nov 2026', stmt([
  ['5118', Array(12).fill(1000)],
  ['5160', Array(12).fill(100)],
  ['6604', [5000, ...Array(11).fill(200)]],
  ['6102', Array(12).fill(10)],               // history only
  ['5500', Array(12).fill(1100)],             // a subtotal row: never a row of its own
  ['7490', [3000, ...Array(11).fill(0)]],
]));
const lines = [line('5118', M(1100)), line('5161', M(110)), line('6604', M(250)), line('7430', M([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1200]))];
const row = (c: ReturnType<typeof companionHistCompare>, gl: string) => c!.rows.find((r) => r.gl === gl)!;

describe('history comparison', () => {
  it('reads a statement into calendar months and the year of each', () => {
    expect(t12.years[11]).toBe(2025);
    expect(t12.years[0]).toBe(2026);
    expect(t12.cal['6604'][11]).toBe(5000);
  });

  it('T12: the year as posted against the budget\'s 12 months; subtotals are not rows; totals by the rollup', () => {
    const c = companionHistCompare({ lines, startMonth: 1, t12, mode: 'keep' })!;
    expect(c.histLabel).toBe('T12 Dec 2025 – Nov 2026');
    expect(c.budgetSkip).toEqual([]);
    expect(row(c, '6604')).toMatchObject({ budget: 3000, hist: 7200, diff: -4200 });
    expect(c.rows.find((r) => r.gl === '5500')).toBeUndefined();
    expect(row(c, '6102')).toMatchObject({ inBudget: false, hist: 120 });
    expect(row(c, '7430')).toMatchObject({ inHist: false, budget: 1200 });
    expect(c.totals.income).toMatchObject({ budget: 13200 + 1320, hist: 12000 + 1200 });
    expect(c.totals.noi.budget).toBe(14520 - 3000);
    expect(c.totals.sp).toMatchObject({ budget: 1200, hist: 3000 });
    expect(row(c, '5118').pct).toBeCloseTo(0.1, 6);
  });

  it('T11: the T12 less its December against the budget less its December (like for like)', () => {
    const c = companionHistCompare({ lines, startMonth: 1, t12, mode: 'drop' })!;
    expect(c.histLabel).toBe('T11 Jan 2026 – Nov 2026 (no Dec 2025)');
    expect(c.budgetSkip).toEqual([11]);
    expect(row(c, '6604')).toMatchObject({ budget: 2750, hist: 2200, diff: 550 });
    expect(c.totals.sp).toMatchObject({ budget: 0, hist: 0 });
    // a fiscal year from November: its December is budget month 2
    expect(companionHistCompare({ lines, startMonth: 11, t12, mode: 'drop' })!.budgetSkip).toEqual([1]);
  });

  it("T11 + next December's budget: the T12's December swapped for the budget's December after it", () => {
    const bud = histStmtOf('TPNDC budget', 'Jan 2026-Dec 2026', stmt([['6604', Array(12).fill(300)], ['6921', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50]]],
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], Array(12).fill(2026)));
    const c = companionHistCompare({ lines, startMonth: 1, t12, bud, mode: 'budget' })!;
    expect(c.histLabel).toBe('T11 + Dec 2026 budget');
    expect(c.budgetSkip).toEqual([]);
    expect(row(c, '6604')).toMatchObject({ budget: 3000, hist: 2200 + 300 });
    expect(row(c, '6921')).toMatchObject({ inBudget: false, hist: 50 });
    expect(row(c, '7490')).toBeUndefined();  // its December one-off is gone, nothing else posted
    // no budget on file, or one whose December is not the one after the T12's: not offered
    expect(companionHistCompare({ lines, startMonth: 1, t12, bud: null, mode: 'budget' })).toBeNull();
    const old = histStmtOf('TPNDC budget', 'Jan 2025-Dec 2025', stmt([['6604', Array(12).fill(300)]], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], Array(12).fill(2025)));
    expect(companionHistCompare({ lines, startMonth: 1, t12, bud: old, mode: 'budget' })).toBeNull();
  });

  it('a fold (5160 → 5161, as on the Yardi export) compares the two GLs as one row on both sides', () => {
    const c = companionHistCompare({ lines: [...lines, line('5160', M(5))], startMonth: 1, t12, mode: 'keep', fold: { '5160': '5161' } })!;
    expect(row(c, '5161')).toMatchObject({ budget: 1320 + 60, hist: 1200, folded: ['5160'] });
    expect(c.rows.find((r) => r.gl === '5160')).toBeUndefined();
    // the fold moves amounts between rows, never the totals
    expect(c.totals.income.hist).toBe(13200);
  });

  it('month by month: the history in budget-month order, labelled with the month it is from', () => {
    const k = companionHistCompare({ lines, startMonth: 1, t12, mode: 'keep' })!;
    expect(k.histMonthLabels[0]).toBe('Jan-26');
    expect(k.histMonthLabels[11]).toBe('Dec-25');
    expect(row(k, '6604').histMonths).toEqual([...Array(11).fill(200), 5000]);
    expect(k.totals.opex.histMonths![11]).toBe(5000 + 10);
    const d = companionHistCompare({ lines, startMonth: 1, t12, mode: 'drop' })!;
    expect(d.histMonthLabels[11]).toBe('');
    expect(row(d, '6604').histMonths![11]).toBe(0);
    // a fiscal year from November: budget month 1 is November's history
    expect(companionHistCompare({ lines, startMonth: 11, t12, mode: 'keep' })!.histMonthLabels.slice(0, 3)).toEqual(['Nov-26', 'Dec-25', 'Jan-26']);
  });

  it('changes no line', () => {
    const before = JSON.stringify(lines);
    companionHistCompare({ lines, startMonth: 1, t12, mode: 'drop' });
    expect(JSON.stringify(lines)).toBe(before);
  });
});

/* GLs built from TPNDC's OWN T12 (Troy 2026-12-07, "Fix 1" / "Fix 3": "There should not be nearly that much deviation
   from prior years without reason"): electric off TPNDC's T12 + 3% instead of TPND × the split; bonus and commissions
   off TPNDC's T12 instead of TPND × the wage ratio; and the Payroll tab's wages checked against what TPNDC has been
   charged. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { buildCompanion, companionDefaults, companionDriverLabel, type CompanionInputs } from '../shared/companion.js';
import { sum, type BudgetLine, type Months } from '../shared/domain.js';

const M = (v: number | number[]): Months => (Array.isArray(v) ? v : Array(12).fill(v)) as Months;
const line = (gl: string, months: Months): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' }, override: true, note: '', round: 0 } as BudgetLine);
const split = { to: 'tpndc', pct: 0.4111, gls: ['6604', '6614'] };
const tpnd = (): BudgetLine[] => [line('4994', M(100000)), line('6604', M(5000)), line('6614', M(900)),
  line('6404', M(10000)), line('6408', M(2000)), line('6410', M(500)), line('6418', M(800))];
const cfg = (x: Partial<CompanionInputs> = {}): CompanionInputs => ({ ...companionDefaults('tpndc'), lines: [], ...x });
// TPNDC's T12, calendar months; the rover-like wage GL only posted from May
const ownT12 = { cal: {
  '6604': M([...Array(11).fill(2800), 3000]),
  '6408': M([600, 0, 0, 600, 0, 0, 600, 0, 0, 600, 0, 0]),
  '6407': M([0, 0, 0, 0, 300, 300, 300, 300, 300, 300, 300, 0]),
  '6404': M(1000),
}, years: [2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2026, 2025], period: 'Dec 2025-Nov 2026' };
const wages = { '6404': Array(12).fill(1000), '6407': Array(12).fill(900) };
const get = (b: ReturnType<typeof buildCompanion>, gl: string) => b.lines.find((l) => l.gl_code === gl);

describe("GLs from TPNDC's own T12", () => {
  it('electric: the same month a year back + 3%, not TPND × the split; other split GLs unchanged', () => {
    const b = buildCompanion({ tpnd: tpnd(), split, cfg: cfg(), startMonth: 1, wages, ownT12 });
    expect(get(b, '6604')!.months[0]).toBe(2884);
    expect(get(b, '6604')!.months[11]).toBe(3090);
    expect(sum(get(b, '6614')!.months)).toBeCloseTo(900 * 12 * 0.4111 / 0.5889, 1);
    expect(companionDriverLabel(get(b, '6604')!, b)).toMatch(/own T12.*\+ 3%/);
  });

  it("bonus and commissions from TPNDC's T12 (none posted = none budgeted); payroll taxes still follow the wage ratio", () => {
    const b = buildCompanion({ tpnd: tpnd(), split, cfg: cfg(), startMonth: 1, wages, ownT12 });
    expect(get(b, '6408')!.months).toEqual(ownT12.cal['6408']);
    expect(get(b, '6410')).toBeUndefined();
    // 6418 = TPND's line × TPNDC wages ÷ TPND wages (1,900 / 10,000)
    expect(get(b, '6418')!.months[0]).toBeCloseTo(800 * 1900 / 10000, 2);
  });

  it("flags the Payroll tab's wages against TPNDC's posted run rate (ratios only) and changes nothing", () => {
    const before = JSON.stringify(tpnd());
    const b = buildCompanion({ tpnd: tpnd(), split, cfg: cfg(), startMonth: 1, wages, ownT12 });
    const k = b.checks.find((c) => c.key === 'payrollHist')!;
    expect(k.ok).toBe(false);
    expect(k.detail).toMatch(/6407 is 3\.0× TPNDC's posted run rate \(charged from May-26 on/);
    expect(k.detail).not.toMatch(/6404/);
    expect(k.detail).not.toMatch(/\$/);
    expect(get(b, '6407')!.months).toEqual(M(900));
    expect(JSON.stringify(tpnd())).toBe(before);
  });

  it("wages carry TPND's budget ÷ its Payroll-tab wages: position vacancy and a typed TPND line apply to TPNDC (Troy 2026-12-08)", () => {
    // TPND's Payroll-tab wages: 6404 at 10,000/mo (TPND budgets 3% vacancy: 9,700), 6407 at 2,000/mo (TPND typed 840)
    const parent = [line('4994', M(100000)), line('6404', M(9700)), line('6407', M(840)), line('6418', M(800))];
    const parentWages = { '6404': Array(12).fill(10000), '6407': Array(12).fill(2000) };
    const b = buildCompanion({ tpnd: parent, split, cfg: cfg(), startMonth: 1, wages, ownT12, parentWages });
    expect(get(b, '6404')!.months[0]).toBe(970);
    expect(get(b, '6407')!.months[0]).toBe(378);
    expect(companionDriverLabel(get(b, '6407')!, b)).toMatch(/TPND's budget ÷ its Payroll-tab wages \(0\.42/);
    // the burden lines follow the lower wages: 6418 = TPND's line × (970 + 378) ÷ (9,700 + 840)
    expect(get(b, '6418')!.months[0]).toBeCloseTo(800 * (970 + 378) / (9700 + 840), 2);
    // no Payroll-tab wages for the parent (or none on a GL): the Payroll tab's figure as before
    const none = buildCompanion({ tpnd: parent, split, cfg: cfg(), startMonth: 1, wages, ownT12, parentWages: null });
    expect(get(none, '6404')!.months[0]).toBe(1000);
    const only6404 = buildCompanion({ tpnd: parent, split, cfg: cfg(), startMonth: 1, wages, ownT12, parentWages: { '6404': Array(12).fill(10000) } });
    expect(get(only6404, '6407')!.months[0]).toBe(900);
    expect(companionDriverLabel(get(only6404, '6407')!, only6404)).toBe('Payroll tab: the people ticked to TPNDC');
    // a TPND budget with no line on the GL says nothing about it: the Payroll tab's figure, not zero
    const noLine = buildCompanion({ tpnd: parent.filter((l) => l.gl_code !== '6407'), split, cfg: cfg(), startMonth: 1, wages, ownT12, parentWages });
    expect(get(noLine, '6407')!.months[0]).toBe(900);
  });

  it('without a T12 on file the GLs build as before and a check says so; a book saved without ownHistory is unchanged', () => {
    const b = buildCompanion({ tpnd: tpnd(), split, cfg: cfg(), startMonth: 1, wages, ownT12: null });
    expect(sum(get(b, '6604')!.months)).toBeCloseTo(5000 * 12 * 0.4111 / 0.5889, 1);
    expect(b.checks.find((c) => c.key === 'ownHistory')!.ok).toBe(false);
    const old = buildCompanion({ tpnd: tpnd(), split, cfg: cfg({ ownHistory: undefined }), startMonth: 1, wages, ownT12 });
    expect(sum(get(old, '6604')!.months)).toBeCloseTo(5000 * 12 * 0.4111 / 0.5889, 1);
  });
});

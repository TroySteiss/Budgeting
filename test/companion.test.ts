import { describe, it, expect } from 'vitest';
import { buildCompanion, solveCompanionFee, feeCheck, companionDefaults, flat12, type CompanionInputs } from '../shared/companion.js';
import { mgmtFeeOnIncome } from '../shared/annual.js';
import { sum, type BudgetLine, type Months } from '../shared/domain.js';

const M = (v: number | number[]): Months => (Array.isArray(v) ? v : Array(12).fill(v)) as Months;
const line = (gl: string, months: Months, driver: any = { method: 'history' }, extra: Partial<BudgetLine> = {}): BudgetLine =>
  ({ gl_code: gl, months, driver, override: false, note: null, round: 0, ...extra } as BudgetLine);
const split = { to: 'tpndc', pct: 0.4111, gls: ['6604', '6614', '6620', '6622', '6108', '6112', '6116', '6924'] };
const L = (b: { lines: BudgetLine[] }, gl: string) => b.lines.find((l) => l.gl_code === gl);

// a TPND-like parent: rent income, history-built utilities (net of the journal), engine-built insurance and trash
const parent = (): BudgetLine[] => [
  line('4994', M(110000)), line('5003', M(-5000)), line('5170', M(4000)),
  line('6604', M([4680, 4440, 4210, 4180, 4180, 4430, 4970, 5200, 4890, 4320, 4030, 4450])),
  line('6614', M(900)), line('6622', M(900)),
  line('6108', M(958.19), { method: 'corpRate', allocOut: { to: 'tpndc', pct: 0.4111, gross: 19525, out: 8026.72 } }),
  line('6620', M(1458.06), { method: 'contract', allocOut: { to: 'tpndc', pct: 0.4111, gross: 29711, out: 12214.28 } }),
  line('6116', M(13106.75)),
  line('6917', M(300)), line('6922', M(1000)),
  line('6402', M(10000)), line('6418', M(800)),
  line('6112', M(5000), { method: 'mgmtPct', pct: 0.04, priorMonth: true, allocOut: { to: 'tpndc', pct: 0.4111, gross: 0, out: 0 } }),
];

describe('companion (TPNDC on TPND)', () => {
  const cfg = (): CompanionInputs => companionDefaults('tpndc');

  it('rent follows the lease schedule: $1,099,093.71 for 2027 with the step in August; GPR mirrors it', () => {
    const b = buildCompanion({ tpnd: parent(), split, cfg: cfg(), startMonth: 1 });
    const rent = L(b, '5118')!.months;
    expect(sum(rent)).toBe(1099093.71);
    expect(rent[6]).toBe(90497.63);
    expect(rent[7]).toBe(93122.06);
    expect(L(b, '4994')!.months).toEqual(rent);
    expect(sum(L(b, '5003')!.months)).toBe(-1099093.71);
    expect(sum(L(b, '5161')!.months)).toBe(26400);
    // a fiscal start moves the step's budget month, not its calendar month
    const f = buildCompanion({ tpnd: parent(), split, cfg: cfg(), startMonth: 9 });
    expect(L(f, '5118')!.months[11]).toBe(93122.06);   // Aug = budget month 12
    expect(L(f, '5118')!.months[10]).toBe(90497.63);
  });

  it('split GLs: TPND + TPNDC = gross on every GL in every month', () => {
    const tp = parent();
    const b = buildCompanion({ tpnd: tp, split, cfg: cfg(), startMonth: 1 });
    for (const gl of ['6604', '6614', '6622', '6108', '6620', '6116']) {
      const t = tp.find((l) => l.gl_code === gl)!.months, c = L(b, gl)!.months;
      for (let i = 0; i < 12; i++) expect(Math.abs((t[i] + c[i]) * (1 - 0.4111) - t[i])).toBeLessThan(0.01);
    }
    expect(Math.round(sum(L(b, '6604')!.months))).toBe(37682);          // the handoff's figure from Troy's draft
    expect(Math.round(sum(L(b, '6116')!.months))).toBe(109795);
    // an engine-built line ties to its driver's gross
    const ins = b.splits.find((s) => s.gl === '6108')!;
    expect(ins.how).toBe('engine');
    expect(Math.abs(ins.gross - 19525)).toBeLessThan(1);
    expect(b.checks.find((c) => c.key === 'split')!.ok).toBe(true);
  });

  it('CAM = recoverable opex without RE tax ÷ 12; tax recovery = 6116 ÷ 12; NOI = rent + parking − non-recoverable', () => {
    const c = { ...cfg(), lines: [{ gl: '6920', months: M([0, 7351.63, 0, 0, 7351.63, 0, 0, 7351.63, 0, 0, 7351.63, 0]) }, { gl: '6332', months: M(10) }] };
    const b = buildCompanion({ tpnd: parent(), split, cfg: c, startMonth: 1 });
    const recov = b.lines.filter((l) => Number(l.gl_code) >= 6101 && Number(l.gl_code) <= 7069 && l.gl_code !== '6116' && l.gl_code !== '6332').reduce((s, l) => s + sum(l.months), 0);
    expect(Math.abs(b.recoverable.total - recov)).toBeLessThan(0.01);
    expect(Math.abs(sum(L(b, '5183')!.months) - recov)).toBeLessThan(1);
    expect(Math.abs(sum(L(b, '5185')!.months) - sum(L(b, '6116')!.months))).toBeLessThan(1);
    expect(L(b, '5183')!.months.every((v) => v === L(b, '5183')!.months[0])).toBe(true);   // flat, as Chevron is billed
    expect(Math.abs(b.noiTotal - (1099093.71 + 26400 - 120))).toBeLessThan(1);           // only the admin line is not recovered
    expect(b.checks.find((x) => x.key === 'recovery')!.ok).toBe(true);
  });

  it('D1 pool basis adds the TPND common items at the split % (janitorial at 15%)', () => {
    const gl = buildCompanion({ tpnd: parent(), split, cfg: cfg(), startMonth: 1 });
    const pool = buildCompanion({ tpnd: parent(), split, cfg: { ...cfg(), camBasis: 'pool' }, startMonth: 1 });
    const add = 0.4111 * (3600 + 0.15 * 12000);
    expect(Math.abs(pool.recoverable.total - gl.recoverable.total - add)).toBeLessThan(0.02);
    expect(Math.abs(pool.noiTotal - gl.noiTotal - add)).toBeLessThan(1);
  });

  it('D2 a typed Plaza RE tax sets TPNDC 6116 and shows TPND\'s gap without changing TPND', () => {
    const tp = parent();
    const b = buildCompanion({ tpnd: tp, split, cfg: { ...cfg(), reTaxTotal: 261507 }, startMonth: 1 });
    expect(sum(L(b, '6116')!.months)).toBe(107505.53);
    const chk = b.checks.find((c) => c.key === 'reTax')!;
    expect(chk.ok).toBe(false);
    expect(chk.detail).toContain('$154,001');
    expect(tp.find((l) => l.gl_code === '6116')!.months[0]).toBe(13106.75);
  });

  it('the fee fixed point: parent + companion fee = 4% of the combined prior-month income, within $1', () => {
    const rates = Array(12).fill(0.04);
    const before = 115000;
    const co = (ls: BudgetLine[]) => buildCompanion({ tpnd: ls, split, cfg: cfg(), startMonth: 1 });
    const r = solveCompanionFee(parent(), co, (ls) => mgmtFeeOnIncome(ls, rates, before));
    expect(r.solved).toBe(true);
    expect(r.iterations).toBeLessThan(10);
    const fc = feeCheck(r.lines, co(r.lines), rates, before)!;
    expect(Math.abs(fc.diff)).toBeLessThan(1);
    // the parent keeps 58.89% of the gross fee; the basis carries the companion's own income
    const fee = r.lines.find((l) => l.gl_code === '6112')!;
    expect((fee.driver as any).feeExtra[0]).toBeGreaterThan(110000);
    // a typed fee is never touched
    const typed = parent().map((l) => (l.gl_code === '6112' ? { ...l, override: true } : l));
    expect(solveCompanionFee(typed, co, (ls) => mgmtFeeOnIncome(ls, rates, before)).lines).toBe(typed);
  });

  it('D5 payroll: the Payroll tab\'s TPNDC wages, other payroll at TPND\'s ratio; a share shows TPND\'s gap', () => {
    const wages = { '6402': Array(12).fill(2500) };
    const b = buildCompanion({ tpnd: parent(), split, cfg: cfg(), startMonth: 1, wages });
    expect(L(b, '6402')!.months[0]).toBe(2500);
    expect(L(b, '6418')!.months[0]).toBe(200);    // 800 × 2500 / 10000
    const s = buildCompanion({ tpnd: parent(), split, cfg: { ...cfg(), payroll: { mode: 'share', pct: 0.29 } }, startMonth: 1 });
    expect(L(s, '6402')!.months[0]).toBe(2900);
    expect(s.checks.find((c) => c.key === 'payroll')!.ok).toBe(false);
    const none = buildCompanion({ tpnd: parent(), split, cfg: { ...cfg(), payroll: { mode: 'none' } }, startMonth: 1, wages });
    expect(L(none, '6402')).toBeUndefined();
  });

  it('SP: TPND share-split lines, minimums on TPNDC alone (D6), the true-up on 7490 (D3), SP in CAM (D4)', () => {
    const tp = [...parent(), line('7338', M([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5889]))];
    const c: CompanionInputs = { ...cfg(), spSplit: ['7338'], spMinimums: 'own', trueUp: { amount: -3192, month: 2 } };
    const b = buildCompanion({ tpnd: tp, split, cfg: c, startMonth: 1 });
    expect(sum(L(b, '7338')!.months)).toBe(10000);   // 4,111 from TPND's line + the floor to $10K
    expect(sum(L(b, '7430')!.months)).toBe(10000);
    expect(L(b, '7325')!.months[11]).toBe(5000);
    expect(L(b, '7490')!.months[1]).toBe(-3192);
    const noi = b.noiTotal;
    const d4 = buildCompanion({ tpnd: tp, split, cfg: { ...c, spInCam: true }, startMonth: 1 });
    expect(Math.abs(d4.recoverable.total - b.recoverable.total - 25000)).toBeLessThan(0.01);   // 7490 is not in the pool
    expect(Math.abs(d4.noiTotal - noi - 25000)).toBeLessThan(1);
  });

  it('the billing block: one row for Jan–Jul and one for Aug–Dec', () => {
    const b = buildCompanion({ tpnd: parent(), split, cfg: cfg(), startMonth: 1 });
    expect(b.billing.map((s) => [s.from, s.to])).toEqual([[0, 6], [7, 11]]);
    const s = b.billing[1];
    expect(s.rent).toBe(93122.06);
    expect(s.total).toBe(Math.round((s.rent + s.parking + s.cam + s.tax) * 100) / 100);
  });

  it('real 2026 figures: TPND\'s Yardi 2026 budget reproduces the tax estimate Chevron was billed ($9,133.58/mo) and Kara\'s TPNDC 6108 / 6924', () => {
    // BudgetWorksheet12_04_2026.xlsx (tpnd 2026 Budget Upload 12-01): 6116 157,006.11 flat; 6108 993.03/mo; 6924 2,591.16 Jan-Aug, 2,720.72 Sep-Dec
    const tp = [
      line('6116', M([...Array(11).fill(13083.84), 13083.87])),
      line('6108', M(993.03)),
      line('6924', M([...Array(8).fill(2591.16), ...Array(4).fill(2720.72)])),
    ];
    const b = buildCompanion({ tpnd: tp, split, cfg: cfg(), startMonth: 1 });
    expect(Math.round(sum(L(b, '6116')!.months))).toBe(109603);
    expect(L(b, '5185')!.months[0]).toBeCloseTo(9133.58, 1);
    expect(Math.abs(sum(L(b, '6108')!.months) - 8318.61)).toBeLessThan(1);    // Kara's 2026 TPNDC 6108
    expect(Math.abs(sum(L(b, '6924')!.months) - 22067.85)).toBeLessThan(1);   // Kara's 2026 TPNDC 6924
  });

  it('flat12 keeps the year to the cent', () => {
    expect(sum(flat12(107505.53))).toBe(107505.53);
  });
});

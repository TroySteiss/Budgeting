/* Lines typed on TPNDC's own (linked) budget (Troy 2026-12-08: "It should show exactly like the normal grid once
   created ... You can write formulas for each line to get everything tied out"): a typed line replaces its formula's
   line, CAM / income / NOI read it, the formula is kept for the label, and typed recoveries stand. Synthetic data. */
import { describe, it, expect } from 'vitest';
import { buildCompanion, companionDefaults, companionDriverLabel, companionSpReview, type CompanionInputs } from '../shared/companion.js';
import { sum, type BudgetLine, type Months } from '../shared/domain.js';

const M = (v: number): Months => Array(12).fill(v) as Months;
const line = (gl: string, months: Months): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' }, override: true, note: '', round: 0 } as BudgetLine);
const split = { to: 'tpndc', pct: 0.4111, gls: ['6614', '6116'] };
const tpnd = [line('4994', M(100000)), line('6614', M(5889)), line('6116', M(5889))];
const cfg: CompanionInputs = { ...companionDefaults('tpndc'), ownHistory: {}, payroll: { mode: 'none' }, lease: { monthly: 90000 } };
const get = (b: ReturnType<typeof buildCompanion>, gl: string) => b.lines.find((l) => l.gl_code === gl)!;

describe('lines typed on the linked TPNDC budget', () => {
  it('a typed opex line replaces the formula, shows as typed with the formula kept, and CAM follows it', () => {
    const base = buildCompanion({ tpnd, split, cfg, startMonth: 1 });
    const b = buildCompanion({ tpnd, split, cfg, startMonth: 1, typed: { '6614': { months: M(5000), note: 'contract' } } });
    expect(get(base, '6614').months[0]).toBeCloseTo(4111, 0);
    const t = get(b, '6614');
    expect(t.months).toEqual(M(5000));
    expect(t.override).toBe(true);
    expect((t.driver as any).method).toBe('manual');
    expect(t.note).toBe('contract');
    expect(sum(get(b, '5183').months) - sum(get(base, '5183').months)).toBeCloseTo(60000 - sum(get(base, '6614').months), 0);
    expect(b.income[0] - base.income[0]).toBeCloseTo(5000 - 4111, 0);
    expect(companionDriverLabel(t, b)).toMatch(/^Typed on the TPNDC budget; the formula would be TPND's line × 41\.11\/58\.89 .*\(\$49,332\)/);
  });
  it('a typed GL the formula has no line for is added; a typed CAM stands and the recovery check shows the gap', () => {
    const b = buildCompanion({ tpnd, split, cfg, startMonth: 1, typed: { '6939': { months: M(100) }, '5183': { months: M(1) } } });
    expect(get(b, '6939').months).toEqual(M(100));
    expect(companionDriverLabel(get(b, '6939'), b)).toBe('Typed on the TPNDC budget (no formula for this GL).');
    expect(get(b, '5183').months).toEqual(M(1));
    expect(b.checks.find((c) => c.key === 'recovery')!.ok).toBe(false);
  });
  it('nothing typed: the build is unchanged', () => {
    expect(JSON.stringify(buildCompanion({ tpnd, split, cfg, startMonth: 1, typed: {} }))).toBe(JSON.stringify(buildCompanion({ tpnd, split, cfg, startMonth: 1 })));
  });
});

/* Typed SP lines flow through to SP (Troy 2026-12-08: "TPNDC Changes are not flowing through to SP - make sure not
   happening anywhere else either"): the SP review, its totals, the CAM pool and the split check read what was typed. */
describe('SP lines typed on the linked TPNDC budget', () => {
  const tpSp = [...tpnd, line('7430', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5889] as Months)];
  const spCfg: CompanionInputs = { ...cfg, spProjects: { '7430': { how: 'share' } }, spInCam: true };
  const dec = (v: number): Months => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, v] as Months;
  it('a typed SP line on a shared project replaces its share in the review, the totals and CAM', () => {
    const base = buildCompanion({ tpnd: tpSp, split, cfg: spCfg, startMonth: 1 });
    expect(sum(get(base, '7430').months)).toBeCloseTo(4111, 0);
    const b = buildCompanion({ tpnd: tpSp, split, cfg: spCfg, startMonth: 1, typed: { '7430': { months: dec(10000) } } });
    const parts = b.spParts.filter((x) => x.gl === '7430');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ source: 'typed', amount: 10000, cam: true });
    expect(parts[0].formula).toBeCloseTo(4111, 0);
    expect(b.recoverable.items.find((x) => x.from === 'sp' && x.gl === '7430')!.amount).toBe(10000);
    const R = companionSpReview({ tpnd: tpSp, build: b, cfg: spCfg });
    const row = R.rows.find((r) => r.gl === '7430')!;
    expect(row).toMatchObject({ kind: 'tpnd', tpndc: 10000, plaza: 15889, cam: true });
    expect(row.typedFormula).toBeCloseTo(4111, 0);
    expect(R.totals.tpndc).toBe(10000);
    expect(R.totals.cam).toBe(10000);
  });
  it('a typed SP GL with no formula gets its own row, in CAM by the D4 default', () => {
    const b = buildCompanion({ tpnd: tpSp, split, cfg: spCfg, startMonth: 1, typed: { '7325': { months: dec(3000), note: 'roof patch' } } });
    const R = companionSpReview({ tpnd: tpSp, build: b, cfg: spCfg });
    expect(R.rows.find((r) => r.gl === '7325')).toMatchObject({ kind: 'typed', tpndc: 3000, plaza: 3000, cam: true, typedFormula: 0, note: 'roof patch' });
    expect(R.totals.tpndc).toBeCloseTo(3000 + 4111, 0);
    expect(b.recoverable.items.find((x) => x.from === 'sp' && x.gl === '7325')!.amount).toBe(3000);
  });
  it('a typed GL stands in for a TPNDC-tab SP line on it: that row shows 0 and says so', () => {
    const own: CompanionInputs = { ...spCfg, sp: [{ gl: '7325', months: dec(2000) }] };
    const b = buildCompanion({ tpnd: tpSp, split, cfg: own, startMonth: 1, typed: { '7325': { months: dec(3000) } } });
    const R = companionSpReview({ tpnd: tpSp, build: b, cfg: own });
    expect(R.rows.find((r) => r.kind === 'own')).toMatchObject({ tpndc: 0, typedFormula: 2000, todo: '' });
    expect(R.rows.find((r) => r.kind === 'typed')).toMatchObject({ gl: '7325', tpndc: 3000, typedFormula: 2000 });
    expect(R.totals.tpndc).toBeCloseTo(3000 + 4111, 0);
  });
  it('a typed split GL: the split check shows TPND + the typed line, not the formula', () => {
    const b = buildCompanion({ tpnd: tpSp, split, cfg: spCfg, startMonth: 1, typed: { '6614': { months: M(5000) } } });
    const s = b.splits.find((x) => x.gl === '6614')!;
    expect(s.tpndc).toBe(60000);
    expect(s.onBudget).toBeCloseTo(49332, 0);
    expect(b.checks.find((c) => c.key === 'split')!.detail).toMatch(/6614: typed on the TPNDC budget \(\$60,000; the split would be \$49,332\)/);
  });
});

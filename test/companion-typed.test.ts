/* Lines typed on TPNDC's own (linked) budget (Troy 2026-12-08: "It should show exactly like the normal grid once
   created ... You can write formulas for each line to get everything tied out"): a typed line replaces its formula's
   line, CAM / income / NOI read it, the formula is kept for the label, and typed recoveries stand. Synthetic data. */
import { describe, it, expect } from 'vitest';
import { buildCompanion, companionDefaults, companionDriverLabel, type CompanionInputs } from '../shared/companion.js';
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

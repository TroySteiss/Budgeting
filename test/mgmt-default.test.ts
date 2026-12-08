/* The default fee % when 6112 is split to a companion (Troy 2026-12-08: "What is going on with TPND's Management fee??
   When reverted to default, shows as 8.44%"). The template's Q4 actual is TPND's posted fee ÷ TPND's own income, but
   that fee billed on TPND + TPNDC, so it reads about double. Synthetic figures only. */
import { describe, it, expect } from 'vitest';
import { defaultMgmtPct, defaultAnnualInputs, ALLOC_OUT_DEFAULTS, allocOutFor } from '../shared/annual.js';

const tpl = { mgmtFee: { actualPct: 0.084409, actualFee: 9029, actualIncome: 106966.71, matrix: { '5%': 0.04, '12%': 0.04, '13%': 0.05, '17%': 0.06 }, override: null, notes: '' } } as any;

describe('default management fee %', () => {
  it("a fee split to a companion defaults to the matrix's base rate, not the Q4 actual on its own income", () => {
    expect(defaultMgmtPct(tpl, ALLOC_OUT_DEFAULTS.tpnd)).toBe(0.04);
  });
  it('an unsplit fee (or a split that leaves 6112 alone) keeps the Q4 actual', () => {
    expect(defaultMgmtPct(tpl, null)).toBe(0.0844);
    expect(defaultMgmtPct(tpl, { ...ALLOC_OUT_DEFAULTS.tpnd, gls: ['6604'] })).toBe(0.0844);
  });
  it('a split fee with no matrix on the template falls back to the Q4 actual; no template = null', () => {
    expect(defaultMgmtPct({ mgmtFee: { ...tpl.mgmtFee, matrix: {} } } as any, ALLOC_OUT_DEFAULTS.tpnd)).toBe(0.0844);
    expect(defaultMgmtPct(null, ALLOC_OUT_DEFAULTS.tpnd)).toBeNull();
  });
  it("a new TPND budget saves 4%; another site's saves its Q4 actual", () => {
    const t = { ...tpl, lastActual: { month: 10 } };
    expect(defaultAnnualInputs(2027, 100, null, null, [], t, 10, allocOutFor(undefined, 'tpnd')).mgmtPct).toBe(0.04);
    expect(defaultAnnualInputs(2027, 100, null, null, [], t, 10, allocOutFor(undefined, 'clnd')).mgmtPct).toBe(0.0844);
    expect(defaultAnnualInputs(2027, 100, null, null, [], t, 10).mgmtPct).toBe(0.0844);
  });
});

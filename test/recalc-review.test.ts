import { describe, it, expect } from 'vitest';
import { recalcReview, zero12, type BudgetLine, type Months } from '../shared/domain.js';
import { ENGINE_VERSION, ENGINE_CHANGES, changesSince } from '../shared/annual.js';

const flat = (v: number): Months => Array(12).fill(v);
const line = (gl: string, months: Months, method = 'baseline', override = false): BudgetLine =>
  ({ gl_code: gl, months, driver: { method } as any, override, note: '' });

describe('recalcReview', () => {
  it('lists only the lines that move, largest year change first, with income / expense / NOI', () => {
    const before = [line('4994', flat(1000), 'gpr'), line('6303', flat(100)), line('6550', flat(50)), line('6701', flat(20), 'manual', true)];
    const after = [line('4994', flat(1000), 'gpr'), line('6303', flat(110), 'wavg'), line('6550', flat(40)), line('6701', flat(20), 'manual', true)];
    const r = recalcReview(before, after);
    expect(r.rows.map((x) => x.gl)).toEqual(['6303', '6550']);            // +120 and -120: a tie, broken by GL
    const a = r.rows.find((x) => x.gl === '6303')!;
    expect(a.methodBefore).toBe('baseline');
    expect(a.methodAfter).toBe('wavg');
    expect(a.before[0]).toBe(100);
    expect(a.after[0]).toBe(110);
    expect(r.income).toEqual({ before: 12000, after: 12000 });
    expect(r.expense).toEqual({ before: 12 * 170, after: 12 * 170 });
    expect(r.noi.before).toBe(r.noi.after);
  });

  it('counts a GL that appears or disappears, and ignores sub-cent noise', () => {
    const before = [line('6303', flat(100)), line('6550', flat(50))];
    const after = [line('6303', flat(100.001)), line('6560', flat(5))];
    const r = recalcReview(before, after);
    expect(r.rows.map((x) => x.gl).sort()).toEqual(['6550', '6560']);
    expect(r.rows.find((x) => x.gl === '6550')!.after).toEqual(zero12());
    expect(r.expense.after - r.expense.before).toBeCloseTo(-540, 1);
    expect(r.noi.after - r.noi.before).toBeCloseTo(540, 1);
  });

  it('is empty when nothing moves', () => {
    const l = [line('6303', flat(100))];
    expect(recalcReview(l, l.map((x) => ({ ...x, months: [...x.months] }))).rows).toEqual([]);
  });
});

describe('ENGINE_CHANGES', () => {
  it('starts with the version in force (bump both together)', () => {
    expect(ENGINE_CHANGES[0].v).toBe(ENGINE_VERSION);
  });
  it('is newest first with no repeats', () => {
    const vs = ENGINE_CHANGES.map((c) => c.v);
    expect(new Set(vs).size).toBe(vs.length);
    expect([...vs].sort().reverse()).toEqual(vs);
  });
  it('changesSince lists only the newer versions', () => {
    expect(changesSince(ENGINE_VERSION)).toEqual({ list: [], older: false });
    const s = changesSince('2026-11-19c');
    expect(s.older).toBe(false);
    expect(s.list.map((c) => c.v)).toEqual(['2026-12-07a', '2026-11-30b', '2026-11-30a', '2026-11-25b', '2026-11-25a', '2026-11-19e', '2026-11-19d']);
    expect(changesSince(null)).toMatchObject({ older: true });
    expect(changesSince(null).list.length).toBe(ENGINE_CHANGES.length);
    expect(changesSince('2026-11-10a').older).toBe(true);
  });
});

describe('rounding-only moves (Troy 2026-11-30: "previously applied WAVG formula cards carrying the old mrounds")', () => {
  const withDrv = (gl: string, months: Months, driver: Record<string, unknown>): BudgetLine =>
    ({ gl_code: gl, months, driver: driver as any, override: false, note: '' } as BudgetLine);
  it('same formula, multiple $250 → $10, months within the old multiple: flagged rounding, not a real change', () => {
    const b = withDrv('6604', [250, 500, 250, 500, 250, 500, 250, 500, 250, 500, 250, 500] as Months, { method: 'baseline', shape: 'wavg', pct: 0.05, mult: 250, base: 4000 });
    const a = withDrv('6604', [310, 430, 300, 440, 320, 420, 310, 430, 300, 440, 320, 430] as Months, { method: 'baseline', shape: 'wavg', pct: 0.05, mult: 10, base: 4000 });
    const r = recalcReview([b], [a]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].rounding).toBe(true);
  });
  it('a formula that changed too (another %, another shape) is a real change', () => {
    const b = withDrv('6604', flat(500), { method: 'baseline', shape: 'wavg', pct: 0.05, mult: 250 });
    const a = withDrv('6604', flat(510), { method: 'baseline', shape: 'wavg', pct: 0.07, mult: 10 });
    expect(recalcReview([b], [a]).rows[0].rounding).toBeUndefined();
    const a2 = withDrv('6604', flat(510), { method: 'baseline', shape: 'flat', pct: 0.05, mult: 10 });
    expect(recalcReview([b], [a2]).rows[0].rounding).toBeUndefined();
  });
  it('same multiple but the months moved (new data): a real change', () => {
    const b = withDrv('6604', flat(500), { method: 'baseline', shape: 'wavg', pct: 0.05, mult: 10 });
    const a = withDrv('6604', flat(520), { method: 'baseline', shape: 'wavg', pct: 0.05, mult: 10 });
    expect(recalcReview([b], [a]).rows[0].rounding).toBeUndefined();
  });
});
describe('rounding-only: key order', () => {
  it('a nested driver object with its keys reordered (as Postgres returns it) is still the same formula', () => {
    const mk = (months: Months, driver: Record<string, unknown>): BudgetLine => ({ gl_code: '6614', months, driver: driver as any, override: false, note: '' } as BudgetLine);
    const b = mk(flat(500), { method: 'baseline', shape: 'actual', mult: 250, billSmooth: { filled: [], refill: 0, spread: [{ to: [9], from: 10, amount: 1 }] } });
    const a = mk(flat(510), { billSmooth: { spread: [{ from: 10, to: [9], amount: 1 }], filled: [], refill: 0 }, mult: 10, shape: 'actual', method: 'baseline' });
    expect(recalcReview([b], [a]).rows[0].rounding).toBe(true);
  });
});

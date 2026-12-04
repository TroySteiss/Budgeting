import { describe, it, expect } from 'vitest';
import { draftChangedMonths, stillChanging, scaleKeepShape, clearedImportMonths, importShapeOf, wavg121 } from '../shared/domain.js';

const m = (...v: number[]) => [...v, ...Array(12 - v.length).fill(0)];

describe('draftChangedMonths (import review)', () => {
  it('a month typed in the file that the budget does not have yet is a change', () => {
    expect(draftChangedMonths(m(200, 0, 0, 200), m(100, 0, 0, 100), m(100, 0, 0, 100))).toEqual([0, 3]);
  });
  it('the budget already holds the file\'s number (it moved after the export): not a change', () => {
    // 6935-style: exported 100s, the RM typed 200s, the budget has since taken the 200s (an earlier import accepted)
    expect(draftChangedMonths(m(200, 0, 0, 200), m(100, 0, 0, 100), m(200, 0, 0, 200))).toEqual([]);
    // 7018-style: exported with 3,000 in a month, the file and the budget now both say 0
    expect(draftChangedMonths(m(0, 0, 0, 0, 0, 0), m(0, 0, 0, 0, 0, 3000), m(0, 0, 0, 0, 0, 0))).toEqual([]);
  });
  it('a month left as exported is not a change, even when the budget has moved since', () => {
    expect(draftChangedMonths(m(100), m(100), m(150))).toEqual([]);
  });
  it('a line missing from the export or the budget reads as zero; closed months never count', () => {
    expect(draftChangedMonths(m(50, 60), undefined, undefined)).toEqual([0, 1]);
    expect(draftChangedMonths(m(50, 60), undefined, undefined, new Set([0]))).toEqual([1]);
  });
  it('ignores sub-cent differences', () => {
    expect(draftChangedMonths(m(100.004), m(100), m(100))).toEqual([]);
  });
});

describe('stillChanging (a review held earlier)', () => {
  it('drops the months the budget now already has', () => {
    expect(stillChanging([0, 3, 6], m(200, 0, 0, 200, 0, 0, 200), m(200, 0, 0, 100, 0, 0, 0))).toEqual([3, 6]);
    expect(stillChanging([0], m(200), m(200))).toEqual([]);
  });
});

describe('scaleKeepShape (a GL total set in a review, Troy 2026-12-03)', () => {
  const shape = [100, 200, 300, 400, 0, 0, 0, 0, 0, 0, 0, 0];
  it('5% raises every month 5%', () => {
    expect(scaleKeepShape(shape, new Set(), { pct: 0.05 })).toEqual([105, 210, 315, 420, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
  it('a new total keeps the shape and lands on the total to the cent', () => {
    const out = scaleKeepShape(shape, new Set(), { total: 1234.57 });
    expect(Math.round(out.reduce((a, v) => a + v, 0) * 100) / 100).toBe(1234.57);
    expect(out[3] / out[0]).toBeCloseTo(4, 2);
    expect(out.slice(4).every((v) => v === 0)).toBe(true);
  });
  it('closed months stay; the rest take the total', () => {
    const out = scaleKeepShape([50, 100, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0], new Set([0]), { total: 450 });
    expect(out.slice(0, 3)).toEqual([50, 200, 200]);
  });
  it('an empty year is spread evenly', () => {
    expect(scaleKeepShape(Array(12).fill(0), new Set(), { total: 1200 })).toEqual(Array(12).fill(100));
  });
});

describe('clearedImportMonths (an imported number deleted in the workbook)', () => {
  // exported with $0 in Apr; the RM typed $1,500, it was imported; then the RM emptied the cell and imported again
  it('the emptied month is a change back to $0', () => {
    expect(draftChangedMonths(m(100, 100, 100, 0), m(100, 100, 100, 0), m(100, 100, 100, 1500))).toEqual([]);
    expect(clearedImportMonths(m(100, 100, 100, 0), m(100, 100, 100, 1500), [3])).toEqual([3]);
  });
  it('a month the budget moved on its own (not imported) is not', () => {
    expect(clearedImportMonths(m(100, 100, 100, 0), m(100, 100, 100, 1500), [])).toEqual([]);
  });
  it('the file still has a number there, the budget is already $0, or the month is closed: not', () => {
    expect(clearedImportMonths(m(100, 100, 100, 1500), m(100, 100, 100, 1500), [3])).toEqual([]);
    expect(clearedImportMonths(m(100, 100, 100, 0), m(100, 100, 100, 0), [3])).toEqual([]);
    expect(clearedImportMonths(m(100, 100, 100, 0), m(100, 100, 100, 1500), [3], new Set([3]))).toEqual([]);
  });
});

describe('importShapeOf (which formula an imported line reads as)', () => {
  const t12 = [900, 800, 700, 500, 400, 300, 300, 300, 400, 600, 800, 900];
  it('flatlined over a WAVG reads as flat, with MROUND slack', () => {
    expect(importShapeOf(Array(12).fill(250), new Set(), { formula: wavg121(t12), t12 })).toBe('flat');
    expect(importShapeOf([250, 250, 255, 250, 245, 250, 250, 250, 250, 250, 250, 250], new Set(), {})).toBe('flat');
  });
  it('only the open months count: posted actuals are ignored', () => {
    expect(importShapeOf([999, 10, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250], new Set([0, 1]), {})).toBe('flat');
    expect(importShapeOf(Array(12).fill(250), new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), {})).toBeNull();
  });
  it('every open month $0 is zero', () => {
    expect(importShapeOf(Array(12).fill(0), new Set(), {})).toBe('zero');
  });
  it('the formula it replaced, at a new level', () => {
    const formula = [100, 120, 140, 160, 180, 200, 200, 180, 160, 140, 120, 100];
    expect(importShapeOf(formula.map((v) => v * 1.1), new Set(), { formula, t12 })).toBe('formula');
  });
  it('the T12 month by month, or 1-2-1 weighted', () => {
    expect(importShapeOf(t12.map((v) => v * 1.03), new Set(), { t12 })).toBe('actual');
    expect(importShapeOf(wavg121(t12).map((v) => Math.round(v * 1.05)), new Set(), { t12 })).toBe('wavg');
  });
  it('a formula that is the same shape as a T12 shape keeps the formula (ties go to the formula)', () => {
    expect(importShapeOf(wavg121(t12).map((v) => v * 1.2), new Set(), { formula: wavg121(t12), t12 })).toBe('formula');
  });
  it('months that fit nothing read as nothing', () => {
    expect(importShapeOf([100, 900, 50, 700, 20, 300, 800, 10, 400, 600, 30, 500], new Set(), { formula: wavg121(t12), t12 })).toBeNull();
  });
});

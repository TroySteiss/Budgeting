import { describe, it, expect } from 'vitest';
import { draftChangedMonths, stillChanging } from '../shared/domain.js';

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

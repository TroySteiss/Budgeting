import { describe, it, expect } from 'vitest';
import { hapOutOfGpr, type BudgetLine } from '../shared/domain.js';
import { buildBudgetCsv } from '../src/csv-export.js';

const ln = (gl: string, months: number[]): BudgetLine => ({ gl_code: gl, months: months as any, driver: { method: 'manual' } as any, override: false, note: '' });
const flat = (v: number) => Array(12).fill(v);
// calendar months Jan..Dec; the last posted month is November (index 10)
const cal = { '4994': flat(400000), '4996': [0, 0, 0, 0, 0, 0, 0, 0, 0, 2883, 5073, 0] };

describe('hapOutOfGpr (Yardi CSV)', () => {
  it('a $0 HAP line takes the last posted month every month, and GPR gives up the same', () => {
    const { lines, moved } = hapOutOfGpr([ln('4994', flat(450000)), ln('4996', flat(0))], cal, 11);
    expect(moved).toEqual({ '4996': 5073 });
    expect(lines.find((l) => l.gl_code === '4996')!.months).toEqual(flat(5073));
    expect(lines.find((l) => l.gl_code === '4994')!.months).toEqual(flat(444927));
  });
  it('GPR + HAP is unchanged month by month (GPR keeps its own steps)', () => {
    const g = [438587, 442973, 447403, 447403, 451877, 451877, 451877, 451877, 451877, 451877, 451877, 451877];
    const { lines } = hapOutOfGpr([ln('4994', g), ln('4996', flat(0))], cal, 11);
    const both = lines.find((l) => l.gl_code === '4994')!.months.map((v, i) => v + lines.find((l) => l.gl_code === '4996')!.months[i]);
    expect(both).toEqual(g);
  });
  it('a HAP line the budget already carries is left alone (GPR is already net of it)', () => {
    const before = [ln('4994', flat(450000)), ln('4996', flat(1101))];
    const { lines, moved } = hapOutOfGpr(before, cal, 11);
    expect(moved).toEqual({});
    expect(lines).toBe(before);
  });
  it('no HAP posted in the last month, or no financials: nothing moves', () => {
    expect(hapOutOfGpr([ln('4994', flat(1)), ln('4996', flat(0))], cal, 12).moved).toEqual({});
    expect(hapOutOfGpr([ln('4994', flat(1)), ln('4996', flat(0))], null, 11).moved).toEqual({});
  });
  it('4995 and 4996 each move their own last month; a HAP line missing from the budget is added', () => {
    const { lines, moved } = hapOutOfGpr([ln('4994', flat(100000))], { '4995': flat(300), '4996': flat(700) }, 6);
    expect(moved).toEqual({ '4995': 300, '4996': 700 });
    expect(lines.find((l) => l.gl_code === '4994')!.months).toEqual(flat(99000));
    expect(lines.find((l) => l.gl_code === '4995')!.months).toEqual(flat(300));
  });
  it('the CSV rows carry the moved amounts', () => {
    const coa = [{ code: '4994', csv_order: 1 }, { code: '4996', csv_order: 2 }] as any;
    const { lines } = hapOutOfGpr([ln('4994', flat(450000)), ln('4996', flat(0))], cal, 11);
    const rows = buildBudgetCsv(coa, lines, { propertyId: 'cwnd', year: 2027, description: 'x' }).split('\r\n');
    expect(rows[3].endsWith(',' + flat(444927).join(','))).toBe(true);
    expect(rows[4].endsWith(',' + flat(5073).join(','))).toBe(true);
  });
});

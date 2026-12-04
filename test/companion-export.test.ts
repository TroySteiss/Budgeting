/* The companion book's outputs (TPNDC on TPND, 2026-12-04): its Yardi CSV in the same byte-exact layout as every upload,
   and the Excel TPNDC tab, whose split lines are formulas on the Budget Worksheet's TPND rows. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { generateAnnualLines, defaultAnnualInputs, refColumn, type AnnualSources } from '../shared/annual.js';
import { sum, type CoaAccount, type Months } from '../shared/domain.js';
import { buildBudgetCsv } from '../src/csv-export.js';
import { buildReviewWorkbook } from '../src/xlsx-export.js';
import { buildCompanion, companionDefaults } from '../shared/companion.js';

const coaList: CoaAccount[] = JSON.parse(readFileSync(join(process.cwd(), 'seed', 'coa.json'), 'utf8')).map((a: any) => ({ active: true, ...a }));
const cal = (v: number): Months => Array(12).fill(v) as Months;
const actual: Record<string, Months> = { '4994': cal(100000), '5031': cal(-3000), '6116': cal(13000), '6604': cal(4400), '6620': cal(1400), '6917': cal(300), '7300': cal(29000) };
const split = { to: 'tpndc', pct: 0.4111, gls: ['6604', '6614', '6620', '6622', '6108', '6112', '6116', '6924'] };

function parent() {
  const inputs = { ...defaultAnnualInputs(2027, 11, actual, null, coaList, null, 71), allocOut: split, mgmtPct: 0.04 };
  const src: AnnualSources = { actual, lastMonth: 11, propertyCode: 'tpnd' } as any;
  return { inputs, lines: generateAnnualLines(coaList, inputs, src) };
}

describe('companion outputs', () => {
  it('the TPNDC Yardi CSV: the full chart in csv_order, property tpndc, the lease and recoveries in place', () => {
    const p = parent();
    const b = buildCompanion({ tpnd: p.lines, split, cfg: companionDefaults('tpndc'), startMonth: 1 });
    const csv = buildBudgetCsv(coaList, b.lines, { propertyId: 'tpndc', year: 2027, description: 'tpndc 2027 Budget Upload TS 12042026' });
    const tpnd = buildBudgetCsv(coaList, p.lines, { propertyId: 'tpnd', year: 2027, description: 'x' });
    const rows = csv.split('\r\n'), trows = tpnd.split('\r\n');
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(rows.length).toBe(trows.length);
    expect(rows.slice(3).map((r) => r.split(',')[1])).toEqual(trows.slice(3).map((r) => r.split(',')[1]));
    expect(rows[1].startsWith('1,tpndc,Cash,1/1/2027,tpndc 2027 Budget Upload TS 12042026,12,1,')).toBe(true);
    const r5118 = rows.find((r) => r.split(',')[1] === '5118')!.split(',');
    expect(r5118.slice(12)).toEqual([...Array(7).fill('90497.63'), ...Array(5).fill('93122.06')]);
    const r5003 = rows.find((r) => r.split(',')[1] === '5003')!.split(',');
    expect(r5003[12]).toBe('-90497.63');
  });

  it('the Excel TPNDC tab: split lines are formulas on the Budget Worksheet, every formula carries its value', async () => {
    const p = parent();
    const b = buildCompanion({ tpnd: p.lines, split, cfg: companionDefaults('tpndc'), startMonth: 1 });
    const buf = await buildReviewWorkbook({
      propertyCode: 'tpnd', propertyName: 'TPND', year: 2027, units: 71, coa: coaList, lines: p.lines, inputs: p.inputs, uw: null, annual: true,
      refs: [{ key: 'actual', label: 'T12 actuals', period: 'Dec 2025-Nov 2026', ...refColumn(actual) }],
      companion: { build: b, code: 'tpndc', name: 'The Plaza Commercial', fee: null },
    } as any);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
    const ws = wb.getWorksheet('TPNDC')!;
    expect(ws).toBeTruthy();
    let r6604 = 0, rNoi = 0;
    ws.eachRow((row, n) => { if (String(row.getCell(1).value) === '6604' && !r6604) r6604 = n; if (/^NET OPERATING INCOME/.test(String(row.getCell(2).value))) rNoi = n; });
    const c = ws.getCell(r6604, 4).value as any;
    expect(String(c.formula)).toMatch(/^ROUND\('Budget Worksheet'!E\d+\*0\.4111\/0\.5889,2\)$/);
    expect(c.result).toBeCloseTo(b.lines.find((l) => l.gl_code === '6604')!.months[0], 2);
    const noi = ws.getCell(rNoi, 16).value as any;
    expect(noi.result).toBeCloseTo(b.noiTotal, 0);
    expect(Math.round(sum(b.noi))).toBe(Math.round(b.noiTotal));
  });
});

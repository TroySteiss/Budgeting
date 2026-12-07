/* Excel export — the Payroll sheet flows into each property's Budget sheet
   (Troy 2026-11-03): wage rows are inputs, every other payroll GL is
   "Ratio used × TOTAL WAGES", the Budget sheet's payroll rows are live
   references, and the portfolio carries a Payroll Summary. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { generateAnnualLines, defaultAnnualInputs, refColumn, type AnnualSources } from '../shared/annual.js';
import { sum, type CoaAccount, type Months } from '../shared/domain.js';
import { buildReviewWorkbook, buildPortfolioWorkbook, type ReviewArgs } from '../src/xlsx-export.js';
import { fillCachedResults } from '../src/xlsx-calc.js';

// the seed chart has no `active` flag (the database sets it) — the export only lays out active accounts
const coaList: CoaAccount[] = JSON.parse(readFileSync(join(process.cwd(), 'seed', 'coa.json'), 'utf8')).map((a: any) => ({ active: true, ...a }));
const cal = (vals: number[]): Months => vals as Months;
const actual: Record<string, Months> = {
  '4994': cal(Array(12).fill(10000)), '5031': cal(Array(12).fill(-400)), '6116': cal(Array(12).fill(900)),
  '6402': cal(Array(12).fill(2000)), '6404': cal(Array(12).fill(1000)), '6418': cal(Array(12).fill(300)), '6422': cal(Array(12).fill(150)),
  '6604': cal(Array(12).fill(200)), '7300': cal(Array(12).fill(1500)),
};
const budgetCal: Record<string, Months> = { '6402': cal(Array(12).fill(2100)), '6404': cal(Array(12).fill(900)), '6418': cal(Array(12).fill(450)) };

function args(code: string, basis: 't12' | 'budget' | 'mix' = 't12'): ReviewArgs {
  const inputs = { ...defaultAnnualInputs(2026, 10, actual, null, coaList, null, 10), wagesFromRoster: true, burdenBasis: basis };
  const src: AnnualSources = { actual, budget: budgetCal, lastMonth: 10, payrollWages: { '6402': 36000, '6404': 12000 } };
  const lines = generateAnnualLines(coaList, inputs, src);
  return {
    propertyCode: code, propertyName: `Test ${code}`, year: 2026, units: 10, coa: coaList, lines, inputs, uw: null, annual: true,
    refs: [{ key: 'actual', label: 'T12 actuals', period: 'Nov 2024-Oct 2025', ...refColumn(actual) }, { key: 'budget', label: '2025 budget', period: '2025', ...refColumn(budgetCal) }],
    payrollHist: { t12: actual, t12Label: 'T12 actuals', budget: budgetCal, budgetLabel: '2025 budget' },
  };
}
async function load(buf: Buffer): Promise<ExcelJS.Workbook> { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any); return wb; }
const rowOfCode = (ws: ExcelJS.Worksheet, code: string): number => {
  let found = 0;
  ws.eachRow((row, n) => { if (!found && String(row.getCell(1).value) === code) found = n; });
  return found;
};
const formulaOf = (c: ExcelJS.Cell): string => (c.value && typeof c.value === 'object' && 'formula' in (c.value as any)) ? String((c.value as any).formula) : '';
const resultOf = (c: ExcelJS.Cell): any => (c.value && typeof c.value === 'object' && 'formula' in (c.value as any)) ? (c as any).model.result : c.value;

describe('Payroll sheet → Budget sheet', () => {
  it('wage rows are inputs, burden rows are Ratio used × TOTAL WAGES, and the Budget sheet reads every payroll row from the Payroll sheet', async () => {
    const a = args('tst');
    const wb = await load(await buildReviewWorkbook(a));
    // the Yardi budget file's tabs (Troy 2026-11-18: "way too many extra tabs"), Raw Data (org rule), Formulas hidden
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Budget Worksheet', 'Payroll', 'Summary', 'Raw Data', 'Formulas']);
    const pay = wb.getWorksheet('Payroll')!, bud = wb.getWorksheet('Budget Worksheet')!;
    const rW = rowOfCode(pay, '6402'), rB = rowOfCode(pay, '6418'), rM = rowOfCode(pay, '6404');
    expect(rW && rB && rM).toBeTruthy();
    // roster wages flat, no March step: 36,000 / 12
    expect(resultOf(pay.getCell(rW, 3))).toBeCloseTo(3000, 2);
    expect(formulaOf(pay.getCell(rW, 3))).toBe('');
    // TOTAL WAGES row sits right under the last wage GL (6407 in the chart) and adds every wage row
    let wagesRow = 0;
    pay.eachRow((row, n) => { if (!wagesRow && n > 5 && String(row.getCell(2).value || '').includes('TOTAL WAGES')) wagesRow = n; });
    expect(wagesRow).toBe(rowOfCode(pay, '6407') + 1);
    expect(formulaOf(pay.getCell(wagesRow, 3))).toBe(['6402', '6404', '6405', '6407'].map((g) => `C${rowOfCode(pay, g)}`).join('+'));
    // 6418: T12 ratio 3,600 / 36,000 = 10% → Ratio used (W) = T12 % of wages (U); months = $W × wages
    expect(formulaOf(pay.getCell(rB, 23))).toBe(`IF(P${rB}<>0,U${rB},V${rB})`);   // no T12 history → the CY budget's ratio, as the engine
    expect(resultOf(pay.getCell(rB, 23))).toBeCloseTo(0.1, 4);
    // spec 1.2: each month = Ratio used × that month's factor (col Z on: its ratio ÷ the year's) × wages — the engine's month
    expect(formulaOf(pay.getCell(rB, 3))).toBe(`$W${rB}*Z${rB}*C${wagesRow}`);
    expect(resultOf(pay.getCell(rB, 3))).toBeCloseTo(400, 1);                       // the engine's January, to the cent
    expect(Number(pay.getCell(rB, 26).value)).toBeCloseTo(400 / (0.1 * 4000), 6);
    expect(formulaOf(pay.getCell(rB, 21))).toBe(`IF($P$${wagesRow}<>0,P${rB}/$P$${wagesRow},"")`);
    expect(resultOf(pay.getCell(rB, 16))).toBeCloseTo(3600, 1);     // T12 actuals column
    expect(resultOf(pay.getCell(rB, 17))).toBeCloseTo(5400, 1);     // CY budget column
    // the Budget sheet's payroll rows are references into the Payroll sheet
    const bW = rowOfCode(bud, '6402'), bB = rowOfCode(bud, '6418');
    expect(formulaOf(bud.getCell(bW, 5))).toBe(`Payroll!C${rW}`);
    expect(formulaOf(bud.getCell(bB, 9))).toBe(`Payroll!G${rB}`);
    expect(resultOf(bud.getCell(bB, 5))).toBeCloseTo(400, 1);
    expect(String(bud.getCell(bB, 3).value)).toContain('→ Payroll sheet');
    // a non-payroll row shows its own arithmetic on the T12 sheet and its increase factor (2026-11-18), not the Payroll sheet
    const b6604 = rowOfCode(bud, '6604');
    expect(formulaOf(bud.getCell(b6604, 5))).toContain(`'Raw Data'!J${b6604}*(1+$D${b6604})`);
    // the historicals sit below the budget block
    let histHead = 0;
    pay.eachRow((row, n) => { if (!histHead && String(row.getCell(2).value || '').startsWith('T12 actuals — by calendar month')) histHead = n; });
    expect(histHead).toBeGreaterThan(rB);
    expect(resultOf(pay.getCell(histHead + 1, 3))).toBeDefined();
  });

  it("the ratio defaults follow the budget's burden basis", async () => {
    const mixWb = await load(await buildReviewWorkbook(args('mix', 'mix')));
    const pay = mixWb.getWorksheet('Payroll')!;
    const rB = rowOfCode(pay, '6418');
    expect(formulaOf(pay.getCell(rB, 23))).toBe(`IF(P${rB}<>0,IF(Q${rB}<>0,AVERAGE(U${rB},V${rB}),U${rB}),V${rB})`);
    expect(resultOf(pay.getCell(rB, 23))).toBeCloseTo((0.1 + 0.15) / 2, 4);
    const budWb = await load(await buildReviewWorkbook(args('bud', 'budget')));
    expect(formulaOf(budWb.getWorksheet('Payroll')!.getCell(rB, 23))).toBe(`IF(Q${rB}<>0,V${rB},U${rB})`);
  });

  it('portfolio: a Payroll Summary behind the Portfolio tab, one live row per property', async () => {
    const wb = await load(await buildPortfolioWorkbook([args('aaa'), args('bbb')], 'Test portfolio'));
    const names = wb.worksheets.map((w) => w.name);
    expect(names.slice(0, 4)).toEqual(['Portfolio Comps', 'Schedule', 'Portfolio', 'Payroll Summary']);   // comps panel + Schedule lead the portfolio workbook
    expect(names).toContain('AAA Payroll');
    const ps = wb.getWorksheet('Payroll Summary')!;
    expect(String(ps.getCell(4, 1).value)).toBe('AAA');
    expect(formulaOf(ps.getCell(4, 2))).toMatch(/^'AAA Payroll'!\$O\$\d+$/);
    expect(formulaOf(ps.getCell(5, 3))).toMatch(/^'BBB Payroll'!\$P\$\d+$/);
    expect(formulaOf(ps.getCell(4, 7))).toMatch(/^INDEX\('AAA Payroll'!\$B\$\d+:\$B\$\d+,MATCH\(MAX/);
    expect(formulaOf(ps.getCell(6, 2))).toBe('SUM(B4:B5)');
    const a = args('aaa');
    const payTot = a.lines.filter((l) => coaList.find((c) => c.code === l.gl_code)?.pcode === '10').reduce((s2, l) => s2 + sum(l.months), 0);
    expect(resultOf(ps.getCell(4, 2))).toBeCloseTo(payTot, 0);
    // the AAA Budget sheet's payroll rows point at the prefixed Payroll sheet
    const bud = wb.getWorksheet('AAA Budget')!;
    expect(formulaOf(bud.getCell(rowOfCode(bud, '6402'), 5))).toMatch(/^'AAA Payroll'!C\d+$/);
  });
});

describe('Budget Comps sheet (the budget-comps summary panel) and the Schedule', () => {
  const withTrend = (code: string, region: string, k: number): ReviewArgs => {
    const a = args(code);
    const noi = refColumn(actual).totals['7280'];
    return { ...a, region, summaryLabels: { t12: 'Oct. 25 T12', t4: 'Oct. T4 Ann.', draft: 'Draft #1' },
      refs: [...(a.refs || []), { key: 'ann4', label: '4 mo annualized', period: '', ...refColumn(Object.fromEntries(Object.entries(actual).map(([g, m]) => [g, m[0] * 12 * k]))) }],
      noiTrend: [{ label: 'Aug.', noi: null }, { label: 'Sep.', noi: Math.round(noi * 0.98) }, { label: 'Oct.', noi }] };
  };
  it('a property workbook\'s Summary is the budget-comps panel (Troy\'s layout) off the Budget Worksheet, plus the extra block', async () => {
    const a = withTrend('tst', 'Minot ND', 1.02);
    const wb = await load(await buildReviewWorkbook({ ...a, inputs: { ...a.inputs, capital: 1000000 } }));
    expect(wb.getWorksheet('Budget Comps')).toBeUndefined();
    const sm = wb.getWorksheet('Summary')!, bud = wb.getWorksheet('Budget Worksheet')!;
    const r5070 = rowOfCode(bud, '5070'), r7280 = rowOfCode(bud, '7280');
    // the panel: T12 | T4 ann. | draft, GR% over T12, its fills and number formats
    expect(String(sm.getCell('B8').value)).toBe('Total Rental Income');
    expect(formulaOf(sm.getCell('C8'))).toBe(`+'Budget Worksheet'!T${r5070}`);
    expect(formulaOf(sm.getCell('E8'))).toBe(`+'Budget Worksheet'!R${r5070}`);
    expect((sm.getCell('C8').fill as any).fgColor.argb).toBe('FFDDEBF7');
    expect((sm.getCell('D8').fill as any).fgColor.argb).toBe('FFE2EFDA');
    expect(sm.getCell('E8').numFmt).toBe('_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"??_);_(@_)');
    expect(sm.getCell('C3').border?.top?.style).toBe('medium');
    expect(String(sm.getCell('F6').value)).toBe('GR% Over T12');
    expect(resultOf(sm.getCell('E26'))).toBeCloseTo(resultOf(bud.getCell(r7280, 18)), 0);
    // capital in C5, read by the Budget Worksheet's C4; Return = cash flow / capital
    expect(sm.getCell('C5').value).toBe(1000000);
    expect(formulaOf(bud.getCell(4, 3))).toBe('Summary!C5');
    expect(resultOf(sm.getCell('E34'))).toBeCloseTo(resultOf(sm.getCell('E32')) / 1000000, 6);
    // the extra block: special projects, cash flow and return after SP, the draft's return by quarter
    expect(String(sm.getCell('B36').value)).toBe('Special Projects');
    expect(String(sm.getCell('B38').value)).toBe('Return after SP');
    expect(resultOf(sm.getCell('E38'))).toBeCloseTo((resultOf(sm.getCell('E32')) - (resultOf(sm.getCell('E36')) || 0)) / 1000000, 6);
    const q = [40, 41, 42, 43].map((r) => Number(resultOf(sm.getCell(`E${r}`))));
    expect(q.reduce((x, y) => x + y, 0) / 4).toBeCloseTo(resultOf(sm.getCell('E34')), 6);   // the four quarters average to the year
    expect(sm.getCell('C36').border?.top?.style).toBe('medium');
  });
  it('a new acquisition on its plan: the UW for the year stands in for the T12 (Troy 2026-12-07), debt still the T12\'s', async () => {
    const a = withTrend('tst', 'Bismarck ND', 1.02);
    const uwCal = Object.fromEntries(Object.entries(actual).map(([g, m]) => [g, m.map((v) => v * 1.05)]));
    const uw = { key: 'uw', label: 'UW 2026', period: '8/12 of Year 1 + 4/12 of Year 1 × UW Year-2 trend', ...refColumn(uwCal), cat: {} } as any;
    const wb = await load(await buildReviewWorkbook({ ...a, inputs: { ...a.inputs, capital: 1000000 }, refs: [...(a.refs || []), uw],
      summaryLabels: { t12: 'UW 2026', t4: 'Oct. T4 Ann.', draft: 'Draft #1' } }));
    const sm = wb.getWorksheet('Summary')!, bud = wb.getWorksheet('Budget Worksheet')!;
    expect(String(sm.getCell('C3').value)).toBe('UW 2026');
    expect(String(sm.getCell('F6').value)).toBe('GR% Over UW');
    expect(String(sm.getCell('G33').value)).toBe('NOI Growth Excluding RE Tax & MGMT FEE (UW)');
    // column C reads the UW block on Raw Data, at the UW's figures; interest still the T12's, off the Budget Worksheet
    expect(formulaOf(sm.getCell('C8'))).toMatch(/^\+'Raw Data'!B\d+$/);
    expect(resultOf(sm.getCell('C8'))).toBeCloseTo(uw.totals['5070'], 0);
    expect(formulaOf(sm.getCell('C28'))).toBe(`+'Budget Worksheet'!T${rowOfCode(bud, '7300')}`);
    expect(resultOf(sm.getCell('C26'))).toBeCloseTo(uw.totals['7280'] ?? resultOf(sm.getCell('C26')), 0);
  });
  it('TPND: cash on cash counts the companion NOI typed on the journal split (Troy 2026-11-18)', async () => {
    const a = args('tst');
    const wb = await load(await buildReviewWorkbook({ ...a, inputs: { ...a.inputs, capital: 1000000, allocOut: { to: 'tpndc', pct: 0.4111, gls: ['6112'], cocNoi: 120000 } } }));
    const sm = wb.getWorksheet('Summary')!, bud = wb.getWorksheet('Budget Worksheet')!;
    expect(bud.getCell(4, 20).value).toBe(120000);
    expect(resultOf(bud.getCell(3, 17))).toBeCloseTo((resultOf(bud.getCell(3, 15)) + 120000) / 1000000, 6);
    expect(String(sm.getCell('B36').value)).toBe('TPNDC NOI (counted in Return)');
    expect(resultOf(sm.getCell('E34'))).toBeCloseTo((resultOf(sm.getCell('E32')) + 120000) / 1000000, 6);
    // the same year's companion NOI on every column, so T12 / T4 / draft returns compare like with like
    expect(resultOf(sm.getCell('C34'))).toBeCloseTo((resultOf(sm.getCell('C32')) + 120000) / 1000000, 6);
    expect(resultOf(sm.getCell('D36'))).toBe(120000);
  });
  it('the summary email\'s workbook: Summary is the template\'s standard Account Summary, in its formatting; the panel moves to Budget Comps (2026-12-02)', async () => {
    const a = withTrend('tst', 'Minot ND', 1.02);
    const wb = await load(await buildReviewWorkbook({ ...a, inputs: { ...a.inputs, capital: 1000000 }, standardSummary: true }));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Budget Worksheet', 'Payroll', 'Summary', 'Budget Comps', 'Raw Data', 'Formulas']);
    const sm = wb.getWorksheet('Summary')!, comps = wb.getWorksheet('Budget Comps')!, bud = wb.getWorksheet('Budget Worksheet')!, raw = wb.getWorksheet('Raw Data')!;
    const r = (code: string) => rowOfCode(bud, code);
    const v = (addr: string) => Number(resultOf(sm.getCell(addr)));
    expect(String(sm.getCell('B8').value)).toBe('Account Summary');
    expect(String(sm.getCell('B9').value)).toBe('Total Rental Income');
    // this budget reads the Budget Worksheet's year total; the history columns read the Raw Data inputs block
    expect(formulaOf(sm.getCell('G9'))).toBe(`+'Budget Worksheet'!R${r('5070')}`);
    expect(formulaOf(sm.getCell('G19'))).toBe(`+'Budget Worksheet'!R${r('6370')}+'Budget Worksheet'!R${r('6399')}`);
    expect(formulaOf(sm.getCell('E9'))).toMatch(/^\+'Raw Data'!C\d+$/);
    const rawRow = Number(formulaOf(sm.getCell('E9')).match(/C(\d+)$/)![1]);
    expect(Number(raw.getCell(rawRow, 3).value)).toBeCloseTo(refColumn(actual).totals['5070'], 2);
    // totals and NOI tie to the Budget Worksheet
    expect(v('G13')).toBeCloseTo(Number(resultOf(bud.getCell(r('5500'), 18))), 0);
    expect(v('G40')).toBeCloseTo(Number(resultOf(bud.getCell(r('7280'), 18))), 0);
    expect(v('E40')).toBeCloseTo(refColumn(actual).totals['7280'], 0);
    // % change rows, per unit, the MIMG average
    expect(String(sm.getCell('B10').value).trim()).toBe('% Change');
    expect(v('E10')).toBeCloseTo((v('G9') - v('E9')) / Math.abs(v('E9')), 6);
    expect(v('H9')).toBeCloseTo((v('G9') - v('E9')) / 12, 4);
    expect(v('I9')).toBeCloseTo(v('H9') / v('I3'), 4);
    expect(v('H21')).toBeCloseTo(v('G21') / v('I3'), 4);
    expect(sm.getCell('I21').value).toBe(2025);
    // capital is typed once (C53): the panel's capital and the Budget Worksheet's C4 read it; the return, goals and quarters
    expect(sm.getCell('C53').value).toBe(1000000);
    expect(formulaOf(comps.getCell('C5'))).toBe('+Summary!C53');
    expect(formulaOf(bud.getCell(4, 3))).toBe('Summary!C53');
    expect(v('G54')).toBeCloseTo(v('G52') / 1000000, 6);
    expect(v('K17')).toBeCloseTo(v('G40'), 4);
    expect(v('K55')).toBeCloseTo(v('G52'), 0);
    // the template's formatting: Arial 10 body, the budget column Aqua accent 5 +80%, goal inputs Olive accent 3 +40%,
    // the account box in medium rules, A and C hidden, the date-driver rows 5-7 hidden, zoom 90
    expect(sm.getCell('D9').font).toMatchObject({ name: 'Arial', size: 10 });
    expect(sm.getCell('B9').font).toMatchObject({ name: 'Calibri', size: 11, bold: true });
    expect((sm.getCell('G9').fill as any).fgColor).toMatchObject({ theme: 8 });
    expect((sm.getCell('G9').fill as any).fgColor.tint).toBeCloseTo(0.8, 3);
    expect((sm.getCell('K9').fill as any).fgColor).toMatchObject({ theme: 6 });
    expect(sm.getCell('K9').font.color?.argb).toBe('FF3F3F76');
    expect(sm.getCell('B20').border?.left?.style).toBe('medium');
    expect(sm.getCell('I20').border?.right?.style).toBe('medium');
    expect(sm.getCell('L10').border).toMatchObject({ left: { style: 'medium' }, right: { style: 'medium' }, top: { style: 'medium' }, bottom: { style: 'medium' } });
    expect(sm.getColumn(1).hidden && sm.getColumn(3).hidden).toBe(true);
    expect([5, 6, 7].every((n) => sm.getRow(n).hidden)).toBe(true);
    // uploaded back, the capital is found on the standard sheet's Capital Contributions line
    sm.getCell('C53').value = 2500000;
    const { parseReviewDraft: parse } = await import('../src/importers.js');
    expect(parse(Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer)).capital).toBe(2500000);
    // the default property export keeps the panel as its Summary
    const plain = await load(await buildReviewWorkbook({ ...a, inputs: { ...a.inputs, capital: 1000000 } }));
    expect(plain.getWorksheet('Budget Comps')).toBeUndefined();
    expect(String(plain.getWorksheet('Summary')!.getCell('B8').value)).toBe('Total Rental Income');
  });
  it('portfolio: a panel per property, a summed Portfolio Comps panel and a Schedule per region with the colour scale', async () => {
    const wb = await load(await buildPortfolioWorkbook([withTrend('aaa', 'Minot ND', 1.02), withTrend('bbb', 'Minot ND', 1.05), withTrend('ccc', 'Williston ND', 1)], 'Test'));
    expect(wb.getWorksheet('AAA Budget Comps')).toBeTruthy();
    expect(wb.getWorksheet('CCC Budget Comps')).toBeTruthy();
    const pc = wb.getWorksheet('Portfolio Comps')!;
    expect(formulaOf(pc.getCell('E8'))).toBe("+'AAA Budget Comps'!E8+'BBB Budget Comps'!E8+'CCC Budget Comps'!E8");
    expect(resultOf(pc.getCell('E26'))).toBeCloseTo(3 * resultOf(wb.getWorksheet('AAA Budget Comps')!.getCell('E26')), 0);
    const sch = wb.getWorksheet('Schedule')!;
    expect(String(sch.getCell('B2').value)).toBe('Minot ND');
    // the Aug. window is on file for nobody, so it is not a column: Sep., Oct., then the NOI budget
    expect(String(sch.getCell('D3').value)).toBe('Sep. T12 NOI Trend');
    expect(String(sch.getCell('E3').value)).toBe('Oct. T12 NOI Trend');
    expect(formulaOf(sch.getCell('D4'))).toMatch(/^\+'AAA Raw Data'!B\d+$/);
    expect(formulaOf(sch.getCell('E4'))).toBe("+'AAA Budget Comps'!C26");
    expect(formulaOf(sch.getCell('F4'))).toBe("+'AAA Budget Comps'!E26");
    expect(formulaOf(sch.getCell('I4'))).toMatch(/^IFERROR\(\(F4-'AAA Raw Data'!B\d+\)\/'AAA Raw Data'!B\d+,""\)$/);   // growth over the current-year budget
    expect(String(sch.getCell('C6').value)).toBe('Average');
    const cfs = (sch as any).conditionalFormattings as any[];
    const minot = cfs.filter((c) => /^[A-Z]+4:[A-Z]+5$/.test(c.ref));
    expect(minot.map((c) => c.ref)).toEqual(['G4:G5', 'H4:H5', 'I4:I5', 'J4:J5', 'M4:M5', 'N4:N5']);
    expect(minot[0].rules[0].type).toBe('colorScale');
    expect(minot[0].rules[0].color.map((c: any) => c.argb)).toEqual(['FF63BE7B', 'FFFFEB84', 'FFF8696B']);
    // a one-property region has nothing to scale
    expect(String(sch.getCell('B9').value)).toBe('Williston ND');
    expect(cfs.length).toBe(6);
  });
});

describe('stored formula values (nothing blank before "Enable Editing")', () => {
  it('works out the functions the exports write', () => {
    const wb = new ExcelJS.Workbook();
    const a = wb.addWorksheet('A B'), b = wb.addWorksheet('Calc');
    a.getCell('A1').value = 10; a.getCell('A2').value = 30; a.getCell('B1').value = 'x'; a.getCell('B2').value = 'y';
    const f = (addr: string, formula: string) => { b.getCell(addr).value = { formula } as any; };
    f('A1', "SUM('A B'!A1:A2)"); f('A2', 'A1/4-ABS(-2)'); f('A3', 'IF(A9<>0,A1/A9,"")'); f('A4', 'IFERROR(A1/A9,"n/a")');
    f('A5', "INDEX('A B'!$B$1:$B$2,MATCH(MAX('A B'!$A$1:$A$2),'A B'!$A$1:$A$2,0))"); f('A6', 'AVERAGE(A1,A2)+MIN(A1:A2)');
    f('A7', "SUMIF('A B'!A1:A3,\"<>\",'A B'!A1:A3)"); f('A8', 'A1/A9'); f('B1', 'NOSUCHFN(A1)'); f('B2', '-A1*50%');
    fillCachedResults(wb);
    const r = (addr: string) => (b.getCell(addr) as any).model.result;   // cell.value hides a stored 0 or ""
    expect(r('A1')).toBe(40); expect(r('A2')).toBe(8); expect(r('A3')).toBe(''); expect(r('A4')).toBe('n/a');
    expect(r('A5')).toBe('y'); expect(r('A6')).toBe(32); expect(r('A7')).toBe(40);
    expect(r('A8')).toEqual({ error: '#DIV/0!' });
    expect(r('B1')).toBeUndefined();          // a function it does not know is left alone
    expect(r('B2')).toBe(-20);
  });
  it('every formula in the property and portfolio workbooks carries a value', async () => {
    // read the sheet XML itself: ExcelJS hides a stored 0 or "" when it loads a file back
    const JSZip = (await import('jszip')).default;
    for (const buf of [await buildReviewWorkbook(args('tst')), await buildPortfolioWorkbook([args('aaa'), args('bbb')], 'Test')]) {
      const zip = await JSZip.loadAsync(buf);
      let formulas = 0;
      const missing: string[] = [];
      for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))) {
        const xml = await zip.files[name].async('string');
        for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*>(.*?)<\/c>/g)) {
          if (!m[2].includes('<f')) continue;
          formulas++;
          if (!/<v[ >\/]/.test(m[2])) missing.push(`${name} ${m[1]}`);
        }
      }
      expect(formulas).toBeGreaterThan(1000);
      expect(missing).toEqual([]);
    }
  });
});

describe('hard-coded numbers stand out in the workbook', () => {
  it('a typed cell is bold in the hard-code colour; the other cells of that line and formula lines are not', async () => {
    const a = args('tst');
    const hand = a.lines.find((l) => !['6402', '6404', '6405', '6407'].includes(l.gl_code) && Number(l.gl_code) > 6500 && Number(l.gl_code) < 6700 && l.months.some((v) => v))!;
    const live = a.lines.find((l) => l !== hand && Number(l.gl_code) > 6500 && Number(l.gl_code) < 6700 && l.months.every((v) => v))!;
    hand.override = true;
    const typed = hand.months.findIndex((v) => v), other = hand.months.findIndex((v, i) => v && i !== typed);
    hand.driver = { ...(hand.driver as any), hard: [typed] };
    const wb = await load(await buildReviewWorkbook(a));
    const bud = wb.getWorksheet('Budget Worksheet')!;
    const firstMonth = (gl: string, months: number[]) => bud.getCell(rowOfCode(bud, gl), 5 + months.findIndex((v) => v));
    const fh = firstMonth(hand.gl_code, hand.months).font!, fl = firstMonth(live.gl_code, live.months).font!;
    expect(fh.bold).toBe(true);
    expect(fh.color?.argb).toBe('FFC2185B');
    expect(!!fl.bold).toBe(false);
    // per CELL: another month of the same line is not marked
    if (other >= 0) expect(!!bud.getCell(rowOfCode(bud, hand.gl_code), 5 + other).font?.bold).toBe(false);
    // a hand-fixed line with no record of cells (a typed total, Smooth, an import): every month is marked
    delete (hand.driver as any).hard;
    const wb2 = await load(await buildReviewWorkbook(a)); const bud2 = wb2.getWorksheet('Budget Worksheet')!;
    if (other >= 0) expect(bud2.getCell(rowOfCode(bud2, hand.gl_code), 5 + other).font?.bold).toBe(true);
    // a smoothed line is formula-driven, not hard-coded: nothing marked
    hand.driver = { ...(hand.driver as any), smooth: { passes: 2, mult: 5 } };
    const wb3 = await load(await buildReviewWorkbook(a)); const bud3 = wb3.getWorksheet('Budget Worksheet')!;
    expect(!!bud3.getCell(rowOfCode(bud3, hand.gl_code), 5 + typed).font?.bold).toBe(false);
    expect(fl.color?.argb).not.toBe('FFC2185B');
  });
});

import { parseReviewDraft } from '../src/importers.js';
describe('export → edit → upload round trip (Troy 2026-11-16: "it needs to upload formulas back into the system, not hard coded values")', () => {
  it('month cells show their math on visible cells; the Formulas sheet is hidden and no cell reads it; changed months are flagged bold red', async () => {
    const a = args('tst');
    const wb = await load(await buildReviewWorkbook(a));
    const bud = wb.getWorksheet('Budget Worksheet')!, fx = wb.getWorksheet('Formulas')!, t12 = wb.getWorksheet('Raw Data')!;
    expect(fx.state).toBe('hidden');
    expect(t12.state).toBe('hidden');                                   // Raw Data and Payroll hidden on export (Troy 2026-11-18)
    expect(wb.getWorksheet('Payroll')!.state).toBe('hidden');
    expect(wb.worksheets.filter((w) => w.state === 'visible').map((w) => w.name)).toEqual(['Budget Worksheet', 'Summary']);
    const r = rowOfCode(bud, '6604');
    // the T12 history and the increase factor, both on view: no link to the Formulas sheet anywhere on the Budget sheet
    const f = formulaOf(bud.getCell(r, 5));
    expect(f).toContain(`'Raw Data'!J${r}*(1+$D${r})`);
    let linksToFormulas = 0;
    bud.eachRow((row) => row.eachCell((c) => { if (/Formulas/i.test(formulaOf(c))) linksToFormulas++; }));
    expect(linksToFormulas).toBe(0);
    expect(Number(resultOf(bud.getCell(r, 5)))).toBeCloseTo(Number(fx.getCell(r, 5).value), 2);   // the tool's number, to the cent
    expect(String(fx.getCell(r, 1).value)).toBe('6604');                                 // same row, GL in column A
    expect(String(t12.getCell(r, 8).value)).toBe('6604');                                // the Raw Data T12 block lines up row for row
    // the increase factor is an input: blue
    expect(bud.getCell(6, 4).value).toBe('Increase Factor');
    expect(typeof bud.getCell(r, 4).value).toBe('number');
    expect(bud.getCell(r, 4).font?.color?.argb).toBe('FF0000FF');
    // payroll rows still read the Payroll sheet
    expect(formulaOf(bud.getCell(rowOfCode(bud, '6402'), 5))).toMatch(/^Payroll!/);
    // the conditional format: bold red when a month no longer matches the hidden reference (typed over or moved by an input)
    const cf = (bud as any).conditionalFormattings as any[];
    const mine = cf.find((x) => x.ref === `E${r}:P${r}`);
    expect(mine).toBeTruthy();
    expect(mine.rules[0].formulae[0]).toBe(`ABS(N(E${r})-N('Formulas'!E${r}))>=0.01`);
    expect(mine.rules[0].style.font).toMatchObject({ bold: true, color: { argb: 'FFFF0000' } });
    // Troy's widths
    expect(bud.getColumn(2).width).toBe(29.86);
    expect(bud.getColumn(10).width).toBe(7.86);
    expect(bud.getColumn(17).width).toBe(11.57);
    // type over two months of 6604 and save; everything else untouched
    bud.getCell(r, 7).value = 999;
    bud.getCell(r, 9).value = 1234;
    // an RM changes capital on the Summary (C5, the budget-comps panel's Capital Contributed): the upload finds it by its label
    wb.getWorksheet('Summary')!.getCell('C5').value = 2500000;
    // and types a note on 6604 in the Notes column (Z): it comes back; untouched rows have none
    bud.getCell(r, 26).value = 'RM: new electric rate from Jan';
    const p = parseReviewDraft(Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer));
    expect(p.exported).not.toBeNull();
    expect(p.code).toBe('tst');
    expect(p.capital).toBe(2500000);
    expect(p.glNotes['6604']).toBe('RM: new electric rate from Jan');
    expect(p.exportedNotes).not.toBeNull();
    expect(p.exportedNotes!['6604'] || '').toBe('');
    // % over T12 in column V: (budget - T12) / |T12| off the sheet's own columns
    expect(bud.getCell(6, 22).value).toBe('% over T12');
    expect(formulaOf(bud.getCell(r, 22))).toBe(`IF(T${r}=0,"",(R${r}-T${r})/ABS(T${r}))`);
    const t12v = Number(resultOf(bud.getCell(r, 20))), budv = Number(resultOf(bud.getCell(r, 18)));
    if (t12v) expect(Number(resultOf(bud.getCell(r, 22)))).toBeCloseTo((budv - t12v) / Math.abs(t12v), 6);
    // column C (how each line is built) and row 2 (drift factors) hidden; units and capital readable in B3 / B4
    expect(bud.getColumn(3).hidden).toBe(true);
    expect(bud.getRow(2).hidden).toBe(true);
    expect(String(resultOf(bud.getCell(3, 2)))).toMatch(/^Units: /);
    // column Z is "Notes" and carries no automatic REVIEW flags (Troy 2026-11-18)
    expect(bud.getCell(6, 26).value).toBe('Notes');
    let flags = 0; bud.eachRow((row) => { if (/^REVIEW:/.test(String(row.getCell(26).value || ''))) flags++; });
    expect(flags).toBe(0);
    expect(p.glFormula['6604'][0]).toBe(true);
    expect(p.glFormula['6604'][2]).toBe(false);
    const detail = new Set(coaList.filter((c) => c.kind === 'detail').map((c) => c.code));
    const typed = Object.entries(p.glMonths).filter(([gl]) => detail.has(gl)).flatMap(([gl, m]) => m.map((v, i) => ({ gl, i, v, b: p.exported![gl]?.[i] || 0 })).filter((x) => Math.abs(x.v - x.b) >= 0.01));
    expect(typed.map((x) => `${x.gl}:${x.i}:${x.v}`)).toEqual(['6604:2:999', '6604:4:1234']);
  });
});

import { parseReviewDrafts } from '../src/importers.js';
describe('several drafts at once (Troy 2026-11-30: "a way to drop in / import multiple budgets at the same time")', () => {
  it('a one-property draft is one site, the same as the single import reads', async () => {
    const buf = await buildReviewWorkbook(args('tst'));
    const sites = parseReviewDrafts(buf);
    expect(sites).toHaveLength(1);
    expect(sites[0].draft).toEqual(parseReviewDraft(buf));
  });
  it('an all-sites workbook gives one site per "<CODE> Budget" tab, each with its own Formulas and Summary', async () => {
    const wb = await load(await buildPortfolioWorkbook([args('aaa'), args('bbb')], 'Test portfolio'));
    const r = rowOfCode(wb.getWorksheet('BBB Budget')!, '6604');
    wb.getWorksheet('BBB Budget')!.getCell(r, 7).value = 4321;      // an edit on the second site only
    const sites = parseReviewDrafts(Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer));
    expect(sites.map((s) => s.sheet)).toEqual(['AAA Budget', 'BBB Budget']);
    expect(sites.map((s) => s.draft?.code)).toEqual(['aaa', 'bbb']);
    const [a, b] = sites.map((s) => s.draft!);
    expect(a.exported).not.toBeNull();
    expect(b.exported).not.toBeNull();
    expect(b.glMonths['6604'][2]).toBe(4321);
    expect(a.glMonths['6604'][2]).not.toBe(4321);
    expect(b.exported!['6604'][2]).not.toBe(4321);                  // its own Formulas sheet, not the first site's
  });
});

describe('GPR and vacancy inputs on the Budget Worksheet (Troy 2026-12-02: "fix them in the export so they take input cells which flow through")', () => {
  const fyCal: Record<string, Months> = { '4994': cal(Array(12).fill(10200)), '5031': cal(Array(12).fill(-500)), '6402': cal(Array(12).fill(2050)) };
  const withFy = (std: boolean): ReviewArgs => {
    const a = args('tst');
    return { ...a, standardSummary: std, expirations: [1, 2, 0, 3, 1, 1, 2, 4, 0, 1, 1, 2],
      fyBudget: { label: '2026 budget', period: 'Jan-Dec 2026', ...refColumn(fyCal), nMonths: 12, sameAsRef: false } };
  };
  const colA = (c: number) => String.fromCharCode(64 + c);
  it('a GPR % change and a vacancy % per month drive 4994 and 5031, tie to the tool, and carry to NOI and the Summary', async () => {
    const a = withFy(true);
    const wb = await load(await buildReviewWorkbook(a));
    const bud = wb.getWorksheet('Budget Worksheet')!, sm = wb.getWorksheet('Summary')!;
    const r = (code: string) => rowOfCode(bud, code);
    const [rG, rP, rV, rE, rVac] = [r('4994'), r('4993'), r('5030'), r('4992'), r('5031')];
    const engM = (gl: string) => a.lines.find((l) => l.gl_code === gl)!.months;
    // the inputs sit on the header rows above GPR and vacancy, in the template's orange Input style
    expect(String(bud.getCell(rP, 4).value)).toMatch(/GPR % change/);
    expect(String(bud.getCell(rV, 4).value)).toMatch(/Vacancy %/);
    expect((bud.getCell(rV, 5).fill as any).fgColor.argb).toBe('FFFFCC99');
    expect(bud.getCell(rV, 5).font.color?.argb).toBe('FF3F3F76');
    expect((bud.getCell(rG, 5).fill as any).fgColor.argb).toBe('FFFFCC99');   // January GPR, the base the months grow from
    for (let i = 1; i < 12; i++) {
      expect(formulaOf(bud.getCell(rG, 5 + i))).toBe(`${colA(4 + i)}${rG}*(1+${colA(5 + i)}$${rP})`);
      expect(Number(resultOf(bud.getCell(rG, 5 + i)))).toBeCloseTo(engM('4994')[i], 2);
    }
    for (let i = 0; i < 12; i++) {
      expect(formulaOf(bud.getCell(rVac, 5 + i)).startsWith(`-${colA(5 + i)}$${rV}*(`)).toBe(true);
      expect(Number(resultOf(bud.getCell(rVac, 5 + i)))).toBeCloseTo(engM('5031')[i], 2);
    }
    // lease expirations: a count per month and the year
    expect(String(bud.getCell(rE, 4).value)).toMatch(/Expirations/);
    expect(bud.getCell(rE, 8).value).toBe(3);
    expect(Number(resultOf(bud.getCell(rE, 18)))).toBe(18);
    // the 2026 Budget column (the FY budget is not the CY reference here), the % over T12 one column right
    expect(bud.getCell(6, 22).value).toBe('2026 Budget');
    expect(bud.getCell(6, 23).value).toBe('% over T12');
    expect(Number(bud.getCell(r('6402'), 22).value)).toBe(2050 * 12);
    expect(Number(bud.getCell(rG, 22).value)).toBe(10200 * 12);
    // flow-through: raise April's GPR change and June's vacancy %, then work the book out again
    const snap = () => ({ gpr: Number(resultOf(bud.getCell(rG, 18))), rent: Number(resultOf(bud.getCell(r('5070'), 18))), g9: Number(resultOf(sm.getCell('G9'))) });
    const before = snap();
    bud.getCell(rP, 8).value = Number(bud.getCell(rP, 8).value || 0) + 0.05;
    bud.getCell(rV, 10).value = Number(bud.getCell(rV, 10).value || 0) + 0.02;
    fillCachedResults(wb, { recompute: true });
    const after = snap();
    expect(after.gpr).toBeGreaterThan(before.gpr + 1000);
    expect(after.rent).not.toBeCloseTo(before.rent, 0);
    expect(after.g9).toBeCloseTo(after.rent, 2);                       // the Summary's rental income reads the worksheet
  });
  it('the email workbook has no colourful fills or fonts on the Budget Worksheet; the hard-code conditional format stays', async () => {
    const wb = await load(await buildReviewWorkbook(withFy(true)));
    const bud = wb.getWorksheet('Budget Worksheet')!;
    const odd: string[] = [];
    bud.eachRow({ includeEmpty: true }, (row, rn) => {
      if (rn < 7) return;
      row.eachCell((c) => {
        const fl: any = c.fill;
        const fill = fl?.type === 'pattern' && fl.pattern !== 'none' ? fl.fgColor?.argb : null;
        if (fill && fill !== 'FFFFCC99') odd.push(`${c.address} fill ${fill}`);
        const fc = c.font?.color?.argb;
        if (fc && fc !== 'FF3F3F76' && fc !== 'FF000000') odd.push(`${c.address} font ${fc}`);
        if (c.font?.name && c.font.name !== 'Tahoma') odd.push(`${c.address} ${c.font.name}`);
      });
    });
    expect(odd).toEqual([]);
    expect((bud.getCell(6, 5).fill as any).fgColor).toMatchObject({ theme: 8 });
    expect(((bud as any).conditionalFormattings as any[]).length).toBeGreaterThan(10);
    // the property's own export keeps the legend colours, and its inputs read blue
    const own = (await load(await buildReviewWorkbook(withFy(false)))).getWorksheet('Budget Worksheet')!;
    expect(own.getCell(rowOfCode(own, '5030'), 5).font.color?.argb).toBe('FF0000FF');
  });
  it('the upload ignores the input rows and reads the months unchanged', async () => {
    const wb = await load(await buildReviewWorkbook(withFy(true)));
    const p = parseReviewDraft(Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer));
    const detail = new Set(coaList.filter((c) => c.kind === 'detail').map((c) => c.code));
    const changed = Object.entries(p.glMonths).filter(([gl]) => detail.has(gl)).flatMap(([gl, m]) => m.map((v, i) => ({ gl, i, v, b: p.exported![gl]?.[i] || 0 })).filter((x) => Math.abs(x.v - x.b) >= 0.01));
    expect(changed).toEqual([]);
    expect(p.glFormula['4994'][3]).toBe(true);
  });
});

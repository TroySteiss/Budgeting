import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBudgetCsv, reviseBudgetCsv } from '../src/csv-export.js';
import { parseBudgetCsv, parseBudgetCsvBlocks, parseComparisonActuals } from '../src/importers.js';
import { actualizeFromComparison, type CoaAccount, type BudgetLine } from '../shared/domain.js';

const coaList: CoaAccount[] = JSON.parse(readFileSync(join(process.cwd(), 'seed', 'coa.json'), 'utf8'));
const fixture = readFileSync(join(process.cwd(), 'test', 'fixtures', 'phnd-revision.csv'), 'utf8');

/** Re-parse the real PHND revision CSV into lines, rebuild it, compare. */
function parseFixture(): { lines: BudgetLine[]; description: string } {
  const rows = fixture.split(/\r?\n/).filter((r) => r.length);
  const header = rows[1].split(',');
  const description = header[4];
  const lines: BudgetLine[] = [];
  for (const row of rows.slice(3)) {
    const c = row.split(',');
    if (c.length < 24) continue;
    lines.push({
      gl_code: c[1],
      months: c.slice(12, 24).map((v) => parseFloat(v) || 0),
      driver: { method: 'manual' }, override: false, note: '',
    });
  }
  return { lines, description };
}

describe('buildBudgetCsv round-trip vs the real PHND revision file', () => {
  const { lines, description } = parseFixture();

  it('fixture has the full 335-account chart', () => {
    expect(lines.length).toBe(335);
  });

  it('rebuilds the file content byte-for-byte (modulo trailing newline)', () => {
    const out = buildBudgetCsv(coaList, lines, {
      propertyId: 'phnd', year: 2026, description, cutoffMonth: 0,
    });
    const norm = (s: string) => s.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    // the real file with 5160 folded into 5161 (Troy 2026-12-07): every other byte as uploaded
    const folded = fixture
      .replace('59,5160,,,,0,1/1/2026,,1/1/2026,,0,,0,0,0,0,472.87,472.87,472.87,472.87,472.87,472.87,472.87,472.87', '59,5160,,,,0,1/1/2026,,1/1/2026,,0,,0,0,0,0,0,0,0,0,0,0,0,0')
      .replace('60,5161,,,,0,1/1/2026,,1/1/2026,,0,,0,0,0,150,0,0,0,0,0,0,0,0', '60,5161,,,,0,1/1/2026,,1/1/2026,,0,,0,0,0,150,472.87,472.87,472.87,472.87,472.87,472.87,472.87,472.87');
    expect(folded).not.toBe(fixture);
    expect(norm(out)).toBe(norm(folded));
  });

  it('folds 5160 into 5161: old 5160 + old 5161 = new 5161, 5160 at zero, every other row as it was', () => {
    const row = (csv: string, gl: string) => csv.split(/\r?\n/).find((r) => r.split(',')[1] === gl)!.split(',').slice(12).map(Number);
    const ln = (gl: string, v: number[]): BudgetLine => ({ gl_code: gl, months: v as any, driver: { method: 'manual' } as any, override: false, note: '' });
    const out = buildBudgetCsv(coaList, [ln('5160', Array(12).fill(100.5)), ln('5161', [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.25]), ln('5165', Array(12).fill(7))], { propertyId: 'clnd', year: 2027, description: 'x' });
    expect(row(out, '5160')).toEqual(Array(12).fill(0));
    expect(row(out, '5161')).toEqual([110.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.5, 100.75]);
    expect(row(out, '5165')).toEqual(Array(12).fill(7));
    // no 5161 line on the budget: the 5161 row still carries 5160's months
    const only = buildBudgetCsv(coaList, [ln('5160', Array(12).fill(40))], { propertyId: 'clnd', year: 2027, description: 'x' });
    expect(row(only, '5161')).toEqual(Array(12).fill(40));
    expect(row(only, '5160')).toEqual(Array(12).fill(0));
  });

  it('revision cutoff zeroes the early months', () => {
    const out = buildBudgetCsv(coaList, lines, { propertyId: 'phnd', year: 2026, description, cutoffMonth: 6 });
    const rows = out.split(/\r?\n/).filter((r) => r.length).slice(3);
    for (const row of rows) {
      const c = row.split(',');
      expect(c.slice(12, 18).every((v) => v === '0')).toBe(true);
    }
  });
});

describe('parseBudgetCsv — property comes from the file, tokens kept verbatim', () => {
  const yardi = parseBudgetCsv(readFileSync(join(process.cwd(), 'test', 'fixtures', 'rrnd-budget-yardi-export-2026.csv')));
  const tool = parseBudgetCsv(Buffer.from(fixture));

  it('reads the Yardi export header record', () => {
    expect(yardi.propertyId).toBe('rrnd');
    expect(yardi.year).toBe(2026);
    expect(yardi.book).toBe('Cash');
    expect(yardi.description).toBe('rrnd 2026 Budget Revision TS 08282026');
    expect(yardi.rows.length).toBe(335);
    expect(yardi.decimals).toBe(4);                                     // "0.0000" style amounts
    expect(yardi.rows.find((r) => r.gl === '4994')!.amounts[8]).toBe(260475);
    expect(yardi.rows.find((r) => r.gl === '5003')!.amounts[11]).toBeCloseTo(-15392.86, 2);
  });
  it('reads this tool\'s own export format too', () => {
    expect(tool.propertyId).toBe('phnd');
    expect(tool.decimals).toBeNull();
    expect(tool.rows.length).toBe(335);
  });
});

describe('reviseBudgetCsv — partial-month rule off the budget as it sits in Yardi', () => {
  const base = parseBudgetCsv(readFileSync(join(process.cwd(), 'test', 'fixtures', 'rrnd-budget-yardi-export-2026.csv')));
  const cmp = parseComparisonActuals(readFileSync(join(process.cwd(), 'test', 'fixtures', 'comparison-northda-aug26.xlsx')));
  const rows = cmp.rows.map((r) => ({ gl: r.gl, name: r.name, amount: r.actual.rrnd || 0 }));
  const { glMonths } = actualizeFromComparison(coaList, rows);
  const hand = readFileSync(join(process.cwd(), 'test', 'fixtures', 'rrnd-budget-revision-aug26-hand.csv'), 'utf8');

  it('reproduces Troy\'s hand-built revision byte-for-byte', () => {
    const out = reviseBudgetCsv(base, cmp.calMonth, glMonths, { stamp: 'TS 09102026' });
    expect(out.csv).toBe(hand);
    expect(out.rewritten).toBe(335);
    expect(out.appended).toEqual([]);
    expect(out.description).toBe('rrnd 2026 Budget Revision TS 09102026');
  });
  it('touches only the closed month — every other cell is verbatim', () => {
    const out = reviseBudgetCsv(base, 8, glMonths, { stamp: 'TS 09102026' });
    const a = out.csv.split('\r\n'), b = hand.split('\r\n');
    const orig = readFileSync(join(process.cwd(), 'test', 'fixtures', 'rrnd-budget-yardi-export-2026.csv'), 'utf8').split('\r\n');
    expect(a.length).toBe(orig.length);
    for (let i = 3; i < a.length; i++) {
      if (!a[i]) continue;
      const x = a[i].split(','), y = orig[i].split(',');
      for (let k = 0; k < x.length; k++) if (k !== 19) expect(x[k]).toBe(y[k]);
    }
    expect(a[1]).toBe(b[1]);
  });
  it('appends a row for a posted chart GL the file lacks, and restamps Upload → Revision', () => {
    const trimmed = { ...base, rows: base.rows.filter((r) => r.gl !== '7300'), description: 'rrnd 2026 Budget Upload TS 08282026' };
    const out = reviseBudgetCsv(trimmed, 8, glMonths, { stamp: 'TS 09102026' });
    expect(out.appended).toEqual(['7300']);
    const last = out.csv.trimEnd().split('\r\n').pop()!.split(',');
    expect(last[1]).toBe('7300');
    expect(last[19]).toBe('75656.0000');
    expect(last[20]).toBe('0.0000');
    expect(out.description).toBe('rrnd 2026 Budget Revision TS 09102026');
  });
});

describe('multi-budget Yardi export — six budgets in one file (the Meadows incident, 2026-09-10)', () => {
  const buf = readFileSync(join(process.cwd(), 'test', 'fixtures', 'nd6-budget-yardi-export-2026.csv'));
  const blocks = parseBudgetCsvBlocks(buf);
  const cmp = parseComparisonActuals(readFileSync(join(process.cwd(), 'test', 'fixtures', 'comparison-northda-aug26.xlsx')));

  it('splits into one block per //Budget header, each property from its own header record', () => {
    expect(blocks.map((b) => b.propertyId)).toEqual(['mwnd', 'rrnd', 'nrnd', 'lhnd', 'cwnd', 'drnd']);
    for (const b of blocks) expect(b.rows.length).toBe(335);
    expect(blocks[0].description).toBe('mwnd 2026 Budget Revision TS 08282026');
    expect(blocks[0].rows.find((r) => r.gl === '4994')!.amounts[8]).toBe(136585);   // mwnd Sep GPR
    expect(blocks[4].rows.find((r) => r.gl === '4994')!.amounts[8]).toBe(433530);   // cwnd Sep GPR (433,530/mo rent roll)
    expect(() => parseBudgetCsv(buf)).toThrow(/6 budgets/);
  });

  it('revises every block with ITS OWN property and re-emits the file complete, everything else verbatim', () => {
    const pieces = blocks.map((b) => {
      const rows = cmp.rows.map((r) => ({ gl: r.gl, name: r.name, amount: r.actual[b.propertyId] || 0 }));
      const { glMonths } = actualizeFromComparison(coaList, rows);
      return reviseBudgetCsv(b, cmp.calMonth, glMonths, { stamp: 'TS 09102026' }).csv;
    });
    const out = pieces.join('');
    const orig = buf.toString('utf8').split('\r\n');
    const rev = out.split('\r\n');
    expect(rev.length).toBe(orig.length);
    const again = parseBudgetCsvBlocks(Buffer.from(out));
    expect(again.map((b) => b.propertyId)).toEqual(blocks.map((b) => b.propertyId));
    const aug = (k: number, gl: string) => again[k].rows.find((r) => r.gl === gl)!.amounts[7];
    expect(aug(0, '4994')).toBeCloseTo(85787.83, 2);      // mwnd tenant rent → its own GPR line
    expect(aug(1, '4994')).toBeCloseTo(168807.15, 2);     // rrnd
    expect(aug(4, '4994')).toBeCloseTo(271851.21, 2);     // cwnd
    expect(aug(5, '4994')).toBeCloseTo(177097.03, 2);     // drnd
    expect(aug(0, '7354')).toBeCloseTo(19543.85, 2);      // mwnd acquisition costs
    expect(aug(1, '7354')).toBeCloseTo(21306.33, 2);      // rrnd's, not mwnd's
    // every non-August cell identical to the export
    for (let k = 0; k < blocks.length; k++) {
      for (let i = 0; i < 335; i++) {
        const a = blocks[k].rows[i].tokens, b = again[k].rows[i].tokens;
        for (let c = 0; c < a.length; c++) if (c !== 19) expect(b[c]).toBe(a[c]);
      }
      expect(again[k].description).toBe(blocks[k].description.replace('08282026', '09102026'));
    }
    // the rrnd block matches the single-file hand-built revision row for row
    const hand = readFileSync(join(process.cwd(), 'test', 'fixtures', 'rrnd-budget-revision-aug26-hand.csv'), 'utf8').split('\r\n');
    const rrndHeader = rev.findIndex((l) => l.startsWith('2,rrnd,'));
    for (let i = 0; i < 335; i++) expect(rev[rrndHeader + 2 + i]).toBe(hand[3 + i]);
  });
});

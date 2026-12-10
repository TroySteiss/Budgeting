/* The Contracts page's Excel export (Troy 2026-12-10: "Add in an export button for everything in the contracts section").
   Every contract of the year in the region, two sheets:
   - Contracts: by market, then property, each row with all of its fields, its twelve months and its year total, a total
     row per property and a grand total. The months READ the Raw Data sheet (='Raw Data'!Xn) and every total is a formula
     (SUM across the months, SUBTOTAL down a property and the whole list), so the file shows its work.
   - Raw Data: the register as stored (one row per contract, every field) with the months the engine bills
     (contractMonths, the same numbers the page's year column and the budgets use).
   Nothing is written back; this is a read-only export. */
import ExcelJS from 'exceljs';

export interface ContractExportRow {
  id: string;
  property: string;
  gl: string;
  glName: string;
  contract: any;
  origin: string;
  uiEdited: boolean;
  updatedBy: string | null;
  updatedAt: string | Date | null;
  months: number[];
  annual: number;
}
export interface ContractExportArgs {
  year: number;
  regionLabel: string;
  exportedBy: string;
  properties: { code: string; name: string; units: number; market: string }[];
  rows: ContractExportRow[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CUR0 = '"$"#,##0_);[Red]("$"#,##0)';
const CUR2 = '"$"#,##0.00_);[Red]("$"#,##0.00)';
const GRP = 'FFF2F2F2';
const SUBT = 'FFEEF1F0';
const TOT = 'FFE3EBF7';
const ORIGIN: Record<string, string> = { ui: 'page', repo: 'repo file', review: 'review workbook', migrated: 'from the budget' };
const col = (n: number): string => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const r2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;
const kindLabel = (c: any) => (c.kind === 'annual' ? 'annual invoice' : c.kind === 'perUnit' ? 'per unit' : `monthly${c.per === 'total' ? ' (season total)' : ''}`);
const billedLabel = (c: any) => (c.kind === 'annual' ? `invoice ${MONTHS[(Number(c.billMonth) || 12) - 1]}` : (c.months || []).length ? (c.months as number[]).map((m) => MONTHS[m - 1]).join(' ') : 'every month');
const stamp = (v: string | Date | null) => (v ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') : '');
const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });

export async function buildContractsWorkbook(a: ContractExportArgs): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Contracts');
  const raw = wb.addWorksheet('Raw Data');
  const propOf = new Map(a.properties.map((p) => [p.code, p]));
  const marketOf = (code: string) => (propOf.get(code)?.market || '').trim() || 'Other';
  const rows = [...a.rows].sort((x, y) => marketOf(x.property).localeCompare(marketOf(y.property)) || x.property.localeCompare(y.property)
    || String(x.gl).localeCompare(String(y.gl)) || String(x.contract.vendor || '').localeCompare(String(y.contract.vendor || '')));

  /* ---- Raw Data: the register, one row per contract ---- */
  const RAW = ['Id', 'Property', 'Year', 'GL', 'GL name', 'Vendor', 'Kind', 'Amount', 'Per', 'Months billed', 'Bill month', 'Step month', 'Step %', 'Line', 'Note', 'From', 'Edited on the page', 'Review row', 'Updated by', 'Updated at', ...MONTHS, 'Year total'];
  const rawM0 = RAW.indexOf('Jan') + 1;   // first month column on Raw Data
  raw.columns = RAW.map((t) => ({ header: t, width: MONTHS.includes(t) ? 11 : t === 'Vendor' || t === 'Note' || t === 'GL name' ? 26 : t === 'Id' ? 30 : 12 }));
  raw.getRow(1).font = { bold: true, size: 9 };
  raw.getRow(1).eachCell((c) => { c.fill = fill(GRP); });
  raw.views = [{ state: 'frozen', ySplit: 1 }];
  const rawRowOf = new Map<string, number>();
  rows.forEach((r, i) => {
    const n = i + 2, c = r.contract || {};
    rawRowOf.set(r.id, n);
    const x = raw.getRow(n);
    x.values = [r.id, r.property.toUpperCase(), a.year, r.gl, r.glName, c.vendor || '', c.kind || 'monthly', Number(c.amount) || 0,
      c.kind === 'monthly' ? (c.per || 'month') : '', c.kind === 'annual' ? '' : (c.months || []).join(';'), c.kind === 'annual' ? Number(c.billMonth) || 12 : '',
      c.stepMonth ? Number(c.stepMonth) : '', c.stepPct != null && c.stepPct !== '' ? Number(c.stepPct) : '', c.mode || 'replace', c.note || '',
      ORIGIN[r.origin] || r.origin || '', r.uiEdited ? 'yes' : '', c.review ? `${c.review.rowId}${c.review.item ? ` · ${c.review.item}` : ''}` : '',
      r.updatedBy || '', stamp(r.updatedAt), ...r.months.map(r2)];
    x.getCell(rawM0 + 12).value = { formula: `SUM(${col(rawM0)}${n}:${col(rawM0 + 11)}${n})`, result: r2(r.months.reduce((s, v) => s + (Number(v) || 0), 0)) };
    x.getCell(RAW.indexOf('Amount') + 1).numFmt = CUR2;
    x.getCell(RAW.indexOf('Step %') + 1).numFmt = '0.00%';
    for (let k = 0; k <= 12; k++) x.getCell(rawM0 + k).numFmt = CUR0;
  });

  /* ---- Contracts: grouped, months read Raw Data, totals are formulas ---- */
  const HEAD = ['Property', 'Name', 'GL', 'GL name', 'Vendor', 'How it bills', 'Amount', 'Months billed', 'Step from', 'Step %', 'Line', 'Note', 'From', ...MONTHS, `${a.year} total`];
  const M0 = HEAD.indexOf('Jan') + 1, TC = M0 + 12;
  ws.columns = HEAD.map((t) => ({ width: MONTHS.includes(t) ? 10.5 : t === 'Vendor' || t === 'Note' ? 26 : t === 'GL name' || t === 'Name' ? 22 : t === 'Months billed' ? 18 : t === 'How it bills' ? 15 : t.endsWith('total') ? 13 : 10 }));
  ws.getCell('A1').value = `Contracts ${a.year} · ${a.regionLabel}`;
  ws.getCell('A1').font = { bold: true, size: 13 };
  ws.getCell('A2').value = `${rows.length} contract${rows.length === 1 ? '' : 's'} · exported ${new Date().toISOString().slice(0, 10)}${a.exportedBy ? ` by ${a.exportedBy}` : ''}. Months read the Raw Data sheet (what each contract bills in ${a.year}); every total is a formula.`;
  ws.getCell('A2').font = { size: 9, color: { argb: 'FF696A6A' } };
  const H = 4;
  const hr = ws.getRow(H);
  HEAD.forEach((t, i) => { const c = hr.getCell(i + 1); c.value = t; c.font = { bold: true, size: 9 }; c.fill = fill(GRP); if (i + 1 >= M0) c.alignment = { horizontal: 'right' }; });
  ws.views = [{ state: 'frozen', ySplit: H, xSplit: 1 }];

  let n = H + 1;
  const first = n;
  const monthSum = (k: number, list: ContractExportRow[]) => r2(list.reduce((s, r) => s + (Number(r.months[k]) || 0), 0));
  let lastMarket: string | null = null;
  const byProp = new Map<string, ContractExportRow[]>();
  for (const r of rows) { if (!byProp.has(r.property)) byProp.set(r.property, []); byProp.get(r.property)!.push(r); }
  for (const [code, list] of byProp) {
    const mk = marketOf(code);
    if (mk !== lastMarket) {
      const g = ws.getRow(n++);
      g.getCell(1).value = mk;
      g.font = { bold: true };
      for (let c = 1; c <= TC; c++) g.getCell(c).fill = fill(GRP);
      lastMarket = mk;
    }
    const p = propOf.get(code);
    const top = n;
    for (const r of list) {
      const c = r.contract || {}, x = ws.getRow(n), rr = rawRowOf.get(r.id)!;
      x.getCell(1).value = code.toUpperCase();
      x.getCell(2).value = p?.name || '';
      x.getCell(3).value = r.gl;
      x.getCell(4).value = r.glName;
      x.getCell(5).value = c.vendor || '';
      x.getCell(6).value = kindLabel(c);
      x.getCell(7).value = Number(c.amount) || 0;
      x.getCell(7).numFmt = CUR2;
      x.getCell(8).value = billedLabel(c);
      x.getCell(9).value = c.stepMonth ? MONTHS[Number(c.stepMonth) - 1] : '';
      if (c.stepPct != null && c.stepPct !== '') { x.getCell(10).value = Number(c.stepPct); x.getCell(10).numFmt = '0.00%'; }
      x.getCell(11).value = c.mode === 'add' ? 'add' : 'replace';
      x.getCell(12).value = c.note || '';
      x.getCell(13).value = `${ORIGIN[r.origin] || r.origin || ''}${r.uiEdited && r.origin !== 'ui' ? ' · edited' : ''}${c.review ? ` · ${c.review.rowId}` : ''}`;
      x.getCell(13).font = { size: 9, color: { argb: 'FF696A6A' } };
      for (let k = 0; k < 12; k++) {
        x.getCell(M0 + k).value = { formula: `'Raw Data'!${col(rawM0 + k)}${rr}`, result: r2(r.months[k]) };
        x.getCell(M0 + k).numFmt = CUR0;
      }
      x.getCell(TC).value = { formula: `SUM(${col(M0)}${n}:${col(M0 + 11)}${n})`, result: r2(r.months.reduce((s, v) => s + (Number(v) || 0), 0)) };
      x.getCell(TC).numFmt = CUR0;
      x.getCell(TC).font = { bold: true };
      n++;
    }
    const t = ws.getRow(n);
    t.getCell(1).value = `${code.toUpperCase()} total`;
    t.getCell(2).value = p?.units ? `${p.units} units` : '';
    for (let k = 0; k <= 12; k++) {
      const L = col(M0 + k);
      t.getCell(M0 + k).value = { formula: `SUBTOTAL(9,${L}${top}:${L}${n - 1})`, result: k < 12 ? monthSum(k, list) : r2(list.reduce((s, r) => s + r.months.reduce((q, v) => q + (Number(v) || 0), 0), 0)) };
      t.getCell(M0 + k).numFmt = CUR0;
    }
    t.font = { bold: true };
    for (let c = 1; c <= TC; c++) t.getCell(c).fill = fill(SUBT);
    n++;
  }
  // grand total: SUBTOTAL skips the property totals inside its range, so this is each contract once
  const g = ws.getRow(n);
  g.getCell(1).value = `${a.regionLabel} total`;
  for (let k = 0; k <= 12; k++) {
    const L = col(M0 + k);
    g.getCell(M0 + k).value = rows.length ? { formula: `SUBTOTAL(9,${L}${first}:${L}${n - 1})`, result: k < 12 ? monthSum(k, rows) : r2(rows.reduce((s, r) => s + r.months.reduce((q, v) => q + (Number(v) || 0), 0), 0)) } : 0;
    g.getCell(M0 + k).numFmt = CUR0;
  }
  g.font = { bold: true };
  for (let c = 1; c <= TC; c++) g.getCell(c).fill = fill(TOT);
  ws.autoFilter = { from: { row: H, column: 1 }, to: { row: Math.max(H, n - 1), column: TC } };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

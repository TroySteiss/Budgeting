/* Excel review workbook — styled to match the FHND/PHND budget workbook that
   everyone reads: 8pt grid, $-currency red-negative detail cells with the
   light-green input fill, bold accounting-format section totals with thin top
   borders, the row-3 KPI strip (9pt labels / 11pt values), frozen panes at the
   header, light-blue tab. Built with ExcelJS (SheetJS can't write styles).
   Sheets: Budget (PHNDBudget-style), Summary (SummaryPHND-style), Raw Data
   (org rule: show the work — formulas + raw inputs). */
import ExcelJS from 'exceljs';
import { summaryColumn, sumSummaryCols, applyT12Adjust, type SummaryCol } from '../shared/annual.js';
import { fillSummaryPanel, fillSchedule, PANEL_ROW, type ScheduleRow } from './xlsx-summary.js';
import { fillCachedResults, type CachedDiff } from './xlsx-calc.js';
import { companionDriverLabel, type CompanionBuild } from '../shared/companion.js';
import {
  CoaAccount, BudgetLine, UwSnapshotData, BudgetInputs, PCODES, PCODE_LABELS,
  sum, zero12, r2, Months, monthLabels, WAGE_GLS, rotate12, rollup,
} from '../shared/domain.js';

/* Budget-sheet columns (1-based), laid out like the FHND workbook: A code, B name, C notes (how the line is
   built), D increase factor (the input its month formulas read), E..P months (5..16), Q spacer, R annual,
   S spacer, T UW / T12, U comp / CY budget, V/W spacers, X $/unit, Y $/unit/mo, Z upload note */
const C = { code: 1, name: 2, notes: 3, factor: 4, m1: 5, annual: 18, uw: 20, comp: 21, growth: 22, perUnit: 24, perUnitMo: 25, note: 26 };
const INPUT_FONT = { size: 8, color: { argb: 'FF0000FF' } };   // org rule: blue font = an input

/* MONTH FORMULAS THAT SHOW THE MATH (Troy 2026-11-18: "the cell references to the hard coded values make it hard for
   anyone to adjust to understand what is happening. that tab is a reference point, so should be hidden and not
   referenced"). A month cell is written as the line's own arithmetic on this workbook's visible cells (the T12 sheet,
   the increase factor in column D, the income row, units in C3) — never a link to the Formulas sheet. Every such
   formula is worked out before the file is written and kept ONLY if it reproduces the tool's number to the cent;
   otherwise the cell gets the tool's number as a plain value (column C says how it was built). */
interface MonthCand { ws: ExcelJS.Worksheet; row: number; col: number; engine: number }
const candByWorkbook = new WeakMap<ExcelJS.Workbook, MonthCand[]>();
function settleMonthFormulas(wb: ExcelJS.Workbook): { kept: number; values: number } {
  const cands = candByWorkbook.get(wb) || [];
  if (!cands.length) return { kept: 0, values: 0 };
  // each formula is worked out on the tool's numbers for every other month cell it reads (pinned), so one line
  // falling back to a value never knocks out the lines built on it (the fee on income)
  const pinned = new Map<string, number>(cands.map((c) => [`${c.ws.name}!${c.row},${c.col}`, c.engine]));
  const bad = new Set<string>();
  fillCachedResults(wb, { recompute: true, pinned, onDiff: (d) => bad.add(`${d.sheet}!${d.cell}`) });
  const keptRows = new Map<ExcelJS.Worksheet, Set<number>>();
  let values = 0;
  for (const c of cands) {
    const cell = c.ws.getCell(c.row, c.col);
    const v: any = cell.value;
    const res = v && typeof v === 'object' ? (cell as any).model?.result : undefined;
    const off = bad.has(`${c.ws.name}!${cell.address}`) || typeof res !== 'number' || Math.abs(res - c.engine) > 0.005;
    if (off) { cell.value = c.engine; values++; continue; }
    if (!keptRows.has(c.ws)) keptRows.set(c.ws, new Set());
    keptRows.get(c.ws)!.add(c.row);
  }
  // an increase factor no month formula reads any more is not an input: clear it
  const rowsWithFactor = new Map<ExcelJS.Worksheet, Set<number>>();
  for (const c of cands) { if (!rowsWithFactor.has(c.ws)) rowsWithFactor.set(c.ws, new Set()); rowsWithFactor.get(c.ws)!.add(c.row); }
  for (const [ws, rows] of rowsWithFactor) for (const r of rows) {
    if (keptRows.get(ws)?.has(r)) continue;
    const f = ws.getCell(r, C.factor);
    f.value = null; f.font = { ...(f.font?.name ? { name: f.font.name } : {}), size: 8 }; f.numFmt = 'General';
    if ((f.fill as any)?.type === 'pattern') f.fill = { type: 'pattern', pattern: 'none' } as any;   // no empty orange box
  }
  return { kept: cands.length - values, values };
}

const CUR = '"$"#,##0_);[Red]("$"#,##0)';
const ACCT = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';
const PU = '#,##0.00';
const PCT = '0.00%';
const HEAD = 'FFF2F2F2';    // header row fill
const UWFILL = 'FFFFF2CC';  // UW column tint
const COMPFILL = 'FFDDEBF7';// Minot comp column tint
const GRAND = 'FFE3EBF7';   // grand-total row fill

/* Driver fills — same palette as the app grid, so the workbook shows what
   each row references (Troy: "colors pull through into the review workbook") */
const DRIVER_FILLS: Record<string, { fill: string; label: string }> = {
  rr: { fill: 'FFE3F1DE', label: 'UAD / income engine' },
  uw: { fill: 'FFFDF3D2', label: 'UW tie' },
  comp: { fill: 'FFDDEAF9', label: 'Minot comps' },
  pay: { fill: 'FFEBE2F8', label: 'Payroll model' },
  fee: { fill: 'FFDCF1EE', label: '% of income' },
  int: { fill: 'FFE9E9EC', label: 'Interest' },
  t12: { fill: 'FFFBE8D9', label: 'Seller stmt / recovery' },
  man: { fill: 'FFF6E3F2', label: 'Manual override' },
  base: { fill: 'FFE8ECF9', label: 'Own T12 × factor (template)' },
  corp: { fill: 'FFFFF4D6', label: 'Corporate rate / suggestion' },
};
function driverKind(l: BudgetLine | undefined): string {
  if (!l) return 'man';
  const m = (l.driver as any)?.method;
  if (l.override && (!m || m === 'manual')) return 'man';
  switch (m) {
    case 'gpr': case 'ltl': case 'vacancy': case 'charges': return 'rr';
    case 'catShare': return 'uw';
    case 'perUnitComp': case 't3avg': return 'comp';
    case 'wavg': return (l!.driver as any)?.srcType === 'seller' ? 't12' : 'comp';
    case 'payrollModel': case 'burdenRatio': return 'pay';
    case 'mgmtPct': return 'fee';
    case 'interest': return 'int';
    case 'sellerUtil': case 'recovery': case 'sellerLine': case 't12curve': case 'smooth': return 't12';
    case 'linkLine': return 'fee';
    case 'baseline': case 'pctGpr': case 'recapture': case 'perTurn': return 'base';
    case 'suggested': case 'corpRate': case 'contract': return 'corp';
    case 'debtService': return 'int';
    default: return 'man';
  }
}

const f8 = { size: 8 };
const f8b = { size: 8, bold: true };

/* Fixed Summary-sheet layout (matches Troy's edited draft, e.g.
   "CWND 2026 Budget Draft TS 08212026.xlsx"): 16 account rows 5..20, debt
   block 22..25, capital+CoC row 27, monthly CoC table headed at 29 with
   M1..M12 at 30..41 and the Y1 CoC foot at 42. */
const S_FIRST = 5;
const S_NOI_ROW = 20;
const S_DEBT_START = 22;
const S_CASH_ROW = 25;
const S_CAP_ROW = 27;
const S_TABLE_HEAD = 29;
const S_M1 = 30;
const S_FOOT = 42;
const CURC = '"$"#,##0.00_);[Red]("$"#,##0.00)';
const RED = 'FFFF0000';

/** Hard-coded numbers: bold, in a colour no fill or other font uses (matches the app). */
const HARD_FONT = { size: 8, bold: true, color: { argb: 'FFC2185B' } };
/** Is month i of this line hard-coded? Typed cells when the line recorded them, else every non-zero month of a hand-fixed line.
    A smoothed line is not hard-coded: a formula still drives it. */
const isHardCell = (ln: BudgetLine | undefined, i: number): boolean => { if (!ln?.override) return false; const d = (ln.driver as any) || {}; const h = d.hard; return Array.isArray(h) ? h.includes(i) : d.smooth || d.method === 'smooth' ? false : !!ln.months[i]; };
/** Cells set by the ND 2027 Budget Review workbook (driver method 'review'): bold deep teal, as in the app, with an
    Excel note naming the review row(s) each one is tied to (Troy 2026-11-12). A cell typed over later is hard-coded. */
const REVIEW_FONT = { size: 8, bold: true, color: { argb: 'FF00796B' } };
// a REVIEW line (reclass / fee rate) carries rev.cells; a CONTRACT line filed from the review carries the row on each contract
const revOf = (ln: BudgetLine | undefined): { cells: Record<number, string[]>; rows: Record<string, any>; file?: string } | null => {
  const d = (ln?.driver as any) || {};
  if (d.method === 'review') return d.rev || null;
  if (d.method !== 'contract') return null;
  const cells: Record<number, string[]> = {}, rows: Record<string, any> = {}; let file: string | undefined;
  for (const x of d.items || []) { if (!x.review) continue; rows[x.review.rowId] = x.review; file = file || x.review.file; for (const i of x.months || []) { cells[i] = cells[i] || []; if (!cells[i].includes(x.review.rowId)) cells[i].push(x.review.rowId); } }
  return Object.keys(rows).length ? { cells, rows, file } : null;
};
const reviewRowsAt = (ln: BudgetLine | undefined, i: number): string[] | null => { const r = revOf(ln); return r && r.cells?.[i] ? r.cells[i] : null; };
const reviewNote = (ln: BudgetLine | undefined, i: number): string => {
  const d = { rev: revOf(ln) }; const ids = reviewRowsAt(ln, i) || [];
  return ids.map((id) => { const r = d.rev?.rows?.[id] || {}; return `${id} · ${r.action || ''} · ${r.item || ''}\n${r.firmness || ''}${r.basis ? ` — ${r.basis}` : ''}${r.source ? `\nSource: ${r.source}${r.contractsRow ? ` (Contracts row ${r.contractsRow})` : ''}` : ''}`; }).join('\n\n') + (d.rev?.file ? `\n\nFrom ${d.rev.file}` : '');
};
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* spec 1.6: what a plan-run acquisition's line actually is — the months the acquisition plan supplied (driver.y1), the
   n/12 split of Year 1 / Year 2, the UW trend, the pace move and where the months come from — not "Jan-Dec from the
   Year-1 budget; then <the formula the plan replaced>". */
function acqLabel(d: any): string {
  const a = d.acq || {};
  const after: number[] = Array.isArray(a.after) ? a.after : [];
  const y1 = (Array.isArray(d.y1) ? d.y1 : []).filter((i: number) => !after.includes(i));
  const span = (ix: number[]) => (ix.length ? `${MON3[ix[0]]}-${MON3[ix[ix.length - 1]]}` : '');
  const parts = [`acquisition plan (UW): ${span(y1)} = ${y1.length}/12 of Year 1`];
  if (after.length) parts.push(`${span(after)} = ${after.length}/12 of Year 1 on the UW Year-2 trend (${a.trend >= 0 ? '+' : ''}${((a.trend || 0) * 100).toFixed(1)}%)`);
  if (a.pace != null && Math.abs(a.pace - 1) >= 0.005 && a.fit) parts.push(`level moved ${Math.round(a.fit * 100)}% toward its pace since closing (${a.pace > 1 ? '+' : ''}${((a.pace - 1) * 100).toFixed(1)}%)`);
  parts.push(`months on ${a.turns ? 'the turn curve' : a.hist ? "the property's own history (posted + seller T12)" : "the Year-1 budget's pattern"}`);
  return parts.join('; ');
}
/** A line whose Year-1 months come from the property's Y1 budget says so ahead of its formula. `ctx` = the line's year
    total and the units, so a per-unit line can show the rate it actually came to (spec 1.6). */
function driverLabel(d: any, ctx: { total?: number; units?: number; gl?: string } = {}): string {
  let base = d?.reTax ? (d.reTax.branch === 'UW' ? `RE tax = UW book Taxes tab, Ryan PP Year 2 ($${Math.round(d.reTax.tax).toLocaleString('en-US')}), ÷ 12`
      : `RE tax from the bill: A $${Math.round(d.reTax.a || 0).toLocaleString('en-US')}${d.reTax.b != null ? ` / B (sale reassessed) $${Math.round(d.reTax.b).toLocaleString('en-US')}` : ''} — the higher (${d.reTax.branch})${d.reTax.mfShare ? ` x ${(d.reTax.mfShare * 100).toFixed(2)}% (this property's share; A / B are the whole property's)` : ''} = $${Math.round(d.reTax.tax || 0).toLocaleString('en-US')}, ÷ 12`)
    : d?.accrual ? `RE tax: this year's cost $${Math.round(d.taxYear || d.accrual * 12).toLocaleString('en-US')} (accrual $${Math.round(d.accrual).toLocaleString('en-US')}/mo) × ${(1 + (d.pct || 0)).toFixed(3)}${d.taxNoInputs ? ' — no bill inputs on file: review' : ''}`
    : d?.acq ? acqLabel(d) : driverLabelBase(d);
  // insurance: the $/unit the line actually comes to (CWND / RRND carry a lender rate above the $275 guidance)
  if (ctx.gl === '6108' && ctx.units && ctx.total) base += `; = $${(Math.abs(ctx.total) / ctx.units).toFixed(2)}/unit for the year`;
  // 2027 notes pass: one-time items out of the T12, and the recurring-journal split
  if (d?.qShift) base += `; quarter shift: year total kept, dollars moved so NOI lands at ${(d.qShift.targets || []).map((t: number, i: number) => `Q${i + 1} ${(t * 100).toFixed(1)}%`).join(' / ')}${d.qShift.capped ? ' (stopped short at the floor)' : ''}`;
  if (d?.fitT12) base += `; months ${Math.round(d.fitT12 * 100)}% fitted to its own T12 (total unchanged)`;
  if (d?.shapeFrom) base += `; months on the ${String(d.shapeFrom).toUpperCase()} curve; total = own formula`;
  if (d?.oneTime) base += `; $${Math.round(d.oneTime).toLocaleString('en-US')} of one-time items taken out of the T12 first`;
  if (d?.giftCards) base += `; gift cards $${Number(d.giftCards.perEmployee).toLocaleString('en-US')} x ${d.giftCards.heads} employees allocated = $${Math.round(d.giftCards.amount).toLocaleString('en-US')} in ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(d.giftCards.month || 11) - 1]}`;
  if (d?.timing) base += d.timing.kind === 'quarters' ? '; the same each quarter' : `; one-time part $${Math.round(d.timing.amount || 0).toLocaleString('en-US')} in ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(d.timing.month || 1) - 1]}`;
  if (Array.isArray(d?.gapFill) && d.gapFill.length) base += `; T12 missed ${d.gapFill.map((m: number) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]).join(', ')} filled from the months either side`;
  if (d?.billSmooth) {
    const bs = d.billSmooth, M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const parts: string[] = [];
    for (const s of bs.spread || []) parts.push(`${M[s.from - 1]} catch-up $${Math.round(s.amount).toLocaleString('en-US')} back to ${s.to.map((m: number) => M[m - 1]).join(', ')}`);
    for (const c of bs.credits || []) parts.push(`${M[c.at - 1]} credit $${Math.round(c.amount).toLocaleString('en-US')} netted`);
    if ((bs.filled || []).length) parts.push(`${bs.filled.map((m: number) => M[m - 1]).join(', ')} had no bill: brought up to the months around it ($${Math.round(bs.refill || 0).toLocaleString('en-US')} from the other months)`);
    base += `; T12 billing smoothed first (total kept): ${parts.join('; ')}`;
  }
  if (d?.allocOut) base += `; ${Math.round(d.allocOut.pct * 10000) / 100}% to ${String(d.allocOut.to).toUpperCase()} by recurring journal ($${Math.round(d.allocOut.out).toLocaleString('en-US')} of $${Math.round(d.allocOut.gross).toLocaleString('en-US')})`;
  if (d?.smooth && d.method !== 'smooth') return `${base}; missed-bill smoothed x${d.smooth.passes || 0}, rounded to $${d.smooth.mult || 5}`;
  if (d?.acq || !Array.isArray(d?.y1) || !d.y1.length) return base;
  const span = `${MON3[d.y1[0]]}-${MON3[d.y1[d.y1.length - 1]]} from the Year-1 budget`;
  return d.method === 'manual' ? span : `${span}; then ${base}`;
}
function driverLabelBase(d: any): string {
  switch (d?.method) {
    case 'gpr': return d.hap ? `UAD GPR less HAP $${Math.round(d.hap).toLocaleString('en-US')}/mo (GPR + HAP = UAD GPR)` : 'UAD GPR';
    case 'ltl': return d.pctGpr != null ? `LTL ${(Math.abs(d.pctGpr) * 100).toFixed(2)}% of GPR` : 'LTL burnoff';
    case 'vacancy': return 'vacancy % of GPR';
    case 'catShare': return `UW cat ${d.pcode} share`;
    case 'perUnitComp': return `Minot $${d.perUnit}/unit`;
    case 'payrollModel': return 'payroll model wages';
    case 'burdenRatio': return d.from ? `${(d.ratio * 100).toFixed(1)}% of wages — ratio and monthly shape from ${String(d.from).toUpperCase()}` : `Minot ratio ${(d.ratio * 100).toFixed(1)}% of wages`;
    case 'mgmtPct': return d.firstYear && d.firstYear.months
      ? `${(Number(d.firstYear.pct) * 100).toFixed(2)}% of ${d.priorMonth ? 'prior-month ' : ''}income through ${d.firstYear.through || 'the first year'} (${d.firstYear.months} fee month${d.firstYear.months === 1 ? '' : 's'}), then ${(d.pct * 100).toFixed(2)}%`
      : `${(d.pct * 100).toFixed(2)}% of ${d.priorMonth ? 'prior-month ' : ''}income${Array.isArray(d.feeExtra) ? ` incl. ${String(d.feeExtraFrom || 'companion').toUpperCase()} income ($${Math.round(d.feeExtra.reduce((a: number, b: any) => a + (Number(b) || 0), 0)).toLocaleString('en-US')})` : ''}`;
    case 'interest': return 'loan interest';
    case 'sellerUtil': return 'seller statement level';
    case 'recovery': return `${(d.pct * 100).toFixed(1)}% recovery of prior-month billing`;
    case 'sellerLine': return `${d.basis === 'budget' ? 'CY budget' : 'seller'}: ${d.name || ''} × ${(d.pct || 0).toFixed(1)}%`;
    case 'charges': return 'rent-roll charges × 12';
    case 't3avg': return `T3 avg of ${d.srcName || 'comp'} × ${(d.pct || 0).toFixed(1)}% (MROUND 10)`;
    case 'wavg': return `1-2-1 wtd avg of ${d.basis === 'budget' ? 'CY budget ' : ''}${d.srcName || 'source'} × ${(d.pct || 0).toFixed(1)}%`;
    case 't12curve': return `${d.basis === 'budget' ? 'CY budget' : 'seller'} ${d.name || ''} ${d.basis === 'budget' ? '' : 'T12 '}total × ${(d.pct || 0).toFixed(1)}% on ${d.shape || 'flat'} curve`;
    case 'smooth': return `missed-bill smoothing ×${d.passes || 0}`;
    case 'review': return `ND 2027 Budget Review: ${Object.entries(d.rev?.rows || {}).map(([id, r]: any) => `${id} ${r.item} (${r.action}, ${r.firmness})`).join('; ')}`;
    case 'linkLine': return `= ${d.src || ''} × ${d.weight ?? 1}`;
    case 'setTotal': return `total set to ${Math.round(d.total || 0).toLocaleString()}`;
    case 'perOccupiedUnit': return `$${d.rate} per occupied unit per month (× ${d.units} units × occupancy${d.share ? ' × flat-fee share' : ''})`;
    case 'zero': return 'zeroed out';
    case 'imported': return `imported from draft${d.file ? ` (${d.file})` : ''}`;
    default: return annualDriverLabel(d);
  }
}

/** UW Year-1 $ placed on Budget-sheet rows, FHND-style. Split categories are
    apportioned across their Monarch sections by the budget of THAT CATEGORY's
    lines only, and section totals add the other categories they contain —
    Monarch's FIXED ADMIN section holds insurance (6), mgmt fee (7) and taxes
    (8) on top of its cat-9 lines, so its UW total must too. */
function uwColumnValues(uw: UwSnapshotData, catBudget: (pcode: string, range: [number, number]) => number): Record<string, number> {
  const y = uw.y1;
  const out: Record<string, number> = {
    '4994': y['1'] || 0, '5003': y['loss'] || 0, '5004': r2((y['1'] || 0) + (y['loss'] || 0)),
    '5029': y['2'] || 0, '5049': y['3'] || 0,
    '5190': r2((y['4'] || 0) + (y['5'] || 0)), '5500': uw.egi,
    '6108': y['6'] || 0, '6112': y['7'] || 0, '6116': y['8'] || 0,
    '6470': y['10'] || 0, '6570': y['11'] || 0, '6670': y['12'] || 0,
    '7070': y['14'] || 0, '7098': r2((y['13'] || 0) + (y['14'] || 0)),
    '7099': uw.toe, '7279': uw.toe, '7280': uw.noi,
  };
  const split = (pcode: string, uwTotal: number, sections: [string, [number, number]][]) => {
    const budgets = sections.map(([, range]) => Math.abs(catBudget(pcode, range)));
    const tot = budgets.reduce((a, b) => a + b, 0);
    sections.forEach(([code], i) => { out[code] = tot ? r2((uwTotal * budgets[i]) / tot) : (i === 0 ? uwTotal : 0); });
  };
  split('9', y['9'] || 0, [['6170', [6101, 6169]], ['6370', [6301, 6369]], ['6399', [6374, 6398]]]);
  split('13', y['13'] || 0, [['6770', [6701, 6769]], ['6870', [6801, 6869]], ['6970', [6901, 6969]]]);
  // FIXED ADMIN's UW total = its cat-9 slice + insurance + mgmt fee + taxes
  out['6170'] = r2((out['6170'] || 0) + (y['6'] || 0) + (y['7'] || 0) + (y['8'] || 0));
  return out;
}

export interface RefCol { key: string; label: string; period: string; byGl: Record<string, number>; totals: Record<string, number>; nMonths?: number }
export interface ReviewArgs {
  propertyCode: string; propertyName: string; year: number; units: number;
  coa: CoaAccount[]; lines: BudgetLine[]; inputs: BudgetInputs;
  uw: UwSnapshotData | null; compWeights?: Record<string, number> | null; compUnits?: number | null;
  compName?: string;
  /** ANNUAL budgets: no UW book — the reference columns are the property's
      trailing-12 actuals, the current-year budget and 4-months-annualized,
      plus the Yardi template facts. */
  annual?: boolean; refs?: RefCol[]; refLabel?: string; template?: any;
  /** the T12 the lines are built on, when earlier than the one compared to (Values on, Troy 2026-12-03): its period */
  valuesOn?: string | null;
  /** the summary email's workbook (Troy 2026-12-02: "This template only needs to be in the email export"): Summary is the
      Yardi template's standard Account Summary, the budget-comps panel moves to a Budget Comps tab after it */
  standardSummary?: boolean;
  /** ANNUAL: the payroll historicals laid out on the Payroll sheet — the
      trailing-12 actual and CY budget calendars by GL (Jan..Dec). */
  payrollHist?: { t12: Record<string, Months> | null; t12Label: string; budget: Record<string, Months> | null; budgetLabel: string } | null;
  /** ANNUAL: the budget-comps summary sheet — its column headers, the region the property sits in,
      and the NOI of the trailing-12 windows on file (oldest first; the last is the linked T12) */
  summaryLabels?: { t12: string; t4: string; draft: string };
  region?: string;
  noiTrend?: { label: string; noi: number | null }[];
  /** how the trailing-12 was built, printed under the Budget Comps title (spec 1.5) */
  t12Basis?: string;
  /** ANNUAL: the FY budget (the calendar year before the budget's) the Schedule's NOI vs current-year budget reads */
  fyBudget?: { label: string; totals: Record<string, number>; nMonths: number;
    /** per GL, for the Budget Worksheet's "2026 Budget" column and the standard Summary's CY budget column */
    byGl?: Record<string, number>; period?: string;
    /** the same statement as the CY budget reference (refs 'budget'): no second column */
    sameAsRef?: boolean } | null;
  /** ANNUAL: lease expirations per budget month (typed on the budget, else the UAD leases, else the template's), shown on
      the Budget Worksheet's RENTAL INCOME row as the template does (Troy 2026-12-02: "Add lease expirations in") */
  expirations?: number[] | null;
  /** ANNUAL: the trailing-12's last month (the T12 sheet's month labels; "last month, flat" lines) */
  t12End?: { month: number; year: number } | null;
  /** the companion NOI cash on cash counts (TPNDC on TPND): typed on the split, else the companion's T12 */
  companionNoi?: { amount: number; from: 'typed' | 't12' | 'built'; to: string; period?: string } | null;
  /** the companion book built on this budget (TPNDC on TPND): its own tab, with what each split line links to */
  companion?: { build: CompanionBuild; code: string; name?: string; fee?: { expected: number; actual: number; diff: number } | null } | null;
  /** ANNUAL: months of the trailing-12 that are the property's own posted history (an acquisition: since closing); under
      12 the % over T12 column stays blank — not a year-over-year number */
  histMonths?: number;
}
/** What a property's "Budget Comps" sheet holds, for the portfolio panel and the Schedule. */
interface CompsInfo { site: ReviewArgs; sheet: string; t12: SummaryCol | null; t4: SummaryCol | null; t4n: number; refName: string; bud: SummaryCol; capital: number; units: number; cyBudgetNoi: number | null; cyBudgetMonths: number; cyBudgetLabel: string | null; cyRef: string | null; trendRefs: (string | null)[] }
const compsByWorkbook = new WeakMap<ExcelJS.Workbook, CompsInfo[]>();

/** Where a property's Payroll sheet keeps its rows (the portfolio's Payroll
    Summary references them). */
export interface PayrollSheetInfo {
  name: string; firstRow: number; lastRow: number; totalRow: number; wagesRow: number | null;
  rows: { code: string; name: string; budget: number; t12: number }[];
}
const INPUT = 'FFFFF2CC';   // typed-input cell (the ratio used)

/** Driver label additions for the annual (template) rules. */
function annualDriverLabel(d: any): string {
  switch (d?.method) {
    case 'baseline': {
      const shape = d.shape === 'last' ? '(last month, flat)' : d.shape === 'wavg' ? '(1-2-1 wtd)' : d.shape === 'flat' ? '(T12/12 flat)' : d.shape === 'avgnz' ? '(avg of active months)' : d.shape === 'curve' ? `(T12 on curve${d.fit ? `, fit ${Math.round(d.fit * 100)}% to T12 months` : ''})` : d.shape === 'turns' ? `(turnover curve: T12 on lease expirations, +1 mo lag${d.fit ? `, fit ${Math.round(d.fit * 100)}% to T12 months` : ''})` : '(same month)';
      const factor = d.pcts
        ? `Conservice forecast ${(Math.min(...d.pcts) * 100).toFixed(0)}–${(Math.max(...d.pcts) * 100).toFixed(0)}% by month`
        : `${(((d.pct || 0)) * 100).toFixed(1)}%`;
      return `${d.src === 'budget' ? 'CY budget' : 'PY actual'} ${shape} + ${factor}${d.mult ? ` → MROUND $${d.mult}` : ''}`;
    }
    case 'pctGpr': return `${((d.pct || 0) * 100).toFixed(2)}% of ${d.of === 'net' ? 'net rental income' : d.of === 'netgpr' ? 'net GPR' : 'GPR'} (${d.basis === 'last' ? 'last-month' : 'T12'} ratio)`;
    case 'suggested': return `corporate suggestion${d.note ? `: ${d.note}` : ''}`;
    case 'contract': return `${d.mode === 'add' ? 'formula + ' : ''}contracts: ${(d.items || []).map((x: any) => `${x.vendor || 'contract'} $${Math.round(x.annual).toLocaleString('en-US')}`).join(' + ')}`;
    case 'corpRate': return `corporate rate${d.perUnitYr ? ` $${d.perUnitYr}/unit/yr` : ''}${d.flatMo ? ` + $${d.flatMo}/mo` : ''}`;
    case 'debtService': return `Yardi amortization schedule — ${d.kind}${d.loan ? ` (${d.loan})` : ''}`;
    case 'perTurn': if (d.admin) return `$${Math.round(d.amount * 100) / 100} setup fee/move-in${d.typed ? ' (typed)' : ''} × ${d.turns} projected move-ins${d.vcr ? ` + VCR admin fees ${Math.round(d.vcr.amount)} (${d.vcr.count} last year × $${d.vcr.fee})` : ' (no VCR counts on the template)'}`;
      return `$${Math.round(d.amount * 100) / 100}/move-in × ${d.turns} projected move-ins${d.typed ? ' (typed $)' : d.startTurns ? ` ($ = T12 ÷ ${d.startTurns} starting move-ins)` : ''}`;
    case 'recapture': return `${((d.pct || 0) * 100).toFixed(1)}% recapture of the other concessions`;
    default: return '';
  }
}

export async function buildReviewWorkbook(args: ReviewArgs): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'nd-budget-tool';
  addReviewSheets(wb, args, '');
  settleMonthFormulas(wb);
  // every formula carries the value it computes (spec 1.1), and Excel recalculates everything on open
  { const diffs: CachedDiff[] = []; fillCachedResults(wb, { recompute: true, onDiff: (d) => diffs.push(d) });
    if (diffs.length) console.log(`[xlsx] ${diffs.length} formula value(s) written differently from what they compute — now stored as computed; e.g. ${diffs.slice(0, 6).map((d) => `${d.sheet}!${d.cell} ${String(d.stored)} → ${String(d.computed)}`).join('; ')}`); }
  (wb as any).calcProperties = { ...((wb as any).calcProperties || {}), fullCalcOnLoad: true };
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

/** All-sites workbook: every site's Budget/Summary/Raw Data tabs (prefixed
    "CWND Budget" …) plus a live Portfolio rollup tab referencing them. */
export async function buildPortfolioWorkbook(sites: ReviewArgs[], portfolioLabel: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'nd-budget-tool';
  // the budget-comps sheets for the whole set come first: the portfolio panel and the Schedule
  const anyComps = sites.some((s) => s.annual);
  const wsCompsP = anyComps ? wb.addWorksheet('Portfolio Comps', { properties: { tabColor: { argb: 'FF70AD47' } } }) : null;
  const wsSched = anyComps ? wb.addWorksheet('Schedule', { properties: { tabColor: { argb: 'FF70AD47' } }, views: [{ state: 'normal', showGridLines: false, zoomScale: 80 }] }) : null;
  const wsP = wb.addWorksheet('Portfolio', { properties: { tabColor: { argb: 'FFFFC000' } }, views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  // the payroll rollup sits right behind the Portfolio tab (annual budgets only)
  const anyAnnual = sites.some((s) => s.annual);
  const wsPS = anyAnnual ? wb.addWorksheet('Payroll Summary', { properties: { tabColor: { argb: 'FFB4A0E0' } }, views: [{ state: 'frozen', ySplit: 3 }] }) : null;
  const payInfos: { site: ReviewArgs; info: PayrollSheetInfo }[] = [];
  for (const site of sites) {
    const info = addReviewSheets(wb, site, `${site.propertyCode.toUpperCase()} `);
    if (info) payInfos.push({ site, info });
  }
  if (wsPS) fillPayrollSummary(wsPS, payInfos, portfolioLabel, sites[0]?.year);
  // Portfolio Comps = the property panels added together (live sums); Schedule = one row per property, by region
  const comps = compsByWorkbook.get(wb) || [];
  if (wsCompsP && wsSched && comps.length) {
    const q = (sheet: string) => `'${sheet.replace(/'/g, "''")}'!`;
    const sumOf = (cell: string) => comps.map((c) => `${q(c.sheet)}${cell}`).join('+');
    const first = comps.find((c) => c.t12) || comps[0];
    const t4ns = [...new Set(comps.map((c) => c.t4n))];
    const rns = [...new Set(comps.map((c) => c.refName))];
    fillSummaryPanel(wsCompsP, {
      title: `${portfolioLabel} Portfolio`,
      refName: rns.length > 1 ? 'T12 / UW' : rns[0],
      t4Name: t4ns.length > 1 ? 'T4 / T3' : `T${t4ns[0]}`,
      labels: ((lab) => (t4ns.length > 1 ? { ...lab, t4: lab.t4.replace(/\bT[34]\b/, 'T4 / T3') } : lab))(first.site.summaryLabels || { t12: 'T12', t4: `T${t4ns[0]} Ann.`, draft: 'Draft #1' }),
      capital: comps.reduce((a, c) => a + c.capital, 0), units: comps.reduce((a, c) => a + c.units, 0),
      t12: sumSummaryCols(comps.map((c) => c.t12)), t4: sumSummaryCols(comps.map((c) => c.t4)), bud: sumSummaryCols(comps.map((c) => c.bud)),
      src: (col, key) => `+${sumOf(`${col}${PANEL_ROW[key]}`)}`,
    });
    const year = sites[0]?.year || 0;
    const regions = [...new Set(comps.map((c) => c.site.region || 'Other'))].sort();
    let top = 2;
    for (const rg of regions) {
      const set = comps.filter((c) => (c.site.region || 'Other') === rg).sort((a, b) => a.site.propertyCode.localeCompare(b.site.propertyCode));
      const withT = set.find((c) => (c.site.noiTrend || []).length) || set[0];
      const labels = (withT.site.noiTrend || []).map((t) => t.label);
      const cyLabel = (set.find((c) => c.cyBudgetLabel) || {}).cyBudgetLabel || `${year - 1} budget`;
      const part = set.filter((c) => c.cyBudgetMonths < 12);
      const cyHead = (/^\d{4} budget$/i.test(cyLabel) ? `NOI Growth over ${cyLabel.replace(/ budget$/i, '')}'s Budget` : `NOI Growth over the ${cyLabel.replace(/^budget /i, '')} Budget`)
        + (part.length ? ` (annualized, ${part.map((c) => `${c.site.propertyCode.toUpperCase()} ${c.cyBudgetMonths} mo`).join(', ')})` : '');
      const rows: ScheduleRow[] = set.map((c) => ({
        code: c.site.propertyCode, units: c.units, sheet: c.sheet,
        trend: labels.length ? labels.map((_, i) => (c.site.noiTrend || [])[i]?.noi ?? null) : [c.t12 ? c.t12.noi : null],
        noi: c.bud.noi, cyBudgetNoi: c.cyBudgetNoi, cyRef: c.cyRef, trendRefs: labels.length ? c.trendRefs : [], t4Income: c.t4 ? c.t4.income : null, budIncome: c.bud.income, t4n: c.t4n,
        taxInc: c.t12 ? r2(c.bud.tax - c.t12.tax) : null, feeInc: c.t12 ? r2(c.bud.fee - c.t12.fee) : null,
      }));
      top = fillSchedule(wsSched, top, rg, year, labels.length ? labels : ['T12'], cyHead, rows);
    }
  }

  // ----- Portfolio tab: same Summary rows, one column per site + Total -----
  wsP.getColumn(1).width = 3; wsP.getColumn(2).width = 34;
  sites.forEach((_, i) => { wsP.getColumn(3 + i).width = 14; });
  const totCol = 3 + sites.length;
  wsP.getColumn(totCol).width = 15;
  // analytics columns after the PORTFOLIO total: UW Y1, Δ vs UW, per unit, per unit/mo
  const uwColP = totCol + 1, dColP = totCol + 2, puColP = totCol + 3, pumColP = totCol + 4;
  [15, 13, 11, 13].forEach((w, i) => { wsP.getColumn(totCol + 1 + i).width = w; });
  wsP.getCell(1, 2).value = `${portfolioLabel} — ${anyAnnual ? `${sites[0]?.year || ''} Budget` : 'Year 1 Budget'} Portfolio Rollup`;
  wsP.getCell(1, 2).font = { size: 12, bold: true };
  const sq = (s: ReviewArgs) => `'${s.propertyCode.toUpperCase()} Summary'!`;
  // header
  sites.forEach((s, i) => {
    const c = wsP.getCell(4, 3 + i);
    c.value = s.propertyCode.toUpperCase();
    c.font = f8b; c.alignment = { horizontal: 'right' };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
    c.border = { bottom: { style: 'thin' } };
  });
  const tc = wsP.getCell(4, totCol);
  tc.value = 'PORTFOLIO'; tc.font = f8b; tc.alignment = { horizontal: 'right' };
  tc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } };
  tc.border = { bottom: { style: 'thin' } };
  // spec 1.3: on annual budgets column D of each site's Summary is its trailing-12, not a UW budget
  const t12End = (() => { const per = String(((sites.find((s) => s.annual)?.refs || []).find((r) => r.key === 'actual') || {}).period || ''); const m = per.match(/-\s*([A-Z][a-z]{2})\s+\d{4}/); return m ? m[1] : ''; })();
  const uwHead = anyAnnual ? `T12${t12End ? ` (${t12End})` : ''}` : 'Year 1 UW Budget';
  const dHead = anyAnnual ? 'Δ vs T12' : 'Δ vs UW';
  ([[uwColP, uwHead], [dColP, dHead], [puColP, 'Per Unit'], [pumColP, 'Per Unit / Month']] as [number, string][]).forEach(([col, t]) => {
    const c = wsP.getCell(4, col);
    c.value = t; c.font = f8b; c.alignment = { horizontal: 'right', wrapText: true };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col === uwColP ? UWFILL : HEAD } };
    c.border = { bottom: { style: 'thin' } };
  });
  wsP.getCell(4, 2).value = 'Account Summary';
  wsP.getCell(4, 2).font = f8b;
  wsP.getCell(4, 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
  wsP.getCell(4, 2).border = { bottom: { style: 'thin' } };
  // units row + summary rows 5..20 + debt 22..25 + capital 27 (same layout as site Summary)
  const LT0 = wsP.getColumn(totCol).letter;
  const LU = wsP.getColumn(uwColP).letter;
  const put = (r: number, label: string, srcCell: string, opts: { bold?: boolean; fmt?: string; noTotal?: boolean; uwCell?: string } = {}) => {
    wsP.getCell(r, 2).value = label;
    wsP.getCell(r, 2).font = { size: 8.5, bold: !!opts.bold };
    sites.forEach((s, i) => {
      const c = wsP.getCell(r, 3 + i);
      c.value = { formula: `${sq(s)}${srcCell}` } as any;
      c.numFmt = opts.fmt || ACCT; c.font = { size: 8.5, bold: !!opts.bold };
    });
    if (!opts.noTotal) {
      const c = wsP.getCell(r, totCol);
      const L0 = wsP.getColumn(3).letter, L1 = wsP.getColumn(totCol - 1).letter;
      c.value = { formula: `SUM(${L0}${r}:${L1}${r})` } as any;
      c.numFmt = opts.fmt || ACCT; c.font = { size: 8.5, bold: true };
      // analytics: UW Y1 (sum of the site Summaries' D column), Δ, per unit, per unit/mo
      if (opts.uwCell) {
        const cu = wsP.getCell(r, uwColP);
        cu.value = { formula: sites.map((s) => `${sq(s)}${opts.uwCell}`).join('+') } as any;
        cu.numFmt = ACCT; cu.font = { size: 8.5, bold: !!opts.bold };
        cu.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
        const cd = wsP.getCell(r, dColP);
        cd.value = { formula: `${LT0}${r}-${LU}${r}` } as any;
        cd.numFmt = ACCT; cd.font = { size: 8.5, bold: !!opts.bold };
      }
      const cpu = wsP.getCell(r, puColP);
      cpu.value = { formula: `${LT0}${r}/$${LT0}$3` } as any;
      cpu.numFmt = PU; cpu.font = { size: 8.5, bold: !!opts.bold };
      const cpm = wsP.getCell(r, pumColP);
      cpm.value = { formula: `${LT0}${r}/$${LT0}$3/12` } as any;
      cpm.numFmt = PU; cpm.font = { size: 8.5, bold: !!opts.bold };
    }
    if (opts.bold) for (let c2 = 2; c2 <= pumColP; c2++) wsP.getCell(r, c2).border = { top: { style: 'thin' } };
  };
  wsP.getCell(3, 2).value = 'Units';
  wsP.getCell(3, 2).font = f8b;
  sites.forEach((s, i) => { const c = wsP.getCell(3, 3 + i); c.value = s.units; c.font = f8b; });
  wsP.getCell(3, totCol).value = sites.reduce((a, s) => a + s.units, 0);
  wsP.getCell(3, totCol).font = f8b;
  const S_ROWS: [number, string, boolean][] = [
    [5, 'TOTAL NET GROSS POTENTIAL RENT', false], [6, 'TOTAL RENTAL INCOME', false], [7, 'NET OTHER INCOME', false],
    [8, 'TOTAL INCOME', true], [9, 'TOTAL FIXED ADMINISTRATIVE', false], [10, 'TOTAL ADMINISTRATIVE', false],
    [11, 'TOTAL CORPORATE EVENTS', false], [12, 'TOTAL PAYROLL', false], [13, 'TOTAL MARKETING', false],
    [14, 'TOTAL UTILITIES', false], [15, 'TOTAL IN-HOUSE MAINT', false], [16, 'TOTAL EXTERIOR/CAM', false],
    [17, 'TOTAL CONTRACT SERVICES', false], [18, 'TOTAL REHAB/REPLACEMENT', false],
    [19, 'TOTAL OPERATING EXPENSES', true], [20, 'NET OPERATING INCOME', true],
  ];
  for (const [r, label, bold] of S_ROWS) put(r, label, `E${r}`, { bold, uwCell: `D${r}` });
  put(S_DEBT_START, 'Interest Expense', `E${S_DEBT_START}`);
  put(S_DEBT_START + 1, 'Principal', `E${S_DEBT_START + 1}`);
  put(S_DEBT_START + 2, 'Special Projects', `E${S_DEBT_START + 2}`);
  put(S_CASH_ROW, 'Cash Flow (NOI − debt service)', `E${S_CASH_ROW}`, { bold: true });
  put(S_CAP_ROW, 'Capital Contributions', `D${S_CAP_ROW}`, { fmt: CUR });
  // Y1 CoC per site + portfolio (CF / capital)
  const cocRow = S_CAP_ROW + 2;
  // the budget's own cash flow ÷ capital (each site's Summary column E): label it as the budget year's
  wsP.getCell(cocRow, 2).value = anyAnnual ? `${sites[0]?.year || ''} Budget Cash on Cash`.trim() : 'Y1 Cash on Cash';
  wsP.getCell(cocRow, 2).font = { size: 8.5, bold: true, color: { argb: RED } };
  sites.forEach((s, i) => {
    const L = wsP.getColumn(3 + i).letter;
    const c = wsP.getCell(cocRow, 3 + i);
    c.value = { formula: `IF(${L}${S_CAP_ROW}>0,${L}${S_CASH_ROW}/${L}${S_CAP_ROW},"")` } as any;
    c.numFmt = PCT; c.font = { size: 8.5, bold: true, color: { argb: RED } };
  });
  const LT = wsP.getColumn(totCol).letter;
  const cocT = wsP.getCell(cocRow, totCol);
  cocT.value = { formula: `IF(${LT}${S_CAP_ROW}>0,${LT}${S_CASH_ROW}/${LT}${S_CAP_ROW},"")` } as any;
  cocT.numFmt = PCT; cocT.font = { size: 11, bold: true, color: { argb: RED } };

  settleMonthFormulas(wb);
  // every formula carries the value it computes (spec 1.1), and Excel recalculates everything on open
  { const diffs: CachedDiff[] = []; fillCachedResults(wb, { recompute: true, onDiff: (d) => diffs.push(d) });
    if (diffs.length) console.log(`[xlsx] ${diffs.length} formula value(s) written differently from what they compute — now stored as computed; e.g. ${diffs.slice(0, 6).map((d) => `${d.sheet}!${d.cell} ${String(d.stored)} → ${String(d.computed)}`).join('; ')}`); }
  (wb as any).calcProperties = { ...((wb as any).calcProperties || {}), fullCalcOnLoad: true };
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

function addReviewSheets(wb: ExcelJS.Workbook, args: ReviewArgs, prefix: string): PayrollSheetInfo | null {
  const { coa, lines, inputs, uw, units } = args;
  // cross-sheet reference prefixes — prefixed tab names contain spaces, so quote
  /* THE YARDI TEMPLATE LAYOUT (Troy 2026-11-18: "way too many extra tabs ... make it closer to the budget export
     workbook. Add the summary items"): a property's own Budget Draft has the 2027 Yardi budget file's tabs — Budget
     Worksheet, Summary (its account summary, goal amounts, management fee, financing, expected returns), Payroll —
     plus Raw Data (org rule) and the hidden Formulas sheet. No Budget Comps or T12 tab. The all-sites workbook
     (prefixed tabs, no longer offered in the app) keeps the older layout its Portfolio tab reads. */
  const template = !prefix && !!args.annual;
  const std = template && !!args.standardSummary;   // the email's workbook: the standard Summary, the panel on Budget Comps
  const budName = template ? 'Budget Worksheet' : `${prefix}Budget`;
  const BQ = `'${budName}'!`;
  const SQ = prefix ? `'${prefix}Summary'!` : 'Summary!';
  const byGl = new Map(lines.map((l) => [l.gl_code, l]));
  const ordered = [...coa].filter((a) => a.active).sort((a, b) => a.display_order - b.display_order);
  const labels = monthLabels(args.year, inputs.startMonth || 1);
  const coaByCode = new Map(coa.map((a) => [a.code, a]));
  const catBudget = (pcode: string, [lo, hi]: [number, number]): number => {
    let acc = 0;
    for (const l of lines) {
      const n = parseInt(l.gl_code, 10);
      if (n >= lo && n <= hi && coaByCode.get(l.gl_code)?.pcode === pcode) acc = r2(acc + sum(l.months));
    }
    return acc;
  };
  const uwCol = uw ? uwColumnValues(uw, catBudget) : {};
  // ANNUAL: the two reference columns are the trailing-12 actuals and the CY
  // budget (detail GLs + Monarch totals), in the UW / comp column slots
  const refs = args.annual ? (args.refs || []) : [];
  const refA = refs.find((r) => r.key === 'actual') || null;
  const refB = refs.find((r) => r.key === 'budget') || null;
  const refVal = (ref: RefCol | null, code: string, kind: string): number | undefined => {
    if (!ref) return undefined;
    const v = kind === 'detail' ? ref.byGl[code] : ref.totals[code];
    return v != null && v !== 0 ? v : undefined;
  };

  // the budget-comps summary (annual budgets): created first so it is the property's first tab;
  // filled at the end, once the Budget rows and the Raw Data sheet it reads exist
  const wsX = args.annual && !template ? wb.addWorksheet(`${prefix}Budget Comps`, { properties: { tabColor: { argb: 'FF70AD47' } } }) : null;

  /* ================= Budget sheet ================= */
  const ws = wb.addWorksheet(budName, {
    properties: { tabColor: { argb: 'FF00B0F0' }, defaultRowHeight: 12 },
    views: [{ state: 'frozen', xSplit: 4, ySplit: 6 }],
  });
  // Troy's own widths from his edited CLND draft (2026-11-16: "I also would like export to have the same changes made to
  // width of columns so that everything can actually be read") — the row-3 KPI values fit, and so does Cash on Cash in Q
  const widths = [8, 29.86, 24, 14, 12.43, 10.43, 13.71, 10.43, 10.86, 7.86, 11.57, 11.57, 11.57, 11.57, 11.57, 11.57, 11.57, 13, 1.43, 13, 13, 9.5, 1.43, 9.43, 9.43, 26];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  // column C (how each line is built) and row 2 (the drift factors) are hidden (Troy 2026-11-18: "Column C with the
  // calculation notes needs to be somewhere else. Row 2 needs to be hidden ... Jus thide column C"); both still work
  ws.getColumn(C.notes).hidden = true;
  ws.getRow(2).hidden = true;
  /* ROUND TRIP (Troy 2026-11-16: "When I export a budget, make changes, and then reupload it, it needs to upload formulas
     back into the system, not hard coded values. Also, the conditional formatting should bold and red any value in the
     workbook that is revised to a hard coded number"): every month a line's formula sets is written as a link to the
     Formulas sheet (the system's value, at the same row), so it stays a FORMULA in Excel; a number typed over it is not
     one, and the conditional format below turns it bold red. On re-upload the Formulas sheet is the baseline: only cells
     that differ from it become hard-coded cells; every other line stays on its formula. */
  const fxName = `${prefix}Formulas`;
  const FQ = `'${fxName.replace(/'/g, "''")}'!`;   // the hidden reference sheet: read by the upload and the "changed" format only

  /* ---- Payroll sheet (annual): every payroll GL in COA order, a TOTAL WAGES
     row under the last wage GL, a TOTAL row at the end. The Budget sheet's
     payroll rows are live references into it. ---- */
  const payGls = args.annual ? ordered.filter((a) => a.kind === 'detail' && a.pcode === '10') : [];
  const payName = `${prefix}Payroll`;
  const wsPay = payGls.length ? wb.addWorksheet(payName, { properties: { tabColor: { argb: 'FFB4A0E0' }, defaultRowHeight: 12 }, views: [{ state: 'frozen', xSplit: 2, ySplit: 5 }] }) : null;
  if (wsPay) wsPay.state = 'hidden';   // the Budget Worksheet's payroll rows still read it (Troy 2026-11-18)
  const PQ = prefix ? `'${payName}'!` : 'Payroll!';
  const PAY_FIRST = 6;
  const payRowOf = new Map<string, number>();
  let payWagesRow: number | null = null;
  let payTotalRow = PAY_FIRST;
  if (wsPay) {
    let pr = PAY_FIRST;
    const lastWage = [...payGls].reverse().find((a) => WAGE_GLS.includes(a.code));
    for (const a of payGls) {
      payRowOf.set(a.code, pr++);
      if (lastWage && a.code === lastWage.code) payWagesRow = pr++;
    }
    payTotalRow = pr;
  }
  const payColL = (i: number): string => (wsPay ? wsPay.getColumn(PC.m1 + i).letter : '');

  // r1: title
  ws.getCell(1, 2).value = args.propertyName;
  ws.getCell(1, 2).font = { size: 12, bold: true };
  ws.getCell(1, 3).value = `(${args.propertyCode})`;
  ws.getCell(1, 3).font = { size: 10, color: { argb: 'FF808080' } };
  ws.getCell(1, 5).value = args.annual ? `${args.year} Annual Budget · ${labels[0]} – ${labels[11]}${refA?.period ? ` · compared to T12 actuals ${refA.period}` : ''}${args.valuesOn ? ` · values on the T12 ${args.valuesOn}` : ''}` : `Year 1 Budget · ${labels[0]} – ${labels[11]}`;
  ws.getCell(1, 5).font = { size: 10, bold: true, color: { argb: 'FF505050' } };

  // r3 KPI strip (FHND row 3: 9pt bold labels, 11pt bold $ values off the R column)
  const rowOf = new Map<string, number>();
  let rr = 7;
  for (const a of ordered) rowOf.set(a.code, rr++);
  const kpi = (col: number, label: string, formula: string, fmt = CUR) => {
    ws.getCell(3, col).value = label;
    ws.getCell(3, col).font = { size: 9, bold: true };
    ws.getCell(3, col).alignment = { horizontal: 'right' };
    ws.getCell(3, col + 1).value = { formula } as any;
    ws.getCell(3, col + 1).font = { size: 11, bold: true };
    ws.getCell(3, col + 1).numFmt = fmt;
  };
  // units and capital stay in C3 / C4 (every per-unit and cash-on-cash formula reads them) with column C hidden, so B
  // shows them: "Units: 341", "Capital: $17,400,000"
  ws.getCell(3, 2).value = { formula: 'CONCATENATE("Units: ",TEXT($C$3,"#,##0"))', result: `Units: ${Math.round(units).toLocaleString('en-US')}` } as any;
  ws.getCell(3, 2).font = { size: 9, bold: true };
  ws.getCell(3, 3).value = units;
  ws.getCell(3, 3).font = { size: 11, bold: true };
  const principalRows = ['3080', '3090', '3091'].map((c) => rowOf.get(c)).filter(Boolean) as number[];
  kpi(4, 'Total Income -', `R${rowOf.get('5500')}`);
  kpi(6, 'Total Expense -', `R${rowOf.get('7279')}`);
  kpi(8, 'NOI -', `R${rowOf.get('7280')}`);
  kpi(10, 'Interest -', `R${rowOf.get('7315')}`);
  kpi(12, 'Principal -', principalRows.length ? `ABS(${principalRows.map((r) => `R${r}`).join('+')})` : '0');
  kpi(14, 'Cash Flow -', 'I3-K3-M3');
  kpi(16, 'Cash on Cash -', 'IF($C$4>0,(O3+$T$4)/$C$4,"")', PCT);
  {
    // the template's "Cash on Cash (w SP)", and a companion's NOI counted in cash on cash (TPNDC on TPND, Troy 2026-11-18)
    const rSP = rowOf.get('7500');
    const lab = ws.getCell(3, 18); lab.value = 'CoC after SP -'; lab.font = { size: 9, bold: true }; lab.alignment = { horizontal: 'right' };
    const v = ws.getCell(3, 20); v.value = { formula: `IF($C$4>0,(O3+$T$4-${rSP ? `R${rSP}` : '0'})/$C$4,"")` } as any; v.font = { size: 11, bold: true }; v.numFmt = PCT;
    const coNoi = Number(args.companionNoi?.amount) || Number((inputs as any).allocOut?.cocNoi) || 0;
    if (coNoi) {
      const to = String(args.companionNoi?.to || (inputs as any).allocOut?.to || 'companion').toUpperCase();
      const l4 = ws.getCell(4, 18); l4.value = `${to} NOI -`; l4.font = { size: 8, bold: true }; l4.alignment = { horizontal: 'right' };
      (l4 as any).note = `${to}'s NOI for the year, counted in cash on cash (the capital bought both). ${args.companionNoi?.from === 't12' ? `From ${to}'s trailing-12 statement${args.companionNoi.period ? ` (${args.companionNoi.period})` : ''}; type a figure under Journal split to override.` : args.companionNoi?.from === 'built' ? `Built in the tool on this budget's lines (the ${to} tab).` : 'Typed under Journal split in the tool.'}`;
      const v4 = ws.getCell(4, 20); v4.value = coNoi; v4.numFmt = CUR; v4.font = INPUT_FONT;
    }
    // row 4: monthly averages under each KPI (the template's "monthly av ->")
    for (const [col, label] of [[4, 'monthly av ->'], [6, 'monthly av ->'], [8, 'monthly av ->'], [10, 'monthly av ->'], [12, 'monthly av ->'], [14, 'Monthly Av -->']] as [number, string][]) {
      const l = ws.getCell(4, col); l.value = label; l.font = { size: 8, italic: true, color: { argb: 'FF808080' } }; l.alignment = { horizontal: 'right' };
      const c4 = ws.getCell(4, col + 1); const L3 = ws.getColumn(col + 1).letter;
      c4.value = { formula: `${L3}3/12` } as any; c4.numFmt = CUR; c4.font = { size: 8 };
    }
  }
  ws.getCell(4, 2).value = { formula: 'CONCATENATE("Capital: ",TEXT($C$4,"$#,##0"))', result: `Capital: $${Math.round(Number(inputs.capital) || 0).toLocaleString('en-US')}` } as any;
  ws.getCell(4, 2).font = { size: 9, bold: true };
  // capital lives on the Summary (D27 Capital Contributions) — single source
  // of truth, per Troy's edited draft
  ws.getCell(4, 3).value = { formula: std ? `${SQ}C${STD_ROW.capital}` : template ? `${SQ}C${PANEL_ROW.capital}` : `${SQ}D${S_CAP_ROW}` } as any;
  ws.getCell(4, 3).font = f8b;
  ws.getCell(4, 3).numFmt = CUR;
  /* THE 2026 BUDGET COLUMN (Troy 2026-12-02: "Add in a 2026 budget column"; the template's Budget Worksheet has T12 Actuals
     and "2026 Budget" side by side): the calendar-year budget the Summary page compares to. When the CY budget reference in
     column U is another statement (a fiscal Nov–Oct one), the 2026 budget gets column V and "% over T12" moves to W. */
  const fyR = template && args.fyBudget?.byGl ? args.fyBudget : null;
  const FY_COL = fyR && !fyR.sameAsRef ? 22 : 0;
  const GROWTH_COL = FY_COL ? 23 : C.growth;
  if (FY_COL) { ws.getColumn(FY_COL).width = 13; ws.getColumn(GROWTH_COL).width = 9.5; }
  const fyVal = (code: string, kind: string): number | undefined => {
    if (!fyR) return undefined;
    const v = kind === 'detail' ? fyR.byGl![code] : fyR.totals[code];
    return v != null && v !== 0 ? v : undefined;
  };
  /* INPUT CELLS (the template's orange Input boxes): the email's workbook uses the template's Input style, the property's own
     export keeps its blue-font inputs */
  const inputStyle = (c: ExcelJS.Cell) => {
    if (std) { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STD_INPUT_FILL } }; c.font = { name: 'Tahoma', size: 8, color: { argb: 'FF3F3F76' } }; }
    else c.font = INPUT_FONT;
  };
  // row 5: formula-colour legend (mirrors the app's fills); the email's workbook has no source colours, so no legend
  if (!std) {
  ws.getCell(5, 2).value = 'Fill = formula source:';
  ws.getCell(5, 2).font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };
  Object.values(DRIVER_FILLS).forEach((d, i) => {
    const cell = ws.getCell(5, C.m1 + i);
    cell.value = d.label;
    cell.font = { size: 7 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: d.fill } };
    cell.alignment = { horizontal: 'center' };
  });
  { const hk = ws.getCell(5, C.m1 + Object.keys(DRIVER_FILLS).length); hk.value = '1,234 = hard-coded'; hk.font = { ...HARD_FONT, size: 7 }; hk.alignment = { horizontal: 'center' }; }
  { const hk = ws.getCell(5, C.m1 + Object.keys(DRIVER_FILLS).length + 1); hk.value = 'red = changed here'; hk.font = { size: 7, bold: true, color: { argb: 'FFFF0000' } }; hk.alignment = { horizontal: 'center' }; }
  { const ik = ws.getCell(5, C.m1 + Object.keys(DRIVER_FILLS).length + 2); ik.value = 'blue = input'; ik.font = { ...INPUT_FONT, size: 7 }; ik.alignment = { horizontal: 'center' }; }
  }

  // r6 column headers
  const heads: [number, string][] = [
    [C.code, 'GL Code'], [C.name, 'GL Name'], [C.notes, 'Notes'], [C.factor, 'Increase Factor'],
    ...labels.map((m, i) => [C.m1 + i, m] as [number, string]),
    [C.annual, args.annual ? `Total ${args.year} Budget` : 'Total Year 1 Budget'],
    [C.uw, args.annual ? (refA ? `T12 Actuals${refA.period ? ` (${refA.period})` : ''}` : 'T12 Actuals') : 'Year 1 UW Budget'],
    [C.comp, args.annual ? (refB ? refB.label.replace(/^(\d{4}) budget$/i, '$1 Budget') : 'CY Budget') : `Minot Budget at ${units} units`],
    // column Z: the line's own note — yours or an RM's, and it comes back on upload (Troy 2026-11-18: "I dont need notes
    // for budget upload at all, most notes there are stupid")
    // the budget's growth over the T12 (Troy 2026-11-18: "There needs to be a column for growth % over T12 in the export")
    [GROWTH_COL, args.annual ? (args.histMonths != null && args.histMonths < 12 ? `% over T12 (only ${args.histMonths} mo of history)` : '% over T12') : '% over UW'],
    ...(FY_COL ? [[FY_COL, fyR!.label.replace(/^(\d{4}) budget$/i, '$1 Budget')] as [number, string]] : []),
    [C.perUnit, 'Total Per Unit'], [C.perUnitMo, 'Per Unit / Month'], [C.note, 'Notes'],
  ];
  for (const [col, text] of heads) {
    const cell = ws.getCell(6, col);
    cell.value = text;
    cell.font = f8b;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { horizontal: col >= C.m1 ? 'right' : 'left', wrapText: col >= C.annual };
  }

  const GRAND_TOTALS = new Set(['5500', '7099', '7279', '7280', '8200', '9000']);
  const rangeTotals: Record<string, [number, number]> = {
    '5004': [4994, 5003], '5029': [5018, 5028], '5049': [5031, 5048], '5190': [5101, 5189],
    '6170': [6101, 6169], '6370': [6301, 6369], '6399': [6374, 6398], '6470': [6401, 6469],
    '6570': [6501, 6569], '6670': [6601, 6669], '6770': [6701, 6769], '6870': [6801, 6869],
    '6970': [6901, 6969], '7070': [7001, 7069], '7315': [7300, 7314], '7500': [7321, 7499],
    '8602': [8500, 8601], '8950': [8901, 8949],
  };
  const compositeTotals: Record<string, string[]> = {
    '5070': ['5004', '5029', '5049'], '5500': ['5070', '5190'],
    '7098': ['6770', '6870', '6970', '7070'],
    '7099': ['6170', '6370', '6399', '6470', '6570', '6670', '7098'], '7279': ['7099'],
  };
  const detailRowsIn = (lo: number, hi: number): number[] =>
    ordered.filter((a) => a.kind === 'detail' && parseInt(a.code, 10) >= lo && parseInt(a.code, 10) <= hi).map((a) => rowOf.get(a.code)!);
  const colL = (n: number): string => ws.getColumn(n).letter;

  /* ---- the T12 sheet the month formulas read (annual): the history the tool built from, one-time items taken out,
     in the budget's month order, row for row with this sheet ---- */
  const startM = inputs.startMonth || 1;   // also read further down
  const rawName = `${prefix}Raw Data`;
  const TQ = `'${rawName.replace(/'/g, "''")}'!`;
  const T12C = { code: 8, name: 9, m1: 10, total: 22 };   // Raw Data H code, I name, J..U months, V total
  const t12L = (i: number): string => colLetter(T12C.m1 + ((i + 12) % 12));
  const t12Tot = colLetter(T12C.total);
  const t12Cal = args.annual && args.payrollHist?.t12 ? applyT12Adjust(args.payrollHist.t12, inputs.t12Adjust).actual : null;
  const hasT12 = (gl: string): boolean => !!t12Cal?.[gl]?.some((v) => v);
  const lastIdx = args.t12End?.month ? ((args.t12End.month - 1) - (startM - 1) + 12) % 12 : null;
  // January's fee runs on the current-year budget's December income (the generator and the final fee rebuild agree)
  const budCal = args.payrollHist?.budget || null;
  const decIncome = (() => {
    if (!budCal || !Object.keys(budCal).length) return null;
    const inc = rollup(new Map(Object.entries(budCal) as [string, Months][])).get('5500');
    const v = inc ? inc[(startM + 10) % 12] : 0;
    return v ? r2(v) : null;
  })();
  const cands: MonthCand[] = candByWorkbook.get(wb) || [];
  candByWorkbook.set(wb, cands);
  let driftUsed = 0;
  const rnd = (x: string, mult: number): string => (mult > 0 ? `ROUND((${x})/${mult},0)*${mult}` : `ROUND(${x},2)`);
  type Plan = { factor?: { value: number; fmt: string; formula?: string }; month: (i: number) => string | null };
  const planFor = (ln: BudgetLine, a: CoaAccount, r: number): Plan | null => {
    const d: any = ln.driver || {};
    const D = `$D${r}`;
    const sp = d.allocOut && Number(d.allocOut.pct) > 0 && Number(d.allocOut.pct) < 1 ? Number(d.allocOut.pct) : 0;
    const split = (f: string): string => (sp ? `ROUND(${f}*(1-${sp}),2)` : f);
    if (ln.override && (!d.method || d.method === 'manual')) return null;
    switch (d.method) {
      case 'baseline': {
        if (!hasT12(a.code) || d.pcts || d.src === 'budget' || d.accrual || d.reTax || d.folded) return null;
        const mult = Number(d.mult) || 0;
        let base: (i: number) => string;
        if (d.shape === 'flat') base = () => `${TQ}$${t12Tot}${r}/12`;
        else if (d.shape === 'last') { if (lastIdx == null) return null; const L = t12L(lastIdx); base = () => `${TQ}$${L}${r}`; }
        else if (!d.shape || d.shape === 'actual') base = (i) => `${TQ}${t12L(i)}${r}`;
        else if (d.shape === 'wavg') {
          // 1-2-1 weighted: twice the month plus the months either side, over 4 (the year wraps)
          const cell = (i: number) => `${TQ}${t12L(i)}${r}`;
          base = (i) => `(2*${cell(i)}+${cell(i - 1)}+${cell(i + 1)})/4`;
        } else return null;
        // RMC's Excel weighted average could not wrap: on a January-start budget its January and December are the
        // plain same month x factor to the $10 (the generator does the same)
        const wavgEdge = d.shape === 'wavg' && d.rule === 'wavg' && startM === 1;
        const drift = Number(d.drift) || 0;
        if (drift) driftUsed = drift;
        return {
          factor: { value: Number(d.pct) || 0, fmt: '0.0%' },
          month: (i) => {
            const f = wavgEdge && (i === 0 || i === 11) ? `ROUND(${TQ}${t12L(i)}${r}*(1+${D})/10,0)*10` : rnd(`${base(i)}*(1+${D})`, mult);
            return drift ? rnd(`${f}*${colL(C.m1 + i)}$2`, mult) : f;
          },
        };
      }
      case 'corpRate': {
        const pu = Number(d.perUnitYr) || 0, fm = Number(d.flatMo) || 0;
        if (pu) return { factor: { value: pu, fmt: '"$"#,##0.00' }, month: () => split(`ROUND($C$3*${D}/12${fm ? `+${fm}` : ''},2)`) };
        if (fm) return { factor: { value: fm, fmt: CUR }, month: () => split(`ROUND(${D},2)`) };
        return null;
      }
      case 'mgmtPct': {
        const inc = rowOf.get('5500');
        if (!inc || !d.priorMonth || !(Number(d.pct) > 0)) return null;
        const ex: number[] | null = Array.isArray(d.feeExtra) && d.feeExtra.length === 12 ? d.feeExtra.map((v: any) => Number(v) || 0) : null;
        const mr = Number(ln.round) || 0;
        const basis = (i: number): string => {
          const own = i === 0 ? (decIncome != null ? String(decIncome) : `${colL(C.m1)}${inc}`) : `${colL(C.m1 + i - 1)}${inc}`;
          const e = ex ? ex[i === 0 ? 0 : i - 1] : 0;
          return e ? `(${own}+${e})` : own;
        };
        return {
          factor: { value: Number(d.pct), fmt: '0.00%' },
          month: (i) => {
            // a month on another rate (a quarter's return, the first year): that month's own rate, not the factor cell
            const rt = Array.isArray(d.rates) && d.rates.length === 12 ? Number(d.rates[i]) : NaN;
            const rate = Number.isFinite(rt) && Math.abs(rt - Number(d.pct)) > 1e-9 ? String(rt) : D;
            let f = `ROUND(${basis(i)}*${rate},0)`;
            if (sp) f = `ROUND(${f}*(1-${sp}),2)`;
            return mr > 0 ? `ROUND(${f}/${mr},0)*${mr}` : f;
          },
        };
      }
      case 'contract': {
        // the contract cost in that month x (1 + the % over contract), the split after (Troy 2026-11-18)
        if (d.mode === 'add') return null;
        const cost: number[] = Array.isArray(d.cost) && d.cost.length === 12 ? d.cost.map((v: any) => Number(v) || 0) : ln.months.map((v) => (Number(v) || 0) / (sp ? 1 - sp : 1));
        if (!Array.isArray(d.cost) && sp) return null;   // an older line without its cost: the value stands
        return { factor: { value: Number(d.pct) || 0, fmt: '0.00%' }, month: (i) => (cost[i] ? split(`ROUND(${r2(cost[i])}*(1+${D}),2)`) : null) };
      }
      case 'pctGpr': {
        const rG = rowOf.get('4994');
        if (d.of !== 'gpr' || !(Number(d.pct)) || !rG) return null;
        // the rate: a typed % as typed, else the T12 ratio worked out on the T12 sheet (the line's T12 over GPR's)
        const typed = inputs.pctGpr?.[a.code];
        const factor = typed != null ? { value: Number(typed), fmt: '0.000%' }
          : hasT12(a.code) && hasT12('4994') ? { value: 0, formula: `${TQ}$${t12Tot}${r}/${TQ}$${t12Tot}${rG}`, fmt: '0.000%' } : null;
        if (!factor) return null;
        return { factor, month: (i) => `ROUND(${colL(C.m1 + i)}${rG}*${D},2)` };
      }
      default: return null;
    }
  };

  /* GPR AND VACANCY ON INPUT CELLS (Troy 2026-12-02: "fix them in the export so they take input cells which flow through.
     Those %'s in each month should be added and flow through accordingly"), the template's layout: the % change for GPR
     by month on the NET GROSS POTENTIAL RENT header row (4993), January's GPR an input and each later month the month
     before × (1 + its %); the vacancy % by month on the RENTAL LOSS header row (5030), each month's vacancy = −% × (GPR +
     HAP), the base the engine's vacancy % is of. Each % is the one the tool's own months imply, so the sheet opens on the
     tool's numbers to the cent; change one and GPR, vacancy, the GPR-based lines, income, the fee, NOI and the Summary
     move with it. Hand-typed months take part too (they are numbers like any other here; the upload compares to the
     Formulas sheet). The upload never reads these header rows. */
  const rG4994 = rowOf.get('4994'), rGprPct = rowOf.get('4993'), rVacPct = rowOf.get('5030');
  const gprM = (byGl.get('4994')?.months || zero12()).map((v) => Number(v) || 0);
  const vacM = (byGl.get('5031')?.months || zero12()).map((v) => Number(v) || 0);
  const hapRows = ['4995', '4996'].map((c) => rowOf.get(c)).filter((x): x is number => !!x);
  const vacBaseM = gprM.map((g, i) => g + ['4995', '4996'].reduce((s2, c) => s2 + (Number(byGl.get(c)?.months[i]) || 0), 0));
  const inputsOn = template && !!rG4994 && !!rGprPct && !!rVacPct;
  const gprPct: (number | null)[] = gprM.map((v, i) => (inputsOn && i > 0 && gprM[i - 1] && v ? v / gprM[i - 1] - 1 : null));
  const vacPct: (number | null)[] = vacM.map((v, i) => (inputsOn && v && vacBaseM[i] ? -v / vacBaseM[i] : null));
  const inputMonth = (gl: string, i: number): string | null => {
    const L = colL(C.m1 + i);
    if (gl === '4994' && gprPct[i] != null) return `${colL(C.m1 + i - 1)}${rG4994}*(1+${L}$${rGprPct})`;
    if (gl === '5031' && vacPct[i] != null) return `-${L}$${rVacPct}*(${[rG4994!, ...hapRows].map((x) => `${L}${x}`).join('+')})`;
    return null;
  };

  for (const a of ordered) {
    const r = rowOf.get(a.code)!;
    const row = ws.getRow(r);
    row.font = a.kind === 'detail' ? f8 : f8b;
    ws.getCell(r, C.code).value = a.code;
    ws.getCell(r, C.code).font = { size: 8, color: { argb: 'FF808080' } };
    ws.getCell(r, C.name).value = (a.kind === 'detail' ? '    ' : a.kind === 'total' ? '  ' : ' ') + a.name;
    ws.getCell(r, C.name).font = a.kind === 'detail' ? f8 : f8b;

    if (a.kind === 'header') continue;

    if (a.kind === 'detail') {
      const ln = byGl.get(a.code);
      const payRow = wsPay ? payRowOf.get(a.code) : undefined;
      ws.getCell(r, C.notes).value = (payRow ? '→ Payroll sheet' + (ln ? ' · ' : '') : '') + (ln ? driverLabel(ln.driver, { total: sum(ln.months), units, gl: a.code }) + (ln.override ? ' (manual)' : '') : '');
      ws.getCell(r, C.notes).font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };
      const hasVals = ln && (ln.months.some((v) => v) || ln.override);
      const dFill = DRIVER_FILLS[driverKind(hasVals ? ln : undefined)].fill;
      const plan = ln && !payRow && hasVals ? planFor(ln, a, r) : null;
      if (plan?.factor) {
        const fc = ws.getCell(r, C.factor);
        // a typed rate is an input (blue); a rate worked out from the T12 is a formula you can type over
        fc.value = plan.factor.formula ? { formula: plan.factor.formula } as any : plan.factor.value;
        fc.numFmt = plan.factor.fmt; if (plan.factor.formula) fc.font = { size: 8 }; else inputStyle(fc); fc.alignment = { horizontal: 'right' };
      }
      (ln?.months || zero12()).forEach((v, i) => {
        const cell = ws.getCell(r, C.m1 + i);
        const f = (v && ln && !payRow ? inputMonth(a.code, i) : null) ?? (v && ln && !payRow && !isHardCell(ln, i) && plan ? plan.month(i) : null);
        if (payRow) cell.value = { formula: `${PQ}${payColL(i)}${payRow}`, result: v || 0 } as any;
        else if (f) { cell.value = { formula: f, result: v } as any; cands.push({ ws, row: r, col: C.m1 + i, engine: v }); }
        else if (v) cell.value = v;
        cell.numFmt = CUR;
        // hard-coded (typed / fixed by hand): bold in the one colour nothing else uses
        cell.font = !payRow && isHardCell(ln, i) ? HARD_FONT : !payRow && reviewRowsAt(ln, i) ? REVIEW_FONT : f8;
        if (!payRow && !isHardCell(ln, i) && reviewRowsAt(ln, i)) (cell as any).note = reviewNote(ln, i);
        if (payRow) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DRIVER_FILLS.pay.fill } };
        else if (hasVals) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: dFill } };
        // January's GPR is the input the later months grow from
        if (a.code === '4994' && i === 0 && v && gprPct.some((p) => p != null)) inputStyle(cell);
      });
      if (ln?.note) {
        ws.getCell(r, C.note).value = ln.note;
        ws.getCell(r, C.note).font = { size: 8, italic: true, color: { argb: 'FF505050' } };
      }
      // (no automatic "REVIEW: +$X vs the T12 and no note" flag in the notes column any more — Troy 2026-11-18)
      if (args.compWeights && args.compUnits && args.compWeights[a.code]) {
        const cc = ws.getCell(r, C.comp);
        cc.value = r2((args.compWeights[a.code] / args.compUnits) * units);
        cc.numFmt = ACCT; cc.font = f8;
        cc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } };
      }
      const rb = refVal(refB, a.code, 'detail');
      if (rb != null) {
        const cc = ws.getCell(r, C.comp);
        cc.value = rb; cc.numFmt = ACCT; cc.font = f8;
        cc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } };
      }
      const rf = FY_COL ? fyVal(a.code, 'detail') : undefined;
      if (rf != null) { const fc2 = ws.getCell(r, FY_COL); fc2.value = rf; fc2.numFmt = ACCT; fc2.font = f8; fc2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } }; }
      // zero detail rows are HIDDEN (not removed) — headers, totals and
      // section breaks all stay put; unhide in Excel to see the full chart
      const anyData = hasVals || !!ln?.note || uwCol[a.code] != null && uwCol[a.code] !== 0
        || !!(args.compWeights && args.compUnits && args.compWeights[a.code])
        || refVal(refA, a.code, 'detail') != null || rb != null || rf != null;
      if (!anyData) ws.getRow(r).hidden = true;
    } else {
      // total row: month formulas
      for (let i = 0; i < 12; i++) {
        const col = C.m1 + i;
        const L = colL(col);
        let formula = '';
        if (rangeTotals[a.code]) {
          const rows = detailRowsIn(...rangeTotals[a.code]);
          if (rows.length) {
            const lo = Math.min(...rows), hi = Math.max(...rows);
            // a SUM(lo:hi) is only safe when nothing FOREIGN sits inside the
            // span (7491's old display_order dragged 7500's span across the
            // whole bottom of the sheet — interest, depreciation, principal)
            const members = new Set(rows);
            const foreign = ordered.some((x) => {
              const xr = rowOf.get(x.code)!;
              return xr > lo && xr < hi && !members.has(xr) && x.kind !== 'header';
            });
            formula = foreign ? rows.map((r3) => `${L}${r3}`).join('+') : `SUM(${L}${lo}:${L}${hi})`;
          }
        } else if (compositeTotals[a.code]) {
          formula = compositeTotals[a.code].map((p) => `${L}${rowOf.get(p)}`).join('+');
        } else if (a.code === '7280') formula = `${L}${rowOf.get('5500')}-${L}${rowOf.get('7279')}`;
        else if (a.code === '8200') formula = `${L}${rowOf.get('7280')}-${L}${rowOf.get('7315')}-${L}${rowOf.get('7500')}`;
        else if (a.code === '9000') formula = `${L}${rowOf.get('8200')}-${L}${rowOf.get('8602')}-${L}${rowOf.get('8950')}`;
        const cell = ws.getCell(r, col);
        if (formula) cell.value = { formula } as any;
        cell.numFmt = ACCT;
        cell.font = f8b;
        cell.border = { top: { style: 'thin' } };
        if (GRAND_TOTALS.has(a.code)) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } };
          cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
        }
      }
    }
    // annual + per-unit + UW on every non-header row
    const annual = ws.getCell(r, C.annual);
    annual.value = { formula: `SUM(${colL(C.m1)}${r}:${colL(C.m1 + 11)}${r})` } as any;
    annual.numFmt = a.kind === 'total' ? ACCT : CUR;
    annual.font = a.kind === 'total' ? f8b : f8;
    if (a.kind === 'total') annual.border = { top: { style: 'thin' } };
    if (GRAND_TOTALS.has(a.code)) {
      annual.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } };
      annual.border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
    }
    // % over the T12 (UW on an acquisition's Year-1 budget): (budget − T12) ÷ |T12|, blank where there is no T12 or the
    // T12 is not a full year of the property's own history (the review's YoY rule)
    if (!(args.annual && args.histMonths != null && args.histMonths < 12)) {
      const gc = ws.getCell(r, GROWTH_COL);
      gc.value = { formula: `IF(T${r}=0,"",(R${r}-T${r})/ABS(T${r}))` } as any;
      gc.numFmt = '0.0%;[Red]-0.0%;""'; gc.font = a.kind === 'total' ? f8b : f8;
      if (GRAND_TOTALS.has(a.code)) gc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } };
    }
    const pu = ws.getCell(r, C.perUnit);
    pu.value = { formula: units ? `R${r}/$C$3` : `R${r}` } as any;
    pu.numFmt = PU; pu.font = a.kind === 'total' ? f8b : f8;
    const pum = ws.getCell(r, C.perUnitMo);
    pum.value = { formula: units ? `R${r}/$C$3/12` : `R${r}/12` } as any;
    pum.numFmt = PU; pum.font = a.kind === 'total' ? f8b : f8;
    if (uwCol[a.code] != null && uwCol[a.code] !== 0) {
      const uc = ws.getCell(r, C.uw);
      uc.value = uwCol[a.code];
      uc.numFmt = ACCT; uc.font = f8b;
      uc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
    }
    if (args.annual) {
      const ra = refVal(refA, a.code, a.kind);
      if (ra != null) {
        const uc = ws.getCell(r, C.uw);
        uc.value = ra; uc.numFmt = ACCT; uc.font = a.kind === 'total' ? f8b : f8;
        uc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
      }
      if (a.kind === 'total') {
        const rb = refVal(refB, a.code, 'total');
        if (rb != null) {
          const cc = ws.getCell(r, C.comp);
          cc.value = rb; cc.numFmt = ACCT; cc.font = f8b;
          cc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } };
        }
        const rf = FY_COL ? fyVal(a.code, 'total') : undefined;
        if (rf != null) { const fc2 = ws.getCell(r, FY_COL); fc2.value = rf; fc2.numFmt = ACCT; fc2.font = f8b; fc2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } }; }
      }
    }
  }

  /* the template's input rows (see GPR AND VACANCY ON INPUT CELLS above), on the section header rows they sit on there.
     Column C (where the template labels them) is hidden here, so the label sits in D. */
  if (inputsOn) {
    const label = (r: number, t: string) => { const c = ws.getCell(r, C.factor); c.value = t; c.font = { size: 8, italic: true, bold: true }; c.alignment = { horizontal: 'right' }; };
    // NUMBER OF LEASE EXPIRATIONS (the RENTAL INCOME header row): already worked out by the tool, shown for reference
    const rExp = rowOf.get('4992');
    const exp = (args.expirations || []).map((v) => Number(v) || 0);
    if (rExp && exp.some((v) => v)) {
      label(rExp, 'Expirations →');
      exp.slice(0, 12).forEach((v, i) => { const c = ws.getCell(rExp, C.m1 + i); c.value = v; c.numFmt = '#,##0'; c.font = f8; c.alignment = { horizontal: 'right' }; });
      const t = ws.getCell(rExp, C.annual); t.value = { formula: `SUM(${colL(C.m1)}${rExp}:${colL(C.m1 + 11)}${rExp})` } as any; t.numFmt = '#,##0'; t.font = f8;
    }
    if (gprPct.some((p) => p != null)) {
      label(rGprPct!, 'GPR % change →');
      gprPct.forEach((p, i) => { if (p == null) return; const c = ws.getCell(rGprPct!, C.m1 + i); c.value = p; c.numFmt = '0.00%'; inputStyle(c); c.alignment = { horizontal: 'right' }; });
    }
    if (vacPct.some((p) => p != null)) {
      label(rVacPct!, 'Vacancy % →');
      vacPct.forEach((p, i) => { if (p == null) return; const c = ws.getCell(rVacPct!, C.m1 + i); c.value = p; c.numFmt = '0.00%'; inputStyle(c); c.alignment = { horizontal: 'right' }; });
      // the year's vacancy as a % of the year's GPR + HAP (worked out, not an input)
      const r5031 = rowOf.get('5031');
      if (r5031) { const t = ws.getCell(rVacPct!, C.annual); t.value = { formula: `IFERROR(-R${r5031}/(${[rG4994!, ...hapRows].map((x) => `R${x}`).join('+')}),"")` } as any; t.numFmt = '0.00%'; t.font = { size: 8, italic: true }; }
    }
  }

  // within-year cost drift (history-based expense lines cost a little more late in the year): the month factors
  // the drifted lines' formulas multiply by, off the one input in D4
  if (driftUsed) {
    const d4 = ws.getCell(2, C.factor);
    d4.value = driftUsed; d4.numFmt = '"drift "0.0%'; d4.font = { ...INPUT_FONT, size: 8 }; d4.alignment = { horizontal: 'right' };
    (d4 as any).note = 'Within-year cost drift: the drifted expense lines cost (1 + drift × (month position − ½)) of their level, so late months a little more than early ones. The month factors are in E2:P2.';
    for (let i = 0; i < 12; i++) {
      const c4 = ws.getCell(2, C.m1 + i);
      c4.value = { formula: `1+$D$2*(${i}/11-0.5)`, result: 1 + driftUsed * (i / 11 - 0.5) } as any;
      c4.numFmt = '0.0000'; c4.font = { size: 7, color: { argb: 'FF808080' } };
    }
  }

  const payInfo = wsPay ? fillPayrollSheet(wsPay, payName, args, payGls, payRowOf, payWagesRow, payTotalRow, byGl, labels, refA, refB) : null;

  /* ================= Summary sheet ================= */
  const wsS = wb.addWorksheet(`${prefix}Summary`, { properties: { tabColor: { argb: 'FF92D050' } }, views: [{ state: 'frozen', ySplit: template ? 8 : 4 }] });
  /* the summary email's workbook: Summary = the Yardi template's standard Account Summary (an approver, 2026-12-02: "what
     happened to the normal summary page? ... I like seeing the budget vs. budget comparison. And the per unit breakdown and
     comparison"; Troy: "This template only needs to be in the email export"); the budget-comps panel moves to its own
     Budget Comps tab right after it. Every other export keeps the panel as its Summary. */
  const wsComps = std ? wb.addWorksheet('Budget Comps', { properties: { tabColor: { argb: 'FF70AD47' } } }) : null;
  /* a property's own workbook: the Summary IS the budget-comps panel (Troy 2026-11-18: "Should look like this, plus any
     additional data points of importance") — filled below with the Budget Comps code, and the extra block under it */
  if (!template) {
  [3, 34, 2, 15, 15, 13, 11, 13, 11.6].forEach((w, i) => { wsS.getColumn(i + 1).width = w; });
  wsS.getCell(1, 2).value = args.annual ? `${args.propertyName} FY ${args.year} Budget Analysis` : `${args.propertyName} Year 1 Budget Analysis (${labels[0]} – ${labels[11]})`;
  wsS.getCell(1, 2).font = { size: 12, bold: true };
  wsS.getCell(2, 7).value = 'Unit Count';
  wsS.getCell(2, 7).font = f8b;
  wsS.getCell(2, 8).value = units;
  wsS.getCell(2, 8).font = { size: 10, bold: true };
  // annual Summary keeps the SAME rows/columns A-H (the Portfolio tab reads
  // them), with D = T12 actuals in the UW slot, and adds the template's
  // analysis columns to the right: CY budget, Δ, 4-mo annualized, % change
  const refA4 = args.annual ? (args.refs || []).find((r) => r.key === 'ann4') || null : null;
  const refBs = args.annual ? (args.refs || []).find((r) => r.key === 'budget') || null : null;
  const refAs = args.annual ? (args.refs || []).find((r) => r.key === 'actual') || null : null;
  if (args.annual) [13, 13, 13, 11].forEach((w, i) => { wsS.getColumn(9 + i).width = w; });
  const sHeads = args.annual
    ? ['', 'Account Summary', '', `Trailing 12${refAs?.period ? `\n(${refAs.period})` : ''}`, `${args.year} Budget`, 'Δ vs Trailing 12', 'Per Unit', 'Per Unit / Month', refBs ? refBs.label.replace(/^(\d{4}) budget$/i, '$1 Budget') : 'CY Budget', 'Δ vs CY Budget', `${refA4?.nMonths === 3 ? 3 : 4} Months Annualized`, '% Change vs T12']
    : ['', 'Account Summary', '', 'Year 1 UW Budget', 'Year 1 Budget', 'Δ vs UW', 'Per Unit', 'Per Unit / Month'];
  sHeads.forEach((t, i) => {
    if (!t) return;
    const cell = wsS.getCell(4, i + 1);
    cell.value = t;
    cell.font = { size: 8.5, bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { horizontal: i >= 3 ? 'right' : 'left', wrapText: true };
  });
  if (args.annual) wsS.getRow(4).height = 26;
  const sumRows: [string, string][] = [
    ['5004', 'TOTAL NET GROSS POTENTIAL RENT'],
    ['5070', 'TOTAL RENTAL INCOME'], ['5190', 'NET OTHER INCOME'], ['5500', 'TOTAL INCOME'],
    ['6170', 'TOTAL FIXED ADMINISTRATIVE'], ['6370', 'TOTAL ADMINISTRATIVE'], ['6399', 'TOTAL CORPORATE EVENTS'],
    ['6470', 'TOTAL PAYROLL'], ['6570', 'TOTAL MARKETING'], ['6670', 'TOTAL UTILITIES'],
    ['6770', 'TOTAL IN-HOUSE MAINT'], ['6870', 'TOTAL EXTERIOR/CAM'], ['6970', 'TOTAL CONTRACT SERVICES'],
    ['7070', 'TOTAL REHAB/REPLACEMENT'], ['7099', 'TOTAL OPERATING EXPENSES'], ['7280', 'NET OPERATING INCOME'],
  ];
  const uwSummary: Record<string, number> = uw ? {
    '5004': r2((uw.y1['1'] || 0) + (uw.y1['loss'] || 0)),
    '5070': r2((uw.y1['1'] || 0) + (uw.y1['loss'] || 0) + (uw.y1['2'] || 0) + (uw.y1['3'] || 0)),
    '5190': r2((uw.y1['4'] || 0) + (uw.y1['5'] || 0)), '5500': uw.egi,
    '6170': uwCol['6170'] || 0, '6370': uwCol['6370'] || 0, '6399': uwCol['6399'] || 0,
    '6470': uw.y1['10'] || 0, '6570': uw.y1['11'] || 0, '6670': uw.y1['12'] || 0,
    '6770': uwCol['6770'] || 0, '6870': uwCol['6870'] || 0, '6970': uwCol['6970'] || 0,
    '7070': uw.y1['14'] || 0, '7099': uw.toe, '7280': uw.noi,
  } : {};
  const BOLD_SUM = new Set(['5500', '7099', '7280']);
  let sr = 5;
  for (const [code, label] of sumRows) {
    const bold = BOLD_SUM.has(code);
    const font = { size: 8.5, bold };
    wsS.getCell(sr, 1).value = code;
    wsS.getCell(sr, 1).font = { size: 8, color: { argb: 'FF808080' } };
    wsS.getCell(sr, 2).value = label;
    wsS.getCell(sr, 2).font = font;
    if (uw) { wsS.getCell(sr, 4).value = uwSummary[code]; }
    if (args.annual) {
      const t = (ref: RefCol | null) => (ref ? (ref.totals[code] ?? 0) : null);
      wsS.getCell(sr, 4).value = t(refAs) ?? 0;
      wsS.getCell(sr, 9).value = t(refBs) ?? 0;
      wsS.getCell(sr, 10).value = { formula: `E${sr}-I${sr}` } as any;
      wsS.getCell(sr, 11).value = t(refA4) ?? 0;
      wsS.getCell(sr, 12).value = { formula: `IF(D${sr}=0,"",(E${sr}-D${sr})/ABS(D${sr}))` } as any;
      for (const c2 of [9, 10, 11]) { const cell = wsS.getCell(sr, c2); cell.numFmt = ACCT; cell.font = font; }
      wsS.getCell(sr, 12).numFmt = PCT; wsS.getCell(sr, 12).font = font;
      wsS.getCell(sr, 9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } };
      wsS.getCell(sr, 4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
    }
    wsS.getCell(sr, 5).value = { formula: `${BQ}R${rowOf.get(code)}` } as any;
    wsS.getCell(sr, 6).value = { formula: `E${sr}-D${sr}` } as any;
    wsS.getCell(sr, 7).value = { formula: `E${sr}/$H$2` } as any;
    wsS.getCell(sr, 8).value = { formula: `E${sr}/$H$2/12` } as any;
    for (const c2 of [4, 5, 6]) { const cell = wsS.getCell(sr, c2); cell.numFmt = ACCT; cell.font = font; }
    for (const c2 of [7, 8]) { const cell = wsS.getCell(sr, c2); cell.numFmt = PU; cell.font = font; }
    if (bold) for (let c2 = 1; c2 <= (args.annual ? 12 : 8); c2++) wsS.getCell(sr, c2).border = { top: { style: 'thin' } };
    sr++;
  }
  sr++;
  const debtRows: [string, string | null][] = [
    ['Interest Expense', `${BQ}R${rowOf.get('7315')}`],
    ['Principal', principalRows.length ? `ABS(${principalRows.map((r) => `${BQ}R${r}`).join('+')})` : '0'],
    ['Special Projects', `${BQ}R${rowOf.get('7500')}`],
    ['Cash Flow (NOI − debt service)', null],
  ];
  const noiRowS = 5 + sumRows.length - 1;
  const debtStart = sr;
  const refTot = (code: string): number => (refAs ? (refAs.totals[code] ?? refAs.byGl[code] ?? 0) : 0);
  const refPrincipal = refAs ? Math.abs(['3080', '3090', '3091'].reduce((a, c) => a + (refAs.byGl[c] || 0), 0)) : 0;
  const refDebt: (number | null)[] = args.annual ? [refTot('7315') || refTot('7300'), refPrincipal, refTot('7500'), null] : [];
  for (const [label, formula] of debtRows) {
    wsS.getCell(sr, 2).value = label;
    wsS.getCell(sr, 2).font = { size: 8.5 };
    const cell = wsS.getCell(sr, 5);
    cell.value = { formula: formula || `E${noiRowS}-E${debtStart}-E${debtStart + 1}` } as any;
    cell.numFmt = ACCT;
    cell.font = label.startsWith('Cash Flow') ? { size: 8.5, bold: true } : { size: 8.5 };
    if (args.annual) {
      const i = sr - debtStart;
      const dc = wsS.getCell(sr, 4);
      dc.value = refDebt[i] == null ? ({ formula: `D${noiRowS}-D${debtStart}-D${debtStart + 1}` } as any) : refDebt[i];
      dc.numFmt = ACCT; dc.font = cell.font;
      dc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
      const fc = wsS.getCell(sr, 6);
      fc.value = { formula: `E${sr}-D${sr}` } as any; fc.numFmt = ACCT; fc.font = cell.font;
    }
    sr++;
  }
  // capital + Y1 CoC beside it (Troy's draft: bold red, "Y1 CoC" tag)
  wsS.getCell(S_CAP_ROW, 2).value = 'Capital Contributions';
  wsS.getCell(S_CAP_ROW, 2).font = { size: 8.5 };
  wsS.getCell(S_CAP_ROW, 4).value = inputs.capital || 0;
  wsS.getCell(S_CAP_ROW, 4).numFmt = CUR;
  wsS.getCell(S_CAP_ROW, 5).value = { formula: `IF(D${S_CAP_ROW}>0,E${S_CASH_ROW}/D${S_CAP_ROW},"")` } as any;
  wsS.getCell(S_CAP_ROW, 5).numFmt = PCT;
  wsS.getCell(S_CAP_ROW, 5).font = { size: 11, bold: true, color: { argb: RED } };
  wsS.getCell(S_CAP_ROW, 6).value = 'Y1 CoC';
  wsS.getCell(S_CAP_ROW, 6).font = { size: 11, bold: true, color: { argb: RED } };

  /* monthly Cash-on-Cash table (Troy's draft): M1..M12 with NOI / Interest /
     Cash Flow / Return % / Running, calendar-year markers in col I, a medium
     border at the calendar-year break and a double border under M12. */
  // startM: the budget start month (set above, with the T12 sheet)
  const monthsInYr1 = startM > 1 ? 13 - startM : 12;
  const th = (col: number, t: string) => { const c2 = wsS.getCell(S_TABLE_HEAD, col); c2.value = t; c2.font = { bold: true }; };
  wsS.getCell(S_TABLE_HEAD, 2).value = 'Cash on Cash Return';
  wsS.getCell(S_TABLE_HEAD, 2).font = { size: 8.5, bold: true };
  th(4, 'NOI'); th(5, 'Interest'); th(6, 'Cash Flow'); th(7, 'Return %'); th(8, 'Running');
  const noiRow = rowOf.get('7280')!;
  const intRow = rowOf.get('7315')!;
  for (let i = 0; i < 12; i++) {
    const r = S_M1 + i;
    const mCol = colL(C.m1 + i);   // Budget-sheet month column letter
    wsS.getCell(r, 2).value = `M${i + 1}`;
    wsS.getCell(r, 2).font = { size: 8.5 };
    wsS.getCell(r, 4).value = { formula: `${BQ}${mCol}${noiRow}` } as any;
    wsS.getCell(r, 5).value = { formula: `${BQ}${mCol}${intRow}` } as any;
    wsS.getCell(r, 6).value = { formula: `D${r}-E${r}` } as any;
    wsS.getCell(r, 7).value = { formula: `F${r}/$D$${S_CAP_ROW}` } as any;
    wsS.getCell(r, 8).value = { formula: i === 0 ? `G${r}` : `G${r}+H${r - 1}` } as any;
    for (const c2 of [4, 5, 6]) wsS.getCell(r, c2).numFmt = CURC;
    for (const c2 of [7, 8]) wsS.getCell(r, c2).numFmt = PCT;
    // calendar-year markers
    if (i === 0) { wsS.getCell(r, 9).value = args.year; }
    if (startM > 1 && i === monthsInYr1) { wsS.getCell(r, 9).value = args.year + 1; }
    // borders: medium above M1, medium below the year break, double below M12
    const bd: any = {};
    if (i === 0) bd.top = { style: 'medium' };
    if (startM > 1 && i === monthsInYr1 - 1) bd.bottom = { style: 'medium' };
    if (i === 11) bd.bottom = { style: 'double' };
    if (bd.top || bd.bottom) for (let c2 = 2; c2 <= 8; c2++) wsS.getCell(r, c2).border = bd;
  }
  wsS.getCell(S_FOOT, 7).value = { formula: `SUM(G${S_M1}:G${S_M1 + 11})` } as any;
  wsS.getCell(S_FOOT, 7).numFmt = PCT;
  wsS.getCell(S_FOOT, 7).font = { size: 11, bold: true, color: { argb: RED } };
  wsS.getCell(S_FOOT, 8).value = 'Y1 CoC';
  wsS.getCell(S_FOOT, 8).font = { size: 11, bold: true, color: { argb: RED } };
  wsS.getCell(S_FOOT, 8).border = { bottom: { style: 'medium' } };
  }

  /* ================= Raw Data sheet ================= */
  const wsR = wb.addWorksheet(rawName);
  // hidden, still in the file (Troy 2026-11-18: "Hide raw data tab and payroll tab on export"): right-click a tab, Unhide
  wsR.state = 'hidden';
  [26, 42, 12, 60].forEach((w, i) => { wsR.getColumn(i + 1).width = w; });
  /* the trailing-12 by month, row for row with the Budget Worksheet (columns H..V): what its month formulas read */
  if (t12Cal) {
    wsR.getColumn(T12C.code).width = 8; wsR.getColumn(T12C.name).width = 30;
    for (let i = 0; i < 12; i++) wsR.getColumn(T12C.m1 + i).width = 11;
    wsR.getColumn(T12C.total).width = 12;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const end = args.t12End || null;
    const t = wsR.getCell(1, T12C.code); t.value = `Trailing-12 actuals by month${refA?.period ? ` (${refA.period})` : ''}`; t.font = { size: 10, bold: true };
    const n2 = wsR.getCell(2, T12C.code);
    n2.value = `In the budget's month order, row for row with the ${budName} sheet: a formula such as =${TQ}J20*(1+$D20) there reads this block.${(inputs.t12Adjust || []).length ? ' One-time items taken out of the T12 in the tool are out here too.' : ''}`;
    n2.font = { size: 8, italic: true, color: { argb: 'FF505050' } };
    const heads2: [number, string][] = [[T12C.code, 'GL Code'], [T12C.name, 'GL Name'], [T12C.total, 'T12 Total']];
    for (let i = 0; i < 12; i++) {
      const c = (startM - 1 + i) % 12;
      const yr = end ? (c <= end.month - 1 ? end.year : end.year - 1) : null;
      heads2.push([T12C.m1 + i, yr ? `${MON[c]}-${String(yr).slice(2)}` : MON[c]]);
    }
    for (const [col, text] of heads2) {
      const cell = wsR.getCell(6, col);
      cell.value = text; cell.font = { size: 8.5, bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
      cell.border = { bottom: { style: 'thin' } };
    }
    for (const a of ordered) {
      if (a.kind !== 'detail') continue;
      const cal = t12Cal[a.code];
      if (!cal || !cal.some((v) => v)) continue;
      const r = rowOf.get(a.code)!;
      wsR.getCell(r, T12C.code).value = a.code; wsR.getCell(r, T12C.code).font = { size: 8, color: { argb: 'FF808080' } };
      wsR.getCell(r, T12C.name).value = a.name; wsR.getCell(r, T12C.name).font = { size: 8 };
      rotate12(cal, startM).forEach((v, i) => { const cell = wsR.getCell(r, T12C.m1 + i); cell.value = v || 0; cell.numFmt = CUR; cell.font = { size: 8 }; });
      const tc = wsR.getCell(r, T12C.total);
      tc.value = { formula: `SUM(${colLetter(T12C.m1)}${r}:${colLetter(T12C.m1 + 11)}${r})`, result: r2(sum(cal)) } as any;
      tc.numFmt = CUR; tc.font = { size: 8, bold: true };
    }
  }
  let rrw = 1;
  const rawRow = (vals: any[], bold = false) => {
    vals.forEach((v, i) => { const cell = wsR.getCell(rrw, i + 1); cell.value = v; cell.font = { size: 8.5, bold }; });
    rrw++;
  };
  rawRow(['Generated inputs (budgets.inputs)'], true);
  rawRow(['key', 'value'], true);
  const flat = (obj: any, prefix = ''): void => {
    for (const [k, v] of Object.entries(obj || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, `${prefix}${k}.`);
      else rawRow([`${prefix}${k}`, Array.isArray(v) ? (v as any[]).join(', ') : (v as any)]);
    }
  };
  const { actuals: rawActuals, ...inputsNoActuals } = inputs as any;
  flat(inputsNoActuals);
  rrw++;
  if (rawActuals && Object.keys(rawActuals).length) {
    rawRow(['Actualized months — closed months budgeted 1:1 to posted Cash actuals (partial-month rule)'], true);
    for (const [key, a] of Object.entries(rawActuals as Record<string, any>)) {
      rawRow([`${key} · ${a.period} · ${a.book}`, `source: ${a.source || ''}`, '', `applied ${String(a.appliedAt || '').slice(0, 10)}${a.appliedBy ? ' by ' + a.appliedBy : ''}`], true);
      rawRow(['gl', 'posted amount (budgeted 1:1)'], true);
      for (const [gl, v] of Object.entries(a.glMonths || {})) rawRow([gl, v]);
      const ex = [...(a.summary?.remapped || []), ...(a.summary?.excluded || []), ...(a.summary?.unmapped || [])];
      if (ex.length) {
        rawRow(['gl', 'name', 'posted amount', 'not carried 1:1 on its own account — why'], true);
        for (const e of ex) rawRow([e.gl, e.name, e.amount, e.to ? `${e.reason}` : e.reason]);
      }
      rrw++;
    }
  }
  if (args.annual) {
    const t = args.template;
    rawRow(['Annual budget — reference columns (the property\'s own statements)'], true);
    rawRow(['gl', ...(args.refs || []).map((r) => `${r.label}${r.period ? ` (${r.period})` : ''}`)], true);
    const gls = new Set<string>();
    for (const r of args.refs || []) for (const g of Object.keys(r.byGl)) gls.add(g);
    for (const g of [...gls].sort((a, b) => Number(a) - Number(b))) rawRow([g, ...(args.refs || []).map((r) => r.byGl[g] ?? '')]);
    rrw++;
    if (t) {
      rawRow(['Yardi budget template facts'], true);
      rawRow(['units', t.units]); rawRow(['capital', t.capital]); rawRow(['budget year', t.budgetYear]);
      rawRow(['last actual month', `${t.lastActual?.year}-${String(t.lastActual?.month).padStart(2, '0')}`]);
      rawRow(['renewal %', t.renewalPct ?? '']); rawRow(['mgmt fee actual %', t.mgmtFee?.actualPct ?? '']);
      rawRow(['mgmt fee matrix', JSON.stringify(t.mgmtFee?.matrix || {})]);
      rawRow(['lease expirations (Jan..Dec)', (t.leaseExpirations || []).join(', ')]);
      if (t.moveOuts) { rawRow(['PY scheduled move-outs (Jan..Dec)', t.moveOuts.scheduled.join(', ')]); rawRow(['PY unscheduled move-outs (Jan..Dec)', t.moveOuts.unscheduled.join(', ')]); }
      rawRow(['lease goals (Jan..Dec)', (t.leaseGoals || []).join(', ')]);
      rawRow(['debt — interest (Jan..Dec)', (t.debt?.interest || []).join(', ')]);
      rawRow(['debt — principal (Jan..Dec)', (t.debt?.principal || []).join(', ')]);
      for (const m of t.mortgage || []) rawRow([`loan ${m.loanCode}`, `${m.lender} ${m.program} · orig ${m.origBal} · rate ${m.rate} · IO end ${m.ioEnd || ''} · due ${m.dueDate || ''}`]);
      rawRow(['utility forecasts (gl → % by month)'], true);
      for (const [g, v] of Object.entries(t.utilForecast || {})) rawRow([g, (v as number[]).map((x) => `${Math.round(x * 1000) / 10}%`).join(', ')]);
      rawRow(['corporate suggestions (gl → $ by month)'], true);
      for (const [g, v] of Object.entries(t.suggestions || {})) rawRow([g, (v as number[]).join(', '), '', (t.suggestionNotes?.[g] || []).join('; ')]);
      rrw++;
    }
  } else {
    rawRow(['UW Year-1 by category (tie-out targets)'], true);
    rawRow(['pcode', 'label', 'UW Y1'], true);
    if (uw) {
      for (const p of PCODES) rawRow([p, PCODE_LABELS[p], uw.y1[p] ?? '']);
      rawRow(['', 'EGI', uw.egi]); rawRow(['', 'TOE', uw.toe]); rawRow(['', 'NOI', uw.noi]);
    }
  }
  rrw++;
  rawRow([`Comp set${args.compName ? `: ${args.compName}` : ''} (annual $, ${args.compUnits || '?'} units)`], true);
  rawRow(['gl', 'comp annual $', 'comp $/unit', `scaled to ${units} units`], true);
  if (args.compWeights && args.compUnits) {
    for (const [gl, v] of Object.entries(args.compWeights)) {
      if (!v) continue;
      rawRow([gl, v, r2(v / args.compUnits), r2((v / args.compUnits) * units)]);
    }
  }
  rrw++;
  rawRow(['Budget lines (raw)'], true);
  rawRow(['gl', 'annual', 'override', 'driver json'], true);
  for (const l of lines) {
    const t = sum(l.months);
    if (t || l.override) rawRow([l.gl_code, t, l.override ? 'Y' : '', JSON.stringify(l.driver)]);
  }
  /* ================= Budget Comps sheet (the summary panel) — the property workbook's Summary ================= */
  if (std) fillStandardSummary(wsS, {
    BQ, RQ: `'${rawName.replace(/'/g, "''")}'!`, annL: colLetter(C.annual), m1: C.m1, rowOf, units, year: Number(args.year),
    title: `${args.propertyName || args.propertyCode.toUpperCase()} FY ${args.year} Budget Analysis`,
    refs, fy: args.fyBudget?.byGl ? { key: 'fy', label: args.fyBudget.label, period: args.fyBudget.period || '', byGl: args.fyBudget.byGl, totals: args.fyBudget.totals, nMonths: args.fyBudget.nMonths } : null,
    t4Label: args.summaryLabels?.t4 || '', capital: Number(inputs.capital) || 0, principalRows, tpl: args.template || null,
    rawRow: (vals) => { const r = rrw; rawRow(vals); return r; }, rawHead: (t) => { rrw++; rawRow([t], true); },
  });
  const wsPanel = wsX || wsComps || (template ? wsS : null);
  if (wsPanel) {
    const monthsMap = new Map(lines.map((l) => [l.gl_code, l.months]));
    const totalsOf = (code: string): number => {
      // a Monarch total = the sum of its detail range; the chain mirrors domain.rollup
      const RNG: Record<string, [number, number]> = { '5070': [4994, 5069], '5190': [5100, 5189], '6170': [6100, 6169], '6370': [6300, 6369], '6399': [6371, 6398], '6470': [6400, 6469], '6570': [6500, 6569], '6670': [6600, 6669], '6770': [6700, 6769], '6870': [6800, 6869], '6970': [6900, 6969], '7070': [7000, 7069] };
      const rg = RNG[code]; if (!rg) return 0;
      let acc = 0;
      for (const [gl, m] of monthsMap) { const n = parseInt(gl, 10); if (n >= rg[0] && n <= rg[1]) acc += sum(m); }
      return r2(acc);
    };
    const bud = summaryColumn(totalsOf, (g) => sum(monthsMap.get(g) || zero12()));
    const refCol = (key: string): SummaryCol | null => { const r = refs.find((x) => x.key === key); return r ? summaryColumn((c) => r.totals[c] || 0, (g) => r.byGl[g] || 0) : null; };
    const t12a = refCol('actual');
    // a new acquisition on its plan: the UW for the year in the first column (routes.ts uwCompareRef), the T12's debt
    const uwR = args.annual ? refs.find((x) => x.key === 'uw' && (x as any).cat) || null : null;
    const uwc = uwR ? refCol('uw') : null;
    const t12 = uwc ? { ...uwc, interest: t12a?.interest || 0, mtg1: t12a?.mtg1 || 0, mtg2: t12a?.mtg2 || 0,
      cashFlow: r2(uwc.noi - (t12a?.interest || 0) + (t12a?.mtg1 || 0) + (t12a?.mtg2 || 0)) } : t12a;
    const refName = uwc ? 'UW' : 'T12';
    let t4 = refCol('ann4');
    const t4n = refs.find((x) => x.key === 'ann4')?.nMonths === 3 ? 3 : 4;
    if (t4 && t12a) t4 = { ...t4, interest: t12a.interest, cashFlow: r2(t4.noi - t12a.interest + t4.mtg1 + t4.mtg2) };
    const capital = Number(inputs.capital) || 0;
    // the T4-annualized inputs live on the Raw Data sheet (show the work); the panel reads them from there
    const RQ = `'${prefix}Raw Data'!`;
    rrw += 1;
    rawRow(['Budget Comps sheet — inputs', `the last ${t4n === 3 ? 'three posted months x 4 (annualized; a T3: the closing month left out)' : 'four posted months x 3 (annualized)'}, by summary line; the Budget Comps sheet reads column B`], true);
    const t4Row: Record<string, number> = {};
    const T4KEYS: [string, string][] = [['rental', '5070 Total Rental Income'], ['other', '5190 Total Other Income'], ['fixedLess', '6170 Fixed Admin less RE taxes & mgmt fee'], ['tax', '6116 Real Estate Taxes'], ['fee', '6112 Management Fee'], ['admin', '6370 + 6399 Admin'], ['payroll', '6470 Payroll'], ['marketing', '6570 Marketing'], ['utilities', '6670 Utilities'], ['inHouse', '6770 In-House'], ['exterior', '6870 Exterior / CAM'], ['contract', '6970 Contract Services'], ['rehab', '7070 Rehab / Replace']];
    for (const [k, label] of T4KEYS) { t4Row[k] = rrw; rawRow([label, t4 ? (t4 as any)[k] : 0]); }
    // the UW for the year by summary line, when it stands in for the T12 (column C reads these)
    const uwRow: Record<string, number> = {};
    if (uwc) {
      rrw += 1;
      rawRow(['Budget Comps sheet — UW column', `${uwR!.label} = ${uwR!.period}, by summary line; in place of the T12 (debt stays the T12's)`], true);
      for (const [k, label] of T4KEYS) { uwRow[k] = rrw; rawRow([label, (uwc as any)[k] || 0]); }
    }
    // Schedule inputs: the current-year budget NOI and the trailing-12 NOI windows on file (the Schedule sheet reads column B)
    const cyb = args.fyBudget || refs.find((x) => x.key === 'budget');
    // spec 1.4: a CY budget covering only the months owned is annualized: NOI × 12 ÷ its months with NOI
    const cyN = cyb?.nMonths && cyb.nMonths < 12 ? cyb.nMonths : 12;
    const cyNoi = cyb ? r2((cyb.totals['7280'] || 0) * 12 / cyN) : null;
    let cyRef: string | null = null;
    if (cyNoi) { cyRef = `${RQ}B${rrw}`; rawRow([`NOI, ${cyb!.label}${cyN < 12 ? ` (annualized, ${cyN} mo × 12/${cyN})` : ''}`, cyNoi]); }
    const trendRefs: (string | null)[] = (args.noiTrend || []).map((t) => {
      if (t.noi == null) return null;
      const at = `${RQ}B${rrw}`; rawRow([`T12 NOI, window ending ${t.label}`, t.noi]); return at;
    });
    const rowB = (code: string) => rowOf.get(code);
    const ref = (col: number, code: string): string => (rowB(code) ? `${BQ}${colLetter(col)}${rowB(code)}` : '0');
    const fromBudget = (col: number, key: string): string | null => {
      switch (key) {
        case 'rental': return `+${ref(col, '5070')}`;
        case 'other': return `+${ref(col, '5190')}`;
        case 'fixedLess': return `${ref(col, '6170')}-${col === C.uw ? 'C' : 'E'}13-${col === C.uw ? 'C' : 'E'}14`;
        case 'tax': return `+${ref(col, '6116')}`;
        case 'fee': return `+${ref(col, '6112')}`;
        case 'admin': return `${ref(col, '6370')}+${ref(col, '6399')}`;
        case 'payroll': return `+${ref(col, '6470')}`;
        case 'marketing': return `+${ref(col, '6570')}`;
        case 'utilities': return `+${ref(col, '6670')}`;
        case 'inHouse': return `+${ref(col, '6770')}`;
        case 'exterior': return `+${ref(col, '6870')}`;
        case 'contract': return `+${ref(col, '6970')}`;
        case 'rehab': return `+${ref(col, '7070')}`;
        case 'interest': return `+${ref(col, '7300')}`;
        case 'mtg1': return `-ABS(${ref(col, '3080')})`;
        case 'mtg2': return `-ABS(${ref(col, '3090')})`;
        default: return null;
      }
    };
    // the extra block: special projects (T12 / T4 annualized / draft), a companion NOI counted in the return, the
    // draft's return by quarter — every figure a formula on the Budget Worksheet / Raw Data with its cached value
    const spRow = rowOf.get('7500');
    const refT = (key: string) => refs.find((x) => x.key === key) || null;
    const spT12 = r2(refT('actual')?.totals['7500'] || 0), spT4 = r2(refT('ann4')?.totals['7500'] || 0), spBud = r2(sum((() => { const acc = zero12(); for (const [g, m] of monthsMap) { const n = parseInt(g, 10); if (n >= 7321 && n <= 7499) m.forEach((v, i) => { acc[i] += v || 0; }); } return acc as Months; })()));
    const spT4Row = rrw; rawRow([`7500 Special Projects (${t4n} months annualized)`, spT4]);
    const spUw = uwR ? r2(uwR.totals['7500'] || 0) : 0;
    const spUwRow = uwR ? rrw : 0; if (uwR) rawRow([`7500 Special Projects (${uwR.label})`, spUw]);
    const coNoi = Number(args.companionNoi?.amount) || Number((inputs as any).allocOut?.cocNoi) || 0;
    const coLabel = `${String(args.companionNoi?.to || (inputs as any).allocOut?.to || 'companion').toUpperCase()} NOI (counted in Return)${args.companionNoi?.from === 't12' ? ' - T12' : ''}`;
    const noiR = rowOf.get('7280'), intR = rowOf.get('7315');
    const qSum = (row: number | undefined, q: number) => (row ? `SUM(${BQ}${colLetter(C.m1 + q * 3)}${row}:${colLetter(C.m1 + q * 3 + 2)}${row})` : '0');
    const mSum = (code: string, q: number) => sum(((monthsMap.get(code) || zero12()) as Months).slice(q * 3, q * 3 + 3) as any);
    const totM = (codes: [number, number], q: number) => { let a = 0; for (const [g, m] of monthsMap) { const n = parseInt(g, 10); if (n >= codes[0] && n <= codes[1]) for (let i = q * 3; i < q * 3 + 3; i++) a += m[i] || 0; } return a; };
    const quarters = template && capital ? [0, 1, 2, 3].map((q) => {
      const prin = principalRows.map((pr) => `ABS(${qSum(pr, q)})`).join('+') || '0';
      const noiQ = rollupNoiQ(q), intQ = totM([7300, 7314], q), prQ = Math.abs(mSum('3080', q) + mSum('3090', q) + mSum('3091', q));
      return { formula: `IF($C$5<>0,(${qSum(noiR, q)}-${qSum(intR, q)}-(${prin})${coNoi ? `+$E$36/4` : ''})*4/$C$5,"")`, value: ((noiQ - intQ - prQ) + (coNoi ? coNoi / 4 : 0)) * 4 / capital };
    }) : undefined;
    function rollupNoiQ(q: number): number { const t = rollup(monthsMap); const m = t.get('7280') || zero12(); return m[q * 3] + m[q * 3 + 1] + m[q * 3 + 2]; }
    fillSummaryPanel(wsPanel, {
      title: args.propertyCode.toUpperCase() + (args.propertyName && args.propertyName.toUpperCase() !== args.propertyCode.toUpperCase() ? ` — ${args.propertyName}` : ''),
      basis: args.t12Basis || '',
      labels: args.summaryLabels || { t12: uwR ? uwR.label : 'T12', t4: `T${t4n} Ann.`, draft: 'Draft #1' }, t4Name: `T${t4n}`, refName,
      capital, units, t12, t4, bud,
      src: (col, key) => {
        // capital is typed once, on the Summary (the standard sheet's Capital Contributions); the panel reads it
        if (key === 'capital' && col === 'C' && std) return `+${SQ}C${STD_ROW.capital}`;
        if (key === 'capital' || key === 'units') return col === 'C' ? null : '+C' + PANEL_ROW[key];
        if (col === 'C' && uwc && uwRow[key]) return `+${RQ}B${uwRow[key]}`;   // the UW for the year (debt: the T12's below)
        if (col === 'C') return t12 ? fromBudget(C.uw, key) : null;
        if (col === 'E') return fromBudget(C.annual, key);
        // D: four months annualized from the Raw Data block; interest follows the T12, as in the workbook
        if (key === 'interest') return '+C28';
        if (key === 'mtg1' || key === 'mtg2') return null;
        return t4 && t4Row[key] ? `+${RQ}B${t4Row[key]}` : null;
      },
      extra: template ? {
        sp: {
          C: uwR ? { formula: `+${RQ}B${spUwRow}`, value: spUw } : { formula: spRow && t12 ? `+${BQ}T${spRow}` : null, value: spT12 },
          D: { formula: `+${RQ}B${spT4Row}`, value: spT4 },
          E: { formula: spRow ? `+${BQ}R${spRow}` : null, value: spBud },
        },
        companion: coNoi ? { label: coLabel, amount: coNoi } : null,
        quarters,
      } : undefined,
    });
    const list = compsByWorkbook.get(wb) || [];
    list.push({ site: args, sheet: wsPanel.name, t12, t4, t4n, refName, bud, capital, units, cyBudgetNoi: cyNoi, cyBudgetMonths: cyN, cyBudgetLabel: cyb ? cyb.label : null, cyRef, trendRefs });
    compsByWorkbook.set(wb, list);
  }
  /* ================= Formulas sheet: the system's value of every line, row for row with the Budget sheet ================= */
  {
    const wsF = wb.addWorksheet(fxName, { properties: { tabColor: { argb: 'FFBFBFBF' }, defaultRowHeight: 12 }, views: [{ state: 'frozen', xSplit: 4, ySplit: 6 }] });
    widths.forEach((w, i) => { wsF.getColumn(i + 1).width = w; });
    wsF.getCell(1, 2).value = `${args.propertyName} — the system's formulas`;
    wsF.getCell(1, 2).font = { size: 12, bold: true };
    wsF.state = 'hidden';   // a reference point only: no Budget cell reads it (Troy 2026-11-18)
    wsF.getCell(2, 2).value = 'Hidden reference: what the tool had for every line when this file was exported. Nothing on the Budget sheet reads it. On upload, a Budget month that differs from it comes back as a hard-coded cell; while editing, such a month shows bold red. Leave it as it is.';
    wsF.getCell(2, 2).font = { size: 8, italic: true, color: { argb: 'FF505050' } };
    // column Z "Note": each line's note as exported, so an upload can tell an RM's note from what was there (2026-11-18)
    for (const [col, text] of [[C.code, 'GL Code'], [C.name, 'GL Name'], [C.notes, 'Formula'], ...labels.map((m, i) => [C.m1 + i, m] as [number, string]), [C.annual, 'Total'], [C.note, 'Note']] as [number, string][]) {
      const cell = wsF.getCell(6, col);
      cell.value = text; cell.font = f8b;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
      cell.border = { bottom: { style: 'thin' } };
    }
    for (const a of ordered) {
      if (a.kind !== 'detail') continue;
      const ln = byGl.get(a.code);
      if (ln?.note) { const r0 = rowOf.get(a.code)!; wsF.getCell(r0, C.code).value = a.code; wsF.getCell(r0, C.note).value = ln.note; }
      if (!ln || !ln.months.some((v) => v)) continue;
      const r = rowOf.get(a.code)!;
      wsF.getCell(r, C.code).value = a.code;
      wsF.getCell(r, C.code).font = { size: 8, color: { argb: 'FF808080' } };
      wsF.getCell(r, C.name).value = a.name;
      wsF.getCell(r, C.name).font = f8;
      wsF.getCell(r, C.notes).value = driverLabel(ln.driver, { total: sum(ln.months), units, gl: a.code }) + (ln.override ? ' (manual)' : '');
      wsF.getCell(r, C.notes).font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };
      ln.months.forEach((v, i) => { const cell = wsF.getCell(r, C.m1 + i); cell.value = v || 0; cell.numFmt = CUR; cell.font = f8; });
      const t = wsF.getCell(r, C.annual);
      t.value = { formula: `SUM(${colL(C.m1)}${r}:${colL(C.m1 + 11)}${r})`, result: r2(sum(ln.months)) } as any;
      t.numFmt = CUR; t.font = f8;
    }
    // a detail month that no longer matches what the tool exported (typed over, or moved by a changed input): bold red.
    // Only the detail rows the hidden sheet carries are in the rule; totals and blanks are left as they are.
    for (const a of ordered) {
      if (a.kind !== 'detail') continue;
      const ln = byGl.get(a.code);
      if (!ln || !ln.months.some((v) => v)) continue;
      const r = rowOf.get(a.code)!;
      const tl = `${colL(C.m1)}${r}`;
      ws.addConditionalFormatting({
        ref: `${tl}:${colL(C.m1 + 11)}${r}`,
        rules: [{ type: 'expression', priority: 1, formulae: [`ABS(N(${tl})-N(${FQ}${tl}))>=0.01`], style: { font: { bold: true, color: { argb: 'FFFF0000' } } } } as any],
      });
    }
  }
  /* THE EMAIL'S BUDGET WORKSHEET IN THE TEMPLATE'S LOOK (Troy 2026-12-02: "all of the formula colors still carry over. They
     need to match. No colorful highlighting ... You can keep hard code conditional formatting"): no formula-source fills,
     no coloured fonts (hard-coded / review / grey codes), Tahoma from the header row down as in the template, the header
     row in the template's Aqua accent 5 +60%, and the inputs in the template's orange Input style. The conditional format
     that turns a changed cell bold red is untouched. */
  if (std) {
    const HEADER_FILL: any = { type: 'pattern', pattern: 'solid', fgColor: { theme: 8, tint: 0.5999938962981048 }, bgColor: { indexed: 64 } };
    // every month wide enough for a $500,000 GPR month: no #### for the approver
    for (let i = 0; i < 12; i++) { const col = ws.getColumn(C.m1 + i); if ((col.width || 0) < 10.43) col.width = 10.43; }
    ws.eachRow({ includeEmpty: true }, (row, rn) => {
      row.eachCell({ includeEmpty: true }, (cell) => {
        const isInput = (cell.fill as any)?.fgColor?.argb === STD_INPUT_FILL;
        if (rn === 6) { cell.fill = HEADER_FILL; cell.font = { name: 'Tahoma', size: 8, bold: true }; return; }
        if (isInput) return;
        if ((cell.fill as any)?.type === 'pattern') cell.fill = { type: 'pattern', pattern: 'none' } as any;
        if (rn < 6) return;   // the title and the KPI strip keep their sizes
        const f: any = cell.font || {};
        const colored = f.color?.argb === HARD_FONT.color.argb || f.color?.argb === REVIEW_FONT.color.argb;
        cell.font = { name: 'Tahoma', size: f.size || 8, bold: colored ? false : !!f.bold, italic: !!f.italic };
      });
    });
  }
  if (!prefix && args.companion) addCompanionSheet(wb, args, budName, rowOf, labels);
  return payInfo;
}

/* THE COMPANION TAB (TPNDC on TPND, Troy 2026-12-04): every TPNDC line by month with how it is built; the split lines as
   formulas on the Budget Worksheet's TPND row (TPND × pct / (1 − pct)), so the link shows in Excel; totals, NOI, the CAM
   pool and the tenant's billing block as formulas over the rows above (org rule: show the work). */
function addCompanionSheet(wb: ExcelJS.Workbook, args: ReviewArgs, budName: string, rowOf: Map<string, number>, labels: string[]): void {
  const co = args.companion!;
  const b = co.build;
  const name = co.code.toUpperCase();
  const ws = wb.addWorksheet(name, { properties: { tabColor: { argb: 'FFFFC000' }, defaultRowHeight: 12 }, views: [{ state: 'frozen', xSplit: 3, ySplit: 4 }] });
  const BQ = `'${budName}'!`;
  const coaBy = new Map(args.coa.map((a) => [a.code, a]));
  [8, 30, 58, ...Array(12).fill(11.5), 13].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const M1 = 4, TOT = 16;
  const L = (c: number): string => String.fromCharCode(64 + c);
  const pctTxt = (v: number): string => `${Math.round(v * 10000) / 100}%`;
  const $0 = (v: number): string => `$${Math.round(v).toLocaleString('en-US')}`;
  ws.getCell(1, 1).value = `${name}${co.name ? ` (${co.name})` : ''} ${args.year} budget, built on the ${budName} (TPND)`;
  ws.getCell(1, 1).font = { size: 12, bold: true };
  ws.getCell(2, 1).value = `Split GLs are formulas on the ${budName}: TPND's line × ${pctTxt(b.pct)} / ${pctTxt(1 - b.pct)}. Blue = typed in the tool's ${name} view.`;
  ws.getCell(2, 1).font = { size: 9, italic: true };
  const hdr = ws.getRow(4);
  ['GL', 'Name', 'How it is built', ...labels, 'Total'].forEach((v, i) => { const c = hdr.getCell(i + 1); c.value = v; c.font = { size: 9, bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } } as any; });
  const monthName = (i: number): string => labels[i] || `month ${i + 1}`;
  let r = 5;
  const rowAt = new Map<string, number>();
  const block = (title: string, pick: (gl: number) => boolean): { first: number; last: number } | null => {
    const ls = b.lines.filter((l) => pick(Number(l.gl_code)));
    if (!ls.length) return null;
    ws.getCell(r, 2).value = title; ws.getCell(r, 2).font = { size: 9, bold: true }; r++;
    const first = r;
    for (const l of ls) {
      const d: any = l.driver || {};
      rowAt.set(l.gl_code, r);
      ws.getCell(r, 1).value = l.gl_code;
      ws.getCell(r, 2).value = coaBy.get(l.gl_code)?.name?.trim() || '';
      ws.getCell(r, 3).value = companionDriverLabel(l, b, monthName);
      ws.getCell(r, 3).font = { size: 8, color: { argb: 'FF505050' } };
      const single = !Array.isArray(d.parts);
      const typed = single && ['own', 'sp', 'trueUp', 'lease', 'parking'].includes(d.kind);
      const tpRow = rowOf.get(l.gl_code);
      for (let i = 0; i < 12; i++) {
        const cell = ws.getCell(r, M1 + i);
        const v = l.months[i];
        if (single && (d.kind === 'split' || d.kind === 'spSplit') && tpRow) {
          cell.value = { formula: `ROUND(${BQ}${L(5 + i)}${tpRow}*${b.pct}/${Math.round((1 - b.pct) * 1e6) / 1e6},2)`, result: v } as any;
        } else cell.value = v;
        cell.numFmt = CURC;
        cell.font = typed ? { size: 9, color: { argb: 'FF0000FF' } } : { size: 9 };
      }
      const t = ws.getCell(r, TOT); t.value = { formula: `SUM(${L(M1)}${r}:${L(M1 + 11)}${r})`, result: sum(l.months) } as any; t.numFmt = CURC; t.font = { size: 9, bold: true };
      r++;
    }
    return { first, last: r - 1 };
  };
  const totalRow = (label: string, f: (c: string) => string, vals: Months): number => {
    ws.getCell(r, 2).value = label; ws.getCell(r, 2).font = { size: 9, bold: true };
    for (let i = 0; i <= 12; i++) {
      const c = i < 12 ? L(M1 + i) : L(TOT);
      const cell = ws.getCell(r, i < 12 ? M1 + i : TOT);
      cell.value = { formula: f(c), result: i < 12 ? vals[i] : sum(vals) } as any; cell.numFmt = CURC; cell.font = { size: 9, bold: true };
    }
    return r++;
  };
  const inc = block('INCOME', (g) => g >= 4994 && g <= 5189);
  const incRow = inc ? totalRow('TOTAL INCOME', (c) => `SUM(${c}${inc.first}:${c}${inc.last})`, b.income) : 0;
  r++;
  const ex = block('OPERATING EXPENSES', (g) => g >= 6101 && g <= 7069);
  const exRow = ex ? totalRow('TOTAL OPERATING EXPENSES', (c) => `SUM(${c}${ex.first}:${c}${ex.last})`, b.opex) : 0;
  r++;
  totalRow(`NET OPERATING INCOME (counted in TPND's return)`, (c) => `${incRow ? `${c}${incRow}` : '0'}-${exRow ? `${c}${exRow}` : '0'}`, b.noi);
  r++;
  const spLines = b.lines.filter((l) => Number(l.gl_code) >= 7321 && Number(l.gl_code) <= 7499);
  const sp = block('SPECIAL PROJECTS (below the line)', (g) => g >= 7321 && g <= 7499);
  if (sp) totalRow('TOTAL SPECIAL PROJECTS', (c) => `SUM(${c}${sp.first}:${c}${sp.last})`, spLines.reduce((a, l) => a.map((v, i) => r2(v + l.months[i])) as Months, zero12()));
  r += 2;

  // the CAM pool: TPNDC's own recoverable rows by reference, TPND's common items on the Budget Worksheet
  ws.getCell(r, 2).value = 'CAM POOL (recoverable opex, no RE tax)'; ws.getCell(r, 2).font = { size: 9, bold: true }; r++;
  const poolFirst = r;
  for (const it of b.recoverable.items) {
    ws.getCell(r, 1).value = it.gl;
    ws.getCell(r, 2).value = coaBy.get(it.gl)?.name?.trim() || '';
    const tr = rowAt.get(it.gl), pr = rowOf.get(it.gl);
    const cell = ws.getCell(r, TOT);
    if (it.from === 'pool') {
      const tpTot = sum((args.lines.find((l) => l.gl_code === it.gl)?.months) || zero12());
      const sh = tpTot && b.pct ? Math.round((it.amount / b.pct / tpTot) * 10000) / 10000 : 0;
      ws.getCell(r, 3).value = `TPND's line × ${sh !== 1 ? `${pctTxt(sh)} common × ` : ''}${pctTxt(b.pct)} (true-up pool, D1 b)`;
      cell.value = pr ? { formula: `ROUND(${BQ}R${pr}*${sh}*${b.pct},2)`, result: it.amount } as any : it.amount;
    } else {
      ws.getCell(r, 3).value = it.from === 'sp' ? `${name} SP (D4)` : `${name} line`;
      cell.value = tr ? { formula: `${L(TOT)}${tr}`, result: it.amount } as any : it.amount;
    }
    ws.getCell(r, 3).font = { size: 8, color: { argb: 'FF505050' } };
    cell.numFmt = CURC; cell.font = { size: 9 };
    r++;
  }
  ws.getCell(r, 2).value = 'Pool total; 5183 CAM recovery = pool ÷ 12'; ws.getCell(r, 2).font = { size: 9, bold: true };
  { const c = ws.getCell(r, TOT); c.value = b.recoverable.items.length ? { formula: `SUM(${L(TOT)}${poolFirst}:${L(TOT)}${r - 1})`, result: b.recoverable.total } as any : 0; c.numFmt = CURC; c.font = { size: 9, bold: true }; }
  r += 2;

  // the tenant's billing block (Summary rows 8-15 of the true-up workbook): one row per run of equal months
  ws.getCell(r, 2).value = `${args.year} TENANT BILLING (into Yardi before 1/1)`; ws.getCell(r, 2).font = { size: 9, bold: true }; r++;
  ['Months', 'Rent', 'Parking', 'CAM estimate', 'Tax estimate', 'Monthly total'].forEach((v, i) => { const c = ws.getCell(r, i + 2); c.value = v; c.font = { size: 9, bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } } as any; });
  r++;
  for (const s of b.billing) {
    ws.getCell(r, 2).value = s.from === s.to ? monthName(s.from) : `${monthName(s.from)} to ${monthName(s.to)}`;
    [s.rent, s.parking, s.cam, s.tax].forEach((v, i) => { const c = ws.getCell(r, 3 + i); c.value = v; c.numFmt = CURC; c.font = { size: 9 }; });
    const t = ws.getCell(r, 7); t.value = { formula: `SUM(C${r}:F${r})`, result: s.total } as any; t.numFmt = CURC; t.font = { size: 9, bold: true };
    r++;
  }
  r++;

  // checks: each split GL's TPND + companion = gross, then the build's own checks
  ws.getCell(r, 2).value = 'CHECKS'; ws.getCell(r, 2).font = { size: 9, bold: true }; r++;
  for (const s of b.splits) {
    const tr = rowAt.get(s.gl), pr = rowOf.get(s.gl);
    ws.getCell(r, 1).value = s.gl;
    ws.getCell(r, 2).value = `${coaBy.get(s.gl)?.name?.trim() || ''}: TPND + ${name} = gross`;
    if (pr && tr) {
      ws.getCell(r, 3).value = 'TPND (Budget Worksheet R)'; ws.getCell(r, 4).value = { formula: `${BQ}R${pr}`, result: s.tpnd } as any;
      ws.getCell(r, 5).value = { formula: `${L(TOT)}${tr}`, result: s.tpndc } as any;
      ws.getCell(r, 6).value = { formula: `D${r}+E${r}`, result: s.gross } as any;
      [4, 5, 6].forEach((c) => { ws.getCell(r, c).numFmt = CURC; ws.getCell(r, c).font = { size: 9 }; });
    } else ws.getCell(r, 3).value = `TPND ${$0(s.tpnd)} + ${name} ${$0(s.tpndc)} = ${$0(s.gross)}`;
    ws.getCell(r, 2).font = { size: 9 }; ws.getCell(r, 3).font = { size: 8 };
    r++;
  }
  for (const k of b.checks) { ws.getCell(r, 2).value = `${k.ok ? 'OK' : 'CHECK'}: ${k.label}`; ws.getCell(r, 3).value = k.detail; ws.getCell(r, 2).font = { size: 9, bold: !k.ok, color: k.ok ? undefined : { argb: 'FFC00000' } }; ws.getCell(r, 3).font = { size: 8 }; r++; }
  if (co.fee) { ws.getCell(r, 2).value = `${Math.abs(co.fee.diff) < 1 ? 'OK' : 'CHECK'}: Fee, TPND + ${name} = rate × combined income`; ws.getCell(r, 3).value = `${$0(co.fee.actual)} vs ${$0(co.fee.expected)}`; ws.getCell(r, 2).font = { size: 9 }; ws.getCell(r, 3).font = { size: 8 }; r++; }
}

const STD_INPUT_FILL = 'FFFFCC99';   // the template's Input style: orange fill, navy text
const colLetter =(n: number): string => { let s = ''; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return s; };

/* ================= the standard Summary (the summary email's workbook only) =================
   The 2027 Yardi budget template's own "Summary" sheet, row for row (the copy checked: GCMO 2027 Budget Template.xlsm):
   the account summary in four columns — 4 months annualized, trailing 12, the current-year budget, this budget — with a
   % change row under each line, the increase over the T12 per month and per unit, per-unit expense against the MIMG
   average, the goal amounts, the management fee, financing, and the budget's expected return by quarter. The three
   history columns are typed on the Raw Data sheet (show the work) and read from there; the budget column reads the
   Budget Worksheet's year total. Not carried over: the template's distribution history and prior-quarter actual return
   (owner distribution figures the tool does not hold). */
export const STD_ROW = { units: 3, head: 8, income: 13, expense: 37, noi: 40, sp: 43, interest: 47, cashFlow: 52, capital: 53, coc: 54 } as const;
/** MIMG average per unit (annual) and its 1- & 4-year average change, by expense category: the template's columns I17:I38
    as published in the 2027 release (GCMO copy, 2026-12-02). Total expense is the sum of the categories. */
const MIMG_AVG: Record<string, [number, string]> = {
  '6170': [2335, '1.53% & 5.44%'], '6370': [395, '9.69% & 8.70%'], '6470': [2025, '0.83% & 6.34%'], '6570': [167, '11.59% & 14.09%'],
  '6670': [1123, '5.12% & 6.11%'], '6770': [286, '10.82% & 8.21%'], '6870': [30, '15.72% & 12.03%'], '6970': [589, '5.35% & 6.53%'],
  '7070': [358, '0.80% & 3.00%'],
};
const MIMG_TOTAL_CHANGE = '5.41% & 5.88%';
interface StdSummaryCtx {
  BQ: string; RQ: string; annL: string; m1: number; rowOf: Map<string, number>; units: number; year: number; title: string;
  refs: RefCol[]; t4Label: string; capital: number; principalRows: number[]; tpl: any;
  /** the calendar-year (FY) budget: the template's "2026 Budget" column; else the CY budget reference */
  fy?: RefCol | null;
  rawRow: (vals: any[]) => number; rawHead: (title: string) => void;
}
function fillStandardSummary(ws: ExcelJS.Worksheet, x: StdSummaryCtx): void {
  const { BQ, RQ, annL, rowOf } = x;
  const t4 = x.refs.find((r) => r.key === 'ann4') || null, t12 = x.refs.find((r) => r.key === 'actual') || null, cy = x.fy || x.refs.find((r) => r.key === 'budget') || null;
  const cols: [string, RefCol | null][] = [['D', t4], ['E', t12], ['F', cy]];
  /* the template's formatting, read cell by cell off the GCMO 2027 Summary (Troy 2026-12-02: "The formatting is the bigger
     thing. Make sure colors match"): Arial 10 body, Calibri labels, the budget column shaded Aqua accent 5 lighter 80%, the
     goal inputs Olive accent 3 lighter 40% with the Input style's navy text, the account box and side blocks in medium
     rules. Theme colours are referenced, not copied: exceljs writes the same Office theme the template uses. */
  const AR: Partial<ExcelJS.Font> = { name: 'Arial', size: 10 };
  const cal = (size: number, o: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: 'Calibri', size, ...o });
  const LINE = cal(11, { bold: true }), PCTL = cal(9, { italic: true }), PCTV = cal(8, { italic: true }), PUF = cal(9, { italic: true });
  const BLUE: any = { type: 'pattern', pattern: 'solid', fgColor: { theme: 8, tint: 0.7999816888943144 }, bgColor: { indexed: 64 } };
  const GOALIN: any = { type: 'pattern', pattern: 'solid', fgColor: { theme: 6, tint: 0.3999755851924192 }, bgColor: { indexed: 64 } };
  const M = { style: 'medium' } as const, T = { style: 'thin' } as const, GREY = { style: 'thin', color: { argb: 'FF7F7F7F' } } as const;
  const ACCT = '_(* #,##0_);_(* \\(#,##0\\);_(* "-"??_);_(@_)';   // the template's own spelling of the accounting format
  const DOL = '"$"#,##0', P1 = '0.0%', P0 = '0%', P2 = '0.00%', N0 = '#,##0';
  const put = (addr: string, v: any, numFmt?: string, font: Partial<ExcelJS.Font> = AR, horizontal?: ExcelJS.Alignment['horizontal'], indent?: number) => {
    const c = ws.getCell(addr); c.value = v; if (numFmt) c.numFmt = numFmt; c.font = font;
    if (horizontal) c.alignment = { horizontal, ...(indent ? { indent } : {}) };
    return c;
  };
  const edge = (addr: string, sides: Partial<ExcelJS.Borders>) => { const c = ws.getCell(addr); c.border = { ...(c.border || {}), ...sides }; };
  const fmt = (addr: string, numFmt: string, font: Partial<ExcelJS.Font> = AR, horizontal?: ExcelJS.Alignment['horizontal']) => { const c = ws.getCell(addr); c.numFmt = numFmt; c.font = font; if (horizontal) c.alignment = { horizontal }; };
  const fx = (formula: string) => ({ formula }) as any;
  [9.1, 35.3, 9.4, 28.7, 15.9, 14.7, 14.3, 13.1, 15, 24.7, 14, 11.6, 10.1].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.getColumn(1).hidden = true; ws.getColumn(3).hidden = true;   // GL codes and capital: hidden, as in the template
  ws.views = [{ zoomScale: 90 } as any];
  const HEIGHTS: Record<number, number> = { 3: 26.25, 8: 43.5, 55: 13.5 };
  for (let r = 9; r <= 63; r++) if (r < 56 || r > 59) ws.getRow(r).height = HEIGHTS[r] ?? ([9, 10, 13, 15, 16, 17, 19, 20, 21, 31, 32, 33, 38, 39, 40, 41, 46, 48, 49, 53, 54].includes(r) ? 15.75 : 15);
  ws.getRow(3).height = 26.25; ws.getRow(8).height = 43.5;
  for (const r of [5, 6, 7]) { const row = ws.getRow(r); row.height = 43.5; row.hidden = true; }   // the template's date-range driver rows, hidden there too
  // (a row with no cells is not written, so not hidden: the template's box top on row 5 gives it some)
  for (const c of ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']) edge(`${c}5`, { top: M, ...(c === 'B' ? { left: M } : c === 'I' ? { right: M } : {}) });
  put('B3', x.title, undefined, cal(20, { bold: true, italic: true, underline: true }));
  put('H3', 'Unit Count:', undefined, cal(14, { bold: true }), 'right');
  put(`I${STD_ROW.units}`, x.units, undefined, cal(14, { bold: true }), 'left');
  // headers
  const heads: [string, string, Partial<ExcelJS.Font>][] = [
    ['B8', 'Account Summary', cal(12, { bold: true })],
    ['D8', `${t4 ? `${t4.nMonths === 3 ? 3 : 4} Months Annualized` : ''}${x.t4Label ? `\n(${x.t4Label})` : ''}`, cal(11, { bold: true })],
    ['E8', `Trailing 12${t12?.period ? ` \n(${t12.period})` : ''}`, cal(11, { bold: true })],
    ['F8', cy ? `${cy.label.replace(/^(\d{4}) budget$/i, '$1 Budget')}${cy.nMonths && cy.nMonths < 12 ? `\n(${cy.nMonths} mo)` : ''}` : 'CY Budget', cal(11, { bold: true })],
    ['G8', `${x.year} Budget`, cal(11, { bold: true })], ['H8', 'Increase over trailing 12 (per month)', cal(9, { bold: true })],
    ['I8', 'Increase -- per unit / per month', cal(9, { bold: true })], ['J8', 'GOAL AMOUNTS', cal(11, { bold: true })],
  ];
  for (const [a, t, f] of heads) {
    const c = put(a, t, undefined, f);
    if (a !== 'B8') { c.alignment = { horizontal: 'center', wrapText: true }; c.border = { bottom: T }; }
  }
  ws.mergeCells('J8:L8');
  edge('J8', { left: M, bottom: T }); edge('K8', { bottom: T }); edge('L8', { bottom: T });
  // the account lines: [sheet row, code, label, Budget Worksheet totals added, how a history column reads it]
  const bw = (codes: string[], neg = false) => { const parts = codes.map((c) => rowOf.get(c)).filter((r): r is number => !!r).map((r) => `${BQ}${annL}${r}`); if (!parts.length) return '0'; const s = parts.join('+'); return neg ? `-ABS(${s})` : `+${s}`; };
  const refOf = (r: RefCol, codes: string[], neg = false) => { const v = codes.reduce((a, c) => a + (r.totals[c] ?? r.byGl[c] ?? 0), 0); return neg ? -Math.abs(v) : v; };
  const LINES: { row: number; code: string; label: string; codes: string[]; neg?: boolean; exp?: boolean; small?: boolean }[] = [
    { row: 9, code: '5070', label: 'Total Rental Income', codes: ['5070'] },
    { row: 11, code: '5190', label: 'Total Other Income', codes: ['5190'] },
    { row: 17, code: '6170', label: 'Fixed Administrative', codes: ['6170'], exp: true },
    { row: 19, code: '6370', label: 'Administrative & Corporate Events', codes: ['6370', '6399'], exp: true },
    { row: 21, code: '6470', label: 'Payroll', codes: ['6470'], exp: true },
    { row: 23, code: '6570', label: 'Marketing', codes: ['6570'], exp: true },
    { row: 25, code: '6670', label: 'Utilities', codes: ['6670'], exp: true },
    { row: 27, code: '6770', label: 'In House Maintenance', codes: ['6770'], exp: true },
    { row: 29, code: '6870', label: 'Exterior/CAM Maintenance', codes: ['6870'], exp: true },
    { row: 31, code: '6970', label: 'Contract Services', codes: ['6970'], exp: true },
    { row: 33, code: '7070', label: 'Rehab / Replacement', codes: ['7070'], exp: true },
    { row: 43, code: '7500', label: 'Special Projects', codes: ['7500'] },
    { row: 44, code: '8930', label: 'Asset Management Fee', codes: ['8930'] },
    { row: 47, code: '7315', label: 'Interest', codes: ['7315'], small: true },
    { row: 48, code: '3080', label: 'Mortgage 1', codes: ['3080'], neg: true, small: true },
    { row: 49, code: '3090', label: 'Mortgage 2', codes: ['3090'], neg: true, small: true },
    { row: 50, code: '3091', label: 'Mortgage 3', codes: ['3091'], neg: true, small: true },
  ];
  x.rawHead('Summary sheet — inputs: each history column by summary line (the Summary reads columns B, C and D; mortgages as principal paid, negative)');
  x.rawRow(['line', t4 ? `4 months annualized${x.t4Label ? ` (${x.t4Label})` : ''}` : '4 months annualized (none on file)', `Trailing 12${t12?.period ? ` (${t12.period})` : ''}`, cy ? `${cy.label}${cy.period ? ` (${cy.period})` : ''}` : 'CY budget (none on file)', 'GLs']);
  const rawAt: Record<number, number> = {};
  for (const L of LINES) rawAt[L.row] = x.rawRow([`${L.code} ${L.label}`, ...cols.map(([, r]) => (r ? refOf(r, L.codes, L.neg) : '')), L.codes.join(' + ')]);
  const RAWC: Record<string, string> = { D: 'B', E: 'C', F: 'D' };
  const CODEF = cal(11, { color: { argb: 'FFFF0000' } });
  for (const L of LINES) {
    put(`A${L.row}`, L.code, '0', CODEF);
    put(`B${L.row}`, L.label, undefined, L.small ? PCTL : LINE, L.row === 19 ? 'left' : undefined);
    for (const [c, r] of cols) if (r) put(`${c}${L.row}`, fx(`+${RQ}${RAWC[c]}${rawAt[L.row]}`), ACCT);
    put(`G${L.row}`, fx(bw(L.codes, L.neg)), ACCT);
  }
  // totals, written as sums of the rows above (the template's own formulas)
  const SUMS: { row: number; label: string; of: (c: string) => string; font: Partial<ExcelJS.Font>; indent?: boolean }[] = [
    { row: 13, label: 'Total Income', of: (c) => `${c}9+${c}11`, font: LINE },
    { row: 35, label: 'Total Maintenance', of: (c) => `+${c}27+${c}29+${c}31+${c}33`, font: PCTL, indent: true },
    { row: 37, label: ' Total Expense', of: (c) => `+${c}17+${c}19+${c}21+${c}23+${c}25+${c}27+${c}29+${c}31+${c}33`, font: LINE },
    { row: 40, label: 'NOI', of: (c) => `+${c}13-${c}37`, font: LINE },
    { row: 52, label: 'Cash Flow', of: (c) => `+${c}40-${c}47+${c}48+${c}49+${c}50`, font: AR },
  ];
  for (const S of SUMS) {
    put(`B${S.row}`, S.label, undefined, S.font, S.indent ? 'left' : undefined, S.indent ? 1 : undefined);
    for (const c of ['D', 'E', 'F', 'G']) if (c === 'G' || cols.find(([k]) => k === c)![1]) put(`${c}${S.row}`, fx(S.of(c)), ACCT);
  }
  put('A13', '5500', '0', CODEF); put('A40', '7280', '0', CODEF);
  put('B16', 'EXPENSES:', undefined, cal(9, { bold: true, italic: true }), 'left', 1);
  put('B46', 'Annual Debt Service', undefined, LINE);
  // % change under each line: this budget against each history column
  for (const r of [9, 11, 13, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37, 40]) {
    put(`B${r + 1}`, '          % Change', undefined, PCTL, 'left', 1);
    for (const [c, ref] of cols) if (ref) put(`${c}${r + 1}`, fx(`IF(${c}${r}=0,"",($G$${r}-${c}${r})/ABS(${c}${r}))`), r === 29 ? P2 : P1, r === 29 ? cal(10, { italic: true }) : PCTV);   // row 30 is 0.00% in the template
  }
  // income: the increase over the T12 per month, and per unit per month
  for (const r of [9, 11, 13]) {
    put(`H${r}`, fx(`(G${r}-E${r})/12`), ACCT);
    put(`I${r}`, fx(`H${r}/$I$${STD_ROW.units}`), r === 13 ? '0.00' : ACCT);
  }
  // expenses: per unit for the year, against the MIMG average (H16:I38, the template's boxed per-unit block)
  put('H16', 'Per unit', undefined, cal(9, { bold: true, italic: true }), 'center');
  put('I16', 'MIMG Avg.', undefined, cal(9, { bold: true, italic: true }), 'center');
  for (let r = 17; r <= 38; r++) { fmt(`H${r}`, DOL, PUF, 'center'); fmt(`I${r}`, DOL, PUF, 'center'); }
  for (const L of LINES.filter((l) => l.exp)) {
    put(`H${L.row}`, fx(`G${L.row}/$I$${STD_ROW.units}`), DOL, PUF, 'center');
    const m = MIMG_AVG[L.code];
    if (m) { put(`I${L.row}`, m[0], DOL, PUF, 'center'); put(`H${L.row + 1}`, '1 & 4Yr avg Δ -->', DOL, PUF, 'center'); put(`I${L.row + 1}`, m[1], DOL, PUF, 'center'); }
  }
  put('H37', fx(`G37/$I$${STD_ROW.units}`), DOL, PUF, 'center');
  put('I37', fx('I17+I19+I21+I23+I25+I27+I29+I31+I33'), DOL, PUF, 'center');
  put('H38', '1 & 4Yr avg Δ -->', DOL, PUF, 'center'); put('I38', MIMG_TOTAL_CHANGE, DOL, PUF, 'center');
  // capital and the return
  put(`B${STD_ROW.capital}`, 'Capital Contributions', undefined, PCTL);
  put(`C${STD_ROW.capital}`, x.capital || 0);
  put(`B${STD_ROW.coc}`, 'COC Return', undefined, PCTL);
  put('B55', 'COC after SP');
  for (const c of ['D', 'E', 'F', 'G']) {
    if (c !== 'G' && !cols.find(([k]) => k === c)![1]) continue;
    put(`${c}${STD_ROW.coc}`, fx(`IF($C$${STD_ROW.capital}=0,"",${c}52/$C$${STD_ROW.capital})`), c === 'G' ? P1 : P0);
    put(`${c}55`, fx(`IF($C$${STD_ROW.capital}=0,"",(${c}52-${c}43)/$C$${STD_ROW.capital})`), c === 'G' ? P1 : P0);
  }
  // GOAL AMOUNTS: the T12 figures in the template's Input style, this budget under each with the % change boxed
  const goal = (r: number, label: string, v: string, o: { input?: boolean; pctOf?: number; numFmt?: string } = {}) => {
    if ([9, 10, 19, 20].includes(r)) put(`J${r}`, label, DOL, AR, 'left'); else put(`J${r}`, label);
    const k = put(`K${r}`, fx(v), o.numFmt || DOL, o.input ? cal(11, { color: { argb: 'FF3F3F76' } }) : AR, 'center');
    if (o.input) { k.fill = GOALIN; k.border = { left: GREY, right: GREY, top: GREY, bottom: GREY }; }
    if (o.pctOf) { if (!o.numFmt) k.border = { bottom: T }; const l = put(`L${r}`, fx(`IF(K${o.pctOf}=0,"",(K${r}-K${o.pctOf})/ABS(K${o.pctOf}))`), P0, AR, 'center'); l.border = { left: M, right: M, top: M, bottom: M }; }
  };
  goal(9, 'Trailing 12 Income', '+E13', { input: true }); goal(10, `${x.year} Budget`, '+G13', { pctOf: 9 });
  goal(12, 'Trailing 12 Expenses', '+E37', { input: true }); goal(13, `${x.year} Budget`, '+G37', { pctOf: 12 });
  put('K15', 'NOI', undefined, cal(11, { bold: true }), 'center').border = { bottom: T };
  goal(16, 'T12 NOI', '+E40', { numFmt: ACCT }); goal(17, `${x.year} Budget`, '+G40', { numFmt: ACCT, pctOf: 16 });
  goal(19, 'T12 (Minus SP)', 'K16-E43'); goal(20, `${x.year} Budget (Minus SP)`, 'K17-G43', { pctOf: 19 });
  ws.getCell('K20').border = {};
  // MANAGEMENT FEE (J22:L31, boxed): the template's actual rate and override, then the fee this budget carries by quarter
  const qSum = (row: number | undefined, q: number) => (row ? `SUM(${BQ}${colLetter(x.m1 + q * 3)}${row}:${colLetter(x.m1 + q * 3 + 2)}${row})` : '0');
  put('J22', 'MANAGEMENT FEE', undefined, { ...AR, bold: true }); fmt('K22', P0, AR, 'center');
  const fee = x.tpl?.mgmtFee || null;
  put('J23', `QT 4 ${x.year - 1} Management Fee`, undefined, { ...AR, size: 9, italic: true }); put('K23', fee?.actualPct ?? '', P2);
  put('J24', 'Override Percentage'); put('K24', fee?.override != null ? fee.override : 'No Override', fee?.override != null ? P2 : undefined);
  put('J25', 'Override Notes'); put('K25', fee?.notes || 'No Override');
  put('J26', `${x.year} Budget fee (6112 ÷ total income)`);
  const feeR = rowOf.get('6112'), incR = rowOf.get('5500');
  for (let q = 0; q < 4; q++) { put(`J${27 + q}`, `Q${q + 1} ${x.year}`); put(`K${27 + q}`, fx(`IF(${qSum(incR, q)}=0,"",${qSum(feeR, q)}/${qSum(incR, q)})`), P2); }
  for (let r = 22; r <= 31; r++) { edge(`J${r}`, { left: M }); edge(`L${r}`, { right: M }); }
  for (const c of ['J', 'K', 'L']) { edge(`${c}22`, { top: M }); edge(`${c}31`, { bottom: M }); }
  // FINANCING (J33:L39, boxed): the template's mortgage detail
  const FIN = cal(10), FINV = cal(11);
  put('J33', 'FINANCING', undefined, cal(12, { bold: true }), 'left');
  const loans: any[] = x.tpl?.mortgage || [];
  const orig = loans.reduce((a, m) => a + (Number(m.origBal) || 0), 0);
  put('J34', 'Loan Amount (original)', undefined, FIN, 'left'); put('L34', orig || '', N0, FINV);
  put('J37', 'Interest Rate (Weighted)', undefined, FIN, 'left'); put('L37', orig ? loans.reduce((a, m) => a + (Number(m.origBal) || 0) * (Number(m.rate) || 0), 0) / orig : '', '0.000%', FINV);
  put('J38', 'Annual D.S. ', undefined, FIN, 'left'); put('L38', fx('+G47-G48-G49-G50'), N0, FINV);
  const ioRaw = loans.map((m) => m.ioEnd).filter(Boolean).sort()[0] || '';
  const ioDate = ioRaw ? new Date(ioRaw) : null;
  put('J39', 'I/O End Date', undefined, FIN, 'left'); put('L39', ioDate && !isNaN(ioDate.getTime()) ? ioDate : ioRaw, 'mm-dd-yy');
  for (let r = 33; r <= 39; r++) { edge(`J${r}`, { left: M }); edge(`L${r}`, { right: M }); }
  for (const c of ['J', 'K', 'L']) { edge(`${c}33`, { top: M }); edge(`${c}39`, { bottom: M }); }
  // EXPECTED RETURNS (J49:L55): this budget's cash flow by quarter, annualized over the capital
  put('J49', `Expected Returns (${x.year} Budget)`, undefined, cal(12, { bold: true }), 'left');
  edge('J49', { top: M }); edge('K49', { top: M }); edge('L49', { top: M, right: M });
  edge('J50', { left: M, bottom: { style: 'dotted' } }); edge('K50', { bottom: { style: 'dotted' } }); edge('L50', { right: M });
  const noiR = rowOf.get('7280'), intR = rowOf.get('7315');
  for (let q = 0; q < 4; q++) {
    const r = 51 + q;
    const prin = x.principalRows.map((pr) => `ABS(${qSum(pr, q)})`).join('+') || '0';
    put(`J${r}`, `Q${q + 1} ${x.year}`, undefined, AR, 'right');
    put(`K${r}`, fx(`${qSum(noiR, q)}-${qSum(intR, q)}-(${prin})`), N0, AR, 'right');
    put(`L${r}`, fx(`IF($C$${STD_ROW.capital}=0,"",K${r}/($C$${STD_ROW.capital}/4))`), P2, AR, 'right');
    edge(`L${r}`, { right: M });
  }
  for (const c of ['J', 'K', 'L']) edge(`${c}54`, { bottom: T });
  const ARB = { ...AR, bold: true };
  put('J55', `${x.year} Avg/Total`, undefined, ARB, 'right'); put('K55', fx('SUM(K51:K54)'), N0, ARB, 'right'); put('L55', fx(`IF($C$${STD_ROW.capital}=0,"",K55/$C$${STD_ROW.capital})`), P2, ARB);
  for (const c of ['J', 'K', 'L']) edge(`${c}55`, { bottom: M });
  edge('L55', { right: M });
  // the account box (B8:I55): medium rules left and right, the budget column shaded, the template's inner rules
  for (let r = 8; r <= 55; r++) {
    edge(`B${r}`, { left: M }); edge(`I${r}`, { right: M });
    if (r !== 35) ws.getCell(`G${r}`).fill = BLUE;   // G35 is unshaded in the template too
  }
  edge('H16', { left: M, top: M, bottom: T }); edge('I16', { top: M, bottom: T });
  for (let r = 17; r <= 38; r++) edge(`H${r}`, { left: M });
  edge('H38', { bottom: M }); edge('I38', { bottom: M });
  for (const c of ['B', 'C', 'D']) { edge(`${c}34`, { bottom: T }); edge(`${c}36`, { bottom: T }); }
  for (const c of ['D', 'E', 'F', 'G', 'H', 'I']) edge(`${c}37`, { top: T });
  for (const c of ['C', 'D', 'E', 'F', 'G']) edge(`${c}45`, { top: T });
  for (const c of ['B', 'C', 'D', 'E', 'F', 'G']) edge(`${c}54`, { top: M, bottom: M });
  edge('G54', { right: M });
  edge('B55', { top: M });
  for (const c of ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']) edge(`${c}55`, { bottom: M });
  // the template's footnotes on the MIMG averages (column C, hidden there as here)
  const FN = cal(11, { italic: true, color: { argb: 'FFFF0000' } });
  put('C61', '** Thus a property owned for 2.5 years would be eligible for the One Year Change, but not the others', undefined, FN);
  put('C62', '** To be included in the 4 Year Change, the property needs to have 5 full years of data', undefined, FN);
  put('C63', '** The one year change group reflects the most properties, and the four year change group the least', undefined, FN);
}

/* ================= Payroll sheet =================
   Troy 2026-11-03, modelled on the per-property tabs of the Payroll Budget
   Workbook: wage rows carry the payroll model's monthly wages (typed-over
   freely), every other payroll GL = "Ratio used" × that month's wages, and the
   ratio sits beside the historicals it comes from (T12 actual % of wages, CY
   budget % of wages) — default per the budget's burden basis, overwrite with a
   number or any formula (=AVERAGE(U7,V7)). Below: the historicals by month. */
const PC = { code: 1, name: 2, m1: 3, total: 15, t12: 16, bud: 17, diff: 18, pct: 19, rT12: 21, rBud: 22, used: 23, how: 24, fac0: 26 };   // fac0..fac0+11: each month's burden factor (spec 1.2)

function fillPayrollSheet(
  ws: ExcelJS.Worksheet, name: string, args: ReviewArgs, payGls: CoaAccount[], rowOf: Map<string, number>,
  wagesRow: number | null, totalRow: number, byGl: Map<string, BudgetLine>, labels: string[],
  refA: RefCol | null, refB: RefCol | null,
): PayrollSheetInfo {
  const L = (c: number): string => ws.getColumn(c).letter;
  const widths = [8, 34, ...Array(12).fill(10.5), 13, 13, 13, 12, 8.5, 2, 11, 11, 11, 52];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const basis: 't12' | 'budget' | 'mix' = args.inputs?.burdenBasis || 't12';
  const basisLabel = basis === 'budget' ? 'CY budget % of wages' : basis === 'mix' ? 'average of the T12 actual and CY budget % of wages' : 'T12 actual % of wages';
  const hist = args.payrollHist || null;
  const t12Label = hist?.t12Label || refA?.label || 'T12 actuals';
  const budLabel = hist?.budgetLabel || refB?.label || 'CY budget';
  const histTot = (cal: Record<string, Months> | null | undefined, code: string): number | undefined =>
    cal && cal[code] ? r2(sum(cal[code])) : undefined;
  const t12Of = (code: string): number => histTot(hist?.t12, code) ?? refA?.byGl[code] ?? 0;
  const budOf = (code: string): number => histTot(hist?.budget, code) ?? refB?.byGl[code] ?? 0;
  const wageSet = new Set(WAGE_GLS);
  const wageRows = payGls.filter((a) => wageSet.has(a.code)).map((a) => rowOf.get(a.code)!);
  const glRows = payGls.map((a) => rowOf.get(a.code)!);

  ws.getCell(1, 2).value = `${args.propertyName} (${args.propertyCode}) — ${args.year} Payroll`;
  ws.getCell(1, 2).font = { size: 12, bold: true };
  ws.getCell(2, 2).value = `Wage rows = the payroll model's monthly wages (type over them to change). Every other row = Ratio used (col ${L(PC.used)}) × that month's TOTAL WAGES; the ratio defaults to the ${basisLabel} shown beside it — type a % or any formula. The Budget sheet's payroll rows read from this sheet.`;
  ws.getCell(2, 2).font = { size: 8, italic: true, color: { argb: 'FF505050' } };
  ws.getCell(3, 2).value = 'Fill: lilac = payroll model / formula · yellow = ratio input · pink = manual override · bold magenta number = hard-coded (typed by hand)';
  ws.getCell(3, 2).font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };

  const heads: [number, string][] = [
    [PC.code, 'GL Code'], [PC.name, 'GL Name'], ...labels.map((m, i) => [PC.m1 + i, m] as [number, string]),
    [PC.total, `${args.year} Budget Total`], [PC.t12, t12Label], [PC.bud, budLabel], [PC.diff, 'Difference vs T12'], [PC.pct, '% change'],
    [PC.rT12, 'T12 % of wages'], [PC.rBud, 'CY budget % of wages'], [PC.used, 'Ratio used'], [PC.how, 'How this row is built'],
  ];
  for (const [col, text] of heads) {
    const cell = ws.getCell(5, col);
    cell.value = text; cell.font = f8b;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col === PC.used ? INPUT : HEAD } };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { horizontal: col >= PC.m1 && col !== PC.how ? 'right' : 'left', wrapText: col >= PC.total };
  }

  const rows: PayrollSheetInfo['rows'] = [];
  // the budget's wages by month (the base every ratio row multiplies)
  const wagesMonths = Array.from({ length: 12 }, (_, i) => payGls.filter((a) => wageSet.has(a.code)).reduce((acc, a) => acc + ((byGl.get(a.code)?.months || zero12())[i] || 0), 0));
  ws.getCell(5, PC.fac0).value = 'month factor (its ratio ÷ the year\'s) →';
  ws.getCell(5, PC.fac0).font = { size: 7, italic: true, color: { argb: 'FFA0A0A0' } };
  const t12Wages = wageRows.length ? r2(payGls.filter((a) => wageSet.has(a.code)).reduce((acc, a) => acc + t12Of(a.code), 0)) : 0;
  const budWages = wageRows.length ? r2(payGls.filter((a) => wageSet.has(a.code)).reduce((acc, a) => acc + budOf(a.code), 0)) : 0;
  // the ratio the "Ratio used" cell computes (its formula reads the T12 / budget columns at full precision)
  const ratioT12 = (code: string) => (t12Wages ? t12Of(code) / t12Wages : 0);
  const ratioBud = (code: string) => (budWages ? budOf(code) / budWages : 0);
  // a GL with no history on one side takes the other side's ratio, as the engine's pickRatio does (Troy 2026-12-02: a GL
  // with no T12, e.g. 6416 on CLND, budgeted off the CY budget's ratio, came out 0 in the workbook)
  const usedRatio = (code: string): number => {
    const a = t12Of(code) ? ratioT12(code) : null, b = budOf(code) ? ratioBud(code) : null;
    return (basis === 'budget' ? (b ?? a) : basis === 'mix' ? (a != null && b != null ? (a + b) / 2 : (a ?? b)) : (a ?? b)) ?? 0;
  };
  const money = (cell: ExcelJS.Cell, bold = false) => { cell.numFmt = CUR; cell.font = bold ? f8b : f8; };
  for (const a of payGls) {
    const r = rowOf.get(a.code)!;
    const ln = byGl.get(a.code);
    const d: any = ln?.driver || {};
    const months = ln?.months || zero12();
    const isWage = wageSet.has(a.code);
    // ratios borrowed from another property cannot be rebuilt from THIS sheet's T12 / budget columns: those rows are values
    const asFormula = !!wagesRow && !isWage && d.method === 'burdenRatio' && !ln?.override && !d.from;
    const kind = driverKind(ln && (months.some((v) => v) || ln.override) ? ln : undefined);
    const fill = asFormula || d.method === 'payrollModel' ? DRIVER_FILLS.pay.fill : ln && (months.some((v) => v) || ln.override) ? DRIVER_FILLS[kind].fill : null;
    ws.getCell(r, PC.code).value = a.code;
    ws.getCell(r, PC.code).font = { size: 8, color: { argb: 'FF808080' } };
    ws.getCell(r, PC.name).value = '    ' + a.name;
    ws.getCell(r, PC.name).font = f8;
    months.forEach((v, i) => {
      const cell = ws.getCell(r, PC.m1 + i);
      // spec 1.2: the engine prices each month on its own ratio (same-month burden since 11-09). The month's factor (its
      // ratio ÷ the year's) sits in the helper columns right of the notes, so the formula gives the engine's month to the
      // cent and typing a new Ratio used still moves every month
      if (asFormula) {
        // the ratio the "Ratio used" cell itself computes (full precision), not the engine's rounded one
        const w = wagesMonths[i] || 0, ratio = usedRatio(a.code) || Number(d.ratio) || 0;
        const fct = w && ratio ? (v || 0) / (ratio * w) : null;
        if (fct != null) {
          const fc = ws.getCell(r, PC.fac0 + i);
          fc.value = fct; fc.numFmt = '0.0000'; fc.font = { size: 7, color: { argb: 'FFA0A0A0' } };
          cell.value = { formula: `$${L(PC.used)}${r}*${L(PC.fac0 + i)}${r}*${L(PC.m1 + i)}${wagesRow}`, result: v || 0 } as any;
        } else if (v) cell.value = v;
      }
      else if (v) cell.value = v;
      money(cell);
      if (!asFormula && isHardCell(ln, i)) cell.font = HARD_FONT;
      if (fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    });
    const tot = r2(sum(months)), t12 = t12Of(a.code), bud = budOf(a.code);
    rows.push({ code: a.code, name: a.name, budget: tot, t12 });
    const cT = ws.getCell(r, PC.total); cT.value = { formula: `SUM(${L(PC.m1)}${r}:${L(PC.m1 + 11)}${r})`, result: tot } as any; money(cT, true);
    const cA = ws.getCell(r, PC.t12); if (t12) cA.value = t12; cA.numFmt = ACCT; cA.font = f8; cA.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: UWFILL } };
    const cB = ws.getCell(r, PC.bud); if (bud) cB.value = bud; cB.numFmt = ACCT; cB.font = f8; cB.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COMPFILL } };
    const cD = ws.getCell(r, PC.diff); cD.value = { formula: `${L(PC.total)}${r}-${L(PC.t12)}${r}`, result: r2(tot - t12) } as any; cD.numFmt = ACCT; cD.font = f8;
    const cP = ws.getCell(r, PC.pct); cP.value = { formula: `IF(${L(PC.t12)}${r}<>0,${L(PC.diff)}${r}/${L(PC.t12)}${r},"")`, result: t12 ? r2((tot - t12) / t12 * 10000) / 10000 : '' } as any; cP.numFmt = PCT; cP.font = f8;
    if (!isWage && wagesRow) {
      const cU = ws.getCell(r, PC.rT12);
      cU.value = { formula: `IF($${L(PC.t12)}$${wagesRow}<>0,${L(PC.t12)}${r}/$${L(PC.t12)}$${wagesRow},"")`, result: t12Wages ? Math.round(t12 / t12Wages * 100000) / 100000 : '' } as any;
      cU.numFmt = PCT; cU.font = f8;
      const cV = ws.getCell(r, PC.rBud);
      cV.value = { formula: `IF($${L(PC.bud)}$${wagesRow}<>0,${L(PC.bud)}${r}/$${L(PC.bud)}$${wagesRow},"")`, result: budWages ? Math.round(bud / budWages * 100000) / 100000 : '' } as any;
      cV.numFmt = PCT; cV.font = f8;
      if (asFormula) {
        const cW = ws.getCell(r, PC.used);
        // the side with no history gives way to the other (the engine's pickRatio)
        const hT = `${L(PC.t12)}${r}<>0`, hB = `${L(PC.bud)}${r}<>0`, uT = `${L(PC.rT12)}${r}`, uB = `${L(PC.rBud)}${r}`;
        const f = basis === 'budget' ? `IF(${hB},${uB},${uT})` : basis === 'mix' ? `IF(${hT},IF(${hB},AVERAGE(${uT},${uB}),${uT}),${uB})` : `IF(${hT},${uT},${uB})`;
        cW.value = { formula: f, result: d.ratio || 0 } as any;
        cW.numFmt = '0.00%'; cW.font = f8b;
        cW.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INPUT } };
        cW.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      }
    }
    const how = ws.getCell(r, PC.how);
    how.value = asFormula ? `Ratio used × TOTAL WAGES — defaults to the ${basisLabel}; type a % or a formula`
      : d.method === 'payrollModel' ? (d.roster ? 'Pay-rates roster wages — each raise prorated from its effective month (no March step); type over to change' : 'Payroll model wages, March raise step; type over to change')
      : ln ? driverLabel(d) + (ln.override ? ' (manual)' : '') : 'no history — nothing budgeted';
    how.font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };
  }

  const sumOf = (col: number, rs: number[]): string => rs.map((r) => `${L(col)}${r}`).join('+');
  if (wagesRow) {
    ws.getCell(wagesRow, PC.name).value = `  TOTAL WAGES (ratio base: ${WAGE_GLS.join(', ')})`;
    ws.getCell(wagesRow, PC.name).font = f8b;
    for (let i = 0; i < 12; i++) {
      const c = ws.getCell(wagesRow, PC.m1 + i);
      c.value = { formula: sumOf(PC.m1 + i, wageRows), result: r2(wageRows.reduce((acc, wr) => acc + ((byGl.get(payGls.find((a) => rowOf.get(a.code) === wr)!.code)?.months || zero12())[i] || 0), 0)) } as any;
      c.numFmt = ACCT; c.font = f8b; c.border = { top: { style: 'thin' } };
    }
    const wTot = r2(rows.filter((x) => wageSet.has(x.code)).reduce((acc, x) => acc + x.budget, 0));
    const cT = ws.getCell(wagesRow, PC.total); cT.value = { formula: `SUM(${L(PC.m1)}${wagesRow}:${L(PC.m1 + 11)}${wagesRow})`, result: wTot } as any; cT.numFmt = ACCT; cT.font = f8b; cT.border = { top: { style: 'thin' } };
    const cA = ws.getCell(wagesRow, PC.t12); cA.value = { formula: sumOf(PC.t12, wageRows), result: t12Wages } as any; cA.numFmt = ACCT; cA.font = f8b; cA.border = { top: { style: 'thin' } };
    const cB = ws.getCell(wagesRow, PC.bud); cB.value = { formula: sumOf(PC.bud, wageRows), result: budWages } as any; cB.numFmt = ACCT; cB.font = f8b; cB.border = { top: { style: 'thin' } };
    ws.getCell(wagesRow, PC.how).value = 'the wages every ratio row multiplies';
    ws.getCell(wagesRow, PC.how).font = { size: 7.5, italic: true, color: { argb: 'FF808080' } };
  }
  // TOTAL PAYROLL EXPENSE: every GL row (the wages row is a subtotal, not an expense)
  ws.getCell(totalRow, PC.name).value = ' TOTAL PAYROLL EXPENSE';
  ws.getCell(totalRow, PC.name).font = f8b;
  const budTot = r2(rows.reduce((acc, x) => acc + x.budget, 0));
  const t12Tot = r2(rows.reduce((acc, x) => acc + x.t12, 0));
  const budBudTot = r2(payGls.reduce((acc, a) => acc + budOf(a.code), 0));
  for (let i = 0; i < 12; i++) {
    const c = ws.getCell(totalRow, PC.m1 + i);
    c.value = { formula: sumOf(PC.m1 + i, glRows), result: r2(payGls.reduce((acc, a) => acc + ((byGl.get(a.code)?.months || zero12())[i] || 0), 0)) } as any;
    c.numFmt = ACCT; c.font = f8b; c.border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } };
  }
  const tot = (col: number, result: number) => { const c = ws.getCell(totalRow, col); c.value = { formula: sumOf(col, glRows), result } as any; c.numFmt = ACCT; c.font = f8b; c.border = { top: { style: 'thin' }, bottom: { style: 'thin' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } }; };
  tot(PC.total, budTot); tot(PC.t12, t12Tot); tot(PC.bud, budBudTot);
  const cD = ws.getCell(totalRow, PC.diff); cD.value = { formula: `${L(PC.total)}${totalRow}-${L(PC.t12)}${totalRow}`, result: r2(budTot - t12Tot) } as any; cD.numFmt = ACCT; cD.font = f8b;
  const cP = ws.getCell(totalRow, PC.pct); cP.value = { formula: `IF(${L(PC.t12)}${totalRow}<>0,${L(PC.diff)}${totalRow}/${L(PC.t12)}${totalRow},"")`, result: t12Tot ? r2((budTot - t12Tot) / t12Tot * 10000) / 10000 : '' } as any; cP.numFmt = PCT; cP.font = f8b;

  // largest movers, like the workbook's property tabs
  const first = PAY_FIRST_ROW, last = totalRow - 1;
  const rng = (col: number) => `$${L(col)}$${first}:$${L(col)}$${last}`;
  const movers = rows.map((x) => ({ ...x, diff: r2(x.budget - x.t12) }));
  const up = movers.reduce((m, x) => (x.diff > (m?.diff ?? -Infinity) ? x : m), null as any);
  const dn = movers.reduce((m, x) => (x.diff < (m?.diff ?? Infinity) ? x : m), null as any);
  const mv = (r: number, label: string, fn: 'MAX' | 'MIN', pick: any) => {
    ws.getCell(r, PC.total).value = label; ws.getCell(r, PC.total).font = f8b; ws.getCell(r, PC.total).alignment = { horizontal: 'right' };
    const cv = ws.getCell(r, PC.t12); cv.value = { formula: `${fn}(${rng(PC.diff)})`, result: pick?.diff ?? 0 } as any; cv.numFmt = ACCT; cv.font = f8b;
    const cn = ws.getCell(r, PC.bud); cn.value = { formula: `INDEX(${rng(PC.name)},MATCH(${fn}(${rng(PC.diff)}),${rng(PC.diff)},0))`, result: pick ? '    ' + pick.name : '' } as any; cn.font = f8;
  };
  mv(totalRow + 2, 'Largest increase', 'MAX', up);
  mv(totalRow + 3, 'Largest decrease', 'MIN', dn);

  // the historicals by calendar month, as the workbook keeps them under the budget
  let hr = totalRow + 6;
  const block = (cal: Record<string, Months> | null | undefined, label: string) => {
    if (!cal || !payGls.some((a) => cal[a.code] && cal[a.code].some((v) => v))) return;
    ws.getCell(hr, PC.name).value = `${label} — by calendar month (Jan..Dec; the months after the last actual are the prior year's)`;
    ws.getCell(hr, PC.name).font = f8b;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    MON.forEach((m, i) => { const c = ws.getCell(hr, PC.m1 + i); c.value = m; c.font = f8b; c.alignment = { horizontal: 'right' }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } }; });
    ws.getCell(hr, PC.total).value = 'Total'; ws.getCell(hr, PC.total).font = f8b; ws.getCell(hr, PC.total).alignment = { horizontal: 'right' };
    hr++;
    const h0 = hr;
    for (const a of payGls) {
      const m = cal[a.code] || zero12();
      ws.getCell(hr, PC.code).value = a.code; ws.getCell(hr, PC.code).font = { size: 8, color: { argb: 'FF808080' } };
      ws.getCell(hr, PC.name).value = '    ' + a.name; ws.getCell(hr, PC.name).font = f8;
      m.forEach((v, i) => { const c = ws.getCell(hr, PC.m1 + i); if (v) c.value = v; c.numFmt = CUR; c.font = f8; });
      const cT = ws.getCell(hr, PC.total); cT.value = { formula: `SUM(${L(PC.m1)}${hr}:${L(PC.m1 + 11)}${hr})`, result: r2(sum(m)) } as any; cT.numFmt = CUR; cT.font = f8;
      hr++;
    }
    ws.getCell(hr, PC.name).value = ' TOTAL'; ws.getCell(hr, PC.name).font = f8b;
    for (let i = 0; i <= 12; i++) {
      const col = PC.m1 + i;
      const c = ws.getCell(hr, col);
      c.value = { formula: `SUM(${L(col)}${h0}:${L(col)}${hr - 1})`, result: r2(payGls.reduce((acc, a) => acc + (i < 12 ? ((cal[a.code] || zero12())[i] || 0) : sum(cal[a.code] || zero12())), 0)) } as any;
      c.numFmt = ACCT; c.font = f8b; c.border = { top: { style: 'thin' } };
    }
    hr += 3;
  };
  block(hist?.t12, t12Label);
  block(hist?.budget, budLabel);

  return { name, firstRow: first, lastRow: last, totalRow, wagesRow, rows };
}
const PAY_FIRST_ROW = 6;

/* ================= Payroll Summary (portfolio) =================
   One row per property, like the workbook's Summary tab: budget vs T12,
   difference, % change, and the GL that moved the most each way — every
   figure a live reference into that property's Payroll sheet. */
function fillPayrollSummary(ws: ExcelJS.Worksheet, infos: { site: ReviewArgs; info: PayrollSheetInfo }[], label: string, year?: number): void {
  [10, 15, 15, 14, 10, 2, 34, 13, 34, 13].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.getCell(1, 1).value = `${label} — ${year || ''} Payroll budget vs trailing-12, by property`;
  ws.getCell(1, 1).font = { size: 12, bold: true };
  const heads = ['Property', `${year || ''} Budget`, 'T12 Actuals', 'Difference', '% change', '', 'Largest increase', '$', 'Largest decrease', '$'];
  heads.forEach((h, i) => {
    if (!h) return;
    const c = ws.getCell(3, i + 1);
    c.value = h; c.font = f8b; c.alignment = { horizontal: i >= 1 && i <= 4 || i === 7 || i === 9 ? 'right' : 'left' };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
    c.border = { bottom: { style: 'thin' } };
  });
  let r = 4;
  const first = r;
  for (const { site, info } of infos) {
    const S = `'${info.name}'!`;
    const bud = r2(info.rows.reduce((a, x) => a + x.budget, 0)), t12 = r2(info.rows.reduce((a, x) => a + x.t12, 0));
    const movers = info.rows.map((x) => ({ ...x, diff: r2(x.budget - x.t12) }));
    const up = movers.reduce((m, x) => (x.diff > (m?.diff ?? -Infinity) ? x : m), null as any);
    const dn = movers.reduce((m, x) => (x.diff < (m?.diff ?? Infinity) ? x : m), null as any);
    const rng = (col: string) => `${S}$${col}$${info.firstRow}:$${col}$${info.lastRow}`;
    ws.getCell(r, 1).value = site.propertyCode.toUpperCase(); ws.getCell(r, 1).font = f8b;
    const put = (col: number, formula: string, result: any, fmt = ACCT, bold = false) => { const c = ws.getCell(r, col); c.value = { formula, result } as any; c.numFmt = fmt; c.font = bold ? f8b : f8; };
    put(2, `${S}$O$${info.totalRow}`, bud);
    put(3, `${S}$P$${info.totalRow}`, t12);
    put(4, `B${r}-C${r}`, r2(bud - t12));
    put(5, `IF(C${r}<>0,D${r}/C${r},"")`, t12 ? r2((bud - t12) / t12 * 10000) / 10000 : '', PCT);
    put(7, `INDEX(${rng('B')},MATCH(MAX(${rng('R')}),${rng('R')},0))`, up ? '    ' + up.name : '', '@');
    put(8, `MAX(${rng('R')})`, up?.diff ?? 0);
    put(9, `INDEX(${rng('B')},MATCH(MIN(${rng('R')}),${rng('R')},0))`, dn ? '    ' + dn.name : '', '@');
    put(10, `MIN(${rng('R')})`, dn?.diff ?? 0);
    r++;
  }
  const last = r - 1;
  ws.getCell(r, 1).value = 'TOTAL'; ws.getCell(r, 1).font = f8b;
  const bud = r2(infos.reduce((a, { info }) => a + info.rows.reduce((b, x) => b + x.budget, 0), 0));
  const t12 = r2(infos.reduce((a, { info }) => a + info.rows.reduce((b, x) => b + x.t12, 0), 0));
  const tot = (col: number, formula: string, result: any, fmt = ACCT) => { const c = ws.getCell(r, col); c.value = { formula, result } as any; c.numFmt = fmt; c.font = f8b; c.border = { top: { style: 'thin' }, bottom: { style: 'thin' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND } }; };
  tot(2, `SUM(B${first}:B${last})`, bud); tot(3, `SUM(C${first}:C${last})`, t12); tot(4, `B${r}-C${r}`, r2(bud - t12));
  tot(5, `IF(C${r}<>0,D${r}/C${r},"")`, t12 ? r2((bud - t12) / t12 * 10000) / 10000 : '', PCT);
}

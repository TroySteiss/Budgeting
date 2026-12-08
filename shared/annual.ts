/* ============================================================================
   ANNUAL (NON-ACQUISITION) BUDGETS — the calendar-year operating budget for a
   property Monarch already runs. The methodology is Monarch's own Yardi
   budget template (budgetYSR<year>_budget_<id>.xlsm — "Budget Worksheet"):

     • every ordinary GL = the SAME CALENDAR MONTH of the trailing-12 actuals
       × (1 + increase factor)   [PriorFinancials: Jan–Oct of this year,
       Nov–Dec of last year]; factors: admin 5%, maintenance/rehab 5%,
       reims/websites 5%, trash 7% (CPI), utilities per the Conservice
       forecast table, other income 0%
     • "October actual" lines (last actual month, flat): HAP, RE taxes, auto
       insurance, phones/cable/internet, models/admin/down units, write-offs,
       fire concession
     • GPR: last actual month × monthly % changes; LTL: last actual month,
       deepened by market-rent growth, burned off by lease expirations ×
       renewal % × burnoff %; vacancy: October % × GPR; delinquency / prior
       period collections: trailing-12 ratios
     • corporate rules: insurance $/unit, IT + legal + marketing allocations
       per unit, accounting / third-party billing from BudgetSuggestions,
       mgmt fee = Q4 actual % × income (ROUND to $1), interest + principal
       straight off the Debt Service amortization schedule
     • payroll from the regional payroll model (wages + the property's own
       burden ratios), special projects entered per site

   Troy's acquisition-tool upgrades layer on top where the data exists: GPR
   anchored to the rent roll, per-lease LTL burnoff, rent-roll charges × 12,
   and the row tools (WAVG / MROUND / T12-on-curve) with the property's own
   statement as the source. NOTHING ties automatically — the tie-out shows Δ
   vs trailing-12 / CY budget / 4-months-annualized, every tie is a button.
   Pure functions, unit-tested; no DB, no IO.
   ========================================================================== */
import {
  type CoaAccount, type BudgetLine, type BudgetInputs, type Months, type Driver, type UwSnapshotData,
  type Lease, type CompWeights, type BaselineShape, type T12Adjust, type Contract, type FeeSchedule, type AllocOut,
  zero12, r2, sum, rollup, spreadMonthly, rotate12, CURVES, WAGE_GLS, positionVacancyOf, ltlMonths, ltlModel, chargeGlMonthly,
  mergeFresh, overriddenWages, withoutHandVacancy, withHap, calMonthOf, calYearOf, daysInMonth, dateKey, leaseEndIndex, calendarSlice, foldCredits,
  shapeSmells, smoothShape, mroundKeep, ruleMround,
} from './domain.js';

/** Bump whenever a formula or default changes what a (re)calculation produces. A budget is
    stamped with it on every full build (budgets.calc_version); the editor flags a budget
    calculated on an older one, because stored lines only move on Recalc. Every bump adds its
    line at the top of ENGINE_CHANGES (a test holds the two together). */
export const ENGINE_VERSION = '2026-12-07a';

/** What each formula version changed, newest first, in plain words. The Recalc review lists the entries newer than the
    budget's own calc_version ("Formula updates since this budget was built"). Versions before 2026-11-12b carried no note. */
export const ENGINE_CHANGES: { v: string; what: string }[] = [
  { v: '2026-12-07a', what: "Management fee by quarterly return: the fee bills a month in arrears, so a quarter's tier starts the 2nd month after that quarter ends (Q2's return moves the fee from August, on July's income), as the first-year rate does at a new acquisition; January-April stay at the fee %" },
  { v: '2026-11-30b', what: "Management fee by quarterly return: a quarter's tier starts the month after that quarter ends (Q2's return moves the fee from July); January-March stay at the fee %, a Q4 return is next year's" },
  { v: '2026-11-30a', what: "Rounding: a formula set's rounding is at most $10 (no more $250), and rounded months keep the year on its growth (3% over the T12 lands at 3%, to the nearest $10)" },
  { v: '2026-11-25b', what: "Vacancy is a % of GPR + HAP (4994 + 4995 + 4996); that sum is the % row's base" },
  { v: '2026-11-25a', what: "Trash reimbursement never capped; typed recovery targets; the fee rate follows the income month; one-time spikes move the largest month only (row shapes keep their months); a row shape wins over a formula set's zero; collection fee without the delinquency chain; January GPR start; LTL as a % of GPR; fit toward flat; vacancy anchor switch" },
  { v: '2026-11-19e', what: "LTL market growth runs off the rent-roll GPR, not GPR net of HAP" },
  { v: '2026-11-19d', what: "5157 = move-ins × setup fee ($150) + VCR admin fees" },
  { v: '2026-11-19c', what: "Per-move-in income follows turnover from the T12" },
  { v: '2026-11-19b', what: "No T12 fit on a line that carries a contract" },
  { v: '2026-11-19a', what: "TPND review: utility cap on the gross bill at a split property; an annual bill on “last month” no longer drops; RE tax MF share shown" },
  { v: '2026-11-18e', what: "No curve or T12 fit ever on a corporate formula" },
  { v: '2026-11-18d', what: "November gift cards = $500 × allocated employees" },
  { v: '2026-11-18c', what: "Review-checklist defaults: one-time months, even bonus quarters, fixed fees, 5110 from the T12, gap fill" },
  { v: '2026-11-18b', what: "% increase over contract cost (contract %)" },
  { v: '2026-11-18a', what: "TPND split adds 6924; fee on combined TPND + TPNDC income; the final fee keeps the split" },
  { v: '2026-11-17b', what: "Gutter contracts bill in March and November" },
  { v: '2026-11-17a', what: "Another property's curve can shape any formula (applied again at the end of a build)" },
  { v: '2026-11-16e', what: "No $0 month on a recurring line (acquisitions); utility recovery capped by group" },
  { v: '2026-11-16d', what: "A vacancy % typed for a month overrides the formula" },
  { v: '2026-11-16c', what: "The % of income fee is rebuilt on the final prior-month income" },
  { v: '2026-11-16b', what: "A new acquisition's collection rate falls back to the T12 / plan when nothing has posted" },
  { v: '2026-11-16a', what: "A new acquisition's DQ defaults to the UW vacancy + DQ (Y1/Y2 by months) less vacancy" },
  { v: '2026-11-13g', what: "Taxes at least the T12 × 1.03, never down" },
  { v: '2026-11-13f', what: "A new acquisition's typed DQ / collection / recovery / fee % win" },
  { v: '2026-11-13e', what: "Pest fee per occupied unit (spec §5.2)" },
  { v: '2026-11-13d', what: "Months from another property's curve (shape from another GL); fee off the acquisition plan" },
  { v: '2026-11-13c', what: "RE tax from the bill inputs (spec §2), the accrual as the fallback" },
  { v: '2026-11-13b', what: "RE taxes from the current accrual; a formula set's growth % no longer pulls plan lines" },
  { v: '2026-11-13a', what: "New acquisitions' delinquency chain from the posted months" },
  { v: '2026-11-12h', what: "Fit to T12 / section picks work on plan-run acquisitions" },
  { v: '2026-11-12g', what: "Lines with a formula picked on the row are not laid over by the acquisition plan" },
  { v: '2026-11-12f', what: "An acquisition's rent-roll GPR / LTL keep their own months (steps)" },
  { v: '2026-11-12e', what: "Delinquency chain (PPC on DQ, recovery on 60-day uncollected, collection fee 50%); HAP back on 4995 / 4996" },
  { v: '2026-11-12d', what: "Acquisition levels move toward the pace since closing (fit); T12 fill follows the seller" },
  { v: '2026-11-12c', what: "HAP inside GPR (4994)" },
  { v: '2026-11-12b', what: "New acquisitions weighted Y1/Y2 by months, shaped by history" },
];

/** The formula updates a budget built on `calcVersion` has not had yet, newest first. `older` = it was built before the
    oldest note (or before versions were tracked), so there are earlier, unlisted changes too. */
export function changesSince(calcVersion: string | null | undefined): { list: { v: string; what: string }[]; older: boolean } {
  if (calcVersion === ENGINE_VERSION) return { list: [], older: false };
  const cv = String(calcVersion || '');
  const list = ENGINE_CHANGES.filter((c) => !cv || c.v > cv);
  const oldest = ENGINE_CHANGES[ENGINE_CHANGES.length - 1].v;
  return { list, older: !cv || cv < oldest };
}

/** Header label for a budget statement used as a reference column: a calendar year reads
    "2026 budget"; anything else names its real window ("budget Nov-25–Oct-26") — the Yardi
    template's budget covers the trailing-12 window, not a calendar year, and used to be
    labelled with the first year it touched ("2025 budget" on a 2027 budget). */
export function budgetRefLabel(period: string | null | undefined): string {
  const m = String(period || '').match(/([A-Za-z]{3})[a-z]*\s+(\d{4})\s*[-–]\s*([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) { const y = String(period || '').match(/\d{4}/); return y ? `${y[0]} budget` : 'CY budget'; }
  const [, m1, y1, m2, y2] = m;
  if (/^jan$/i.test(m1) && /^dec$/i.test(m2) && y1 === y2) return `${y1} budget`;
  return `budget ${m1}-${y1.slice(2)}–${m2}-${y2.slice(2)}`;
}

/** A budget statement that is the CALENDAR (fiscal) year `fy`: twelve columns Jan..Dec, all of that year (with no column
    years on file, a "Jan fy-Dec fy" period). The Summary's NOI vs the current-year budget reads this (Troy 2026-11-19:
    "based off of 2026 FY Budget, as opposed to T12 Nov '25 - Oct '26"), never a budget over the trailing-12 window. */
export function isFyBudgetStmt(d: StmtData | null | undefined, period: string | null | undefined, fy: number): boolean {
  if (!d) return false;
  const mc = d.monthCal || [], my = d.monthYear || [];
  if (mc.length === 12 && my.length === 12) return mc.every((m, i) => Number(m) === i + 1) && my.every((y) => Number(y) === fy);
  return budgetRefLabel(period) === `${fy} budget`;
}

/* ---------------- statements (own trailing-12 actuals / current budget) ---------------- */

export interface StmtRow { gl: string; name: string; months: number[]; total: number }
export interface StmtData { monthCal: number[]; monthYear?: number[]; rows: StmtRow[] }

/** Statement → calendar (Jan..Dec) series per GL. Columns may start at any
    month (Nov-24 … Oct-25): each lands on its calendar month. */
export function stmtCalendar(stmt: StmtData | null | undefined): Record<string, Months> {
  const out: Record<string, Months> = {};
  if (!stmt?.rows) return out;
  for (const r of stmt.rows) {
    const cal = zero12();
    (r.months || []).forEach((v, i) => { const c = ((stmt.monthCal?.[i] || i + 1) - 1 + 12) % 12; cal[c] = r2(cal[c] + (Number(v) || 0)); });
    if (cal.some((v) => v)) out[String(r.gl)] = cal;
  }
  return out;
}

/** The statement's LAST actual calendar month (1-12): the latest column by
    year+month. Defaults to October — the template's cut-off. */
export function stmtLastMonth(stmt: StmtData | null | undefined): number {
  if (!stmt?.monthCal?.length) return 10;
  // a calendar-year export (Jan–Dec 2026) carries EMPTY future columns —
  // the last actual month is the last column with anything posted
  const hasData = (i: number) => (stmt.rows || []).some((r) => Number(r.months?.[i]) || 0);
  let best = -1, bestCal = 10;
  stmt.monthCal.forEach((m, i) => {
    if (!hasData(i)) return;
    const key = (stmt.monthYear?.[i] || 0) * 12 + m;
    if (key > best) { best = key; bestCal = m; }
  });
  return bestCal;
}

/** The TRAILING TWELVE posted months across every actual statement on file for
    a property. A calendar-year 12 Month Statement exported in November has
    Jan–Oct posted and Nov–Dec empty: the last posted month sets the window
    (Nov last year … Oct this year) and the two prior-year months come from
    whichever other statement covers them (last year's export, the template's
    PriorFinancials). `missing` lists window months no statement covers — those
    stay zero and the UI says what to upload. The preferred statement wins
    where two cover the same month. */
export interface Trailing12 {
  cal: Record<string, Months>; lastMonth: number; lastYear: number; period: string;
  /** window months no statement covers (left zero) */
  missing: string[];
  /** window months with NO rent (pre-acquisition / not yet operating) — filled
      with each GL's average over the live months, so the T12 is annualized */
  dead: string[];
  /** months with operations in the window (12 when nothing is dead) */
  liveMonths: number;
  /** the first month(s) of operations after an acquisition, LEFT OUT of the history like the dead months */
  startup?: string[];
  /** months 2-3 of operations still in the history — start-up noise is likely; review them */
  early?: string[];
}
/** How many start-up months of a new acquisition are left out of its history by default. */
export const STARTUP_EXCLUDE_DEFAULT = 1;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* ONE PUBLISHED MONTH FOR EVERY PROPERTY (Troy 2026-12-02: "drop in a 1 month property comparison for all budgets and
   have the T12 for the specific month added in & replaced"): a property's Actual column of a one-period Property
   Comparison as a one-column actual statement (data.source 'month'). Same rows a 12 Month Statement keeps — the chart's
   detail GLs with something posted; the report's subtotals and accounts outside the chart are left out (counted back).
   trailing12 composes it with the other statements; composeT12 lets it win its month. Pure. */
export function monthStatement(rows: { gl: string; name: string; actual: Record<string, number> }[], code: string, calYear: number, calMonth: number, detail: Set<string>): { stmt: StmtData & { source: 'month' }; kept: number; outside: string[] } {
  const out: StmtRow[] = [];
  const outside: string[] = [];
  for (const r of rows) {
    const v = Math.round((Number(r.actual?.[code]) || 0) * 100) / 100;
    if (!v) continue;
    if (!detail.has(String(r.gl))) { if (!/^(total|net |sub-total)/i.test(String(r.name || '').trim()) && Number(r.gl) >= 4000) outside.push(String(r.gl)); continue; }
    out.push({ gl: String(r.gl), name: String(r.name || '').trim(), months: [v], total: v });
  }
  return { stmt: { monthCal: [calMonth], monthYear: [calYear], rows: out, source: 'month' }, kept: out.length, outside };
}

/* THE MONTH'S CHANGE ONLY (Troy 2026-12-02: "Make sure it is not overwriting any hard codes, flat rates, corp formulas, or
   items of that nature either"). A budget taking a new month gets, line by line, the difference the month makes — the
   budget rebuilt WITH it minus the budget rebuilt WITHOUT it — on top of what is saved; anything else a rebuild would
   bring (a roster or contract change since the last save) is not pulled in. Lines of these kinds keep their saved months
   even when the month would move them, and are reported back. Pure. */
const MONTH_KEEP: Record<string, string> = {
  manual: 'typed by hand', zero: 'set to zero', dropped: 'dropped line', review: 'review line', contract: 'contract',
  corpRate: 'corporate rate', suggested: 'corporate suggestion', debtService: 'debt service', interest: 'debt interest',
  flatFee: 'flat fee', perOccupiedUnit: 'rate per occupied unit', perUnitComp: 'per-unit rate', charges: 'rent-roll charges',
  yardiCsv: 'Yardi upload', payrollModel: 'payroll roster',
};
export function monthKeepReason(l: BudgetLine | null | undefined): string | null {
  if (!l) return null;
  const d: any = l.driver || {};
  if (l.override) return Array.isArray(d.hard) && d.hard.length ? 'hard-coded cells' : d.imported ? 'import revision' : 'typed by hand';
  if (d.imported) return 'import revision';
  if (MONTH_KEEP[d.method]) return MONTH_KEEP[d.method];
  if (d.rule === 'fixedAnnual') return 'fixed annual amount';
  if (d.reTax) return 'RE tax from the tax inputs';
  return null;
}
/* THE T12 REVIEW (Troy 2026-12-02: "review similar to the import function … flags each line in the budget that changes for
   review and apply"). The lines a newer T12 changes, GL by GL: `without` = the budget rebuilt on the T12 its lines use
   now, `withT12` = rebuilt on the newer one, `saved` = what the budget holds. A line moves when its months differ between
   the two builds (drift since the last save is not the T12's doing). Its own decision when its OWN GL's trailing-12 moved
   (calBefore vs calAfter); otherwise it `follows` — a fee, a % line or a chain that moves with the GLs accepted. A GL
   whose T12 moved but whose line did not, and that monthKeepReason names (hard codes, flat fees, corporate rates …), is
   listed as kept. Only a line whose year changes by MORE than `min` either way is listed (Troy 2026-12-02: "only flag
   items that change by over $1K either way"); the rest are counted in `small`, each with `follows` as a row has (Troy
   2026-12-02: "the items under $1K skipped on review should just be moved to New T12 by default": t12ReviewBuild moves
   the ones whose own T12 moved; a following one moves with them). Each row carries its GL's trailing-12 months on both T12s (calendar months, Jan = 0) for the
   row's dropdown. */
export const T12_REVIEW_MIN = 1000;
export type T12ReviewRow = { gl: string; from: number[]; to: number[]; t12From: number; t12To: number; t12FromM: number[]; t12ToM: number[]; follows: boolean };
export function t12ReviewRows(saved: BudgetLine[], without: BudgetLine[], withT12: BudgetLine[],
  calBefore: Record<string, Months> | null, calAfter: Record<string, Months> | null, opts: { min?: number } = {}): { rows: T12ReviewRow[]; kept: { gl: string; reason: string }[]; small: { gl: string; change: number; follows: boolean }[] } {
  const min = opts.min ?? T12_REVIEW_MIN;
  const S = new Map(saved.map((l) => [l.gl_code, l])), A = new Map(without.map((l) => [l.gl_code, l])), B = new Map(withT12.map((l) => [l.gl_code, l]));
  const mo = (m: ArrayLike<number> | undefined | null) => Array.from({ length: 12 }, (_, i) => r2(Number(m?.[i]) || 0));
  const own = (gl: string) => { const x = mo(calBefore?.[gl]), y = mo(calAfter?.[gl]); return x.some((v, i) => Math.abs(v - y[i]) >= 0.5); };
  const rows: T12ReviewRow[] = [], kept: { gl: string; reason: string }[] = [], small: { gl: string; change: number; follows: boolean }[] = [];
  for (const gl of [...new Set([...A.keys(), ...B.keys()])]) {
    const a = mo(A.get(gl)?.months), b = mo(B.get(gl)?.months);
    if (!b.some((v, i) => Math.abs(v - a[i]) >= 0.5)) {
      const why = own(gl) ? monthKeepReason(S.get(gl)) : null;
      if (why) kept.push({ gl, reason: why });
      continue;
    }
    const change = r2(sum(b as Months) - sum(a as Months));
    if (Math.abs(change) <= min) { small.push({ gl, change, follows: !own(gl) }); continue; }
    const tf = mo(calBefore?.[gl]), tt = mo(calAfter?.[gl]);
    rows.push({ gl, from: mo((S.get(gl) || A.get(gl))?.months), to: b, t12From: r2(sum(tf as Months)), t12To: r2(sum(tt as Months)), t12FromM: tf, t12ToM: tt, follows: !own(gl) });
  }
  return { rows, kept, small };
}

/* EACH GL'S T12 AND A NEW BASE WITHOUT A RECALC (Troy 2026-12-04: "I have complete budgets based on Nov financials ... the
   change we made recently which intended to allow for someone to change the labels is wrong by default, and correcting it
   forces an entire recalc that is changing finalized budgets"; "default should be Nov T12, not October. October will be
   one offs"). The lines are built on a base T12 end (`calc`, inputs.t12CalcThrough; none = the T12 shown, `used`) with
   single GLs on another end (`thr`, inputs.t12GlThrough). A GL's end is its own pick, else the base, never past the T12
   shown. rebaseT12 stores the same per-GL ends against another base: every GL keeps the end it is on (so nothing a
   rebuild makes moves), only the GLs off the new base are listed. Ends are 'YYYY-MM'. Pure. */
export type T12Picks = { calc?: string | null; thr?: Record<string, string> | null };
export function t12EndOf(gl: string, s: T12Picks, used: string): string {
  const e = (s.thr || {})[gl] || s.calc || used;
  return e < used ? e : used;
}
export function rebaseT12(gls: string[], s: T12Picks, oldUsed: string, newUsed: string, base: string | null): { t12CalcThrough: string | null; t12GlThrough: Record<string, string> | null } {
  const nb = base && base < newUsed ? base : newUsed;
  const thr: Record<string, string> = {};
  for (const gl of new Set(gls)) {
    const e = t12EndOf(gl, s, oldUsed);
    const e2 = e < newUsed ? e : newUsed;
    if (e2 !== nb) thr[gl] = e2;
  }
  return { t12CalcThrough: nb < newUsed ? nb : null, t12GlThrough: Object.keys(thr).length ? thr : null };
}
/** `through` (year*12 + month-1): columns after it are left out, so the window ends at the latest posted month on or
    before it — the budget's chosen T12 basis (Troy 2026-12-02: "regress back to Nov '25 … so that we can toggle where it
    is advantageous"). */
export const monthKey = (ym: string | null | undefined): number | null => {
  const m = String(ym || '').match(/^(\d{4})-(\d{1,2})$/);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};
export function trailing12(stmts: (StmtData | null | undefined)[], opts: { excludeStartup?: number; back?: number; through?: number | null } = {}): Trailing12 | null {
  const list = stmts.filter((s): s is StmtData => !!s?.rows?.length && !!s.monthCal?.length);
  if (!list.length) return null;
  // (year*12+month) → gl → value, first statement in the list wins
  const cell = new Map<number, Map<string, number>>();
  const covered = new Set<number>();
  let last = -1;
  list.forEach((s) => {
    // a statement covers every column up to its LAST POSTED one; empty columns
    // after that are the future (a Jan–Dec export pulled in November), empty
    // columns before it are covered months with nothing posted (pre-acquisition)
    let sLast = -1;
    s.monthCal.forEach((m, i) => {
      const y = s.monthYear?.[i];
      if (y && s.rows.some((r) => Number(r.months?.[i]) || 0)) sLast = Math.max(sLast, y * 12 + (m - 1));
    });
    s.monthCal.forEach((m, i) => {
      const y = s.monthYear?.[i];
      if (!y) return;                       // undated columns can't be placed in a window
      const key = y * 12 + (m - 1);
      if (key > sLast) return;             // an empty future column is not data
      if (opts.through != null && key > opts.through) return;   // after the chosen T12 end
      covered.add(key);
      if (key > last) last = key;
      if (!cell.has(key)) cell.set(key, new Map());
      const col = cell.get(key)!;
      for (const r of s.rows) { const gl = String(r.gl); if (!col.has(gl)) col.set(gl, Number(r.months?.[i]) || 0); }
    });
  });
  if (last < 0) {
    // no dated columns at all: fall back to the preferred statement's own calendar
    const s = list[0];
    return annualizeDead({ cal: stmtCalendar(s), lastMonth: stmtLastMonth(s), lastYear: 0, period: '', missing: [], dead: [], liveMonths: 12 }, 0, opts.excludeStartup);
  }
  // `back` > 0: the window that ended that many months BEFORE the last posted month (the
  // Summary tab's "Oct. / Nov. / Dec. T12 NOI Trend" columns). Only when every month of it is
  // on file — a partly covered earlier window is not reported.
  const back = Math.max(0, Math.round(opts.back || 0));
  if (back > 0) {
    last -= back;
    for (let k = last - 11; k <= last; k++) if (!cell.has(k)) return null;
  }
  const cal: Record<string, Months> = {};
  const missing: string[] = [];
  for (let k = last - 11; k <= last; k++) {
    const m = ((k % 12) + 12) % 12, y = Math.floor(k / 12);
    const col = cell.get(k);
    if (!col) { missing.push(`${MON[m]} ${y}`); continue; }
    for (const [gl, v] of col) { if (!cal[gl]) cal[gl] = zero12(); cal[gl][m] = r2(cal[gl][m] + v); }
  }
  for (const gl of Object.keys(cal)) if (!cal[gl].some((v) => v)) delete cal[gl];
  const first = last - 11;
  const period = `${MON[((first % 12) + 12) % 12]} ${Math.floor(first / 12)}-${MON[last % 12]} ${Math.floor(last / 12)}`;
  return annualizeDead({ cal, lastMonth: (last % 12) + 1, lastYear: Math.floor(last / 12), period, missing, dead: [], liveMonths: 12 }, first, opts.excludeStartup);
}

/** Troy (ECND, taken over Dec 2025): a window month with NO gross potential
    rent is a month the property was not operating — "same month last year"
    must not pull it. Each GL's dead months are filled with its average over the
    live months (so T12 totals are the live months annualized) and the months
    are named for the UI. Months nothing covers (`missing`) are left alone. */
function annualizeDead(t: Trailing12, firstKey: number, excludeStartup = STARTUP_EXCLUDE_DEFAULT): Trailing12 {
  const gpr = t.cal['4994'];
  if (!gpr || !gpr.some((v) => v)) return t;
  const missingIdx = new Set(t.missing.map((s) => MON.indexOf(s.slice(0, 3))));
  const deadIdx: number[] = [];
  for (let m = 0; m < 12; m++) if (!gpr[m] && !missingIdx.has(m)) deadIdx.push(m);
  if (!deadIdx.length) return t;
  const nameOf = (m: number): string => {
    let y = Math.floor(firstKey / 12);
    if (firstKey > 0) { for (let k = firstKey; k < firstKey + 12; k++) if (((k % 12) + 12) % 12 === m) { y = Math.floor(k / 12); break; } }
    return y ? `${MON[m]} ${y}` : MON[m];
  };
  /* START-UP MONTHS (Troy 2026-11-09: "for new acquisitions with only a partial year, we should
     be excluding the first month, and being very careful about the second and potentially even
     3rd month of ops"). When the window opens with pre-acquisition months, the live months in
     calendar order are months 1, 2, 3… of operations. The first `excludeStartup` of them
     (default 1: a partial month of rent, closing entries, catch-up bills) are LEFT OUT of the
     history exactly like the dead months; the ones still inside months 2-3 are named in
     `early` so the screen can say they are in and should be reviewed. At least two live months
     are always kept. */
  const startupIdx: number[] = [], earlyIdx: number[] = [];
  if (firstKey > 0) {
    const order = Array.from({ length: 12 }, (_, j) => (((firstKey + j) % 12) + 12) % 12);   // calendar index, oldest first
    const firstLivePos = order.findIndex((m) => !deadIdx.includes(m) && !missingIdx.has(m));
    const opensDead = firstLivePos > 0 && order.slice(0, firstLivePos).some((m) => deadIdx.includes(m));
    if (opensDead) {
      const ops = order.slice(firstLivePos).filter((m) => !deadIdx.includes(m) && !missingIdx.has(m));   // ops months 1..n
      const n = Math.max(0, Math.min(Math.round(excludeStartup) || 0, 3, ops.length - 2));
      startupIdx.push(...ops.slice(0, n));
      earlyIdx.push(...ops.slice(n, 3));                                 // months 2-3 of operations that remain in
    }
  }
  const out = new Set([...deadIdx, ...startupIdx]);                       // months filled with the average
  const live = 12 - out.size - missingIdx.size;
  if (live <= 0) return t;
  for (const gl of Object.keys(t.cal)) {
    const row = t.cal[gl];
    const liveSum = row.reduce((x, v, m) => (out.has(m) || missingIdx.has(m) ? x : x + v), 0);
    const avg = r2(liveSum / live);
    for (const m of out) row[m] = avg;
  }
  return { ...t, dead: deadIdx.map(nameOf), startup: startupIdx.map(nameOf), early: earlyIdx.map(nameOf), liveMonths: live, period: `${t.period} · ${live} mo annualized` };
}

/* THE FILLED T12 MONTHS OF A NEW ACQUISITION FOLLOW THE SELLER (Troy 2026-11-12: "T12 actuals on Bismarck and
   Jamestown still flat and confusing. Expenses are following a curve, but its extremely unclear why due to those flat
   T12 mock figures"). annualizeDead fills the months before ownership (and the start-up month) with each GL's live
   average — flat. Where the seller T12 is on file, those filled months take the seller's month-by-month pattern for
   the GL's category, at the same level: filled month = the GL's live average × seller[m] / the seller's average over
   the live months. Only the categories whose budget months follow history (ACQ_HISTORY_PCODES + R&M 13); rent,
   contra income, insurance, fee, taxes and payroll stay on the flat average, as their budgets do. Missed / catch-up
   billing in the seller's months is smoothed first. Live (posted) months never change. Pure. */
export const SELLER_FILL_PCODES = new Set(['4', '5', '9', '11', '12', '13']);
/** Accrual categories (insurance, RE / PP taxes) whose seller months go into the T12 as the seller's year spread evenly. */
export const SELLER_EVEN_PCODES = new Set(['6', '8']);
/* THE SELLER'S OWN DOLLARS (Troy 2026-11-12: "There are indeed T12 numbers that you very easily could make work very
   well. That is like the sole reason I gave you all of the UW workbooks - they have all of the prior year seller
   financials in there. You also have the prior year financials saved down already - that would be from the 2026
   budget, which is already tied out"). With `plan` (the 2026 acquisition budget's Year-1 total by GL, tied out to the
   UW) the filled months are the seller's ACTUAL dollars for the GL's category that month (the seller T12 saved with
   that budget, coded by category through the UW book), split over our GLs by the 2026 budget's mix IN THAT CALENDAR
   MONTH (so snow only takes R&M dollars in the months the 2026 budget has snow): filled month = seller[p][m] ×
   plan[gl][m] / plan[p][m]; a month the 2026 budget has nothing for the category uses its year mix. Every category the seller carried, any GL the 2026 budget has (posted or
   not). A category with no seller months, or no 2026 budget total, keeps the live average. Live months never move. */
export function sellerFillT12(cal: Record<string, Months>, filledIdx: number[], seller: Record<string, Months> | null | undefined, pcodeOf: (gl: string) => string,
  /** the 2026 acquisition budget by GL, CALENDAR months (Jan..Dec) */
  plan?: Record<string, Months> | null): { cal: Record<string, Months>; shaped: string[]; dollars?: boolean } {
  if (!seller || !filledIdx.length) return { cal, shaped: [] };
  if (plan && Object.keys(plan).length) {
    const catTot: Record<string, number> = {}; const catM: Record<string, Months> = {};
    for (const [gl, m] of Object.entries(plan)) {
      const p = pcodeOf(gl); if (!p) continue;
      const cm = (catM[p] = catM[p] || zero12());
      m.forEach((v, i) => { cm[i] += Number(v) || 0; });
      catTot[p] = (catTot[p] || 0) + m.reduce((a, v) => a + (Number(v) || 0), 0);
    }
    const usable = (p: string) => !!p && !!seller[p] && seller[p].some((v) => v) && Math.abs(catTot[p] || 0) > 0.5;
    const out: Record<string, Months> = {}; const shaped = new Set<string>();
    const gls = new Set([...Object.keys(cal), ...Object.keys(plan).filter((gl) => usable(pcodeOf(gl)))]);
    for (const gl of gls) {
      const p = pcodeOf(gl);
      const row = cal[gl] ? ([...cal[gl]] as Months) : zero12();
      if (usable(p)) {
        const pm = plan[gl] || zero12();
        const yearShare = pm.reduce((a, v) => a + (Number(v) || 0), 0) / catTot[p];
        // insurance and taxes are accruals: the seller's year spread evenly (its true-ups are not a monthly pattern —
        // CWND's seller booked −45,255 of taxes in one December; Troy 2026-11-13)
        const evenly = SELLER_EVEN_PCODES.has(p) ? seller[p].reduce((a, v) => a + (Number(v) || 0), 0) / 12 : null;
        for (const m of filledIdx) {
          const share = Math.abs(catM[p][m]) > 0.5 ? (Number(pm[m]) || 0) / catM[p][m] : yearShare;
          row[m] = r2(evenly != null ? evenly * yearShare : (seller[p][m] || 0) * share);
        }
        shaped.add(p);
      }
      if (row.some((v) => v)) out[gl] = row;
    }
    return { cal: out, shaped: [...shaped], dollars: true };
  }
  const filled = new Set(filledIdx);
  const liveIdx = [...Array(12).keys()].filter((m) => !filled.has(m));
  if (!liveIdx.length) return { cal, shaped: [] };
  const shapeOf = new Map<string, Months | null>();
  const shapeFor = (p: string): Months | null => {
    if (shapeOf.has(p)) return shapeOf.get(p)!;
    const raw = seller[p];
    let w: Months | null = null;
    if (raw && SELLER_FILL_PCODES.has(p)) {
      const sg = Math.sign(raw.reduce((a, v) => a + v, 0));
      const pos = raw.map((v) => Math.max(0, v * sg)) as Months;
      if (sg && pos.some((v) => v > 0)) w = shapeSmells(pos) ? smoothShape(pos) : pos;
    }
    shapeOf.set(p, w); return w;
  };
  const out: Record<string, Months> = {}; const shaped = new Set<string>();
  for (const [gl, row] of Object.entries(cal)) {
    const p = pcodeOf(gl); const w = p ? shapeFor(p) : null;
    const liveW = w ? liveIdx.reduce((a, m) => a + w[m], 0) / liveIdx.length : 0;
    if (!w || !(liveW > 0)) { out[gl] = row; continue; }
    const liveAvg = liveIdx.reduce((a, m) => a + (row[m] || 0), 0) / liveIdx.length;
    const r = [...row] as Months;
    for (const m of filledIdx) r[m] = r2(liveAvg * (w[m] / liveW));
    out[gl] = r; shaped.add(p);
  }
  return { cal: out, shaped: [...shaped] };
}

/** "N months annualized" off a trailing-12 calendar: the last n months ending at lastMonth × 12/n. */
export function annualizedFromCal(cal: Record<string, Months>, lastMonth: number, n = 4): Record<string, number> {
  const out: Record<string, number> = {};
  const idx = Array.from({ length: n }, (_, j) => (((lastMonth - 1 - j) % 12) + 12) % 12);
  for (const [gl, m] of Object.entries(cal)) {
    const v = idx.reduce((a, i) => a + (m[i] || 0), 0) * (12 / n);
    if (v) out[gl] = r2(v);
  }
  return out;
}

/** "N months annualized": the last `n` statement columns × (12/n), per GL. */
export function stmtAnnualized(stmt: StmtData | null | undefined, n = 4): Record<string, number> {
  const out: Record<string, number> = {};
  if (!stmt?.rows?.length) return out;
  const idx = stmt.monthCal.map((m, i) => ({ i, key: (stmt.monthYear?.[i] || 0) * 12 + m })).sort((a, b) => a.key - b.key).slice(-n).map((x) => x.i);
  if (!idx.length) return out;
  for (const r of stmt.rows) {
    const v = idx.reduce((a, i) => a + (Number(r.months[i]) || 0), 0) * (12 / idx.length);
    if (v) out[String(r.gl)] = r2(v);
  }
  return out;
}

/** Reference totals — the annual budget's "UW": category totals by pcode from
    the statement's DETAIL lines, EGI/TOE/NOI as the same category sums the
    tie-out uses, and the actual vacancy % so the vacancy split compares
    like-for-like. */
export function refFromCalendar(coaList: CoaAccount[], cal: Record<string, Months | number>, units: number, label = ''): UwSnapshotData {
  const coa = new Map(coaList.map((a) => [a.code, a]));
  const y1: Record<string, number> = {};
  const tot = (v: Months | number): number => (Array.isArray(v) ? sum(v) : r2(v));
  for (const [gl, m] of Object.entries(cal)) {
    const a = coa.get(gl);
    if (!a || a.kind !== 'detail' || !a.pcode) continue;
    y1[a.pcode] = r2((y1[a.pcode] || 0) + tot(m));
  }
  const pick = (ps: string[]) => ps.reduce((a, p) => r2(a + (y1[p] || 0)), 0);
  const egi = pick(['1', 'loss', '2', '3', '4', '5']);
  const toe = pick(['6', '7', '8', '9', '10', '11', '12', '13', '14']);
  const gpr = y1['1'] || 0;
  const vac = cal['5031'] != null ? tot(cal['5031']) : 0;
  return { sheetName: label, units, y1, egi, toe, noi: r2(egi - toe), assumptions: { vacancyPct: gpr ? Math.round((Math.abs(vac) / gpr) * 10000) / 10000 : 0 } };
}

/** Annual $ per GL + every Monarch total row, for a reference column. */
export function refColumn(cal: Record<string, Months | number>): { byGl: Record<string, number>; totals: Record<string, number> } {
  const byGl: Record<string, number> = {};
  const monthsMap = new Map<string, Months>();
  for (const [gl, v] of Object.entries(cal)) {
    const m = Array.isArray(v) ? v : (Array(12).fill(r2(v / 12)) as Months);
    byGl[gl] = Array.isArray(v) ? sum(v) : r2(v);
    monthsMap.set(gl, m);
  }
  const totals: Record<string, number> = {};
  for (const [code, m] of rollup(monthsMap)) totals[code] = sum(m);
  return { byGl, totals };
}

/* ---------------- the Summary panel (Troy 2026-11-10) ----------------
   One column of the budget-comps summary Troy keeps in Excel ("Minot Avg." / the per-property
   sheets of "Minot 2025 Budget Comps"): the Monarch total rows it lists, in its order.
   `tot` reads a Monarch TOTAL row (5070, 6170…), `gl` a single GL. Pure. */
export interface SummaryCol {
  rental: number; other: number; income: number;
  fixedLess: number; tax: number; fee: number; admin: number; payroll: number; marketing: number; utilities: number;
  inHouse: number; exterior: number; contract: number; rehab: number; expense: number;
  noi: number; interest: number; mtg1: number; mtg2: number; cashFlow: number;
}
export function summaryColumn(tot: (code: string) => number, gl: (code: string) => number): SummaryCol {
  const n = (v: number) => r2(Number(v) || 0);
  const rental = n(tot('5070')), other = n(tot('5190'));
  const tax = n(gl('6116')), fee = n(gl('6112'));
  const fixedLess = n(tot('6170') - tax - fee);                  // "Fixed Admin Less RE TAXES & MGMT FEE"
  const admin = n(tot('6370') + tot('6399'));                    // admin + corporate events, as the workbook adds them
  const payroll = n(tot('6470')), marketing = n(tot('6570')), utilities = n(tot('6670'));
  const inHouse = n(tot('6770')), exterior = n(tot('6870')), contract = n(tot('6970')), rehab = n(tot('7070'));
  const income = n(rental + other);
  const expense = n(fixedLess + tax + fee + admin + payroll + marketing + utilities + inHouse + exterior + contract + rehab);
  const noi = n(income - expense);
  const interest = n(gl('7300'));
  const mtg1 = -Math.abs(n(gl('3080'))), mtg2 = -Math.abs(n(gl('3090')));   // principal reduces cash flow
  return { rental, other, income, fixedLess, tax, fee, admin, payroll, marketing, utilities, inHouse, exterior, contract, rehab, expense, noi, interest, mtg1, mtg2, cashFlow: n(noi - interest + mtg1 + mtg2) };
}
/** The GLs the dashboard's NOI x-Fix holds at the T12: RE tax and the fee, no insurance (Troy 2026-12-02: "Adjust x fix
    so that it no longer includes insurance") — the box "NOI Growth Excluding RE Tax & MGMT FEE (T12)" */
export const NOI_XFIX_GLS = ['6112', '6116'] as const;
/** Add summary columns (a region's "Avg." sheet is the sum of its properties). */
export function sumSummaryCols(cols: (SummaryCol | null | undefined)[]): SummaryCol | null {
  const list = cols.filter((c): c is SummaryCol => !!c);
  if (!list.length) return null;
  const out = {} as any;
  for (const k of Object.keys(list[0]) as (keyof SummaryCol)[]) out[k] = r2(list.reduce((a, c) => a + (c[k] || 0), 0));
  return out as SummaryCol;
}
/** Default column headers for the summary, from the trailing-12 window's last month: "Oct. 26 T12", "Oct. T4 Ann." */
export function summaryLabels(lastMonth: number | null | undefined, lastYear: number | null | undefined, typed?: { t12?: string; t4?: string; draft?: string } | null, t4n = 4): { t12: string; t4: string; draft: string } {
  const mon = lastMonth ? MON[(lastMonth - 1 + 12) % 12] : '';
  const yy = lastYear ? String(lastYear).slice(2) : '';
  return {
    t12: typed?.t12 || (mon ? `${mon}. ${yy} T12`.replace('  ', ' ') : 'T12'),
    // a new acquisition's column is a T3 (the closing month left out): "Nov. T3 Ann."
    t4: typed?.t4 || (mon ? `${mon}. T${t4n} Ann.` : `T${t4n} Ann.`),
    draft: typed?.draft || 'Draft #1',
  };
}

/* ---------------- the Yardi budget template (everything but payroll) ---------------- */

export interface TemplateData {
  code: string; name: string; units: number; capital: number;
  acquisitionDate: string | null; budgetYear: number;
  lastActual: { year: number; month: number };          // Budget Worksheet N1 — the last actual month
  /** calendar month → the year the template's "PY actual" comes from (E1..P1) */
  pyYears: number[];
  debt: { interest: Months; principal: Months; principalGl: string; loans: string[];
    /** principal by the GL each loan books to (BookToGl): a 2nd mortgage on 3090 beside the 1st on 3080 (Kara Garrison 2026-11-24) */
    principalByGl?: Record<string, Months> };
  mgmtFee: { actualPct: number | null; actualFee: number; actualIncome: number; matrix: Record<string, number>; override: number | null; notes: string };
  utilForecast: Record<string, Months>;                 // gl → % change per budget month
  suggestions: Record<string, Months>;                  // gl → $ per budget month
  suggestionNotes: Record<string, string[]>;
  leaseGoals: Months; leaseExpirations: Months;
  renewalPct: number | null; burnoffRenew: number | null; burnoffNew: number | null;
  gprPct: Months;                                       // "ENTER % CHANGE FOR GPR" row
  vacancyPct: number | null; delinqPct: number | null; priorPeriodPct: number | null;
  distHist: { date: string; type: string; pct: number; amount: number }[];
  mortgage: { loanCode: string; lender: string; program: string; origBal: number; rate: number; ioEnd: string | null; dueDate: string | null; amortYears: number | null }[];
  softwareFixedMo: number | null;                       // 6331 fixed monthly cost: column D of the row (2027 template, 0 = actuals) or "$275/month" in the note (2026)
  /** prior-year move-outs by calendar month (2027 template's MoveOuts sheet): scheduled = 60+ days'
      notice, unscheduled = under 60 days, month-to-month, skips and evictions */
  moveOuts: { scheduled: Months; unscheduled: Months } | null;
  /** last year's VCR admin fees (2027 template's VcrAdmin sheet): count by calendar month, the current fee, the cap
      (null = none). Absent on templates pulled before the final 2027 release. */
  vcrAdmin?: { counts: Months; fee: number; cap: number | null } | null;
}

/* ---------------- template rules ---------------- */

/** Corporate per-unit / flat monthly rates (the 2026 template's constants). */
export const CORP_RATES: Record<string, { perUnitYr?: number; flatMo?: number; label: string }> = {
  '6108': { perUnitYr: 285, label: 'Insurance — corporate $285/unit/yr' },
  '6310': { perUnitYr: r2(9.18 + 16.55 + 11.17 + 6.24), flatMo: 390 + 93, label: 'IT $390/mo + $93/mo + $43.14/unit/yr corporate allocations' },
  '6320': { perUnitYr: 7.86, label: 'Legal department $7.86/unit/yr' },
  '6560': { perUnitYr: r2(18.87 + 5.89), label: 'Marketing salary allocations $24.76/unit/yr' },
};
/** 2027 changes to the corporate rates. Payroll Budget Workbook 2027 rev2 (Seth Russell,
    2026-11-09): 6451 is folded into 6310 "with the updated figures" — the paste-table row is
    units × (11.61 + 24.17 + 11.81 + 6.51 + 4.07) / 12 + 420 + 93. */
export const CORP_RATES_2027: typeof CORP_RATES = {
  // Blanket insurance for the 2026-27 policy year (Nov 2026 - Oct 2027) is $275/door, down from
  // $285 (KB Sources/2027 Budget notes A1 Insurance, "[Stated - Insurance & Claims notes, as of
  // 2026-11-06]"). The 11/1/2027 renewal is not priced yet, so Nov-Dec carry the same rate.
  '6108': { perUnitYr: 275, label: 'Insurance — blanket $275/unit/yr (2026-27 policy year; Nov–Dec 2027 renewal not priced)' },
  '6310': { perUnitYr: r2(11.61 + 24.17 + 11.81 + 6.51 + 4.07), flatMo: 420 + 93, label: 'IT $420/mo + $93/mo + $58.17/unit/yr corporate allocations (2027 workbook rev2)' },
};
/** The corporate rates in force for a budget year: the 2026 constants, with the 2027
    release's changes from 2027 on. Earlier budgets keep the rates they were built on. */
export function corpRatesFor(year: number): typeof CORP_RATES {
  return Number(year) >= 2027 ? { ...CORP_RATES, ...CORP_RATES_2027 } : { ...CORP_RATES };
}
/** "Default is October actuals": the last actual month, flat for 12. */
export const LAST_MONTH_FLAT_GLS = new Set(['4995', '4996', '5018', '5020', '5021', '5023', '5024', '5025', '5028', '5032', '5033', '5034', '5040', '6104', '6601', '6602', '6616', '6617', '6618', '6619', '6630']);
/** A known ANNUAL amount budgeted flat — real estate taxes. The template's "October
    actual × 12" put clnd's 2026 taxes at 407k against a 471k trailing-12 and the 517k
    accounting loaded (one accrual true-up month set the year). Default = trailing-12
    total ÷ 12, no $1,000 threshold; the RMC's typed annual (rule `fixedAnnual`) is a
    property decision, so it lands here too. */
export const FIXED_ANNUAL_GLS = new Set(['6116']);
/** Payroll lines that are NOT a % of wages: the last actual month carried flat
    (Troy 2026-11-09: employee rent is what it is, not a ratio). A row's shape
    menu can do the same for any other payroll line. */
export const BURDEN_LAST_GLS = new Set(['6413']);
/** Sites that bill residents an in-house flat utility fee per occupied unit (Troy 2026-11-09,
    default on): BCND always; PHND and FHND since fall 2026 (off Conservice RUBS). A budget's
    utilities.billing, when set, wins. */
export const FLAT_FEE_PROPERTIES = new Set(['bcnd', 'phnd', 'fhnd']);
export function flatFeeBilling(inputs: { utilities?: { billing?: string } } | null | undefined, propertyCode: string | null | undefined): boolean {
  const b = inputs?.utilities?.billing;
  return b ? b === 'flat' : FLAT_FEE_PROPERTIES.has(String(propertyCode || '').toLowerCase());
}
/** A `last`-shape line whose last actual month is this far off its trailing-12 average
    gets `driver.lastDev` so the chip can warn (one odd month is setting the year). */
export const LAST_DEV_WARN = 0.25;
/** Real estate taxes grow 3% a year unless a % is typed on the row, the section or the category. */
export const RE_TAX_DEFAULT_PCT = 0.03;
/* RE TAXES FROM THE CURRENT ACCRUAL (Troy 2026-11-13: "revisit taxes as a whole for all formats. Cottonwood taxes are
   beyond fucked"). Taxes post as a flat monthly accrual that steps up once a year when the new bill is known, plus the
   odd true-up month (CWND's seller booked −45,255 in December). The trailing-12 total mixes last year's rate into the
   base (WYND accrues 41,728 now against a T12 of 446k; CLND 42,020 against 488k) and a true-up wrecks it. The current
   accrual = the most recent posted month that equals the month before it (within 1%) — a one-off month is skipped. The
   budget = that × (1 + the RE tax %) every month. No two equal months in the window: null (the T12 ÷ 12 stays). */
/* RE TAX FROM THE BILL (change spec 2026-11-13 §2, Troy: "Taxes are budgeted as accurately as possible, and when two
   methods disagree, the more conservative (higher) one wins"). The budget year is the tax year (2027 budget = the bill
   paid Feb 2028). g = 3% (ND HB 1176 caps local levy growth at 3%); the 5% early-pay discount is on ad valorem only.
     A = Riley's estimate for the year before (bill2025 after discount × value2026 / value2025) × (1 + g)
     sale not yet on the roll in value2026: B = (marketValue × 0.905 × the 2025 ad valorem rate × 0.95 + specials) × (1 + g);
       tax = max(A, B)
     an MF / commercial split (TPND): × the MF share
     ND East (plan-run acquisitions): the UW book's Taxes tab, Ryan PP, Year 2 (the sale is already in that number)
   Monthly = tax ÷ 12, flat. Inputs: Riley's RMC 06.07.2026 ND Tax Analysis (Summary P / H / I / R / AD, Parcels) and the
   06.30.2026 UW books. Without inputs the accrual rule stays (taxYearBase) and the line says so. */
export interface ReTaxInputs {
  /** the tax year these inputs price (= the budget year) */
  year: number;
  value2025?: number; value2026?: number;
  /** the 2025 bill after the early-pay discount */
  bill2025?: number;
  /** Riley's estimate for the year before the budget year (bill2025 × value2026 / value2025 when not given) */
  riley2026?: number;
  /** the sale is already on the roll behind value2026 (no reassessment branch) */
  saleOnRoll: boolean;
  marketValue?: number;
  /** Σ ad valorem tax 2025 ÷ Σ value 2025 (PRE-discount) */
  adValRate2025?: number;
  specials2025?: number;
  /** a property with an MF / commercial split budgets only the MF share (TPND) */
  mfShare?: number;
  /** a plan-run acquisition: the UW book's Taxes tab, Ryan PP, Year 2 */
  uwY2?: number;
  /** stored, NOT applied (BLOCKED, Troy): the county reassessing the sale on the next roll */
  stress?: number;
  g?: number; reassessRatio?: number; discount?: number;
  source?: string;
}
export const RE_TAX_G = 0.03, RE_TAX_REASSESS = 0.905, RE_TAX_DISCOUNT = 0.05;
/** The 2027 inputs (spec §2 table; values are public assessments and bills). A budget's own `inputs.reTax` wins. */
export const RE_TAX_INPUTS: Record<string, ReTaxInputs> = {
  clnd: { year: 2027, value2025: 32143000, value2026: 34210000, bill2025: 489558, riley2026: 521039, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis' },
  spnd: { year: 2027, value2025: 13035000, value2026: 13740000, bill2025: 213825, riley2026: 225389, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis' },
  tcnd: { year: 2027, value2025: 10922000, value2026: 11789000, bill2025: 166212, riley2026: 179406, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis' },
  tpnd: { year: 2027, value2025: 17009000, value2026: 17184000, bill2025: 258844, riley2026: 261507, saleOnRoll: true, mfShare: 157006 / 266609, source: 'RMC 06.07.2026 ND Tax Analysis (whole property; MF share 157,006 / 266,609)' },
  wynd: { year: 2027, value2025: 24384000, value2026: 32168000, bill2025: 386201, riley2026: 509486, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis' },
  bcnd: { year: 2027, value2025: 35002580, value2026: 37169520, bill2025: 457128, riley2026: 485428, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis' },
  ecnd: { year: 2027, value2025: 23503030, value2026: 18281600, bill2025: 245785, riley2026: 191161, saleOnRoll: true, source: 'RMC 06.07.2026 ND Tax Analysis (value2026 per Williams iTax 11/13)' },
  fhnd: { year: 2027, value2025: 30135760, value2026: 33517240, bill2025: 292891, riley2026: 325756, saleOnRoll: false, marketValue: 38750000, adValRate2025: 302504 / 30135760, specials2025: 5513, source: 'RMC 06.07.2026 ND Tax Analysis (closed 4/16/2026, not on the 2026 roll)' },
  phnd: { year: 2027, value2025: 15131240, value2026: 13868930, bill2025: 133800, riley2026: 122638, saleOnRoll: false, marketValue: 21750000, adValRate2025: 140842 / 15131240, specials2025: 0, source: 'RMC 06.07.2026 ND Tax Analysis (closed 4/16/2026, not on the 2026 roll)' },
  cwnd: { year: 2027, saleOnRoll: true, uwY2: 417083, stress: 509645, source: 'Bismarck UW (AGM) BOOK MODEL 06.30.2026, Taxes tab, Ryan PP Year 2' },
  lhnd: { year: 2027, saleOnRoll: true, uwY2: 218612, stress: 231980, source: 'Bismarck UW (AGM) BOOK MODEL 06.30.2026, Taxes tab, Ryan PP Year 2' },
  drnd: { year: 2027, saleOnRoll: true, uwY2: 336259, stress: 450929, source: 'Jamestown UW (AGM) BOOK MODEL 06.30.2026, Taxes tab, Ryan PP Year 2' },
};
/** The budget year's RE tax from the inputs (spec §2), or null when they cannot price it. */
export function reTaxFromInputs(t: ReTaxInputs | null | undefined): { tax: number; branch: 'A' | 'B' | 'UW'; a: number | null; b: number | null } | null {
  if (!t) return null;
  if (t.uwY2 && t.uwY2 > 0) return { tax: r2(t.uwY2), branch: 'UW', a: null, b: null };
  const g = t.g ?? RE_TAX_G;
  const riley = t.riley2026 ?? (t.bill2025 && t.value2025 && t.value2026 ? t.bill2025 * (t.value2026 / t.value2025) : null);
  if (!(riley && riley > 0)) return null;
  const a = riley * (1 + g);
  let b: number | null = null;
  if (!t.saleOnRoll && t.marketValue && t.adValRate2025) {
    b = (t.marketValue * (t.reassessRatio ?? RE_TAX_REASSESS) * t.adValRate2025 * (1 - (t.discount ?? RE_TAX_DISCOUNT)) + (t.specials2025 || 0)) * (1 + g);
  }
  let tax = b != null && b > a ? b : a;
  const share = t.mfShare && t.mfShare > 0 && t.mfShare < 1 ? t.mfShare : null;
  if (share) tax *= share;
  // the MF share rides along so the label can say A / B are the whole property's (TPND: 58.89%, the rest is TPNDC's)
  return { tax: r2(tax), branch: b != null && b > a ? 'B' : 'A', a: r2(a), b: b == null ? null : r2(b), ...(share ? { mfShare: Math.round(share * 10000) / 10000 } : {}) };
}
/** This year's RE tax cost (checked across all 17 sites, Troy 2026-11-13: "Check on multiple sites, not just one"):
    the months posted so far this calendar year (Jan..lastMonth of the trailing-12) plus the rest of the year at the
    current accrual. Same as accrual × 12 where the rate stepped in January (CLND, TPND, TCND, SPND, the KC sites); where
    it stepped mid-year it keeps what was booked before (WYND: Jan–Mar 33,149, Apr–Oct 41,728 a catch-up rate → 474,999,
    not 500,736). `ownedAll` false (a new acquisition: Jan..lastMonth includes the seller's months) = accrual × 12. */
export function taxYearBase(cal: Months, lastMonth: number, accrual: number, ownedAll: boolean): number {
  if (!ownedAll) return r2(accrual * 12);
  let ytd = 0;
  for (let i = 0; i < lastMonth; i++) { const v = Number(cal[i]) || 0; if (!(v > 0)) return r2(accrual * 12); ytd += v; }
  return r2(ytd + (12 - lastMonth) * accrual);
}
export function taxAccrual(cal: Months | null | undefined, lastMonth: number): number | null {
  if (!cal) return null;
  for (let k = 0; k < 11; k++) {
    const i = (((lastMonth - 1 - k) % 12) + 12) % 12, j = (i + 11) % 12;
    const a = Number(cal[i]) || 0, b = Number(cal[j]) || 0;
    if (a > 0 && b > 0 && Math.abs(a - b) <= 0.01 * a) return r2(a);
  }
  return null;
}
/* TAXES NEVER GO DOWN (Troy 2026-11-13: "Taxes should have a minimum 3% increase over T12. It should never decrease."):
   every tax line (6113 personal property, 6116 real estate, 6117 franchise) budgets at least its trailing-12 x 1.03,
   whatever built it (the bill, the accrual, the acquisition plan, a row formula). A line under the floor is scaled up to
   it, its monthly pattern kept (a flat line stays flat), months rounded UP to the line's MROUND so the year never lands
   under. Hand-typed (locked) lines are never moved. No trailing-12 (or a net credit) = no floor. Pure. */
export const TAX_FLOOR_PCT = 0.03;
export const TAX_FLOOR_GLS = new Set(['6113', '6116', '6117']);
export function taxFloor(lines: BudgetLine[], t12: Record<string, Months> | null | undefined, pct = TAX_FLOOR_PCT): BudgetLine[] {
  return lines.map((l) => {
    if (!TAX_FLOOR_GLS.has(l.gl_code)) return l;
    const d = (l.driver || {}) as any;
    const { taxFloor: _old, ...d0 } = d;
    const clean = _old ? { ...l, driver: d0 as Driver } : l;
    if (l.override) return clean;
    const t = sum((t12?.[l.gl_code] || zero12()) as Months);
    if (!(t > 0)) return clean;
    const floor = r2(t * (1 + pct));
    const cur = sum(l.months);
    if (cur >= floor - 0.005) return clean;
    const mult = Number(l.round) || Number(d.mult) || 0;
    const up = (v: number) => (mult > 0 ? Math.ceil(v / mult - 1e-9) * mult : Math.ceil(v * 100 - 1e-6) / 100);
    const raw = cur > 0 ? l.months.map((v) => (v * floor) / cur) : Array(12).fill(floor / 12);
    return { ...l, months: raw.map((v) => r2(up(v)) || 0) as Months, driver: { ...d0, taxFloor: { t12: r2(t), floor, was: r2(cur), pct } } as Driver };
  });
}
/** Per-GL increase factors the template hard-codes. */
export const TEMPLATE_GL_PCT: Record<string, number> = {
  '5158': 0.05, '5167': 0.05, '5169': 0.05, '5170': 0.05, '5171': 0.05, '5172': 0.05, '5174': 0.05,
  '6550': 0.05, '6555': 0.05, '6620': 0.07, '6621': 0.07, '6665': 0, '5178': 0, '5180': 0,
  // REAL ESTATE TAXES (Troy 2026-11-10: "3% growth by default on RE taxes. It should not be $0")
  '6116': RE_TAX_DEFAULT_PCT,
};
/** Per-category increase factors (template defaults; '*' for the rest). */
export const TEMPLATE_CAT_PCT: Record<string, number> = { '1': 0, loss: 0, '2': 0, '3': 0, '4': 0, '5': 0, '6': 0, '7': 0, '8': 0, '9': 0.05, '10': 0, '11': 0, '12': 0, '13': 0.05, '14': 0.05, '*': 0 };
/** Turnover-driven income: $ per NEW MOVE-IN (expirations × (1 − renewal %)). */
export const TURN_GLS: Record<string, string> = { '5105': 'application fees', '5152': 'deposit forfeitures', '5157': 'move-in admin fees' };
/** 5157 non-refundable admin fee (Troy 2026-11-19): the move-in setup fee charged on each new move-in, unless typed. */
export const ADMIN_FEE_GL = '5157';
export const ADMIN_SETUP_FEE_DEFAULT = 150;
/** Trailing-12 total / 12 flat (template: only when the T12 exceeds $1,000). */
export const FLAT_T12_GLS = new Set(['5135', '5151']);
/** Turn-related expense lines (Troy 2026-11-04): paint, carpet, blinds, locks, appliances,
    cleaning — budgeted on the lease-expiration curve with a ONE-MONTH lag for invoice
    processing (shape 'turns'), whenever the budget has expirations. */
export const TURN_EXPENSE_GLS = new Set(['6702', '6704', '6706', '6726', '6728', '6905', '6908', '6912', '6926', '7002', '7006', '7010', '7015']);
/** The expirations curve shifted one month forward: a lease ending in month i is a turn
    invoice in month i+1 (December's roll into January). */
export function lagMonths(m: Months, lag = 1): Months { return m.map((_, i) => m[(i - lag + 12) % 12]) as Months; }
/** Vacancy % by month (Troy 2026-11-09). The input is the ANNUAL AVERAGE; where it lands is a
    CARRY-OVER model, not a 1:1 copy of the expiration curve (first cut — "very extreme"):

      vacancy[m] = vacancy[m-1] x carry[m]  +  k x move-outs[m]

    - move-outs[m] = lease expirations of the month before (a lease ending in June is a vacant
      unit in July — the same one-month lag the turn costs use);
    - carry[m] (VACANCY_CARRY) = the share of last month's vacancy still vacant: units do not
      fill at once, so a heavy stretch compounds and spreads into the following months, and
      winter fills slowest (Q4 runs heavy, Q1 eases off instead of dropping);
    - the chain STARTS at the last actual month's vacancy % and runs forward through the months
      before the budget year ("if we just posted 23K, we are not at 7K by January");
    - k is solved so the GPR-weighted average of the year is exactly the input average.

    `weight` blends the curve with the flat average (1 = the curve, 0 = flat). Twelve DIFFERENT
    typed values are a by-month entry and are used as they are. With no expirations on file, or
    a partial schedule (fewer than nine months), the average applies flat. Calendar-year budgets. */
export const VACANCY_MIN_EXP_MONTHS = 9;
/** Share of a month's vacancy that is still vacant the next month, by CALENDAR month:
    winter (Nov–Feb) fills slowest, summer (May–Aug) fastest. Judgment values — tune here. */
export const VACANCY_CARRY: number[] = [0.85, 0.85, 0.75, 0.75, 0.65, 0.65, 0.65, 0.65, 0.75, 0.75, 0.85, 0.85];
export function vacancyByMonth(
  pcts: number[] | undefined | null, exp: Months, gpr: Months, weight = 1,
  opts: { startPct?: number | null; lastMonth?: number | null } = {}
): { pcts: Months; avg: number; shaped: 'expirations' | 'typed' | 'flat'; startPct?: number | null } {
  const p = Array.from({ length: 12 }, (_, i) => Number(pcts?.[i]) || 0) as Months;
  const avg = p[0];
  const gSum = sum(gpr);
  const wmean = (v: number[]) => (gSum ? v.reduce((a, x, i) => a + x * gpr[i], 0) / gSum : v.reduce((a, x) => a + x, 0) / 12);
  if (p.some((v) => Math.abs(v - avg) > 1e-9)) return { pcts: p, avg: wmean(p), shaped: 'typed' };
  const w = Math.min(1, Math.max(0, Number.isFinite(weight) ? weight : 1));
  const out = lagMonths(exp, 1);                                   // move-outs landing in each calendar month
  if (!avg || !w || !out.some((v) => v > 0) || out.filter((v) => v > 0).length < VACANCY_MIN_EXP_MONTHS) return { pcts: p, avg, shaped: 'flat' };
  const start = opts.startPct != null && opts.startPct >= 0 && Number.isFinite(opts.startPct) ? opts.startPct : null;
  const last = Math.min(12, Math.max(1, Math.round(opts.lastMonth || 12)));   // last actual calendar month (1-12)
  // one pass of the chain: `v0` after the last actual month, inflow scaled by k
  const run = (v0: number, k: number): number[] => {
    let v = v0;
    for (let c = last; c < 12; c++) v = v * VACANCY_CARRY[c] + k * out[c];       // the months between the last actual and January
    const yr: number[] = [];
    for (let c = 0; c < 12; c++) { v = v * VACANCY_CARRY[c] + k * out[c]; yr.push(v); }
    return yr;
  };
  // no starting point on file: the chain's own steady state (run it round until it repeats)
  const steady = (k: number): number[] => { let v = 0, yr: number[] = []; for (let n = 0; n < 6; n++) { yr = []; for (let c = 0; c < 12; c++) { v = v * VACANCY_CARRY[c] + k * out[c]; yr.push(v); } } return yr; };
  const A = start != null ? run(start, 0) : Array(12).fill(0);     // what the starting vacancy alone leaves behind
  const B = start != null ? run(0, 1) : steady(1);                 // what one unit of move-outs builds
  const mA = wmean(A), mB = wmean(B);
  let curve: number[];
  if (mB > 0 && avg >= mA) { const k = (avg - mA) / mB; curve = A.map((x, i) => x + k * B[i]); }
  else curve = mA > 0 ? A.map((x) => (x * avg) / mA) : Array(12).fill(avg);   // the average is below what the carry-over alone gives: keep its shape, scaled
  return { pcts: curve.map((v) => Math.round((avg * (1 - w) + w * v) * 1e6) / 1e6) as Months, avg, shaped: 'expirations', startPct: start };
}
/** WITHIN-YEAR COST DRIFT (Troy 2026-11-09: "apply a very small gradual increase to expense
    items, as things will tend to get more expensive over the course of the year. Should not be
    massive, but should make a difference in distribution"). A history-based expense line is
    tilted so its last month runs `drift` above its first, in a straight line, with the YEAR
    TOTAL UNCHANGED — the increase factor still sets the level; this only moves when it lands.
    Default 3% January to December (about -1.5% in January, +1.5% in December). */
export const COST_DRIFT_DEFAULT = 0.03;
/** Categories the drift applies to: admin, marketing, utilities, R&M, rehab. Not payroll
    (its raises have their own timing), taxes, insurance, the fee or anything contract-flat. */
export const COST_DRIFT_PCODES = new Set(['9', '11', '12', '13', '14']);
export function tiltMonths(months: Months, drift: number, mult = 0): Months {
  const total = sum(months);
  if (!drift || !total) return months;
  const tilted = months.map((v, i) => v * (1 + drift * (i / 11 - 0.5)));
  const k = total / (sum(tilted) || total);                     // keep the year where it was
  const out = (mult > 0 ? mroundKeep(tilted.map((v) => v * k), mult) : tilted.map((v) => r2(v * k))) as Months;
  if (!(mult > 0)) { const d = r2(total - sum(out)); if (d) out[11] = r2(out[11] + d); }   // cent fix on the last month
  return out;
}
/** Average of the non-zero months, flat. */
export const AVG_NZ_GLS = new Set(['5110']);
/** Template zeroes these (corporate allocation credits; one-time concessions). */
export const TEMPLATE_ZERO_GLS = new Set(['6451']);
/** CORPORATE GUIDANCE LINES (Troy 2026-11-18: "A lot of Corp guidance lines are being overwritten in UW heavy templates.
    For example, accounting fees"): the corporate per-unit / flat rates (insurance, IT, legal, marketing allocations), the
    corporate BudgetSuggestions amounts (accounting, third-party billing, donations, the software fixed cost) and the
    template's zero-outs. A budget run off the acquisition plan never lays the plan over them; their gap to UW shows on
    the compare card. Insurance only at a normal site: an ELEVATED UW rate (CWND / RRND, `elevatedInsuranceRate`) stays on
    the plan, which carries it. A line edited on the row is not a guidance line (it keeps its own numbers anyway). */
export function corpGuidanceLine(l: BudgetLine, opts: { elevatedInsurance?: boolean } = {}): boolean {
  const d = (l.driver || {}) as any;
  if (l.override) return false;
  if (l.gl_code === '6108' && opts.elevatedInsurance) return false;
  return d.method === 'corpRate' || d.method === 'suggested' || (d.method === 'zero' && TEMPLATE_ZERO_GLS.has(l.gl_code));
}
/** GLs that take the corporate BudgetSuggestions amounts by default:
    accounting (Yardi + CPA bills), third-party billing, donations (added to
    PY actuals). Other suggestions stay on file for the row tool. */
export const DEFAULT_SUGGESTION_GLS = ['6102', '6350', '6315'];
export const BASELINE_SKIP_SECTIONS = new Set(['special_projects', 'principal', 'below_noi']);

export const DEFAULT_BASELINE: NonNullable<BudgetInputs['baseline']> = { source: 'actual', growthPct: { ...TEMPLATE_CAT_PCT }, shape: 'actual', mround: 0 };

/* ---------------- fit to T12 on ANY line (Troy 2026-11-11: "It should be usable for any GL and any
   category") ---------------- */
/** Blend a line's monthly spread with its own trailing-12 months: `f` (0..1) of the weight comes from
    the T12 months, the rest from the line's own months. The YEAR TOTAL is kept (penny-exact); only where
    it lands moves. Credit months in either series count as zero. MROUND (`mult`) is re-applied after.
    `own` must be in the same (budget-month) order as `months`. Returns null when there is nothing to fit. */
export function fitToT12(months: Months, own: Months, f: number, mult = 0): Months | null {
  const k = Math.min(1, Math.max(0, f || 0));
  const tot = r2(months.reduce((a, b) => a + b, 0));
  if (!k || !tot) return null;
  const sg = tot >= 0 ? 1 : -1;
  const pos = (m: Months) => m.map((v) => (v * sg > 0 ? v * sg : 0));
  const mine = pos(months), hist = pos(own);
  const ms = mine.reduce((a, b) => a + b, 0), hs = hist.reduce((a, b) => a + b, 0);
  if (!hs) return null;
  const w = mine.map((v, i) => (ms ? ((1 - k) * v) / ms : (1 - k) / 12) + (k * hist[i]) / hs) as Months;
  let out = spreadMonthly(tot, w);
  if (mult > 0) out = mroundKeep(out, mult);
  return out;
}

/* ---------------- one baseline line ---------------- */

/** A calendar series → the budget months on a shape, × (1+pct) (or a
    per-month pct array), rotated into budget order, MROUNDed when asked. */
export function annualBaseline(cal: Months, opts: { pct?: number; pcts?: Months | null; shape: BaselineShape; startMonth?: number; lastMonth?: number; curve?: Months | null; mult?: number; turns?: Months | null; fit?: number; /** the fit leans toward a flat month instead of the T12 months (Kara Garrison 2026-11-23: "a % of flat vs turns") */ fitFlat?: boolean }): Months {
  const g = (i: number) => 1 + (opts.pcts ? (opts.pcts[i] || 0) : (opts.pct || 0));
  // FIT TO T12 (Troy 2026-11-11: "apply a turnover curve, and then fit it closer to T12 historical expenses"):
  // the curve's weights are blended with the GL's own trailing-12 months, `fit` (0..1) being the share taken
  // from history. 0 = the pure curve, 1 = the T12 months themselves. Credit months count as zero. Total unchanged.
  // With `fitFlat` the blend is toward the same amount every month instead (50% = half turnover curve, half flat).
  const fitted = (w: number[]): Months => {
    const f = Math.min(1, Math.max(0, opts.fit || 0));
    const sg = cal.reduce((a, b) => a + b, 0) >= 0 ? 1 : -1;
    const own = opts.fitFlat ? Array(12).fill(1) : cal.map((v) => (v * sg > 0 ? v * sg : 0));
    const os = own.reduce((a, b) => a + b, 0), ws = w.reduce((a, b) => a + b, 0);
    if (!f || !os || !ws) return w as Months;
    return w.map((v, i) => ((1 - f) * v) / ws + (f * own[i]) / os) as Months;
  };
  const start = opts.startMonth || 1;
  const last = (opts.lastMonth || 10) - 1;
  let m: Months;
  switch (opts.shape) {
    case 'wavg': m = cal.map((_, c) => ((2 * cal[c] + cal[(c + 11) % 12] + cal[(c + 1) % 12]) / 4) * g(c)) as Months; break;
    case 'flat': { const tot = cal.reduce((a, b) => a + b, 0); m = cal.map((_, c) => (tot / 12) * g(c)) as Months; break; }
    case 'curve': {
      const tot = r2(cal.reduce((a, b) => a + b, 0) * (1 + (opts.pct || 0)));
      m = spreadMonthly(tot, fitted(opts.curve && opts.curve.some((v) => v > 0) ? opts.curve : CURVES.flat));
      break;
    }
    case 'turns': {
      // T12 total × factor, spread by lease expirations lagged one month (calendar order);
      // with no expirations on file the line falls back to flat
      const tot = r2(cal.reduce((a, b) => a + b, 0) * (1 + (opts.pct || 0)));
      const w = fitted(opts.turns && opts.turns.some((v) => v > 0) ? opts.turns : CURVES.flat);
      const ws = w.reduce((a, b) => a + b, 0);
      m = w.map((v) => (ws ? (tot * v) / ws : tot / 12)) as Months;
      break;
    }
    case 'last': m = cal.map((_, c) => cal[last] * g(c)) as Months; break;
    case 'avgnz': { const nz = cal.filter((v) => v); const avg = nz.length ? nz.reduce((a, b) => a + b, 0) / nz.length : 0; m = cal.map((_, c) => avg * g(c)) as Months; break; }
    default: m = cal.map((v, c) => v * g(c)) as Months;
  }
  m = rotate12(m, start);
  const mult = opts.mult || 0;
  return mult > 0 ? mroundKeep(m, mult) : m.map((v) => r2(v)) as Months;
}

/** Lease expirations per budget month from unit-level leases. A lease ending between
    the roll's as-of date and the budget start turns BEFORE the year; its renewal
    comes up again twelve months on, so it counts in that month of the budget year.
    One already expired at the roll date, or with no end date, is month-to-month and
    is spread one twelfth a month, the same way `ltlModel` resets them (they used to
    all land in month 0: a 9/30 roll put 126 "January" expirations on bcnd). */
export function expirationsFromLeases(leases: Lease[], year: number, opts: { asOf?: string | null; startMonth?: number } = {}): Months {
  const out = zero12();
  const startMonth = opts.startMonth || 1;
  const startAbs = year * 12 + (startMonth - 1);
  const asOfKey = dateKey(opts.asOf);
  let mtm = 0;
  for (const l of leases) {
    const k = l.e ? leaseEndIndex(l.e, startAbs) : null;
    if (k == null) { out[mtm++ % 12]++; continue; }                        // no / unreadable end date → MTM
    if (k > 11) continue;                                                 // ends after the window
    if (k >= 0) { out[k]++; continue; }
    if (asOfKey != null && (dateKey(l.e) ?? -1) >= asOfKey) {             // turns before the year starts → up again a year later
      if (k + 12 >= 0 && k + 12 <= 11) out[k + 12]++;
      continue;
    }
    out[mtm++ % 12]++;                                                    // expired at the roll date → MTM
  }
  return out;
}

/* ---------------- GPR step pattern ---------------- */

/** GPR month steps that land an annual target (Troy 2026-11-03: increases go
    into SPECIFIC months, never blanketed). With a step pattern on file every
    step is scaled by one factor k (the months keep their places — a March +3%
    / September +2% pattern stays March / September); with no pattern the
    fallback is the old uniform monthly rate. Bisection on the annual sum. */
export function gprStepsForTarget(base: number, steps: Months | null | undefined, target: number): { growthPct: Months; k: number | null; g: number | null } {
  const cur = (steps && steps.some((v) => v) ? steps : null) as Months | null;
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  if (cur) {
    const annualAt = (k: number) => { let c = base, s = 0; for (let i = 0; i < 12; i++) { c *= Math.max(0.05, 1 + cur[i] * k); s += c; } return s; };
    let lo = -5, hi = 5;
    for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (annualAt(mid) < target) lo = mid; else hi = mid; }
    const k = (lo + hi) / 2;
    return { growthPct: cur.map((v) => r6(v * k)) as Months, k: Math.round(k * 1e4) / 1e4, g: null };
  }
  const annualAt = (g: number) => { let c = base, s = 0; for (let i = 0; i < 12; i++) { c *= 1 + g; s += c; } return s; };
  let lo = -0.5, hi = 0.5;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (annualAt(mid) < target) lo = mid; else hi = mid; }
  const g = r6((lo + hi) / 2);
  return { growthPct: Array(12).fill(g) as Months, k: null, g };
}

/** "Mar +3%, Sep +2%" — the steps a GPR series carries, for labels. */
export function gprStepsSummary(steps: Months | null | undefined): string {
  if (!steps || !steps.some((v) => v)) return 'no increases';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const nz = steps.map((v, i) => [v, i] as [number, number]).filter(([v]) => v);
  if (nz.length === 12 && nz.every(([v]) => Math.abs(v - nz[0][0]) < 1e-9)) return `${(nz[0][0] * 100).toFixed(2)}% every month`;
  return nz.map(([v, i]) => `${MON[i]} ${v > 0 ? '+' : ''}${(v * 100).toFixed(2).replace(/\.?0+$/, '')}%`).join(', ');
}

/* ---------------- generation ---------------- */

/** One GL's foundation rule, as extracted from the GRKS draft
    (seed/annual-rules.json): how its own history becomes the budget.
      same     PY same month × (1+factor), MROUND
      wavg     (PY prev + 2×this + next)/4 × (1+factor), MROUND  — the 1-2-1 weighted average
      flatT12  T12 × (1+factor) / 12 flat — only when the T12 exceeds $1,000 (unless noThreshold)
      last     last actual month, flat
    Other methods (engine / corpRate / suggested / debt / payroll) leave the
    engine's own logic in charge. */
export interface AnnualRule {
  /** 'custom' carries its shape in `shape` (turns, avgnz, curve — saved formula sets); 'zero' = this GL is zeroed on purpose */
  method: 'same' | 'wavg' | 'flatT12' | 'last' | 'engine' | 'corpRate' | 'suggested' | 'debt' | 'payroll' | 'fixedAnnual' | 'custom' | 'zero';
  shape?: BaselineShape; mround?: number; factor?: number; noThreshold?: boolean; name?: string;
  /** fit to T12 (0..1) for a curve shape: share of the monthly shape taken from the GL's own trailing-12 months */
  fit?: number;
}
const RULE_SHAPE: Partial<Record<AnnualRule['method'], BaselineShape>> = { same: 'actual', wavg: 'wavg', flatT12: 'flat', last: 'last', fixedAnnual: 'flat' };
export const ruleShapeOf = (r: AnnualRule | null | undefined): BaselineShape | undefined => (r ? (r.shape ?? RULE_SHAPE[r.method]) : undefined);

/* ---------------- saved formula sets (Troy 2026-11-09) ----------------
   "We should not be using GRKS defaults. I need to be able to save all property formulas
   applied minus hard codes with a name. Instead of just picking something random, it should
   prompt to pick out a previous presave."

   A formula set is the RECIPE of a budget, with nothing property-specific in it:
     - per-GL rules: how each history-based line is built (shape, increase factor, MROUND), and
       the GLs zeroed on purpose;
     - the formula settings: category increase factors, cost drift, loss-to-lease method and
       renewal / burnoff %, the vacancy curve weight, the payroll burden basis, the wage source
       and fallback raise %.
   Left OUT (the "hard codes"): every hand-typed cell and total, any dollar amount (GPR base,
   LTL start, $ per move-in, corporate rates), GPR month steps, the vacancy average, lease
   expirations, and ratios typed for one property. A budget carries a COPY of the set it was
   given (`inputs.rules` + `inputs.rulesFrom`), so editing or deleting a set later never moves
   a budget silently. */
export interface FormulaSet {
  rules: Record<string, AnnualRule>;
  settings: {
    baseline?: Pick<NonNullable<BudgetInputs['baseline']>, 'source' | 'shape' | 'mround' | 'growthPct' | 'useUtilForecast' | 'costDrift'>;
    ltl?: { mode?: any; renewalPct?: number; burnoffRenew?: number; burnoffNew?: number; followGpr?: boolean };
    vacancyExpWeight?: number; burdenBasis?: 't12' | 'budget' | 'mix'; burdenFrom?: string; burdenFromGl?: Record<string, string[]>; wageSource?: 'payroll' | 'manual'; payrollRaisePct?: number; positionVacancy?: Record<string, number>;
  };
  /** FIT to T12 (0..1) on lines the engine builds (% of GPR, corporate rate, …), which carry no per-GL
      rule. History-based lines keep their fit on the rule (`rule.fit`). Troy 2026-11-12. */
  fit?: Record<string, number>;
  /** Row choices (shape, increase %, MROUND) on the GLs whose builders read only these, not the rules:
      payroll (64xx: raises, burden shapes) and 6350. A set that dropped them reset those lines. */
  row?: { glShape?: Record<string, BaselineShape>; glGrowth?: Record<string, number>; glMround?: Record<string, number>; secGrowth?: Record<string, number> };
  /** per GL, the properties whose curve the months follow (inputs.shapeFromGl) — Troy 2026-11-17 */
  shapeFromGl?: Record<string, string[]>;
  /** A set saved from a budget run off the acquisition plan: the lines it took off the plan (inputs.offPlan). On a
      receiving budget that also runs off the plan, those lines show their copied formula instead of the UW level —
      without it a set from CWND changed almost nothing on NRND (Troy 2026-11-13: "Fairly sure not everything is being
      copied from UW models formula sets"). A set from a budget not on the plan carries none, so it never pulls lines
      off a receiving budget's plan. */
  offPlan?: string[];
  /* EVERYTHING ELSE A BUDGET WAS BUILT WITH (Troy 2026-11-18: "I just saved CWND, but it is not transferring over properly
     to RRND ... ties to other budgets, fits, smoothing, ties to other GL's" / "Vacancy messed up too" / "No DQ carried
     over"). Before this a set held only the per-GL rules: every line a row tool built (WAVG, T3, seller line, Minot
     $/unit, T12 curve, a link to another GL) and every smoothed line was an override, so it was skipped as a hard code,
     and the typed vacancy / DQ / collection / recovery / fee %s and the compare-card ties never travelled. */
  /** the assumption %s the source typed: vacancy (average and single months), % of GPR lines (DQ, concessions…),
      collections, bad debt recovery, collection fee, utility recovery, the acquisition-plan fit, and the compare
      card's targets */
  assume?: {
    vacancyPct?: number[]; vacancyMonthPct?: (number | null)[]; vacancyExpWeight?: number;
    pctGpr?: Record<string, number>; collectPct?: number; recoveryPct?: number; collectionFeePct?: number;
    utilRecoveryPct?: number; acqFit?: number;
    growthTargets?: Record<string, number>; growthTargetsT3?: Record<string, number>; tieBasis?: 't12' | 't3';
  };
  /** per GL, how a line the rules cannot describe was built — replayed on the receiving budget against ITS OWN data:
      `recipe` = a row tool's driver (wavg, t3avg, sellerLine, perUnitComp, t12curve), `link` = another GL × weight,
      `smooth` = missed-bill smoothing on top of the line's formula (its formula is in the rules / fit as usual) */
  lines?: Record<string, { recipe?: Record<string, any>; link?: { src: string; weight: number; srcName?: string }; smooth?: number }>;
  /** compare-card ties on a budget run off the acquisition plan: re-solved on the receiving budget (its own UW), never
      the source's factors. key = a category (pcode) or rental / income / opex / noi; pct = the target over UW */
  ties?: { key: string; pct: number }[];
}
/** Row-tool methods a formula set replays on the receiving budget (the browser re-evaluates them on its own data). */
export const SET_RECIPE_METHODS = new Set(['wavg', 't3avg', 'sellerLine', 'perUnitComp', 't12curve']);
/** An override that is a FORMULA, not a number typed by hand: a row-tool line, a link, a zero-out, or a smoothed
    formula line, with no cell typed over it since. A formula set may replace these; hand-typed lines stay. */
export function formulaOverride(l: BudgetLine): boolean {
  const d = (l.driver || {}) as any;
  if (!l.override || d.revised || (Array.isArray(d.hard) && d.hard.length)) return false;
  return SET_RECIPE_METHODS.has(d.method) || d.method === 'linkLine' || d.method === 'zero' || (!!d.smooth && d.method !== 'manual' && d.method !== 'smooth');
}
/** The categories tied on a plan-run budget's compare card, as the tie keys to re-solve elsewhere. The tie route records
    them (`acqTieKeys`); a budget tied before that is read from its factors: a whole-OpEx / NOI tie scales every expense
    category by the same factor, otherwise each tied category is its own key. */
export function acqTieKeysOf(inputs: BudgetInputs): { key: string; pct: number }[] {
  const keys = (inputs as any).acqTieKeys as Record<string, number> | undefined;
  const tie = ((inputs as any).acqTie || {}) as Record<string, number>;
  const gt = (inputs.growthTargets || {}) as Record<string, number>;
  if (keys && Object.keys(keys).length) return Object.entries(keys).map(([key, pct]) => ({ key, pct: Number(pct) || 0 }));
  const tied = Object.entries(tie).filter(([, f]) => Number.isFinite(Number(f)) && Math.abs(Number(f) - 1) > 1e-9);
  if (!tied.length) return [];
  const EXP = ['6', '8', '9', '10', '11', '12', '13', '14'];
  const f0 = tie[EXP[0]];
  for (const k of ['noi', 'opex']) {
    if (gt[k] != null && EXP.every((p) => tie[p] != null && Math.abs(Number(tie[p]) - Number(f0)) < 1e-9)) {
      const rest = tied.filter(([p]) => !EXP.includes(p));
      return [{ key: k, pct: Number(gt[k]) || 0 }, ...rest.map(([p]) => ({ key: p, pct: Number(gt[p]) || 0 }))];
    }
  }
  return tied.map(([p]) => ({ key: p, pct: Number(gt[p]) || 0 }));
}
/** Methods whose months never take a T12 fit (mirrors the generator's FIT_SKIP). */
const FIT_NEVER = new Set(['manual', 'zero', 'dropped', 'contract', 'debtService', 'interest']);
const SHAPE_RULE: Partial<Record<BaselineShape, AnnualRule['method']>> = { actual: 'same', wavg: 'wavg', flat: 'flatT12', last: 'last' };
/** The recipe of a budget as it stands: every non-overridden history-based line's shape /
    factor / MROUND, the deliberate zero-outs, and the formula settings. Pure. */
export function formulaSetFromBudget(lines: BudgetLine[], inputs: BudgetInputs): FormulaSet {
  const rules: Record<string, AnnualRule> = {};
  const fit: Record<string, number> = {};
  const lineRec: NonNullable<FormulaSet['lines']> = {};
  const smoothedFormula = new Set<string>();
  const bl = inputs.baseline || ({} as NonNullable<BudgetInputs['baseline']>);
  for (const l of lines) {
    const d = (l.driver || {}) as any;
    // a deliberate zero-out. "Zero out row" saves it as an edited line (override), so it is checked BEFORE the
    // hand-typed skip (Troy 2026-11-12: "zeroing rows is not applied from saved formula set"). A zeroed line
    // later typed over (revised, or any month non-zero) is a hard code like any other.
    if (d.method === 'zero' && d.small) continue;   // a small-T12 pick is the budget's own input, not a formula
    if (d.method === 'zero' && !d.revised && (l.months || []).every((v) => !Number(v))) { rules[l.gl_code] = { method: 'zero' }; continue; }
    if (l.override) {
      // a line a row tool built, a link to another GL, a smoothed formula line: its recipe travels (Troy 2026-11-18).
      // A line typed over since (revised / typed cells) is a hard code like any other.
      if (!formulaOverride(l)) continue;
      const rec: NonNullable<FormulaSet['lines']>[string] = {};
      if (d.smooth) rec.smooth = Math.max(1, Number(d.smooth.passes) || 1);
      if (d.method === 'linkLine' && d.src) rec.link = { src: String(d.src), weight: Number(d.weight) || 1, ...(d.srcName ? { srcName: String(d.srcName) } : {}) };
      else if (SET_RECIPE_METHODS.has(d.method)) { const { smooth: _s, hard: _h, revised: _r, ...r } = d; rec.recipe = r; }
      if (Object.keys(rec).length) lineRec[l.gl_code] = rec;
      // only a smoothed FORMULA line goes on to have its formula recorded like any other line
      if (rec.link || rec.recipe || !rec.smooth) continue;
      smoothedFormula.add(l.gl_code);
    }
    if (d.method !== 'baseline') {                                   // engine-driven lines (GPR, LTL, payroll, fee…) carry no per-GL rule…
      const f = Number(bl.glFit?.[l.gl_code] ?? d.fitT12 ?? 0) || 0;  // …but a FIT picked on the row travels with the set
      if (f > 0 && !FIT_NEVER.has(d.method)) fit[l.gl_code] = Math.round(Math.min(1, f) * 1000) / 1000;
      continue;
    }
    const sh = d.shape as BaselineShape;
    const method = SHAPE_RULE[sh];
    const r: AnnualRule = method ? { method } : { method: 'custom', shape: sh };
    if (Number.isFinite(d.pct)) r.factor = Math.round(d.pct * 1e6) / 1e6;
    if (d.mult) r.mround = d.mult;
    if (d.fit > 0) r.fit = d.fit;
    else if (d.fitT12 > 0) r.fit = d.fitT12;
    // a flat line the user chose on the row is budgeted whatever its size; otherwise the
    // template's $1,000 rule still applies on the property the set is given to
    if (method === 'flatT12' && bl.glShape?.[l.gl_code]) r.noThreshold = true;
    rules[l.gl_code] = r;
  }
  const lt = inputs.ltl || ({} as any);
  const settings: FormulaSet['settings'] = {
    baseline: { source: bl.source || 'actual', shape: bl.shape || 'actual', mround: bl.mround || 0, growthPct: { ...(bl.growthPct || {}) }, ...(bl.useUtilForecast != null ? { useUtilForecast: bl.useUtilForecast } : {}), ...(bl.costDrift != null ? { costDrift: bl.costDrift } : {}) },
    ltl: { mode: lt.mode, renewalPct: lt.renewalPct, burnoffRenew: lt.burnoffRenew, burnoffNew: lt.burnoffNew, followGpr: lt.followGpr },
  };
  if (inputs.vacancyExpWeight != null) settings.vacancyExpWeight = inputs.vacancyExpWeight;
  if (inputs.burdenBasis) settings.burdenBasis = inputs.burdenBasis;
  if (inputs.burdenFrom) settings.burdenFrom = inputs.burdenFrom;
  if (inputs.burdenFromGl && Object.keys(inputs.burdenFromGl).length) settings.burdenFromGl = { ...inputs.burdenFromGl };
  if (inputs.wageSource) settings.wageSource = inputs.wageSource;
  if (inputs.payrollRaisePct != null) settings.payrollRaisePct = inputs.payrollRaisePct;
  // row picks the rules cannot carry: payroll (64xx) and 6350 are built from the row settings alone
  // (raise %, burden shape), so those travel as-is. Every other row pick is already folded into its rule.
  // INCREASE %s travel as picked, on every formula line (Troy 2026-11-12: "Same thing w increase %'s"): the
  // rule's factor is the % the line resolved to, but on the receiving budget a category % from the set's
  // settings outranks a rule factor, so a row % or section % typed under a category % came back as the
  // category %. Carrying the row %s (glGrowth) and section %s (secGrowth) makes the receiving budget
  // resolve every line's % exactly as the source did.
  const rowOnly = (gl: string) => /^64\d\d$/.test(gl) || gl === '6350';
  const formula = new Set(lines.filter((l) => !l.override || smoothedFormula.has(l.gl_code)).map((l) => l.gl_code));
  const live = new Set([...formula].filter(rowOnly));
  const keepIn = <T>(o: Record<string, T> | undefined, set: Set<string>): Record<string, T> => Object.fromEntries(Object.entries(o || {}).filter(([gl, v]) => set.has(gl) && v != null));
  const keep = <T>(o: Record<string, T> | undefined) => keepIn(o, live);
  const row: NonNullable<FormulaSet['row']> = {};
  const rs = keep(bl.glShape as any), rg = keepIn(bl.glGrowth as any, formula), rm = keep(bl.glMround as any);
  const sg = Object.fromEntries(Object.entries(bl.secGrowth || {}).filter(([, v]) => v != null && Number.isFinite(Number(v))));
  if (Object.keys(sg).length) row.secGrowth = sg as any;
  if (Object.keys(rs).length) row.glShape = rs as any;
  if (Object.keys(rg).length) row.glGrowth = rg as any;
  if (Object.keys(rm).length) row.glMround = rm as any;
  const off = ((inputs as any).offPlan || []).map(String).filter((gl: string) => formula.has(gl));
  const sfg = Object.fromEntries(Object.entries((inputs as any).shapeFromGl || {}).filter(([gl, v]) => formula.has(gl) && Array.isArray(v) && (v as any[]).length)) as Record<string, string[]>;
  // the assumption %s (Troy 2026-11-18: "Vacancy messed up too" / "No DQ carried over")
  const ip = inputs as any;
  const num = (v: any) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const assume: NonNullable<FormulaSet['assume']> = {};
  if (Array.isArray(inputs.vacancyPct) && inputs.vacancyPct.length === 12) assume.vacancyPct = inputs.vacancyPct.map((v) => Number(v) || 0);
  if (Array.isArray(ip.vacancyMonthPct) && ip.vacancyMonthPct.some((v: any) => v != null)) assume.vacancyMonthPct = ip.vacancyMonthPct.map((v: any) => (v == null ? null : Number(v)));
  if (num(inputs.vacancyExpWeight) != null) assume.vacancyExpWeight = num(inputs.vacancyExpWeight);
  if (inputs.pctGpr && Object.keys(inputs.pctGpr).length) assume.pctGpr = { ...inputs.pctGpr };
  for (const k of ['collectPct', 'recoveryPct', 'collectionFeePct', 'acqFit'] as const) { const v = num(ip[k]); if (v != null) (assume as any)[k] = v; }
  if (num(inputs.utilities?.recoveryPct) != null) assume.utilRecoveryPct = num(inputs.utilities?.recoveryPct);
  if (inputs.growthTargets && Object.keys(inputs.growthTargets).length) assume.growthTargets = { ...inputs.growthTargets };
  if (ip.growthTargetsT3 && Object.keys(ip.growthTargetsT3).length) assume.growthTargetsT3 = { ...ip.growthTargetsT3 };
  if (inputs.tieBasis) assume.tieBasis = inputs.tieBasis;
  const ties = acqTieKeysOf(inputs);
  return { rules, settings, ...(Object.keys(fit).length ? { fit } : {}), ...(Object.keys(row).length ? { row } : {}), ...(off.length ? { offPlan: off.sort() } : {}), ...(Object.keys(sfg).length ? { shapeFromGl: sfg } : {}),
    ...(Object.keys(assume).length ? { assume } : {}), ...(Object.keys(lineRec).length ? { lines: lineRec } : {}), ...(ties.length ? { ties } : {}) };
}
/** The GLs a set says something about (rules, fits, row picks, line recipes): a formula override on one of these on the
    receiving budget is released so the set's formula governs. */
export function formulaSetGls(set: FormulaSet): Set<string> {
  return new Set([...Object.keys(set.rules || {}), ...Object.keys(set.fit || {}), ...Object.keys(set.lines || {}), ...Object.keys(set.row?.glShape || {}), ...Object.keys(set.row?.glGrowth || {}), ...Object.keys(set.shapeFromGl || {})]);
}
/** Give a budget a formula set: the set's rules and settings replace the budget's own per-GL
    shape / factor / MROUND choices. Dollars, GPR, vacancy average, expirations and every
    override on the budget are untouched. Pure — the caller regenerates. */
export function applyFormulaSet(inputs: BudgetInputs, set: FormulaSet, from: { id: number | string | null; name: string }, opts: { assume?: boolean } = {}): BudgetInputs {
  const st = set.settings || {};
  const clean = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined)) as Partial<T>;
  // the source's assumption %s (vacancy, DQ / collections / recovery / fee, plan fit, compare-card targets) unless the
  // caller says not to; a % the set does not have leaves the budget's own
  const a = opts.assume === false ? null : set.assume || null;
  const assumed: Record<string, any> = {};
  if (a) {
    if (Array.isArray(a.vacancyPct) && a.vacancyPct.length === 12) assumed.vacancyPct = [...a.vacancyPct];
    if (Array.isArray(a.vacancyMonthPct)) assumed.vacancyMonthPct = [...a.vacancyMonthPct];
    if (a.vacancyExpWeight != null) assumed.vacancyExpWeight = a.vacancyExpWeight;
    if (a.pctGpr) assumed.pctGpr = { ...(inputs.pctGpr || {}), ...a.pctGpr };
    for (const k of ['collectPct', 'recoveryPct', 'collectionFeePct', 'acqFit'] as const) if (a[k] != null) assumed[k] = a[k];
    if (a.utilRecoveryPct != null) assumed.utilities = { ...(inputs.utilities || {}), recoveryPct: a.utilRecoveryPct };
    if (a.growthTargets) assumed.growthTargets = { ...(inputs.growthTargets || {}), ...a.growthTargets };
    if (a.growthTargetsT3) assumed.growthTargetsT3 = { ...((inputs as any).growthTargetsT3 || {}), ...a.growthTargetsT3 };
    if (a.tieBasis) assumed.tieBasis = a.tieBasis;
  }
  return {
    ...inputs,
    rules: { ...(set.rules || {}) },
    rulesFrom: { id: from.id, name: from.name, at: new Date().toISOString() },
    baseline: { ...DEFAULT_BASELINE, ...(inputs.baseline || {}), ...clean(st.baseline), glShape: { ...(set.row?.glShape || {}) }, glGrowth: { ...(set.row?.glGrowth || {}) }, glMround: { ...(set.row?.glMround || {}) }, glFit: { ...(set.fit || {}) }, secGrowth: { ...(set.row?.secGrowth || {}) } } as any,
    ltl: { ...(inputs.ltl || ({} as any)), ...clean(st.ltl) },
    ...(st.vacancyExpWeight != null ? { vacancyExpWeight: st.vacancyExpWeight } : {}),
    ...(st.burdenBasis ? { burdenBasis: st.burdenBasis } : {}),
    ...(st.burdenFrom ? { burdenFrom: st.burdenFrom } : {}),
    ...(st.burdenFromGl ? { burdenFromGl: { ...st.burdenFromGl } } : {}),
    ...(st.wageSource ? { wageSource: st.wageSource } : {}),
    ...(st.payrollRaisePct != null ? { payrollRaisePct: st.payrollRaisePct } : {}),
    // the source's off-plan lines come with it (a plan-run source only); a set without them leaves the budget's own
    ...(Array.isArray(set.offPlan) ? { offPlan: [...set.offPlan] } : {}),
    // the set's curve picks replace the budget's own (a set without any leaves them)
    ...(set.shapeFromGl ? { shapeFromGl: JSON.parse(JSON.stringify(set.shapeFromGl)) } : {}),
    ...assumed,
  } as BudgetInputs;
}

/* ---------------- one set of formula changes, given to other budgets (Troy 2026-11-10) ----------------
   "I need to be able to change entire sections of formulas for all templates at once w ease. For
   example, Contractor uses T12/12 ... which is how all of my budgets are set up." / "being able to
   selectively apply one set of changes to other templates".
   The formulas of the chosen GLs (whole sections of the source budget) are written into the
   target's rules; the target's own per-row shape / rounding choices on those GLs are dropped so
   the copied formula governs. Everything outside those GLs is untouched, and so is every dollar,
   every hand-typed line and every data input. The increase % travels only when asked: otherwise
   each line keeps the factor it already had on the target. Pure - the caller regenerates. */
/** What a budget hands over for whole sections: its own rule for every formula-driven GL there,
    plus - when every such line in a section is built the SAME way - that one formula for the
    section's other GLs (lines the source has no history on), so "the whole section" means the
    whole section on the receiving budget too. A section with mixed formulas hands over only its
    own lines. `fill` lists the GLs covered that second way. */
export function sectionFormulaSource(rules: Record<string, AnnualRule>, coaList: CoaAccount[], sections: string[]): { rules: Record<string, AnnualRule>; gls: string[]; fill: string[] } {
  const out: Record<string, AnnualRule> = {}; const gls: string[] = []; const fill: string[] = [];
  for (const sec of sections) {
    const detail = coaList.filter((a) => a.kind === 'detail' && a.section === sec);
    const own = detail.filter((a) => rules[a.code]);
    for (const a of own) { out[a.code] = rules[a.code]; gls.push(a.code); }
    const shaped = own.map((a) => rules[a.code]).filter((r) => r.method !== 'zero');
    const kinds = new Set(shaped.map((r) => `${r.method}|${r.shape || ''}`));
    if (kinds.size !== 1) continue;
    const one: AnnualRule = { method: shaped[0].method, ...(shaped[0].shape ? { shape: shaped[0].shape } : {}) };
    for (const a of detail) if (!rules[a.code]) { out[a.code] = one; gls.push(a.code); fill.push(a.code); }
  }
  return { rules: out, gls, fill };
}
/** Rule methods that leave the engine's own logic in charge of a GL (never replaced by a section fill). */
const ENGINE_RULE = new Set<AnnualRule['method']>(['engine', 'corpRate', 'suggested', 'debt', 'payroll', 'fixedAnnual', 'zero']);
/* ---------------- default formulas (Troy 2026-11-11) ----------------
   "If I am able to change default curves used, it is entirely too difficult to find. Note that those
   changes should flow through into anyone using default templates as well."
   ONE shared per-GL table (app_meta.default_rules), edited on the Default formulas screen. It applies to
   every budget that is not on a NAMED saved formula set: "Template defaults", the old GRKS default, or no
   set at all. A named set is a deliberate copy and is left alone. Above it: a formula picked on the budget
   itself (row / section / Formula for lines) and a formula copied into the budget. It never takes a GL the
   engine builds itself, and the line keeps its own increase % and rounding. */
/** The formula a history-based GL gets when no rule names one. */
export function builtinShape(code: string): BaselineShape {
  return LAST_MONTH_FLAT_GLS.has(code) ? 'last' : FIXED_ANNUAL_GLS.has(code) || FLAT_T12_GLS.has(code) ? 'flat' : AVG_NZ_GLS.has(code) ? 'avgnz' : TURN_EXPENSE_GLS.has(code) ? 'turns' : 'actual';
}
export const shapeRule = (sh: BaselineShape): AnnualRule => (SHAPE_RULE[sh] ? { method: SHAPE_RULE[sh]! } : { method: 'custom', shape: sh });
export function followsDefaults(inputs: BudgetInputs | null | undefined): boolean {
  const rf = inputs?.rulesFrom;
  return !rf || rf.id == null || rf.id === 'grks';
}
/** Is this GL's formula the engine's own business (corporate rate, fee, payroll, a deliberate zero)? */
export const isEngineRule = (r: AnnualRule | null | undefined): boolean => !!r && ENGINE_RULE.has(r.method);
/** RESET TO ENGINE FORMULA (Troy 2026-11-30: "Cant reset the formula for Management fee if changed"): the inputs with
    the formula picked on one row taken away — its shape, its fit to T12 (and toward-flat) and a curve borrowed from
    another GL. The row's typed increase % and rounding are separate knobs and stay. `changed` = anything was removed. */
export function clearRowFormula(inputs: BudgetInputs, gl: string): { inputs: BudgetInputs; changed: boolean } {
  const inp: any = { ...(inputs || {}) };
  const bl: any = { ...(inp.baseline || {}) };
  let changed = false;
  for (const k of ['glShape', 'glFit', 'glFitTo']) {
    if (bl[k] && bl[k][gl] != null) { bl[k] = { ...bl[k] }; delete bl[k][gl]; changed = true; }
  }
  if (changed) inp.baseline = bl;
  if (inp.shapeFromGl && inp.shapeFromGl[gl]) { inp.shapeFromGl = { ...inp.shapeFromGl }; delete inp.shapeFromGl[gl]; changed = true; }
  return { inputs: inp as BudgetInputs, changed };
}
export function effectiveRules(inputs: BudgetInputs, fallback: Record<string, AnnualRule> | null, defaults: Record<string, AnnualRule> | null | undefined): Record<string, AnnualRule> {
  const base = ((inputs.rules as Record<string, AnnualRule> | undefined) ?? fallback ?? {});
  if (!defaults || !Object.keys(defaults).length || !followsDefaults(inputs)) return base;
  const own = new Set(inputs.rulesOwn || []);
  const out: Record<string, AnnualRule> = { ...base };
  for (const [gl, r] of Object.entries(defaults)) {
    const prev = base[gl];
    if (own.has(gl) || !ruleShapeOf(r) || isEngineRule(prev)) continue;
    out[gl] = { method: r.method, ...(r.shape ? { shape: r.shape } : {}), ...(prev && Number.isFinite(prev.factor) ? { factor: prev.factor } : {}), ...(prev?.mround ? { mround: prev.mround } : {}), ...(r.fit ? { fit: r.fit } : {}) };
  }
  return out;
}

export function copyFormulas(
  target: BudgetInputs, src: { rules: Record<string, AnnualRule>; secGrowth?: Record<string, number> | null },
  gls: string[], sections: string[], opts: { pct?: boolean; fallbackRules?: Record<string, AnnualRule> | null; fill?: string[]; fit?: Record<string, number> } = {},
): { inputs: BudgetInputs; changed: string[] } {
  // a budget from before formula sets runs on the fallback table: keep it for every other GL
  const rules: Record<string, AnnualRule> = { ...((target.rules as Record<string, AnnualRule> | undefined) ?? opts.fallbackRules ?? {}) };
  const bl = { ...DEFAULT_BASELINE, ...(target.baseline || {}) } as any;
  const glShape = { ...(bl.glShape || {}) }, glMround = { ...(bl.glMround || {}) }, glGrowth = { ...(bl.glGrowth || {}) }, secGrowth = { ...(bl.secGrowth || {}) }, glFit = { ...(bl.glFit || {}) };
  const changed: string[] = []; const fillSet = new Set(opts.fill || []);
  for (const gl of gls) {
    const from = src.rules[gl]; if (!from) continue;
    const prev = rules[gl];
    // a section fill never takes over a GL the engine builds itself (corporate rate, fee, payroll...)
    if (fillSet.has(gl) && prev && ENGINE_RULE.has(prev.method)) continue;
    const next: AnnualRule = { ...from };
    if (!opts.pct) { delete next.factor; if (prev && Number.isFinite(prev.factor)) next.factor = prev.factor; }
    const had = glShape[gl] != null || glMround[gl] != null || glFit[gl] != null || (opts.pct && glGrowth[gl] != null);
    if (had || JSON.stringify(prev || null) !== JSON.stringify(next)) changed.push(gl);
    rules[gl] = next; delete glShape[gl]; delete glMround[gl]; delete glFit[gl]; if (opts.pct) delete glGrowth[gl];
  }
  if (opts.pct) for (const s of sections) { const v = src.secGrowth?.[s]; if (v != null) secGrowth[s] = v; else delete secGrowth[s]; }
  // FIT picked on engine-built lines of the copied sections (no rule to carry it)
  for (const [gl, f] of Object.entries(opts.fit || {})) {
    if (!(f > 0) || glFit[gl] === f) continue;
    glFit[gl] = f; if (!changed.includes(gl)) changed.push(gl);
  }
  // these GLs now carry a formula given to this budget on purpose: the shared defaults stay off them
  const rulesOwn = [...new Set([...(target.rulesOwn || []), ...gls.filter((gl) => src.rules[gl] && rules[gl] && JSON.stringify(rules[gl]).length && !(fillSet.has(gl) && isEngineRule(rules[gl])))])].sort();
  return { inputs: { ...target, rules, rulesOwn, baseline: { ...bl, glShape, glMround, glGrowth, glFit, secGrowth } } as BudgetInputs, changed };
}

export interface AnnualSources {
  actual: Record<string, Months> | null;    // trailing-12 posted actuals, calendar series by GL
  budget: Record<string, Months> | null;    // current-year budget as it sits in Yardi
  lastMonth?: number;                        // last actual calendar month (1-12), default 10
  template?: TemplateData | null;
  /** employees the Pay-rates roster books to the property, each at its allocation (the November gift cards) */
  staffHeads?: number | null;
  /** per-GL foundation rules (the GRKS draft's formulas); built-in template
      rules apply where a GL has none */
  rules?: Record<string, AnnualRule> | null;
  comps?: CompWeights | null;
  payrollWages?: Record<string, number> | null;
  /** set when `payrollWages` is the LIVE Pay-rates roster (the default wage source): the
      wages already carry each person's raise prorated from the cycle's effective month */
  wagesLive?: { label: string; effective: string; draft: boolean;
    /** the roster wages by CALENDAR month — old rate before the raise's effective month, raised from it on */
    monthly?: Record<string, Months> | null } | null;
  leases?: Lease[] | null;
  /** the rent roll's as-of date (ISO or M/D/YYYY): a lease ending between it and the
      budget start has already turned by month 0 (it is not month-to-month) */
  rollAsOf?: string | null;
  charges?: Record<string, number> | null;
  /** lowercase Yardi code — site defaults (FLAT_FEE_PROPERTIES) key off it */
  propertyCode?: string | null;
  /** PAYROLL RATIOS FROM ANOTHER PROPERTY (Troy 2026-11-10: "for payroll % allocations for non
      wage GLs, I need to have an option to take the % and monthly curve shape from another
      property"). When set (`inputs.burdenFrom`), the non-wage payroll lines take their % of
      wages — the annual ratio AND each calendar month's own ratio — from this property's
      statements instead of the budget's own. Wages stay the budget's own. */
  burdenSrc?: { code: string; actual: Record<string, Months> | null; budget: Record<string, Months> | null } | null;
  /** per payroll line: pooled donor history for that GL's % of wages (inputs.burdenFromGl); wins over burdenSrc */
  burdenGl?: Record<string, { code: string; actual: Record<string, Months> | null; budget: Record<string, Months> | null }> | null;
  /** per GL, another property's monthly curve (inputs.shapeFromGl): the donors' trailing-12 for the GL, pooled, calendar
      months (change spec 2026-11-13 §4) */
  shapeGl?: Record<string, { code: string; months: Months }> | null;
  /** when ownership began ('YYYY-MM': the Yardi template's acquisition date, else the start of
      the property's acquisition budget) and the first-year management fee % that budget ran on */
  acquisition?: { start?: string | null; firstYearPct?: number | null } | null;
  /** when a line's money lands by default (the region's review checklist, `timingDefaultsFromRules`); unset = the built-in table */
  timingDefaults?: Record<string, { kind: 'once' | 'quarters'; month?: number }> | null;
}

/** FIRST-YEAR MANAGEMENT FEE (Troy 2026-11-09: "If Management fee is 3% for first year, it
    should be 3% for first 12 months. It should not use 4% flat from the start."). The first
    twelve months of ownership earn the first-year rate, the months after the regular rate.
    The fee bills a month in arrears, so the rate follows the month the INCOME was earned: the
    fee posted the month after ownership month 12 is still at the first-year rate.
    Returns each budget month's rate, and how many of them are first-year. */
export function mgmtFeeRates(year: number, startMonth: number, regular: number | Months, first?: { pct?: number | null; start?: string | null } | null): { rates: Months; firstMonths: number; through: string | null } {
  // `regular` may differ by month (the quarterly returns below); the first-year months take the first-year rate either way
  const rates = (Array.isArray(regular) ? regular.slice() : Array(12).fill(regular)) as Months;
  const m = /^(\d{4})-(\d{1,2})/.exec(String(first?.start || ''));
  const pct = first?.pct;
  if (!m || pct == null || !(pct > 0) || (!Array.isArray(regular) && Math.abs(pct - regular) < 1e-9)) return { rates, firstMonths: 0, through: null };
  const acq = Number(m[1]) * 12 + (Number(m[2]) - 1);            // first month of ownership
  const lastFirst = acq + 11;                                    // 12th month of ownership
  let n = 0;
  for (let i = 0; i < 12; i++) {
    const incomeMonth = year * 12 + (startMonth - 1) + i - 1;     // the month this fee is billed on
    if (incomeMonth >= acq && incomeMonth <= lastFirst) { rates[i] = pct; n++; }
  }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return { rates, firstMonths: n, through: `${MON[lastFirst % 12]} ${Math.floor(lastFirst / 12)}` };
}

/** THE FEE MATRIX (the Yardi template's ManFeeMatrix: the fee % at each annualized return, columns 5% … 17%). A column
    covers the returns above the column before it, the way the template's Summary reads its thresholds ("5% Threshold" =
    the first 5% column − 1%): with CLND's 4% … 4% | 13%: 5% … | 17%: 6%, a 12.5% return earns 5% and 16.5% earns 6%.
    Above the last column: the last column. null = no matrix (or no usable return). */
export function mgmtFeeFromMatrix(matrix: Record<string, number> | null | undefined, ret: number | null | undefined): number | null {
  const cols = Object.entries(matrix || {}).map(([k, v]) => [parseFloat(k) / 100, Number(v)] as [number, number])
    .filter(([h, v]) => Number.isFinite(h) && Number.isFinite(v) && v > 0).sort((a, b) => a[0] - b[0]);
  if (!cols.length || ret == null || !Number.isFinite(Number(ret))) return null;
  for (const [h, v] of cols) if (Number(ret) <= h + 1e-9) return v;
  return cols[cols.length - 1][1];
}

/* ============================================================================
   2027 BUDGET NOTES PASS (Troy 2026-11-11, KB Sources/2027 Budget notes.md, agreed on all)
   ========================================================================== */

/** One-time items out of the trailing-12 (KB A4). Each entry takes `amount` OFF the posted figure
    of calendar month `month` (1-12) of `gl`, before ANY formula reads the history: shapes, growth,
    ratios to GPR / wages and the flat-fee base all see the normalized month. Returns the adjusted
    calendar and the total removed per GL (for the chips). Never applied unless typed. */
export function applyT12Adjust(actual: Record<string, Months> | null | undefined, adj: T12Adjust[] | null | undefined): { actual: Record<string, Months> | null; byGl: Record<string, number> } {
  const byGl: Record<string, number> = {};
  if (!actual || !adj || !adj.length) return { actual: actual || null, byGl };
  const out: Record<string, Months> = { ...actual };
  for (const a of adj) {
    const m = Math.round(Number(a?.month));
    const amt = Number(a?.amount);
    if (!a?.gl || !(m >= 1 && m <= 12) || !Number.isFinite(amt) || !amt) continue;
    const cur = (out[a.gl] || zero12()).slice() as Months;
    cur[m - 1] = r2(cur[m - 1] - amt);
    out[a.gl] = cur;
    byGl[a.gl] = r2((byGl[a.gl] || 0) + amt);
  }
  return { actual: out, byGl };
}

/** SMALL T12 LINES (Troy 2026-11-23: "zero out any T12 item under $200 in total, or move all of those balances into
    another GL (or multiple)"). `map[gl]` = 'zero' → the line is budgeted at nothing (its history stays as it posted);
    another GL code → the line's months are ADDED to that GL's months and taken off its own, so that GL's own formula
    budgets the money and this line comes out at nothing. A move onto a GL that is itself moved follows on to the last
    one; a loop, or a GL not in the chart, leaves the money where it is (the line is still zeroed). Returns the moved
    calendar and, per GL, what left (`out`) and what came in (`inn`), at the history's own totals. Nothing applies
    unless picked. */
export const SMALL_T12_LIMIT = 200;
export interface SmallT12Out { to: string | null; t12: number }
export interface SmallT12In { from: string[]; t12: number }
export function applySmallT12(actual: Record<string, Months> | null | undefined, map: Record<string, string> | null | undefined, known?: (gl: string) => boolean):
  { actual: Record<string, Months> | null; out: Record<string, SmallT12Out>; inn: Record<string, SmallT12In> } {
  const out: Record<string, SmallT12Out> = {};
  const inn: Record<string, SmallT12In> = {};
  const entries = Object.entries(map || {}).filter(([gl, v]) => gl && v);
  if (!entries.length) return { actual: actual || null, out, inn };
  const m = new Map(entries.map(([gl, v]) => [String(gl), String(v)]));
  const finalOf = (gl: string): string | null => {
    const seen = new Set([gl]);
    let to = m.get(gl)!;
    while (to !== 'zero' && m.has(to)) {
      if (seen.has(to)) return null;   // a loop: nowhere to go
      seen.add(to);
      to = m.get(to)!;
    }
    return to === 'zero' || to === gl || (known && !known(to)) ? null : to;
  };
  const cal: Record<string, Months> = { ...(actual || {}) };
  const src = actual || {};
  for (const [gl, v] of m) {
    const months = (src[gl] || zero12()).slice() as Months;
    const t12 = r2(sum(months));
    const to = v === 'zero' ? null : finalOf(gl);
    out[gl] = { to, t12 };
    if (!to) continue;
    const cur = (cal[to] || zero12()).slice() as Months;
    cal[to] = cur.map((x, i) => r2(x + months[i])) as Months;
    const e = inn[to] || (inn[to] = { from: [], t12: 0 });
    e.from.push(gl);
    e.t12 = r2(e.t12 + t12);
  }
  // a moved GL keeps nothing (A → B → C: A's months and B's own both land on C, not on B)
  for (const gl of m.keys()) if (out[gl].to) cal[gl] = zero12();
  return { actual: cal, out, inn };
}

/* GUTTERS IN MARCH AND NOVEMBER (Troy 2026-11-17: "March and November for gutters"): a gutter contract (GL 6808 GUTTERS /
   DOWN SPOUTS, or "gutter" in its vendor or review item) bills its spring cleaning in March and its fall cleaning in
   November, on every budget, whatever months it was entered with. A bill month in January–June is spring, July–December
   fall; a contract billed in both seasons keeps its split, one payment each. A gutter contract billed every month (no
   months set) is left as it is. */
export const GUTTER_SPRING = 3, GUTTER_FALL = 11;
export function isGutterContract(c: Contract): boolean {
  return String(c.gl) === '6808' || /gutter/i.test(String(c.vendor || '')) || /gutter/i.test(String(c.review?.item || ''));
}
export function gutterSchedule(c: Contract): Contract {
  if (!isGutterContract(c)) return c;
  const season = (m: number) => (m >= 1 && m <= 6 ? GUTTER_SPRING : GUTTER_FALL);
  if (c.kind === 'annual') return { ...c, billMonth: season(Number(c.billMonth) || 1) };
  if (!c.months || !c.months.length) return c;
  return { ...c, months: [...new Set(c.months.map((m) => season(Math.round(Number(m)))))].sort((a, b) => a - b) };
}
/** A contract's amounts in BUDGET-month order (index 0 = the budget's start month). */
export function contractMonths(c0: Contract, units: number, startMonth = 1): Months {
  const c = gutterSchedule(c0);
  const out = zero12();
  const billed = (c.months && c.months.length ? c.months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    .map((m) => Math.round(Number(m))).filter((m) => m >= 1 && m <= 12);
  const amt = Number(c.amount) || 0;
  if (!amt || !billed.length) return out;
  const step = (cal: number): number => (c.stepMonth && c.stepPct && cal >= Number(c.stepMonth) ? 1 + Number(c.stepPct) : 1);
  for (let i = 0; i < 12; i++) {
    const cal = calMonthOf(startMonth, i);                         // 1-12
    let v = 0;
    if (c.kind === 'annual') v = cal === Number(c.billMonth || 1) ? amt : 0;
    else if (!billed.includes(cal)) v = 0;
    else if (c.kind === 'perUnit') v = (amt * (units || 0)) / billed.length;
    else v = c.per === 'total' ? amt / billed.length : amt;
    out[i] = r2(v * step(cal));
  }
  return out;
}

/** The contracts on file by GL (a GL off the chart or a zero amount is skipped). */
export function contractsByGl(cs: Contract[] | null | undefined, onChart: (gl: string) => boolean): Map<string, Contract[]> {
  const out = new Map<string, Contract[]>();
  for (const c of cs || []) {
    if (!c || !c.gl || !onChart(c.gl) || !(Number(c.amount) > 0)) continue;
    if (!out.has(c.gl)) out.set(c.gl, []);
    out.get(c.gl)!.push(c);
  }
  return out;
}
/** One GL's line from its contracts: their months summed — the whole line ('replace', when any contract replaces) or
    on top of the line's own formula ('add', when all add). The driver lists each contract with the months it bills (the
    grid marks those cells and names the contracts on hover); a contract from the review workbook also carries its row.
    `pct` (Troy 2026-11-18: "show a % increase to increase over contract cost in same months"): each month's contract
    cost x (1 + pct), so the line keeps the contracts' billing months; `cost` = the contract cost by month before it. */
export function contractLine(cs: Contract[], units: number, startMonth: number, prev: { months: Months; driver?: any } | null, pct = 0): { months: Months; driver: Record<string, any> } {
  const add = cs.every((c) => c.mode === 'add');
  const tot = zero12();
  const items = cs.map((c) => {
    const m = contractMonths(c, units, startMonth);
    m.forEach((v, i) => { tot[i] = r2(tot[i] + v); });
    // each contract's own months by budget month, so the grid can name what bills in a cell
    const byMonth = m.map((v) => r2(v));
    return { vendor: c.vendor || '', annual: r2(sum(m)), kind: c.kind, months: m.map((v, i) => (v ? i : -1)).filter((i) => i >= 0), byMonth, ...(c.review ? { review: c.review } : {}) };
  });
  const k = Number.isFinite(Number(pct)) ? Number(pct) : 0;
  const up = k ? tot.map((v) => r2(v * (1 + k))) as Months : tot;
  const months = add && prev ? prev.months.map((v, i) => r2(v + up[i])) as Months : up;
  return { months, driver: { method: 'contract', mode: add ? 'add' : 'replace', items, ...(k ? { pct: k, cost: tot } : {}), ...(add && prev ? { base: prev.driver } : {}) } };
}

/** Recurring journal splits by site (KB A1: "Every month, 41.11% of common electric, sewer, trash,
    water, insurance, management fee and RE tax moves to TPNDC... Budget on the same basis").
    6924 added 2026-11-18 (Troy): the Oct-2026 statement splits the Legend landscaping + snow contract
    exactly 58.89 / 41.11 ($2,768 TPND / $1,932 TPNDC of $4,700), as it does 6108 / 6112 / 6116 /
    6604 / 6614 / 6622. 41.11% is Chevron's pro-rata share; TPNDC's part goes into the CAM pool. */
export const ALLOC_OUT_DEFAULTS: Record<string, AllocOut> = {
  tpnd: { to: 'tpndc', pct: 0.4111, gls: ['6604', '6614', '6620', '6622', '6108', '6112', '6116', '6924'] },
};
/* REVIEW-CHECKLIST DEFAULTS (Troy 2026-11-18). */
/** Fixed-dollar fees (not grown at the rent rate) and bad-debt recovery (about the T12): growth only when typed on the row. */
export const FIXED_DOLLAR_GLS = new Set(['5117', '5126', '5155', '5168', '5140', '5110']);
/** Bad-debt recovery: the T12 total spread flat (the delinquency chain is opt-in: inputs.recoveryChain / recoveryPct). */
export const RECOVERY_FLAT_GLS = new Set(['5110']);
/** Utility bills whose trailing-12 is smoothed before the formula reads it (smoothBills): electric and gas common,
    sewer, trash, water. inputs.gapFill turns it off / on per GL (Troy 2026-11-23: "especially for utilities"). Not the
    vacant-unit lines: their empty months are real. */
export const GAP_FILL_GLS = new Set(['6604', '6608', '6614', '6620', '6622']);
/** November gift cards (Troy 2026-11-18): $ per employee x the employees allocated to the property. */
export const GIFT_CARD_GL = '6318';
export const GIFT_CARD_PER_EMPLOYEE = 500;
/** When a line's money lands, by GL (inputs.timing overrides; null turns one off). */
export const TIMING_DEFAULTS: Record<string, { kind: 'once' | 'quarters'; month?: number }> = {
  '5178': { kind: 'once', month: 1 },    // vendor rebates: January
  '6324': { kind: 'once', month: 2 },    // licenses: February apartment association dues
  '6318': { kind: 'once', month: 11 },   // employee relations: November gift cards
  '6421': { kind: 'once', month: 2 },    // 401(k): the February employer match
  '6408': { kind: 'quarters' },          // bonuses: the same each quarter
};
export function timingFor(inputs: Pick<BudgetInputs, 'timing'> | null | undefined, gl: string, defaults: Record<string, { kind: 'once' | 'quarters'; month?: number }> | null = TIMING_DEFAULTS): { kind: 'once' | 'quarters'; month?: number } | null {
  const t = inputs?.timing?.[gl];
  if (t === null) return null;
  if (t && (t.kind === 'quarters' || (t.kind === 'once' && Number(t.month) >= 1 && Number(t.month) <= 12))) return t;
  return (defaults || TIMING_DEFAULTS)[gl] || null;
}
/** THE REGION'S OWN MONTHS (Kara Garrison 2026-11-23, AGMO / FPMO / PWMO: licenses "locked on putting it all to February
    which is not correct", vendor rebates "largest in March not Jan"): the timing defaults come from the region's review
    checklist (Settings -> Budget review checklist), so a region whose dues or rebates land in another month changes the
    check's month there and every budget follows. A 'peak' rule with a month = a one-time month; 'quarterlySame' = the
    same each quarter. No rules = the built-in table. */
export function timingDefaultsFromRules(rules: { gl: string; kind: string; month?: number | null }[] | null | undefined): Record<string, { kind: 'once' | 'quarters'; month?: number }> {
  if (!rules || !rules.length) return { ...TIMING_DEFAULTS };
  const out: Record<string, { kind: 'once' | 'quarters'; month?: number }> = {};
  for (const r of rules) {
    const gl = String(r.gl || '');
    if (r.kind === 'peak' && Number(r.month) >= 1 && Number(r.month) <= 12) out[gl] = { kind: 'once', month: Math.round(Number(r.month)) };
    else if (r.kind === 'quarterlySame') out[gl] = { kind: 'quarters' };
  }
  return out;
}
const medianOf = (xs: number[]): number => { const s = xs.slice().sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
/** The share of a year that is one-time: the LARGEST month when it stands out (at least 1.5x the median and $1 over
    it, as the review check reads a spike), above the median. 1 for a once-a-year amount, 0 for a steady line.
    Only that one month (Kara Garrison 2026-11-23, employee relations / licenses: "needs a higher amount in August and
    Dec for summer and holiday parties" / "putting too much into Feb"): every spike used to be swept into the one-time
    month, so a second real event in the history was flattened and moved with it. The other months keep their pattern. */
export function spikeIndex(v: number[]): number {
  const m = medianOf(v);
  let bi = -1;
  v.forEach((x, i) => { if (x >= 1.5 * m && x > m + 1 && (bi < 0 || x > v[bi])) bi = i; });
  return bi;
}
export function spikeShare(cal: number[]): number {
  const v = cal.map((x) => Math.max(0, Number(x) || 0));
  const tot = v.reduce((a, b) => a + b, 0);
  if (!(tot > 0)) return 0;
  const bi = spikeIndex(v);
  return bi < 0 ? 0 : Math.min(1, (v[bi] - medianOf(v)) / tot);
}
/** The line with `share` of its year in calendar `month` and the rest over the year on its own pattern with its spikes
    cut back to the run rate. Total kept to the cent. */
export function retimeOnce(months: Months, month: number, startMonth: number, share: number): { months: Months; amount: number } | null {
  const total = r2(months.reduce((a, b) => a + b, 0));
  if (!(total > 0)) return null;
  const t = (month - startMonth + 12) % 12;
  const amount = r2(total * Math.min(1, Math.max(0, share)));
  const pos = months.map((x) => Math.max(0, x));
  const m = medianOf(pos);
  const bi = spikeIndex(pos);   // the one-time month moves; a second spike stays where it is
  const capped = pos.map((x, i) => (i === bi ? m : x));
  const cs = capped.reduce((a, b) => a + b, 0);
  const rest = r2(total - amount);
  const out = capped.map((x) => (cs > 0 ? r2((rest * x) / cs) : r2(rest / 12))) as Months;
  out[t] = r2(out[t] + amount);
  const d = r2(total - out.reduce((a, b) => a + b, 0));
  if (d) out[t] = r2(out[t] + d);
  return { months: out, amount };
}
/** The same amount each CALENDAR quarter, months inside a quarter on the line's average quarter pattern. */
export function evenQuarters(months: Months, startMonth: number): Months | null {
  const total = r2(months.reduce((a, b) => a + b, 0));
  if (!total) return null;
  const cal = Array.from({ length: 12 }, (_, c) => months[(c - (startMonth - 1) + 12) % 12] || 0);
  const w = [0, 1, 2].map((p) => [0, 1, 2, 3].reduce((a, q) => a + Math.abs(cal[q * 3 + p]), 0));
  const ws = w[0] + w[1] + w[2];
  const share = ws > 0 ? w.map((x) => x / ws) : [1 / 3, 1 / 3, 1 / 3];
  const outCal = Array.from({ length: 12 }, (_, c) => r2((total / 4) * share[c % 3]));
  const d = r2(total - outCal.reduce((a, b) => a + b, 0));
  if (d) { const bi = outCal.reduce((b, v, i) => (Math.abs(v) > Math.abs(outCal[b]) ? i : b), 11); outCal[bi] = r2(outCal[bi] + d); }
  return Array.from({ length: 12 }, (_, i) => outCal[(startMonth - 1 + i) % 12]) as Months;
}
/** A monthly bill's trailing-12 smoothed before the formula reads it (Troy 2026-11-23: "Gap Fill shouldnt just jam a
    number in there - it should auto smooth the GL, especially for utilities"). The old fill put the average of the
    months either side into a missed month, so a missed bill followed by a double one (GRKS sewer: Nov $0, Dec $8,708 on
    a $4,381 bill) was budgeted twice. Now the history is read in TIME order (oldest month first, so a catch-up bill
    looks back at the months it covers) and, as the row tool's gentle smoothing (app.js smoothGentle) does:
      1. a credit month (against the line's sign) is taken out of the nearest months above the typical one;
      2. a catch-up bill (over 1.5x the typical month and 1.5x the months beside it) gives its EXCESS back to the low
         months within three months of it, nearest first and the months before it first, each filled only up to the
         typical month. What does not fit stays where it posted;
      3. a month still at nothing (a missed bill nothing caught up, or a credit month once netted) is brought up to the
         billed months either side (never above the typical month), taken from every other month in proportion, as
         the row tool fills a drop. No money is added (CLND gas: a January refund left January budgeted at $0).
         Only up to three such months.
    Every step keeps the year's total to the cent. Only a monthly bill (8+ months billed of 12); a line with nothing
    wrong comes back null. Months are calendar months 1-12. */
export interface BillSmooth {
  cal: Months;
  spread: { from: number; to: number[]; amount: number }[];
  credits: { at: number; amount: number }[];
  filled: number[];
  refill: number;
}
export function smoothBills(cal: Months, lastMonth: number, gl: string): BillSmooth | null {
  const total = r2(sum(cal));
  const sign = parseInt(gl, 10) >= 6000 || total >= 0 ? 1 : -1;
  const L = (((Math.round(Number(lastMonth)) || 12) - 1) % 12 + 12) % 12;   // calendar index of the last T12 month
  const calOf = (k: number): number => (L + 1 + k) % 12;                    // time position (0 = oldest) -> calendar index
  const w = Array.from({ length: 12 }, (_, k) => (Number(cal[calOf(k)]) || 0) * sign);
  if (w.filter((v) => Math.abs(v) >= 1).length < 8) return null;           // not a monthly bill
  const pos = w.filter((v) => v > 0).sort((a, b) => a - b);
  const med = pos.length ? pos[Math.floor((pos.length - 1) / 2)] : 0;
  if (!(med > 0)) return null;
  const near = (i: number, d: number): number[] => [i - d, i + d].filter((j) => j >= 0 && j < 12);
  const spread: BillSmooth['spread'] = [];
  const credits: BillSmooth['credits'] = [];
  // 1. credits
  for (let i = 0; i < 12; i++) {
    if (!(w[i] <= -1)) continue;
    const amt = -w[i];
    let need = amt; w[i] = 0;
    for (const floor of [med, 0]) for (let d = 1; d < 12 && need > 0.005; d++) for (const j of near(i, d)) {
      const take = Math.min(need, Math.max(0, w[j] - floor));
      if (take > 0) { w[j] -= take; need -= take; }
    }
    if (need > 0.005) w[i] = -need;
    if (amt - need >= 1) credits.push({ at: calOf(i) + 1, amount: r2(amt - need) });
  }
  // 2. catch-up bills
  for (let i = 0; i < 12; i++) {
    const nb = Math.max(...[i - 1, i + 1].filter((j) => j >= 0 && j < 12).map((j) => w[j]));
    if (!(w[i] > 1.5 * med && w[i] - med >= 50 && w[i] > 1.5 * nb)) continue;
    let excess = w[i] - med, moved = 0;
    const to: number[] = [];
    for (let d = 1; d <= 3 && excess > 0.005; d++) for (const j of near(i, d)) {
      const give = Math.min(excess, Math.max(0, med - w[j]));
      if (give > 0.005) { w[j] += give; w[i] -= give; excess -= give; moved += give; to.push(calOf(j) + 1); }
    }
    if (moved >= 1) spread.push({ from: calOf(i) + 1, to, amount: r2(moved) });
  }
  // 3. a month still at nothing: brought up to the months either side, taken from every other month in proportion
  const filled: number[] = [];
  let refill = 0;
  const empty = w.map((v, k) => (Math.abs(v) < 1 ? k : -1)).filter((k) => k >= 0);
  if (empty.length && empty.length <= 3) {
    const billed = (k: number): boolean => Math.abs(w[k]) >= 1;
    const target = empty.map((k) => {
      let p = k - 1; while (p >= 0 && !billed(p)) p--;
      let n = k + 1; while (n < 12 && !billed(n)) n++;
      const sides = [p >= 0 ? w[p] : null, n < 12 ? w[n] : null].filter((v): v is number => v != null && v > 0);
      return sides.length ? Math.min(med, sides.reduce((a, b) => a + b, 0) / sides.length) : 0;
    });
    const need = target.reduce((a, b) => a + b, 0);
    const isEmpty = new Set(empty);
    const rest = w.reduce((a, v, k) => a + (isEmpty.has(k) ? 0 : Math.max(0, v)), 0);
    if (need >= 1 && rest > need) {
      const k2 = (rest - need) / rest;
      for (let k = 0; k < 12; k++) if (!isEmpty.has(k) && w[k] > 0) w[k] *= k2;
      empty.forEach((k, x) => { if (target[x] > 0) { w[k] = target[x]; filled.push(calOf(k) + 1); } });
      refill = need;
    }
  }
  if (!spread.length && !credits.length && !filled.length) return null;
  const out = zero12();
  for (let k = 0; k < 12; k++) out[calOf(k)] = r2(w[k] * sign);
  const d = r2(total - sum(out));
  if (d) { let bi = 0; out.forEach((v, i) => { if (Math.abs(v) > Math.abs(out[bi])) bi = i; }); out[bi] = r2(out[bi] + d); }
  return { cal: out, spread, credits, filled: filled.sort((a, b) => a - b), refill: r2(refill) };
}

/** The companion's monthly income that sits in the management-fee basis, in budget-month order
    (TPND: the fee is the agreement rate on TPND + TPNDC income, then 41.11% of it journals to TPNDC).
    `monthly` from the first month, `stepTo` from calendar month `stepMonth` (Chevron: 8/1). */
export function allocFeeIncome(alloc: AllocOut | null | undefined, startMonth = 1): Months | null {
  const fi = alloc?.feeIncome;
  const base = Number(fi?.monthly) || 0;
  if (!fi || !(base > 0)) return null;
  const sm = Math.round(Number(fi.stepMonth) || 0), to = Number(fi.stepTo) || 0;
  const stepIdx = sm >= 1 && sm <= 12 && to > 0 ? (sm - startMonth + 12) % 12 : 12;   // budget month the step lands in
  return Array.from({ length: 12 }, (_, i) => r2(i >= stepIdx ? to : base)) as Months;
}
/** The fee % a budget starts at when nobody typed one. The template's Q4 actual is the property's posted fee ÷ ITS OWN
    income; when 6112 is split to a companion (TPND → TPNDC) that posted fee was billed on both books' income, so the
    actual reads about double (TPND 2027: 8.44% = 4% of TPND + TPNDC). Then the fee matrix's base rate is the default
    (Troy 2026-12-08: "What is going on with TPND's Management fee?? When reverted to default, shows as 8.44%"). */
export function defaultMgmtPct(tpl: Pick<TemplateData, 'mgmtFee'> | null | undefined, alloc: AllocOut | null | undefined): number | null {
  if (alloc && alloc.gls.includes('6112')) {
    const base = Object.values(tpl?.mgmtFee?.matrix || {}).map(Number).filter((v) => Number.isFinite(v) && v > 0);
    if (base.length) return Math.min(...base);
  }
  const a = tpl?.mgmtFee?.actualPct;
  return a ? Math.round(a * 10000) / 10000 : null;
}
export function allocOutFor(inputs: Pick<BudgetInputs, 'allocOut'> | null | undefined, propertyCode: string | null | undefined): AllocOut | null {
  if (inputs && inputs.allocOut !== undefined) return inputs.allocOut && inputs.allocOut.pct > 0 ? inputs.allocOut : null;
  return ALLOC_OUT_DEFAULTS[String(propertyCode || '').toLowerCase()] || null;
}
/** Methods that build a line from something OTHER than the property's own posted history: those
    are the gross figures the allocation has to come off. */
export const ALLOC_ENGINE_METHODS = new Set(['corpRate', 'mgmtPct', 'contract', 'suggested']);

/** Flat-fee utility income from the package schedule (KB A5: FHND $85/$115/$145, PHND $73/$108/$133
    by bedroom; renewals switch to the flat fee at lease expiration). Per occupied unit, month m:
    share(m) x F + (1 - share(m)) x R, where F = the schedule's unit-weighted fee, R = what a unit
    still on RUBS paid in the last actual month (backed out of that month's income and onFlatPct),
    and share(m) = onFlatPct + (1 - onFlatPct) x (leases ending from `convertFrom` through m / leases).
    Returns the monthly total (budget-month order), or null when the schedule is incomplete. */
export function flatFeeFromSchedule(sch: FeeSchedule, opts: { lastIncome: number; occLast: number; units: number; vacPct: Months; leases?: Lease[] | null; year: number; startMonth?: number }): { months: Months; F: number; R: number; share: Months } | null {
  const beds = Object.keys(sch.fees || {}).filter((b) => Number(sch.fees[b]) > 0 && Number(sch.units?.[b]) > 0);
  const schedUnits = beds.reduce((a, b) => a + Number(sch.units[b]), 0);
  if (!beds.length || !schedUnits) return null;
  const F = beds.reduce((a, b) => a + Number(sch.fees[b]) * Number(sch.units[b]), 0) / schedUnits;
  const units = opts.units || schedUnits;
  const s0 = Math.min(1, Math.max(0, Number(sch.onFlatPct) || 0));
  const occupiedLast = units * (opts.occLast || 1);
  const L = occupiedLast > 0 ? opts.lastIncome / occupiedLast : 0;
  const R = s0 < 1 ? Math.max(0, (L - s0 * F) / (1 - s0)) : F;
  const startMonth = opts.startMonth || 1;
  const startAbs = opts.year * 12 + (startMonth - 1);
  const cf = /^(\d{4})-(\d{1,2})/.exec(String(sch.convertFrom || ''));
  const fromIdx = cf ? Number(cf[1]) * 12 + Number(cf[2]) - 1 - startAbs : -1;   // relative to month 0
  const leases = opts.leases || [];
  const idx = leases.map((l) => leaseEndIndex(l.e, startAbs)).filter((v): v is number => v != null);
  const share = zero12();
  const months = zero12();
  for (let i = 0; i < 12; i++) {
    const turned = leases.length ? idx.filter((k) => k >= fromIdx && k <= i).length / leases.length : 0;
    share[i] = Math.min(1, s0 + (1 - s0) * turned);
    const perUnit = share[i] * F + (1 - share[i]) * R;
    months[i] = r2(units * (1 - (opts.vacPct[i] || 0)) * perUnit);
  }
  return { months, F: r2(F), R: r2(R), share };
}

/* ============================================================================
   2027 BUDGET GUIDANCE (exec team, Troy 2026-11-11): "The ones we MUST more or less adhere to are
   rental income, total income, total expenses, and any specific changes called out. NOI targets
   are the most important of all." A scorecard only: nothing here changes a budget. Ranges are
   per region (app_meta.guidance) and start at the exec team's numbers.
   ========================================================================== */
/* ONE number per target (Troy 2026-11-11: "the targets are ranges right now, whereas they should just be
   a number"). A line within `tolerance` of its number is on target. */
export interface BudgetGuidance {
  incomePct: number;                            // total income vs October T12
  expensePct: number;                           // total expenses vs October T12
  spreadMax: number;                            // expense growth may exceed income growth by at most this
  noiPct: number;                               // NOI vs October T12 (at least)
  noiVsCyBudget: boolean;                       // NOI must not be below the current budget
  marchVsLastPct: number;                       // March rental income vs the last actual month's (October), at least
  insurancePerUnit: number;                     // 6108 $/unit/yr
  reTaxPct: number;                             // 6116 vs T12
  payrollPct: number;                           // payroll category vs T12
  /** CEILINGS for the colour / scorecard (Troy 2026-11-12, the memo's top of range: expenses 3.0-3.5%, payroll 3-4%).
      The single numbers above stay the fill / tie targets; a line is green at or under its ceiling. */
  expenseMax: number;
  payrollMax: number;
  spPctCapital: number;                         // SP as a share of capital, a starting point
  tolerance: number;                            // how close a TIE lands on its number (colours use floors / ceilings)
  /** THE GUIDANCE'S OWN T12 (Troy 2026-12-07: a Nov T12 upload had the March check reading Nov, "But the criteria is
      still based on Oct T12 ... Need to be able to see if we are hitting the criteria based on Oct T12"): the scorecard
      reads the T12 through this month of the year before the budget (10 = October), whatever newer T12 is on file. */
  t12Month: number;
}
export const DEFAULT_GUIDANCE: BudgetGuidance = {
  incomePct: 0.03, expensePct: 0.03, spreadMax: 0.005, noiPct: 0.025, noiVsCyBudget: true, marchVsLastPct: 0.015,
  insurancePerUnit: 275, reTaxPct: 0.03, payrollPct: 0.035, expenseMax: 0.035, payrollMax: 0.04, spPctCapital: 0.02, tolerance: 0.0025, t12Month: 10,
};
/** A site's own UW insurance $/unit counts only when it is ELEVATED (a flood zone, a lender-required policy): more than
    `ELEVATED_INSURANCE_FACTOR` over the guidance rate. Troy 2026-11-12: CWND / RRND ($360) keep theirs; "For new sites
    at $285, they go to $275, as they are 'normal' properties. ie they are not in a flood zone". Else null. */
export const ELEVATED_INSURANCE_FACTOR = 1.1;
export function elevatedInsuranceRate(rate: number | null | undefined, guidance?: Partial<BudgetGuidance> | null): number | null {
  const g = Number(guidance?.insurancePerUnit) || DEFAULT_GUIDANCE.insurancePerUnit;
  const r = Number(rate) || 0;
  return r > g * ELEVATED_INSURANCE_FACTOR ? Math.round(r * 100) / 100 : null;
}
/** The ceilings in force: never under the target number itself. */
export const expenseCeil = (G: BudgetGuidance): number => Math.max(G.expensePct, G.expenseMax ?? G.expensePct);
export const payrollCeil = (G: BudgetGuidance): number => Math.max(G.payrollPct, G.payrollMax ?? G.payrollPct);
/** Settings saved before single numbers (ranges): the low end of each range becomes the number. */
export function normalizeGuidance(g: Record<string, any> | null | undefined): BudgetGuidance {
  const v: Record<string, any> = { ...(g || {}) };
  const take = (to: string, ...from: string[]) => { if (v[to] == null) for (const f of from) if (v[f] != null) { v[to] = v[f]; break; } };
  take('incomePct', 'incomeMin'); take('expensePct', 'expenseMin'); take('noiPct', 'noiMin'); take('marchVsLastPct', 'marchVsLastMin');
  if (v.payrollPct == null && v.payrollMin != null && v.payrollMax != null) v.payrollPct = (Number(v.payrollMin) + Number(v.payrollMax)) / 2;
  const out: any = { ...DEFAULT_GUIDANCE };
  for (const k of Object.keys(DEFAULT_GUIDANCE)) if (v[k] != null && (typeof DEFAULT_GUIDANCE[k as keyof BudgetGuidance] === 'boolean' || Number.isFinite(Number(v[k])))) out[k] = typeof DEFAULT_GUIDANCE[k as keyof BudgetGuidance] === 'boolean' ? !!v[k] : Number(v[k]);
  return out;
}
export type GuideStatus = 'ok' | 'check' | 'bad' | 'info';
/** Rounding allowance on a guidance floor / ceiling (0.05 pt): a line that shows as the target counts as on it. */
export const GUIDE_EPS = 0.0005;
export interface GuideItem { key: string; label: string; value: string; target: string; status: GuideStatus; must?: boolean }
export interface GuideResult {
  growth: { rental: number | null; income: number | null; expense: number | null; noi: number | null; noiVsCy: number | null };
  items: GuideItem[];
  /** rental income (5070) by calendar quarter of the budget, and Q4 vs Q1 */
  quarters: number[]; q4VsQ1: number | null;
  flags: number; bad: number;
  /** 'uw' = the UW scorecard of a new acquisition (uwCheck), with its cash-on-cash against the UW's */
  kind?: 'uw';
  coc?: { budget: number | null; uw: number | null };
}
const g2 = (a: number, b: number | null | undefined): number | null => (b ? (a - b) / Math.abs(b) : null);
const pctTxt = (v: number | null, d = 1): string => { if (v == null) return '—'; const t = (v * 100).toFixed(d); return Number(t) === 0 ? `${(0).toFixed(d)}%` : `${v > 0 ? '+' : ''}${t}%`; };
const rng = (a: number, b: number): string => `${(a * 100).toFixed(a * 1000 % 10 ? 2 : 1)}–${(b * 100).toFixed(b * 1000 % 10 ? 2 : 1)}%`;
/** Budget lines (budget-month order) against the guidance's T12 (calendar; October by default, `t12Month`), the
    current-year budget (calendar), and the guidance ranges. Pure. */
const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function guidanceCheck(a: {
  lines: BudgetLine[]; coaList: CoaAccount[]; t12: Record<string, Months> | null | undefined; cyBudget?: Record<string, Months> | null;
  lastMonth: number; startMonth?: number; units: number; capital: number; guidance?: Partial<BudgetGuidance> | null;
  /** the site's own insurance $/unit from its UW model (Troy 2026-11-12: "CWND and RRND have elevated insurance rates in
      the model, so don't suggest changing things like that"): used instead of the guidance rate when higher */
  insurancePerUnit?: number | null;
}): GuideResult | null {
  if (!a.t12 || !Object.keys(a.t12).length) return null;
  const G: BudgetGuidance = normalizeGuidance(a.guidance as any);
  // DIRECTION (Troy 2026-11-12, the 2027 memo: "If we are above rental income, it should be green, not red.
  // Reverse is true for expenses"): an income number is a FLOOR, an expense number a CEILING. GUIDE_EPS only
  // absorbs rounding, so a line that shows as the target counts as on it.
  const atLeast = (v: number | null, t: number): GuideStatus => (v == null ? 'info' : v >= t - GUIDE_EPS ? 'ok' : 'check');
  const atMost = (v: number | null, t: number): GuideStatus => (v == null ? 'info' : v <= t + GUIDE_EPS ? 'ok' : 'check');
  const start = a.startMonth || 1;
  const bud = rollup(new Map(a.lines.map((l) => [l.gl_code, l.months])));
  const ref = rollup(new Map(Object.entries(a.t12)));
  const T = (m: Map<string, Months>, c: string) => sum(m.get(c) || zero12());
  const rental = g2(T(bud, '5070'), T(ref, '5070'));
  const income = g2(T(bud, '5500'), T(ref, '5500'));
  const expense = g2(T(bud, '7279'), T(ref, '7279'));
  const noi = g2(T(bud, '7280'), T(ref, '7280'));
  const cy = a.cyBudget && Object.keys(a.cyBudget).length ? rollup(new Map(Object.entries(a.cyBudget))) : null;
  // a CY budget covering only the months owned (a 2026 acquisition budget) is annualized: × 12 ÷ its months with NOI (spec 1.4)
  const cyMonths = cy ? (cy.get('7280') || zero12()).filter((v) => Math.abs(v) > 0.5).length : 0;
  const cyNoi = cy ? T(cy, '7280') * (cyMonths && cyMonths < 12 ? 12 / cyMonths : 1) : null;
  const noiVsCy = cyNoi ? g2(T(bud, '7280'), cyNoi) : null;
  const items: GuideItem[] = [];
  const add = (key: string, label: string, value: string, target: string, status: GuideStatus, must = false) => items.push({ key, label, value, target, status, must });
  const inR = (v: number | null, lo: number, hi: number): GuideStatus => (v == null ? 'info' : v >= lo - 1e-9 && v <= hi + 1e-9 ? 'ok' : 'check');

  // NOI first: the most important of all
  add('noi', `NOI vs ${MON_LONG[a.lastMonth - 1] || 'October'} T12`, pctTxt(noi), `${pctTxt(G.noiPct)} or better`, noi == null ? 'info' : noi < 0 ? 'bad' : noi >= G.noiPct - 1e-9 ? 'ok' : 'check', true);
  if (G.noiVsCyBudget && cyNoi) add('noicy', `NOI vs current (2026) budget${cyMonths && cyMonths < 12 ? ` (annualized, ${cyMonths} mo)` : ''}`, pctTxt(noiVsCy), 'not lower', noiVsCy != null && noiVsCy < -1e-9 ? 'bad' : 'ok', true);
  add('income', `Total income vs ${MON_LONG[a.lastMonth - 1] || 'October'} T12`, pctTxt(income), `${pctTxt(G.incomePct)} or better`, atLeast(income, G.incomePct), true);
  add('expense', `Total expenses vs ${MON_LONG[a.lastMonth - 1] || 'October'} T12`, pctTxt(expense), `${pctTxt(expenseCeil(G))} or less`, atMost(expense, expenseCeil(G)), true);
  if (income != null && expense != null) {
    const spread = expense - income;
    add('spread', 'Expense growth over income growth', `${spread > 0 ? '+' : ''}${(spread * 10000).toFixed(0)} bps`, `at most +${Math.round(G.spreadMax * 10000)} bps`, spread > G.spreadMax + 1e-9 ? 'check' : 'ok', true);
  }
  add('rental', `Rental income vs ${MON_LONG[a.lastMonth - 1] || 'October'} T12`, pctTxt(rental), 'Q1 aggressive; no hockey stick', 'info', true);
  // March rental income vs the last actual month's (October)
  const lastRental = (ref.get('5070') || zero12())[a.lastMonth - 1] || 0;
  const iMar = (3 - start + 12) % 12;
  const marRental = (bud.get('5070') || zero12())[iMar] || 0;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (lastRental) {
    const v = g2(marRental, lastRental);
    add('march', `March rental income vs ${MON[a.lastMonth - 1]} actual`, pctTxt(v, 2), `${pctTxt(G.marchVsLastPct, 2)} or better`, v == null ? 'info' : v >= G.marchVsLastPct - 1e-9 ? 'ok' : 'check', true);
  }
  // specific changes called out
  const line = (gl: string) => a.lines.find((l) => l.gl_code === gl);
  const ins = line('6108');
  if (ins && a.units) {
    const d: any = ins.driver || {};
    const gross = d.allocOut ? d.allocOut.gross : sum(ins.months);
    const perUnit = gross / a.units;
    const rate = Math.max(G.insurancePerUnit, Number(a.insurancePerUnit) || 0);
    add('ins', 'Insurance per unit', `$${perUnit.toFixed(2)}${d.allocOut ? ' (before the journal split)' : ''}`, `$${Math.round(rate * 100) / 100} or less${rate > G.insurancePerUnit ? ' (this site\'s UW rate)' : ''}`, perUnit <= rate + 1 ? 'ok' : 'check');
  }
  const taxT12 = sum(a.t12['6116'] || zero12());
  if (taxT12) {
    const tl = line('6116'); const d: any = tl?.driver || {};
    const gross = d.allocOut ? d.allocOut.gross : sum(tl?.months || zero12());
    // built on the current accrual (taxAccrual): measured against that year, not a T12 that still carries last year's rate
    if (d.reTax) {
      // from the bill (spec §2): A = the year-before estimate × (1 + g); B (a sale not yet on the roll) is higher on purpose
      const rt = d.reTax;
      const base = rt.a ? rt.a / (1 + RE_TAX_G) : null;
      const vb = base ? g2(gross, base) : null;
      add('tax', rt.branch === 'UW' ? 'RE taxes = UW Year 2 (Ryan PP)' : `RE taxes from the bill (branch ${rt.branch})`, rt.branch === 'UW' ? `$${Math.round(gross).toLocaleString('en-US')}` : pctTxt(vb),
        rt.branch === 'B' ? 'the reassessed sale (higher than the levy growth: conservative)' : rt.branch === 'UW' ? 'the sale is already in that number' : `${pctTxt(RE_TAX_G)} levy growth`, 'ok');
    } else {
    const v = d.accrual ? g2(gross, d.taxYear || d.accrual * 12) : g2(gross, taxT12);
    add('tax', d.accrual ? 'RE taxes vs this year\'s cost' : 'RE taxes vs T12', pctTxt(v), `${pctTxt(G.reTaxPct)} or less unless documented`, v == null ? 'ok' : atMost(v, G.reTaxPct));
    }
  }
  const pay = (m: Map<string, Months>, ls: { gl: string; months: Months }[]) => ls.reduce((x, l) => { const acc = a.coaList.find((c) => c.code === l.gl); return acc?.pcode === '10' ? x + sum(l.months) : x; }, 0);
  const payB = pay(bud, a.lines.map((l) => ({ gl: l.gl_code, months: l.months })));
  const payT = pay(ref, Object.entries(a.t12).map(([gl, months]) => ({ gl, months })));
  if (payT) {
    const v = g2(payB, payT);
    add('payroll', 'Payroll vs T12', pctTxt(v), `${pctTxt(payrollCeil(G))} or less on performing sites; lower where NOI growth is low`, v == null ? 'ok' : atMost(v, payrollCeil(G)));
  }
  const sp = T(bud, '7500');
  if (a.capital > 0) add('sp', 'Special projects', `$${Math.round(sp).toLocaleString('en-US')} (${pctTxt(sp / a.capital).replace('+', '')} of capital)`, `about ${pctTxt(G.spPctCapital).replace('+', '')} of capital, with detail`, sp ? 'info' : 'check');
  else add('sp', 'Special projects', `$${Math.round(sp).toLocaleString('en-US')}`, 'proposed spend with detail (no capital on file)', sp ? 'info' : 'check');

  // hockey stick: rental income by calendar quarter of the budget
  const rm = bud.get('5070') || zero12();
  const quarters = [0, 1, 2, 3].map((q) => r2([0, 1, 2].reduce((x, k) => x + (rm[(q * 3 + k - (start - 1) + 12) % 12] || 0), 0)));
  const q4VsQ1 = quarters[0] ? (quarters[3] - quarters[0]) / Math.abs(quarters[0]) : null;
  return {
    growth: { rental, income, expense, noi, noiVsCy },
    items, quarters, q4VsQ1,
    flags: items.filter((i) => i.status === 'check').length,
    bad: items.filter((i) => i.status === 'bad').length,
  };
}

/* ---------------- quarter shift (see generateAnnualLines) ---------------- */
export interface QShift { targets: (number | null)[]; gls?: string[]; vacancy?: boolean; floor?: number;
  /** PHASE IN THE INCREASES (Troy 2026-11-11: "not applying expense increases as heavily in Q1 as Q2"):
      the lever is only each history-based expense line's increase over its own T12 month; the T12 part
      stays where it was. An increase may go to zero in a quarter, never below the T12. */
  increases?: boolean }
const qSums = (m: Months): number[] => [0, 1, 2, 3].map((q) => m[q * 3] + m[q * 3 + 1] + m[q * 3 + 2]);
const noiOf = (lines: Map<string, BudgetLine>): Months => rollup(new Map([...lines].map(([g, l]) => [g, l.months]))).get('7280') || zero12();
/** NOI by quarter (budget-month quarters: months 0-2, 3-5, 6-8, 9-11). */
export function noiQuarters(lines: BudgetLine[]): number[] { return qSums(rollup(new Map(lines.map((l) => [l.gl_code, l.months]))).get('7280') || zero12()).map(r2); }
/** The quarters' NOI shares a shift asks for: typed shares stand, blank ones split what is left in
    proportion to their current NOI. null when the typed shares cannot add up to 100%. */
export function qShiftTargets(targets: (number | null)[], now: number[]): number[] | null {
  const t = [0, 1, 2, 3].map((q) => { const v = targets[q]; return v == null || !Number.isFinite(Number(v)) ? null : Number(v); });
  const setSum = t.reduce((a: number, v) => a + (v ?? 0), 0);
  const free = [0, 1, 2, 3].filter((q) => t[q] == null);
  if (!free.length) return Math.abs(setSum - 1) <= 0.001 ? (t as number[]) : null;
  const freeNow = free.reduce((a, q) => a + now[q], 0);
  const rest = 1 - setSum;
  const tot = now.reduce((a, b) => a + b, 0) || 1;
  return t.map((v, q) => (v != null ? v : freeNow ? rest * (now[q] / tot) / (freeNow / tot) : rest / free.length));
}
/** Lines that can NEVER carry a quarter shift (Troy 2026-11-11: "We cant quarter shift things like RE taxes").
    Their months follow a schedule, not a choice: insurance (6) and RE & PP taxes (8) are billed / accrued on
    a fixed schedule, the management fee (7) follows income, payroll (10) follows pay periods and the roster,
    and corporate rates / suggestions are set by corporate. Contracts, debt and typed lines were already out. */
export const QSHIFT_FIXED_PCODES = new Set(['6', '7', '8', '10']);
/* MANAGEMENT FEE RE-FOLLOW (Troy 2026-11-12: NOI was not moving after an income edit). A hand edit to
   an income line saves without a regenerate, so a live % of income fee line kept the old income's
   dollars. This re-applies each month's own fee rate (old fee ÷ old basis) to the new basis: prior-month
   income on annual budgets (January keeps its fee when it runs on the current-year budget's December),
   same-month income otherwise. Months with no old basis keep their fee. Pure. */
export function refollowMgmtFee(fee: Months, oldIncome: Months, newIncome: Months, opts: { priorMonth: boolean; month0Fixed: boolean }): Months {
  const basis = (inc: Months, i: number): number | null => (opts.priorMonth ? (i === 0 ? (opts.month0Fixed ? null : inc[0]) : inc[i - 1]) : inc[i]);
  return fee.map((v, i) => {
    const ob = basis(oldIncome, i), nb = basis(newIncome, i);
    if (ob == null || nb == null || !ob) return v;
    const out = (v / ob) * nb;
    return opts.priorMonth ? Math.round(out) : Math.round(out * 100) / 100;
  }) as Months;
}

/* THE FEE ON THE FINAL INCOME (Troy 2026-11-16: "Management fee needs to be adjusted to prior month income"): the fee is
   built inside the generator on the income as it stood there; on a budget run off the acquisition plan the plan, the
   delinquency chain and any tie change income afterwards, so the fee billed income that was no longer in the budget.
   As the last step of a build, a % of income fee (not locked) is rebuilt on the final lines: each month = that month's
   rate × the PRIOR month's total income (5500); the first month on `before` (the CY budget's month before the year),
   else its own income. Whole dollars, as the generator. Pure. */
export function mgmtFeeOnIncome(lines: BudgetLine[], rates: number[], before: number | null): BudgetLine[] {
  const i6112 = lines.findIndex((l) => l.gl_code === '6112');
  if (i6112 < 0) return lines;
  const fee = lines[i6112], d = fee.driver as any;
  if (fee.override || d?.method !== 'mgmtPct' || !d.priorMonth) return lines;
  const inc = rollup(new Map(lines.map((l) => [l.gl_code, l.months]))).get('5500') || zero12();
  // a companion's income in the basis (driver.feeExtra, TPNDC), and the journal split back off (driver.allocOut):
  // without these the rebuilt fee billed TPND the full 8.44% (Troy 2026-11-18)
  const ex: number[] | null = Array.isArray(d.feeExtra) && d.feeExtra.length === 12 ? d.feeExtra.map((v: any) => Number(v) || 0) : null;
  const basis = inc.map((_, i) => (i === 0 ? (before ? before : inc[0]) : inc[i - 1]) + (ex ? (i === 0 ? ex[0] : ex[i - 1]) : 0));
  const keep = d.allocOut && Number(d.allocOut.pct) > 0 && Number(d.allocOut.pct) < 1 ? 1 - Number(d.allocOut.pct) : 1;
  const mr = Number(fee.round) || 0;   // a standing MROUND on the fee still applies (to what the property keeps)
  const gross = basis.map((v, i) => Math.round(v * (Number(rates[i]) || 0)));
  const months = gross.map((x) => { const k = keep < 1 ? r2(x * keep) : x; return (mr > 0 ? Math.round(k / mr) * mr : k) || 0; }) as Months;
  if (months.every((v, i) => v === fee.months[i])) return lines;
  const out = [...lines];
  const driver = keep < 1 ? { ...d, allocOut: { ...d.allocOut, gross: r2(sum(gross as Months)), out: r2(sum(gross as Months) - sum(months)) } } : d;
  out[i6112] = { ...fee, months, driver };
  return out;
}
/* VACANCY % TYPED FOR A MONTH (Troy 2026-11-16: "Vacancy is just messed up. The 'historicals' make it so that I basically
   need to hard code. I would like an option to input a % for any given month, and have it override the formula."):
   `inputs.vacancyMonthPct[i]` (budget month order; null = the formula) sets that month's vacancy (5031) to the % × that
   month's GPR (the category-1 lines: 4994 + HAP), whatever built the line — the expiration curve, a T12 fit, the
   acquisition plan, a hand-typed line. Other months are left as built. The driver records the typed months (`vacMonths`).
   Pure. */
export function vacancyMonthOverride(lines: BudgetLine[], pcodeOf: (gl: string) => string, pcts: (number | null | undefined)[] | null | undefined): BudgetLine[] {
  const typed = (pcts || []).map((v, i) => (v != null && Number.isFinite(Number(v)) ? i : -1)).filter((i) => i >= 0 && i < 12);
  if (!typed.length) return lines;
  const gpr = zero12();
  for (const l of lines) if (pcodeOf(l.gl_code) === '1') l.months.forEach((v, i) => { gpr[i] += Number(v) || 0; });
  const i5031 = lines.findIndex((l) => l.gl_code === '5031');
  const base: BudgetLine = i5031 >= 0 ? lines[i5031] : { gl_code: '5031', months: zero12(), driver: { method: 'vacancy' } as any, override: false, note: '' };
  const months = [...base.months] as Months;
  const vm: Record<number, number> = {};
  for (const i of typed) { const p = Math.abs(Number(pcts![i])); months[i] = r2(-p * gpr[i]) || 0; vm[i] = p; }
  const d: any = base.driver || {};
  const hard = Array.isArray(d.hard) ? d.hard.filter((i: number) => !typed.includes(i)) : d.hard;
  const next: BudgetLine = { ...base, months, driver: { ...d, vacMonths: vm, ...(hard !== undefined ? { hard } : {}) } as any };
  const out = [...lines];
  if (i5031 >= 0) out[i5031] = next; else out.push(next);
  return out;
}
/* NO $0 MONTH ON A LINE THAT POSTS EVERY MONTH (Troy 2026-11-16, audit rule 7: "No account may be budgeted at zero in a
   month where it has live activity ... where PY months are missing, distribute on a seasonal index from a comparable
   account (electric-common for vacant electric), never zero"). A new acquisition's trailing-12 before closing is the
   seller's category dollars split over our GLs by the 2026 budget's mix, so a GL that mix lacked reads $0 there and a
   "same month" formula budgets $0 (RRND 6606 electric-vacants: Sep / Oct only, $0 Nov–Apr).
   Only on a budget whose T12 has months filled from before closing (`filledIdx`). A line is RECURRING when it posted in
   every month since closing (two at least); a recurring line with $0 budget months gets them filled on a seasonal index:
   its comparable GL (`DEAD_FILL_COMPARABLE`: vacants / corp / commercial on the common line), else its chart curve, else
   its category's budget pattern, else flat. A history line keeps its own months and adds the missing ones at its own
   level (the year rises: those months were missing, not zero). A line on the acquisition plan keeps its year total and is
   re-spread over all 12 months on the index. Lines posted once or twice (repairs, legal) are not recurring and are left
   alone; so are locked lines, contracts, zero-outs, a line budgeted $0 for the whole year, and every engine-built line
   (GPR, loss to lease, rental loss, the fee, taxes, payroll). Pure. */
export const DEAD_FILL_PCODES = new Set(['4', '5', '9', '11', '12', '13', '14']);
export const DEAD_FILL_COMPARABLE: Record<string, string> = {
  '6605': '6604', '6606': '6604', '6607': '6604', '6609': '6608', '6610': '6608', '6611': '6608', '6615': '6614',
  '6617': '6618', '6621': '6620', '6623': '6622', '6630': '6619', '6601': '6602',
};
const DEAD_FILL_SKIP = new Set(['contract', 'zero', 'dropped', 'review', 'manual', 'setTotal', 'debtService', 'interest', 'mgmtPct', 'collections', 'badDebtRecovery', 'collectionFee', 'vacancy', 'pctGpr', 'ltl', 'gpr', 'corpRate', 'suggested', 'flatFee', 'recovery']);
export function fillDeadMonths(lines: BudgetLine[], o: { posted: Record<string, Months> | null | undefined; liveIdx: number[]; filledIdx: number[]; pcodeOf: (gl: string) => string; curveOf: (gl: string) => string | null | undefined }): BudgetLine[] {
  if (!o.posted || !o.filledIdx.length || o.liveIdx.length < 2) return lines;
  const byGl = new Map(lines.map((l) => [l.gl_code, l]));
  const full = (m: number[] | undefined) => !!m && m.length === 12 && m.every((v) => Math.abs(Number(v) || 0) > 0);
  const indexFor = (gl: string): { w: number[]; from: string } => {
    const cg = DEAD_FILL_COMPARABLE[gl];
    if (cg) {
      const bm = byGl.get(cg)?.months;
      if (full(bm)) return { w: bm!.map((v) => Math.abs(v)), from: cg };
      const pm = o.posted![cg];
      if (full(pm)) return { w: pm.map((v) => Math.abs(v)), from: `${cg} T12` };
    }
    const cv = o.curveOf(gl);
    if (cv && cv !== 'flat' && CURVES[cv]) return { w: [...CURVES[cv]], from: `${cv} curve` };
    const p = o.pcodeOf(gl);
    const cat = zero12();
    for (const l of lines) if (o.pcodeOf(l.gl_code) === p) l.months.forEach((v, i) => { cat[i] += Math.abs(Number(v) || 0); });
    if (full(cat)) return { w: cat, from: `category ${p}` };
    return { w: Array(12).fill(1), from: 'flat' };
  };
  return lines.map((l) => {
    const d: any = l.driver || {};
    if (l.override || DEAD_FILL_SKIP.has(d.method) || !DEAD_FILL_PCODES.has(o.pcodeOf(l.gl_code))) return l;
    const pm = o.posted![l.gl_code] || zero12();
    if (!o.liveIdx.every((i) => Math.abs(Number(pm[i]) || 0) > 0)) return l;          // not posted every month since closing
    const zero = l.months.map((v, i) => (Math.abs(Number(v) || 0) < 0.005 ? i : -1)).filter((i) => i >= 0);
    if (!zero.length || zero.length === 12) return l;
    const { w, from } = indexFor(l.gl_code);
    const mult = Number(l.round) || Number(d.mult) || 0;
    const rnd = (v: number) => (mult > 0 ? Math.round(v / mult) * mult : Math.round(v * 100) / 100);
    const sign = Math.sign(sum(l.months)) || 1;
    let months: Months;
    if (d.acq) {
      // on the acquisition plan: the plan's year total, re-spread on the index
      const tot = sum(l.months), ws = w.reduce((a, v) => a + v, 0);
      if (!(ws > 0)) return l;
      let cum = 0, prev = 0;
      months = w.map((v) => { cum += (tot * v) / ws; const r = rnd(cum); const out = r - prev; prev = r; return out; }) as Months;
    } else {
      // a history line: its own months stay; the missing ones at its own level on the index
      const keep = l.months.map((_, i) => i).filter((i) => !zero.includes(i));
      const wk = keep.reduce((a, i) => a + w[i], 0);
      if (!(wk > 0)) return l;
      const level = keep.reduce((a, i) => a + Math.abs(Number(l.months[i]) || 0), 0) / wk;
      months = l.months.map((v, i) => (zero.includes(i) ? sign * Math.abs(rnd(level * w[i])) : v)) as Months;
    }
    return { ...l, months, driver: { ...d, deadFill: { months: zero, from, keptTotal: !!d.acq } } as any };
  });
}

/* UTILITY RECOVERY BY GROUP, NEVER OVER 100% (Troy 2026-11-16, audit rule 1: "test by recovery group, cap at 100%, default
   90% ... Flag only when a group exceeds 100%; reset to 90%"). Some reimbursements carry more than one expense, so the
   test is on groups: water 5174 ÷ 6622, sewer 5167 ÷ 6614, trash 5169 ÷ 6620, gas 5171 ÷ (6608 + 6604 + 6606). The
   unallocated utilities reim (5170) and street reim (5172) are tested with the whole: every reim ÷ every group's expense.
   A group over 100% has its unlocked reimbursement lines scaled (month pattern kept) so the group recovers 90% of its
   expense; the lines carry `recoveryCap`. Locked lines are never moved (a group that is all locked is only flagged).
   A FLAT-FEE property (Troy 2026-11-16: "if property has flat fees, that may not apply. All would be bundled into Util Reim,
   and we can make money on trash and pest, hence why they are broken out. The rest is compared to aggregated expense for
   remaining utilities"): one group — every utility reim but trash (5169) and pest (5158), which are left out (they may
   earn a margin) — against the remaining utilities together (water, sewer, gas, electric common and vacants). Pure. */
/* TRASH IS NEVER CAPPED (Kara Garrison 2026-11-23: "We don't need to cap trash income at 90%, we are allowed to make income
   on trash per legal and many sites do"): 5169 / 6620 are out of every group, RUBS sites included (pest 5158 never was). */
export const RECOVERY_GROUPS: { key: string; reims: string[]; expenses: string[] }[] = [
  { key: 'water', reims: ['5174'], expenses: ['6622'] },
  { key: 'sewer', reims: ['5167'], expenses: ['6614'] },
  { key: 'gas', reims: ['5171'], expenses: ['6608', '6604', '6606'] },
  { key: 'all', reims: ['5174', '5167', '5171', '5170', '5172'], expenses: ['6622', '6614', '6608', '6604', '6606'] },
];
/** The group a reimbursement GL's typed recovery target applies to (inputs.utilRecovery: group key -> share of the expense). */
export function recoveryGroupOf(gl: string, flatFee = false): { key: string; reims: string[]; expenses: string[] } | null {
  return (flatFee ? RECOVERY_GROUPS_FLAT_FEE : RECOVERY_GROUPS).find((g) => g.key !== 'all' && g.reims.includes(gl)) || null;
}
export const RECOVERY_GROUPS_FLAT_FEE: { key: string; reims: string[]; expenses: string[] }[] = [
  { key: 'flat fee (all but trash and pest)', reims: ['5170', '5174', '5167', '5171', '5172'], expenses: ['6622', '6614', '6608', '6604', '6606'] },
];
export const RECOVERY_CAP = 1, RECOVERY_RESET = 0.9;
/* A TYPED RECOVERY TARGET (Kara Garrison 2026-11-23: "Sewer is also capping at 90% recovery but some properties are above
   90%. Need to be able to have the calculations work at recovery higher than 90%. Would be nice to be able to set the
   desired recovery % and have it match last year's recovery %"): `opts.targets[group]` (inputs.utilRecovery) sets the
   group's reimbursements to that share of its expense whatever the formula gave, above 90% included (the row menu offers
   last year's own ratio). The over-100% reset only runs on a group with no target. */
export function capUtilityRecovery(lines: BudgetLine[], opts: { flatFee?: boolean; split?: { pct: number; gls: string[] } | null; targets?: Record<string, number | null> | null } = {}): { lines: BudgetLine[]; groups: { key: string; reim: number; expense: number; ratio: number | null; reset: boolean; locked: boolean; target?: number }[] } {
  let out = lines;
  const groups: { key: string; reim: number; expense: number; ratio: number | null; reset: boolean; locked: boolean; target?: number }[] = [];
  /* A SPLIT PROPERTY'S BILL (TPND 2026-11-19): residents are billed (RUBS) on the whole bill, while the property's own
     expense lines carry only its share after the recurring journal (58.89%); the recovery is tested against the bill
     grossed back up, else TPND reads 103-111% recovered and its income was cut to 90% of its share. */
  const sp = opts.split && opts.split.pct > 0 && opts.split.pct < 1 ? opts.split : null;
  const tot = (ls: BudgetLine[], gls: string[], gross = false) => ls.filter((l) => gls.includes(l.gl_code))
    .reduce((a, l) => a + Math.abs(sum(l.months)) / (gross && sp && sp.gls.includes(l.gl_code) ? 1 - sp.pct : 1), 0);
  for (const g of opts.flatFee ? RECOVERY_GROUPS_FLAT_FEE : RECOVERY_GROUPS) {
    const R = tot(out, g.reims), E = tot(out, g.expenses, true);
    const ratio = E > 0 ? R / E : null;
    const tRaw = g.key === 'all' ? null : opts.targets?.[g.key];
    const target = tRaw != null && Number.isFinite(Number(tRaw)) && Number(tRaw) > 0 ? Number(tRaw) : null;
    if (ratio == null || (target == null && ratio <= RECOVERY_CAP + 1e-9) || (target != null && Math.abs(ratio - target) < 1e-6)) {
      groups.push({ key: g.key, reim: r2(R), expense: r2(E), ratio, reset: false, locked: false, ...(target != null ? { target } : {}) }); continue;
    }
    const free = out.filter((l) => g.reims.includes(l.gl_code) && !l.override && Math.abs(sum(l.months)) > 0);
    const lockedR = R - free.reduce((a, l) => a + Math.abs(sum(l.months)), 0);
    const to = target ?? RECOVERY_RESET;
    const want = to * E - lockedR;
    const freeR = R - lockedR;
    if (!free.length || !(freeR > 0) || want <= 0) { groups.push({ key: g.key, reim: r2(R), expense: r2(E), ratio, reset: false, locked: true, ...(target != null ? { target } : {}) }); continue; }
    const k = want / freeR;
    const ids = new Set(free.map((l) => l.gl_code));
    out = out.map((l) => {
      if (!ids.has(l.gl_code)) return l;
      const d: any = l.driver || {};
      const mult = Number(l.round) || Number(d.mult) || 0;
      let cum = 0, prev = 0;
      const months = l.months.map((v) => { cum += v * k; const r = mult > 0 ? Math.round(cum / mult) * mult : Math.round(cum * 100) / 100; const x = r - prev; prev = r; return x; }) as Months;
      const mark = { group: g.key, ratio: Math.round(ratio * 10000) / 10000, to, expense: r2(E), was: r2(Math.abs(sum(l.months))) };
      const { recoveryCap: _c, recoveryTarget: _t, ...rest } = d;
      return { ...l, months, driver: { ...rest, ...(target != null ? { recoveryTarget: mark } : { recoveryCap: mark }) } as any };
    });
    groups.push({ key: g.key, reim: r2(R), expense: r2(E), ratio, reset: true, locked: false, ...(target != null ? { target } : {}) });
  }
  return { lines: out, groups };
}
export const QSHIFT_SKIP_METHODS = new Set(['manual', 'zero', 'dropped', 'contract', 'debtService', 'interest', 'mgmtPct', 'corpRate', 'suggested']);
export function qShiftLeverOk(gl: string, acc: CoaAccount | undefined, method: string | undefined): boolean {
  const n = parseInt(gl, 10);
  return !!acc && acc.kind === 'detail' && n >= 6101 && n <= 7069 && gl !== '6112' && !QSHIFT_FIXED_PCODES.has(String(acc.pcode)) && !QSHIFT_SKIP_METHODS.has(String(method));
}
/** Solve the shift on the built lines in place. Returns the lever GLs moved and λ (1 = all the way). */
export function quarterShiftSolve(lines: Map<string, BudgetLine>, coaByCode: Map<string, CoaAccount>, qs: QShift, afterMove?: () => void, ownT12?: (gl: string) => Months | null): { moved: string[]; lam: number; targets: number[] } | null {
  const N0 = qSums(noiOf(lines));
  const N = N0.reduce((a, b) => a + b, 0);
  if (!N) return null;
  const shares = qShiftTargets(qs.targets, N0);
  if (!shares) return null;
  const D = shares.map((v) => v * N);
  const floor = Math.min(0.95, Math.max(0, qs.floor ?? 0.5));
  // the levers, as positive quarter amounts: expense lines as posted, vacancy as its magnitude
  // `fixed` = the part of the line that does not move (the T12 under an increase lever); `fl` = its own floor
  type Lever = { gl: string; sign: 1 | -1; base: Months; Q: number[]; A: number; fixed?: Months; fl?: number };
  const levers: Lever[] = [];
  for (const gl of qs.gls || []) {
    const ln = lines.get(gl); const acc = coaByCode.get(gl);
    if (!ln || !qShiftLeverOk(gl, acc, (ln.driver as any)?.method)) continue;
    const Q = qSums(ln.months); const A = Q.reduce((a, b) => a + b, 0);
    if (A > 0 && Q.every((v) => v >= 0)) levers.push({ gl, sign: 1, base: ln.months.slice() as Months, Q, A });
  }
  if (qs.vacancy) {
    const ln = lines.get('5031');
    if (ln && (ln.driver as any)?.method === 'vacancy') {
      const mag = ln.months.map((v) => -v) as Months; const Q = qSums(mag); const A = Q.reduce((a, b) => a + b, 0);
      if (A > 0 && Q.every((v) => v >= 0)) levers.push({ gl: '5031', sign: -1, base: ln.months.slice() as Months, Q, A });
    }
  }
  if (qs.increases && ownT12) {
    const picked = new Set(levers.map((l) => l.gl));
    for (const [gl, ln] of lines) {
      const n = parseInt(gl, 10); const d: any = ln.driver || {};
      if (picked.has(gl) || !(n >= 6101 && n <= 7069) || gl === '6112' || d.method !== 'baseline' || d.src === 'budget' || ln.override) continue;
      const own = ownT12(gl); if (!own) continue;
      const inc = ln.months.map((v, i) => Math.max(0, r2(v - Math.max(0, own[i] || 0)))) as Months;
      const Q = qSums(inc); const A = r2(Q.reduce((x, y) => x + y, 0));
      if (A <= 0) continue;
      levers.push({ gl, sign: 1, base: inc, Q, A, fixed: ln.months.map((v, i) => r2(v - inc[i])) as Months, fl: 0 });
    }
  }
  const Atot = levers.reduce((a, l) => a + l.A, 0);
  if (!levers.length || !Atot) return null;
  const E = [0, 1, 2, 3].map((q) => levers.reduce((a, l) => a + l.Q[q], 0));   // the levers' combined amount by quarter
  // one % change per quarter shared by every lever (k[q]); each lever is then renormalized to its own
  // year total (c). A $0 quarter stays $0 and each line keeps its seasonality. Fixed point on k.
  const solveK = (want: number[]): number[] => {
    let k = [1, 1, 1, 1];
    for (let it = 0; it < 60; it++) {
      const got = [0, 0, 0, 0];
      for (const l of levers) {
        const c = l.A / l.Q.reduce((a, v, q) => a + v * k[q], 0);
        for (let q = 0; q < 4; q++) got[q] += l.Q[q] * k[q] * c;
      }
      let done = true;
      k = k.map((v, q) => { if (!got[q] || want[q] <= 0) return v; const r = want[q] / got[q]; if (Math.abs(r - 1) > 1e-7) done = false; return v * r; });
      if (done) break;
    }
    return k;
  };
  const ratios = (k: number[]) => levers.map((l) => { const c = l.A / l.Q.reduce((a, v, q) => a + v * k[q], 0); return k.map((v) => v * c); });
  const feasible = (k: number[]) => ratios(k).every((r, i) => r.every((v, q) => !levers[i].Q[q] || (v >= (levers[i].fl ?? floor) - 1e-9 && Number.isFinite(v))));
  const kFor = (delta: number[], lam: number) => solveK(E.map((v, q) => Math.max(0, v - lam * delta[q])));
  const apply = (delta: number[]): number => {
    // the largest share of the move (lam) that keeps every lever's quarters at or above the floor
    let lam = 1;
    if (!feasible(kFor(delta, 1))) {
      let lo = 0, hi = 1;
      for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (feasible(kFor(delta, mid))) lo = mid; else hi = mid; }
      lam = lo;
    }
    const k = kFor(delta, lam);
    const rs = ratios(k);
    levers.forEach((l, i) => {
      const mag = l.base.map((v) => v * l.sign) as Months;
      const w = mag.map((v, m) => Math.max(0, v * rs[i][Math.floor(m / 3)])) as Months;
      // penny-exact: the year total of the lever is unchanged
      const moved = spreadMonthly(r2(l.A), w).map((v) => (v === 0 ? 0 : r2(v * l.sign))) as Months;
      lines.get(l.gl)!.months = (l.fixed ? moved.map((v, m) => r2(v + l.fixed![m])) : moved) as Months;
    });
    afterMove?.();
    return lam;
  };
  let delta = D.map((v, q) => v - N0[q]);
  let lam = 1;
  for (let pass = 0; pass < 4; pass++) {
    lam = apply(delta);
    const N1 = qSums(noiOf(lines));
    const err = D.map((v, q) => v - N1[q]);
    if (lam < 0.999 || Math.max(...err.map(Math.abs)) < 1) break;
    delta = delta.map((v, q) => v + err[q]);
  }
  return { moved: levers.map((l) => l.gl), lam: Math.round(lam * 1000) / 1000, targets: shares.map((v) => Math.round(v * 10000) / 10000) };
}

export function generateAnnualLines(coaList: CoaAccount[], inputs: BudgetInputs, src: AnnualSources): BudgetLine[] {
  const lines = new Map<string, BudgetLine>();
  const mk = (gl: string, months: Months, driver: Driver, note = ''): void => {
    lines.set(gl, { gl_code: gl, months: months.map(r2), driver, override: false, note });
  };
  for (const a of coaList) if (a.kind === 'detail') mk(a.code, zero12(), { method: 'manual' });
  // one-time items out of the history first: everything below reads the normalized trailing-12
  const t12Adj = applyT12Adjust(src.actual, inputs.t12Adjust);
  if (Object.keys(t12Adj.byGl).length) src = { ...src, actual: t12Adj.actual };
  // small T12 lines zeroed, or moved onto the GL picked for them, before any formula reads the history (applySmallT12)
  const knownGl = (gl: string): boolean => coaList.some((a) => a.code === gl && a.kind === 'detail');
  const small = applySmallT12(src.actual, inputs.smallT12, knownGl);
  if (Object.keys(small.out).length) {
    src = { ...src, actual: small.actual, budget: src.budget ? applySmallT12(src.budget, inputs.smallT12, knownGl).actual : src.budget };
  }
  const startMonth = inputs.startMonth || 1;
  const coaByCode = new Map(coaList.map((a) => [a.code, a]));
  const detail = coaList.filter((a) => a.kind === 'detail' && a.csv_order != null && a.active !== false);
  const tpl = src.template || null;
  const lastMonth = src.lastMonth || tpl?.lastActual.month || 10;
  const units = inputs.units || tpl?.units || 0;

  // category %s the user TYPED (blank box = each GL's own foundation factor); the
  // template defaults are only the floor under everything else
  const userPct: Record<string, number> = inputs.baseline?.growthPct || {};
  const bl = { ...DEFAULT_BASELINE, ...(inputs.baseline || {}), growthPct: { ...TEMPLATE_CAT_PCT, ...userPct } };
  const useBudget = bl.source === 'budget' && !!src.budget && Object.keys(src.budget).length > 0;
  const base: Record<string, Months> = useBudget ? src.budget! : (src.actual || {});
  const baseSrc: 'actual' | 'budget' = useBudget ? 'budget' : 'actual';
  const baseTotal = (gl: string): number => sum(base[gl] || zero12());
  const lastOf = (gl: string): number => (base[gl] || zero12())[lastMonth - 1] || 0;
  const rules = src.rules || {};
  const ruleOf = (gl: string): AnnualRule | null => { const r = rules[gl]; return r && ruleShapeOf(r) ? r : null; };
  // GLs a saved formula set zeroes on purpose: set first, so nothing below refills them
  for (const [gl, r] of Object.entries(rules)) if (r?.method === 'zero' && coaByCode.has(gl)) mk(gl, zero12(), { method: 'zero' });
  for (const [gl, o] of Object.entries(small.out)) if (coaByCode.has(gl)) mk(gl, zero12(), { method: 'zero', small: o } as any);
  /** Precedence: the GL's own typed factor → a category % the user typed (it must
      move the whole category, or the Assumptions boxes are inert — the GRKS factors
      used to outrank them) → the GL's foundation rule → the template's per-GL %
      → the user's "everything else" → the template's category defaults. */
  // SECTION % (Troy 2026-11-10: "put an increase % into the column subcategory and have it flow
  // through… Should not overwrite overwritten formulas"): `baseline.secGrowth[section]`, typed on
  // a section header in the grid, is the increase for every history-based line of that
  // subsection (admin, utilities, in-house maintenance, exterior / CAM, contract services…). It
  // sits UNDER a % typed on the row itself and never touches a hand-typed line; it outranks the
  // category % and the formula set's own factor.
  // RE taxes: a saved formula set recorded 0% only because 0% was the old default, nobody chose it.
  // That 0 does not hold the new 3% default back; a 0 typed on the row / section / category still does.
  const ruleFactor = (gl: string): number | undefined => { const f = ruleOf(gl)?.factor; return gl === '6116' && f === 0 ? undefined : f; };
  // GLs carrying a contract (Troy 2026-11-19: "If there is a contract, smoothing should not apply, nor should line fit")
  const contractGls = new Set((inputs.contracts || []).filter((c) => c && c.gl).map((c) => String(c.gl)));
  const pctFor = (a: CoaAccount): number =>
    // fixed-dollar fees and bad-debt recovery (the review checklist): no category, section or template growth — only
    // a % typed on the row
    FIXED_DOLLAR_GLS.has(a.code) ? (bl.glGrowth?.[a.code] ?? 0) :
    bl.glGrowth?.[a.code] ?? bl.secGrowth?.[a.section || ''] ?? userPct[a.pcode || ''] ?? ruleFactor(a.code) ?? TEMPLATE_GL_PCT[a.code] ?? userPct['*'] ?? TEMPLATE_CAT_PCT[a.pcode || ''] ?? TEMPLATE_CAT_PCT['*'] ?? 0;
  const isSet = (gl: string): boolean => (lines.get(gl)?.driver as any)?.method !== 'manual';
  /** statement line × factor on a shape; false when the property has no history on the GL.
      Precedence: the budget's own per-GL overrides → the GL's foundation rule
      (GRKS draft) → the built-in template rules → the budget-wide defaults. */
  /* ---- lease expirations (calendar months): typed on the budget, else the rent roll /
     UAD leases, else the Yardi template's count (Troy 2026-11-04: the UAD is the source
     of expirations — it beats the template). The turn curve is the same series lagged
     one month for invoice processing. ---- */
  const expSrc: Months | null = (src.leases?.length ? expirationsFromLeases(src.leases, inputs.year, { asOf: src.rollAsOf, startMonth })
    : tpl?.leaseExpirations?.some((v) => v) ? tpl.leaseExpirations : null) as Months | null;
  const exp: Months = (inputs.expirations && inputs.expirations.some((v) => v) ? inputs.expirations : expSrc || zero12()) as Months;
  // the STARTING expirations the per-move-in income lines are anchored to: what a new budget starts with — the
  // template's (defaultAnnualInputs copies them onto the budget), else the rent roll / UAD's, else the budget's own
  const expStart: Months = (tpl?.leaseExpirations?.some((v) => v) ? tpl.leaseExpirations : expSrc || exp) as Months;
  const turnCurve: Months = lagMonths(exp, 1);
  const baseline = (a: CoaAccount, shape?: BaselineShape, pctOverride?: number): boolean => {
    let cal = base[a.code];
    if (!cal || !cal.some((v) => v)) return false;
    // a utility bill's catch-up bills, credits and missed months smoothed before the formula reads it (smoothBills);
    // not on a GL that carries a contract (its months are the contract's billing)
    const gfOn = !contractGls.has(a.code) && ((GAP_FILL_GLS.has(a.code) && inputs.gapFill?.[a.code] !== false) || inputs.gapFill?.[a.code] === true);
    const gf = gfOn ? smoothBills(cal, lastMonth, a.code) : null;
    if (gf) cal = gf.cal;
    const rule = ruleOf(a.code);
    const pct = pctOverride ?? pctFor(a);
    // Conservice utility forecast: per-month % for the GL — opt-in (the GRKS
    // foundation used a flat factor); never when the GL has its own factor
    const fc = tpl?.utilForecast?.[a.code];
    const pcts = bl.useUtilForecast && fc && fc.some((v) => v) && bl.glGrowth?.[a.code] == null ? fc : null;
    const ruleShape = ruleShapeOf(rule);
    const sh: BaselineShape = bl.glShape?.[a.code] ?? shape ?? (RECOVERY_FLAT_GLS.has(a.code) ? 'flat' : undefined) ?? ruleShape ?? (LAST_MONTH_FLAT_GLS.has(a.code) ? 'last' : FIXED_ANNUAL_GLS.has(a.code) || FLAT_T12_GLS.has(a.code) ? 'flat' : AVG_NZ_GLS.has(a.code) ? 'avgnz' : TURN_EXPENSE_GLS.has(a.code) && turnCurve.some((v) => v > 0) ? 'turns' : bl.shape);
    // T12/12 flat only when the trailing-12 exceeds $1,000 (RMC's IF(T12>1000, …, 0))
    // …unless the user picked the shape on the row: that is a decision to budget the line
    const threshold = sh === 'flat' && !shape && !bl.glShape?.[a.code] && (rule ? rule.method === 'flatT12' && !rule.noThreshold : FLAT_T12_GLS.has(a.code));
    if (threshold && Math.abs(baseTotal(a.code)) <= 1000) {
      // dropped, not forgotten: the line stays at zero but says why and how much (the chip
      // reads "<$1K"; one click budgets it). It used to stay an unexplained blank.
      mk(a.code, zero12(), { method: 'dropped', t12: r2(baseTotal(a.code)), limit: 1000 } as any);
      return false;
    }
    // a multiple picked on the row is taken as picked; the budget-wide / formula-set one is at most $10
    const mult = bl.glMround?.[a.code] ?? ruleMround(bl.mround || rule?.mround || 0);
    // no fit on a GL that carries a contract: a formula under an 'add' contract keeps its own months too
    const fit = (sh === 'turns' || sh === 'curve') && !contractGls.has(a.code) ? Math.min(1, Math.max(0, bl.glFit?.[a.code] ?? rule?.fit ?? 0)) : 0;
    const fitFlat = bl.glFitTo?.[a.code] === 'flat';
    /* "LAST MONTH, FLAT" ON A MONTH WITH NO BILL (TPND 2026-11-19: auto insurance $600 in the T12 budgeted $0 — October had
       no bill, the yearly one posts in another month): a default "last month" line whose last month is empty while the
       T12 is not budgets the T12's own months (same month). A shape picked on the row is taken as picked. */
    const lastEmpty = sh === 'last' && !bl.glShape?.[a.code] && !shape && !(Math.abs(cal[lastMonth - 1] || 0) >= 1) && cal.some((v) => Math.abs(v) >= 1);
    let months = annualBaseline(cal, { pct, pcts, shape: lastEmpty ? 'actual' : sh, startMonth, lastMonth, curve: CURVES[a.curve || 'flat'], mult, turns: turnCurve, fit, fitFlat });
    if (rule?.method === 'wavg' && sh === 'wavg' && !bl.glShape?.[a.code] && startMonth === 1) {
      // RMC's Excel weighted average can't wrap the year: January and December
      // fall back to the plain same-month × factor, MROUND $10 (the GRKS cells)
      const edge = (c: number) => { const v = cal[c] * (1 + pct); return r2(Math.round(v / 10) * 10); };
      months = [edge(0), ...months.slice(1, 11), edge(11)] as Months;
    }
    // within-year cost drift: history-based expense lines cost a little more late in the year
    // than early (total unchanged). Not on contract-flat ("last month") or fixed-annual lines.
    // (a shape chosen on the row is taken literally — "flat" stays flat)
    const drift = COST_DRIFT_PCODES.has(a.pcode || '') && sh !== 'last' && !bl.glShape?.[a.code] && !FIXED_ANNUAL_GLS.has(a.code) && rule?.method !== 'fixedAnnual'
      ? (bl.costDrift ?? COST_DRIFT_DEFAULT) : 0;
    if (drift) months = tiltMonths(months, drift, mult);
    // no negative budget months: an expense line is never negative; an income line keeps the side its
    // own total is on (contra lines - concessions, vacancy, write-offs - are negative by nature)
    const noNeg = foldCredits(months, parseInt(a.code, 10) >= 6000 || sum(months) >= 0 ? 1 : -1, mult);
    months = noNeg.months;
    // a "last actual month" line whose last month is far off its own average: one odd
    // month (a tax true-up, a zero) is setting the whole year — flag it for the chip
    let lastDev: number | undefined;
    if (sh === 'last') {
      const avg = baseTotal(a.code) / 12;
      const lastV = cal[lastMonth - 1] || 0;
      if (avg && Math.abs(lastV - avg) > LAST_DEV_WARN * Math.abs(avg)) lastDev = Math.round((lastV / avg - 1) * 1000) / 1000;
    }
    // RE taxes (6116): the current accrual × (1 + %), flat — unless a formula was picked on the row (taxAccrual)
    let accrual: number | null = null, taxYear: number | null = null;
    let reTax: { tax: number; branch: string; a: number | null; b: number | null; source?: string } | null = null;
    let taxNoInputs = false;
    if (FIXED_ANNUAL_GLS.has(a.code) && !bl.glShape?.[a.code] && !shape && (!rule || ['fixedAnnual', 'flatT12', 'same', 'wavg', 'last'].includes(rule.method))) {
      // the bill rule when the inputs price this budget year (spec §2); a budget's own inputs.reTax wins over the table
      const ti: ReTaxInputs | null = (inputs as any).reTax ?? RE_TAX_INPUTS[String(src.propertyCode || '').toLowerCase()] ?? null;
      const rt = ti && Number(ti.year) === Number(inputs.year) ? reTaxFromInputs(ti) : null;
      if (rt) {
        reTax = { ...rt, ...(ti?.source ? { source: ti.source } : {}) };
        const mo = rt.tax / 12;
        months = Array(12).fill(mult ? r2(Math.round(mo / mult) * mult) : r2(mo)) as Months;
      } else taxNoInputs = true;
    }
    if (!reTax && FIXED_ANNUAL_GLS.has(a.code) && !bl.glShape?.[a.code] && !shape && (!rule || ['fixedAnnual', 'flatT12', 'same', 'wavg', 'last'].includes(rule.method))) {
      accrual = taxAccrual(cal, lastMonth);
      if (accrual) {
        // a property acquired this calendar year: its Jan..last month are partly the seller's — the accrual × 12
        const acqStart = String(src.acquisition?.start || '').match(/^(\d{4})-(\d{1,2})/);
        const ownedAll = !(acqStart && Number(acqStart[1]) >= inputs.year - 1 && (Number(acqStart[1]) > inputs.year - 1 || Number(acqStart[2]) > 1));
        taxYear = taxYearBase(cal, lastMonth, accrual, ownedAll);
        const mo = (taxYear * (1 + pct)) / 12;
        months = Array(12).fill(mult ? r2(Math.round(mo / mult) * mult) : r2(mo)) as Months;
      }
    }
    mk(a.code, months, { method: 'baseline', src: baseSrc, pct, shape: sh, mult, base: baseTotal(a.code), ...(accrual ? { accrual, taxYear } : {}), ...(reTax ? { reTax } : {}), ...(taxNoInputs ? { taxNoInputs: true } : {}), ...(pcts ? { pcts } : {}), ...(rule ? { rule: rule.method } : {}), ...(sh === 'turns' ? { turns: exp.reduce((x, y) => x + y, 0) } : {}), ...(fit ? { fit, ...(fitFlat ? { fitTo: 'flat' } : {}) } : {}), ...(lastDev != null ? { lastDev } : {}), ...(drift ? { drift } : {}), ...(noNeg.folded ? { folded: noNeg.folded } : {}), ...(gf ? { billSmooth: { spread: gf.spread, credits: gf.credits, filled: gf.filled, refill: gf.refill } } : {}), ...(lastEmpty ? { lastEmpty: true, shape: 'actual' } : {}) } as any);
    return true;
  };

  /* ---- A SHAPE CHOSEN ON THE ROW WINS ON ANY LINE (Troy 2026-11-09: "Flat + growth over T12
     needs to be an option for all lines"). `baseline.glShape[gl]` used to work only on lines
     that were history-based anyway; GPR, loss to lease, vacancy, the % of GPR lines, payroll,
     the fee, corporate rates, charges and debt ignored it. Those lines are built here first,
     from the property's own history on the chosen shape × the row's growth %, and every engine
     formula below leaves a line that is already set alone. Lines with no history keep their
     engine formula. ---- */
  const userShaped = new Set<string>();
  for (const a of coaList) {
    if (a.kind !== 'detail' || !bl.glShape?.[a.code]) continue;
    // a shape picked on the row wins over a formula set's zero-out (Kara Garrison 2026-11-23: a set saved with a zeroed
    // category would not let "T12 / 12 x growth" take on a new budget); a small-T12 zero stays (re-asserted at the end)
    if (isSet(a.code) && !(rules[a.code]?.method === 'zero' && !small.out[a.code])) continue;
    // growth: the % typed on the row; a payroll line with none typed takes the raise % (as before)
    const g = a.pcode === '10' && bl.glGrowth?.[a.code] == null ? (BURDEN_LAST_GLS.has(a.code) ? 0 : (inputs.payrollRaisePct ?? 0.035)) : undefined;
    if (baseline(a, undefined, g)) userShaped.add(a.code);
  }

  /* ---- GPR: rent roll market rents (Troy) or the last actual month (template) × monthly % changes ---- */
  const gprBase = inputs.gpr?.baseMonthly > 0 ? inputs.gpr.baseMonthly : lastOf('4994');
  // A JANUARY GPR TYPED ON THE ROW (Kara Garrison / Riley Combs 2026-11-23/24: "manually update the January GPR top line, & it
  // properly flow to the rest of the months"): the first month's 4994 is the typed figure and every later month compounds
  // the monthly steps from it (the roll's level is replaced, the steps and the HAP lines are not). 0 / blank = the roll.
  const gprMonth0 = inputs.gpr?.month0 != null && Number(inputs.gpr.month0) > 0 ? Number(inputs.gpr.month0) : null;
  const gpr = zero12();
  /* HAP IS RENT (Troy 2026-11-11: "HAP + GPR should equal rent roll GPR… It should not be offset by
     LTL"). With the GPR base on the RENT ROLL (all units at market, HAP units included), 4994 carries
     the rent roll GPR less the HAP lines 4995 / 4996, so GPR + HAP = the rent roll's GPR every month.
     A base off the last actual month is already net (the books post 4994 net of HAP). HAP is held
     flat (the charge on the roll, else its last actual month); 4994 is squared to the final HAP lines
     once they are built (gprGross / squareGpr below). */
  const isRowShaped = (gl: string) => userShaped.has(gl);
  const hapFromRoll = inputs.gpr?.baseMonthly > 0 && !userShaped.has('4994');
  const chargeHap = src.charges ? chargeGlMonthly(src.charges) : {};
  const hapEarly = zero12();
  if (hapFromRoll) for (const gl of ['4995', '4996']) {
    if (!coaByCode.has(gl)) continue;
    const m = userShaped.has(gl) ? lines.get(gl)!.months : (Array(12).fill(gl === '4996' && chargeHap['4996'] ? chargeHap['4996'] : lastOf(gl)) as Months);
    for (let i = 0; i < 12; i++) hapEarly[i] = r2(hapEarly[i] + (m[i] || 0));
  }
  const gprGross = zero12();
  if (userShaped.has('4994')) {
    // GPR itself on a chosen shape: everything that reads GPR below reads these months
    lines.get('4994')!.months.forEach((v, i) => { gpr[i] = v; });
  } else if (gprBase > 0 || gprMonth0) {
    let cum = gprBase;
    for (let i = 0; i < 12; i++) {
      cum = i === 0 ? (gprMonth0 ? gprMonth0 + hapEarly[0] : gprBase * (1 + (inputs.gpr?.growthPct?.[0] || 0))) : cum * (1 + (inputs.gpr?.growthPct?.[i] || 0));
      gprGross[i] = r2(cum);
      gpr[i] = r2(cum - hapEarly[i]);
    }
    mk('4994', gpr.slice() as Months, { method: 'gpr', ...(hapFromRoll && sum(hapEarly) ? { hap: r2(sum(hapEarly) / 12), gross: r2(sum(gprGross)) } : {}), ...(gprMonth0 ? { month0: gprMonth0 } : {}) } as any);
  }
  const squareGpr = (): void => {
    // 4994 = rent roll GPR − the HAP lines as finally built (a contract or a fit on 4996 included)
    if (!hapFromRoll || !(gprBase > 0) || isRowShaped('4994')) return;
    const ln = lines.get('4994'); if (!ln || (ln.driver as any)?.method !== 'gpr') return;
    const hap = zero12();
    for (const gl of ['4995', '4996']) { const l = lines.get(gl); if (l) for (let i = 0; i < 12; i++) hap[i] = r2(hap[i] + l.months[i]); }
    ln.months = gprGross.map((v, i) => r2(v - hap[i])) as Months;
    ln.driver = { ...(ln.driver as any), ...(sum(hap) ? { hap: r2(sum(hap) / 12), gross: r2(sum(gprGross)) } : {}) } as any;
  };
  const gprAnnual = sum(gpr);
  const baseGpr = baseTotal('4994');
  const lastGpr = lastOf('4994');

  /* ---- lease expirations → turnover ---- */
  const renew = inputs.ltl?.renewalPct ?? tpl?.renewalPct ?? 0.65;
  const turns = exp.map((e) => r2(e * (1 - renew)));
  const turnsTotal = turns.reduce((a, b) => a + b, 0);

  /* ---- loss to lease ---- */
  const ltl = inputs.ltl || ({} as BudgetInputs['ltl']);
  const followGpr = ltl.followGpr !== false;
  // a first month TYPED on the grid: the formula starts there and runs on from it
  const typed0 = ltl.month0 != null && Number.isFinite(Number(ltl.month0)) ? -Math.abs(Number(ltl.month0)) : null;
  // the HAP / subsidy share of each lease is held out of the burnable loss to lease (withHap, domain.ts)
  const hapL = src.leases && src.leases.length ? withHap(src.leases, src.charges) : null;
  const hapInfo = hapL && hapL.hap ? { hap: hapL.hap, ...(hapL.estimated ? { hapEst: true } : {}), ...(hapL.unplaced ? { hapUnplaced: hapL.unplaced } : {}) } : {};
  /* market growth as a factor of month 0, for the per-lease model (every lease's market rent × it). Off the RENT ROLL GPR
     (gprGross), not 4994: 4994 is the roll less a flat HAP, so its ratio overstates the % (AGMO, Kara 2026-11-19: HAP
     $76K of a $317K roll turned each +0.5% step into +0.66% on every lease, ~$13K more loss to lease than the template
     at the same inputs). With no HAP taken out the two are the same. */
  const mktGrowth = !followGpr ? null : gprGross[0] > 0 ? gprGross.map((v) => v / gprGross[0]) : gpr[0] ? gpr.map((v) => v / gpr[0]) : null;
  if (isSet('5003')) {
    // a shape chosen on the row: already built above
  } else if (ltl.mode === 'flat') {
    // Troy: hold the loss to lease — no burnoff. Start = typed $/mo, else the
    // rent roll's current gap, else the last actual month; market growth
    // still deepens it when "follows GPR" is on
    const model = hapL ? ltlModel(hapL.leases, inputs.year, startMonth, { ...ltl, renewalPct: 1, burnoffRenew: 0, burnoffNew: 0, asOf: src.rollAsOf }) : null;
    const L0 = typed0 != null ? typed0 : ltl.startMonthly ? -Math.abs(ltl.startMonthly) : (model && model.months[0]) || lastOf('5003');
    // market growth deepens the gap on the occupied units' market (all units when the roll is summary-only)
    const deepen = (i: number) => (!followGpr || !gpr[0] ? 0 : model ? ((mktGrowth?.[i] ?? 1) - 1) * model.occupiedMarket : gpr[i] - gpr[0]);
    mk('5003', gpr.map((v, i) => r2(Math.min(0, L0 - deepen(i)))) as Months, { method: 'ltl', ...hapInfo } as any);
  } else if (ltl.mode === 'pct') {
    // % OF GPR (Riley Combs 2026-11-24: "Loss to lease isn't calculating off GPR"): the typed share of each month's GPR,
    // else the trailing-12's own ratio — every GPR change moves it month for month
    const t12r = baseGpr ? baseTotal('5003') / baseGpr : 0;
    const p = ltl.pct != null && Number.isFinite(Number(ltl.pct)) ? -Math.abs(Number(ltl.pct)) : -Math.abs(t12r);
    mk('5003', gpr.map((v) => r2(Math.min(0, p * v))) as Months, { method: 'ltl', pctGpr: Math.round(p * 1e6) / 1e6, basis: ltl.pct != null ? 'typed' : 't12', ...hapInfo } as any);
  } else if (ltl.mode === 'ramp') {
    const out = zero12();
    for (let i = 0; i < 12; i++) {
      const t = (ltl.rampMonths || 12) > 1 ? Math.min(1, i / ((ltl.rampMonths || 12) - 1)) : 1;
      const st = typed0 != null ? typed0 : (ltl.startMonthly || 0);
      out[i] = r2(st + (-(ltl.targetPct || 0) * gpr[i] - st) * t);
    }
    mk('5003', out, { method: 'ltl' });
  } else if (src.leases && src.leases.length) {
    // Troy: per-lease burnoff at each turnover. Market growth deepens every lease's gap (its
    // rent is fixed until it resets); a reset burns only the burnoff share of that gap. Before
    // 2026-11-09 a reset wiped the growth part entirely whatever the burnoff % — so at 100%
    // renewal / 0% burnoff the February step still "burned off" through the year.
    const model = ltlModel(hapL!.leases, inputs.year, startMonth, { ...ltl, asOf: src.rollAsOf, growth: mktGrowth, month0: typed0 });
    mk('5003', model.months.map((v) => r2(Math.min(0, v))) as Months, { method: 'ltl', ...hapInfo, ...(typed0 != null ? { month0: typed0, k: model.k } : {}) } as any);
  } else if (lastGpr || ltl.startMonthly || typed0 != null) {
    // template: last actual month's LTL, deepened by the market-rent change,
    // burned off by that month's expirations × renewal % × burnoff shares
    const bR = ltl.burnoffRenew ?? tpl?.burnoffRenew ?? 0.75;
    const bN = ltl.burnoffNew ?? tpl?.burnoffNew ?? 1;
    const expTot = exp.reduce((a, b) => a + b, 0);
    const L0 = typed0 != null ? typed0 : ltl.startMonthly ? -Math.abs(ltl.startMonthly) : lastOf('5003');
    const out = zero12();
    out[0] = r2(L0);
    let cumDelta = 0;
    for (let i = 1; i < 12; i++) {
      const delta = followGpr ? gpr[i] - gpr[i - 1] : 0;
      cumDelta += delta;
      const remaining = L0 - cumDelta;                          // deeper loss as market rises
      const share = expTot ? exp[i] / expTot : 0;
      const burn = -remaining * share * (bR * renew + bN * (1 - renew));
      out[i] = r2(out[i - 1] - delta + burn);
    }
    mk('5003', out.map((v) => Math.min(0, v)) as Months, { method: 'ltl' });
  }

  /* ---- vacancy: the input is the annual average % of GPR; lease expirations (+1 month)
     decide which months carry more or less of it (vacancyByMonth) ---- */
  /* VACANCY BASE = GPR + HAP (Kara Garrison's "GPR + HAP" note, Troy 2026-11-25: "needs to be adjusted to account for
     HAP"; DEVILS_ADVOCATE 2026-11-05). The vacancy % is of 4994 + the HAP lines 4995 / 4996, the same base as the
     "VACANCY % OF GPR" row, a month's typed % (vacancyMonthOverride) and the T12 default %. Before, the formula ran on
     4994 alone (net of HAP), so on a HAP site the row read lower than the input. On a UAD base that is the roll's gross
     GPR (4994 is squared to it once the HAP lines are final); off the last actual month it is 4994 + the HAP lines held
     at their last month (or their row shape). */
  const hapVac = zero12();
  for (const gl of ['4995', '4996']) {
    if (hapFromRoll || !coaByCode.has(gl)) continue;
    const m = userShaped.has(gl) ? lines.get(gl)!.months : (Array(12).fill(lastOf(gl)) as Months);
    for (let i = 0; i < 12; i++) hapVac[i] = r2(hapVac[i] + (m[i] || 0));
  }
  const vacBase = gpr.map((v, i) => r2(v + (hapFromRoll ? hapEarly[i] : hapVac[i]))) as Months;
  // the chain starts from the last ACTUAL month's vacancy % (posted, not the budget base) of that month's GPR + HAP
  const actLast = (gl: string): number => (src.actual?.[gl] || zero12())[lastMonth - 1] || 0;
  const actLastGpr = actLast('4994') + actLast('4995') + actLast('4996');
  // ANCHOR SWITCH (Riley Combs 2026-11-24: "When I adjust the vacancy %, it only is adjusting June-Dec"): with the chain
  // anchored on the last actual month, the early months are what that month leaves behind and only the later months
  // answer to the average. inputs.vacancyStart = 'steady' drops the anchor: the chain runs from its own steady state
  // and every month scales with the average (the shape stays: winter fills slowest).
  const vacStart = inputs.vacancyStart === 'steady' ? null : actLastGpr > 0 ? Math.abs((src.actual?.['5031'] || zero12())[lastMonth - 1] || 0) / actLastGpr : null;
  const vac = vacancyByMonth(inputs.vacancyPct, exp, vacBase, inputs.vacancyExpWeight ?? 1, { startPct: vacStart, lastMonth });
  const vacPct = vac.pcts;
  if (!isSet('5031')) {
    const months = vacBase.map((v, i) => -r2(vacPct[i] * v)) as Months;
    if (vac.shaped === 'expirations') {
      // rounding: the year still totals average x (GPR + HAP) — the cent difference goes on the largest month
      const drift = r2(-r2(vac.avg * sum(vacBase)) - sum(months));
      if (drift) { const bi = months.reduce((mi, v, i) => (Math.abs(v) > Math.abs(months[mi]) ? i : mi), 0); months[bi] = r2(months[bi] + drift); }
    }
    mk('5031', months, { method: 'vacancy', ...(sum(vacBase) !== sum(gpr) ? { hapBase: r2(sum(vacBase) - sum(gpr)) } : {}), avg: Math.round(vac.avg * 1e6) / 1e6, shaped: vac.shaped, pcts: vacPct, weight: inputs.vacancyExpWeight ?? 1, ...(vac.startPct != null ? { startPct: Math.round(vac.startPct * 1e6) / 1e6 } : {}), ...(inputs.vacancyStart === 'steady' ? { anchor: 'steady' } : {}) } as any);
  }

  /* ---- concessions & other rental loss: TRAILING-12 ratio to GPR × GPR (Troy:
     "use T12 ratio" — the October ratio made a light month set the year) ---- */
  const ratioT12 = (gl: string) => (baseGpr ? baseTotal(gl) / baseGpr : 0);
  const pctGprLine = (a: CoaAccount): void => {
    const pct = inputs.pctGpr?.[a.code] ?? ratioT12(a.code);
    if (pct) mk(a.code, gpr.map((v) => r2(pct * v)), { method: 'pctGpr', pct: Math.round(pct * 1000000) / 1000000, of: 'gpr', basis: 't12' });
  };
  for (const a of detail) {
    if (a.pcode !== '2' || isSet(a.code) || a.code === '5022') continue;
    pctGprLine(a);
  }
  // 5022 concession recapture = T12 recapture ratio × the other concessions, each month
  if (coaByCode.has('5022')) {
    const others = detail.filter((a) => a.pcode === '2' && a.code !== '5022');
    const t12Others = others.reduce((s, a) => s + baseTotal(a.code), 0);
    const pct = inputs.pctGpr?.['5022'] ?? (t12Others ? -baseTotal('5022') / t12Others : 0);
    if (pct) {
      const m = zero12();
      for (let i = 0; i < 12; i++) m[i] = r2(-pct * others.reduce((s, a) => s + (lines.get(a.code)?.months[i] || 0), 0));
      mk('5022', m, { method: 'recapture', pct: Math.round(pct * 100000) / 100000 });
    }
  }
  // net GPR per month (4994..5003) for the ratio lines
  const netGpr = zero12();
  for (let i = 0; i < 12; i++) for (const gl of ['4994', '4995', '4996', '5003']) netGpr[i] = r2(netGpr[i] + (lines.get(gl)?.months[i] || 0));
  const concM = zero12();
  for (const a of detail) if (a.pcode === '2') a.code && lines.get(a.code)?.months.forEach((v, i) => { concM[i] = r2(concM[i] + v); });
  // 5032/5033/5034/5040: T12 ratio to GPR × GPR
  for (const gl of ['5032', '5033', '5034', '5040']) { const a = coaByCode.get(gl); if (a && !isSet(gl)) pctGprLine(a); }
  // 5035 current delinquency: T12 ratio to (GPR..5035) × net rental income so far
  {
    const a = coaByCode.get('5035');
    if (a && !isSet('5035')) {
      const denom = detail.filter((x) => Number(x.code) >= 4994 && Number(x.code) <= 5035).reduce((s, x) => s + baseTotal(x.code), 0);
      const pct = inputs.pctGpr?.['5035'] ?? (denom ? baseTotal('5035') / denom : 0);
      if (pct) {
        const m = zero12();
        for (let i = 0; i < 12; i++) {
          const net = netGpr[i] + concM[i] + ['5031', '5032', '5033', '5034'].reduce((s, g) => s + (lines.get(g)?.months[i] || 0), 0);
          m[i] = r2(pct * net);
        }
        mk('5035', m, { method: 'pctGpr', pct: Math.round(pct * 100000) / 100000, of: 'net', basis: 't12' });
      }
    }
  }
  // 5036 prior period collections (Troy 2026-11-09): "should be based on the previous month's
  // DQ. Higher DQ = higher potential collections in future months" — and never more than that
  // delinquency ("where would that money come from??"). Each month = collection rate × the
  // PREVIOUS month's budgeted delinquency (5035); January collects against the last actual
  // month's delinquency. Rate = the trailing-12's collections ÷ its delinquency, capped at 100%
  // (inputs.collectPct when typed). With no delinquency to collect against it falls back to the
  // old T12 ratio to net GPR.
  {
    const a = coaByCode.get('5036');
    if (a && !isSet('5036')) {
      const dq = lines.get('5035')?.months || zero12();
      const t12Dq = Math.abs(sum(src.actual?.['5035'] || zero12()));
      const t12Col = sum(src.actual?.['5036'] || zero12());
      const histRate = t12Dq > 0 && t12Col > 0 ? Math.min(1, t12Col / t12Dq) : null;
      const rate = inputs.collectPct != null ? Math.min(1, Math.max(0, inputs.collectPct)) : histRate;
      if (rate != null && dq.some((v) => v)) {
        const startDq = Math.abs((src.actual?.['5035'] || zero12())[lastMonth - 1] || 0) || Math.abs(dq[0]);
        const months = dq.map((_, i) => r2(rate * (i === 0 ? startDq : Math.abs(dq[i - 1])))) as Months;
        mk('5036', months, { method: 'collections', pct: Math.round(rate * 100000) / 100000, startDq: r2(startDq), ...(histRate != null && t12Col / t12Dq > 1 ? { capped: true, t12Rate: Math.round((t12Col / t12Dq) * 1000) / 1000 } : {}) } as any);
      } else {
        const denom = ['4994', '4995', '4996', '5003'].reduce((x, g) => x + baseTotal(g), 0);
        const pct = inputs.pctGpr?.['5036'] ?? (denom ? baseTotal('5036') / denom : 0);
        if (pct) mk('5036', netGpr.map((v) => r2(pct * v)), { method: 'pctGpr', pct: Math.round(pct * 100000) / 100000, of: 'netgpr', basis: 't12' });
      }
    }
  }
  // any other cat-3 GL with history: T12 ratio to GPR × GPR
  for (const a of detail) if (a.pcode === '3' && !isSet(a.code)) pctGprLine(a);

  /* ---- rent-roll charges (pet, garage, storage, utility billing…) × 12 (Troy) ---- */
  const chargeGls = src.charges ? chargeGlMonthly(src.charges) : {};
  for (const [gl, monthly] of Object.entries(chargeGls)) {
    if (!coaByCode.has(gl) || gl === '4994' || isSet(gl)) continue;
    mk(gl, Array(12).fill(r2(monthly)) as Months, { method: 'charges', codes: gl });
  }

  /* ---- turnover-driven income: $ per new move-in × projected move-ins (application fees, deposit forfeitures,
     move-in admin fees). Troy 2026-11-19: "It should follow turnover, and starting point should equal t12, but
     increasing it should not just seem like it does something when it is changing nothing."
       default $/move-in = the GL's trailing-12 ÷ the STARTING move-ins: the expirations a new budget starts with (the
         template's, else the rent roll / UAD's) × (1 − the template's renewal %, the budget's default). At the starting inputs
         the year is the T12; a renewal % or expirations typed on the budget move it — more move-ins, more fees. (It
         used to be T12 ÷ THIS year's move-ins, so the move-ins cancelled and the total never moved.)
       a $/move-in typed on the budget (Assumptions or the line card) always takes effect: over a row shape and a
         formula set's rule, and a typed 0 is a zero line. Only a hand-typed line or a contract outranks it. ---- */
  if (turnsTotal > 0) {
    const renew0 = tpl?.renewalPct ?? 0.65;
    const turns0 = expStart.reduce((x, e) => x + r2(e * (1 - renew0)), 0);
    for (const [gl] of Object.entries(TURN_GLS)) {
      const a = coaByCode.get(gl);
      if (!a || gl === ADMIN_FEE_GL) continue;   // 5157: the template's own formula, below
      const typedRaw = inputs.turnFees?.[gl];
      const typed = typedRaw != null && Number.isFinite(Number(typedRaw)) ? Number(typedRaw) : null;
      // with nothing typed, a row shape / a formula set's rule (GRKS: wavg) keeps its own formula
      if (typed == null && (isSet(gl) || ruleOf(gl))) continue;
      const t12 = baseTotal(gl);
      const amt = typed ?? (t12 && turns0 > 0 ? t12 / turns0 : 0);
      if (!amt && typed == null) continue;
      userShaped.delete(gl);
      mk(gl, turns.map((t) => r2(t * amt)), { method: 'perTurn', amount: Math.round(amt * 10000) / 10000, turns: r2(turnsTotal),
        startTurns: r2(turns0), t12: r2(t12), ...(typed != null ? { typed: true } : {}) } as any);
    }
  }
  /* ---- 5157 NON-REFUNDABLE ADMIN FEE: the 2027 template's formula (Troy 2026-11-19: "Here is how it works. We can just
     swap the non-admin formula and default to $150"):
       projected new move-ins (expirations × (1 − renewal %)) × the move-in setup fee ($150 unless typed)
       + VCR admin fees: last year's VCR count by calendar month (the template's VcrAdmin sheet) × (the current fee + a
         typed increase, held to the fee cap where there is one).
     It replaces the T12 ÷ move-ins default and the old template rule (PY same month). A row shape picked on the budget or
     a hand-typed line still wins; a typed setup fee always applies. A template pulled before the final 2027 release has
     no VcrAdmin sheet: the VCR part is 0 and the chip says so (re-upload the template to bring it in). ---- */
  {
    const gl = ADMIN_FEE_GL;
    const typedRaw = inputs.turnFees?.[gl];
    const typed = typedRaw != null && Number.isFinite(Number(typedRaw)) ? Number(typedRaw) : null;
    if (coaByCode.has(gl) && (typed != null || (!isSet(gl) && !isRowShaped(gl)))) {
      const fee = typed ?? ADMIN_SETUP_FEE_DEFAULT;
      const v = tpl?.vcrAdmin || null;
      const inc = Number(inputs.vcrFeeIncrease) || 0;
      const vFee = v && v.fee > 0 ? (v.cap && v.cap > 0 ? Math.min(v.fee + inc, v.cap) : v.fee + inc) : 0;
      // VCR counts are calendar months; the budget's months start at startMonth
      const vcr = Array.from({ length: 12 }, (_, i) => r2((Number(v?.counts?.[(startMonth - 1 + i) % 12]) || 0) * vFee)) as Months;
      userShaped.delete(gl);
      mk(gl, turns.map((t, i) => r2(t * fee + vcr[i])) as Months, { method: 'perTurn', amount: fee, turns: r2(turnsTotal), admin: true, t12: r2(baseTotal(gl)),
        ...(typed != null ? { typed: true } : {}),
        vcr: v ? { count: r2(sum(v.counts as Months)), fee: vFee, current: v.fee, cap: v.cap ?? null, increase: inc, amount: r2(sum(vcr)) } : null } as any);
    }
  }

  /* ---- corporate rules ---- */
  const corp = corpRatesFor(inputs.year) as Record<string, { perUnitYr?: number; flatMo?: number }>;
  for (const [gl, v] of Object.entries(inputs.corpRates || {})) corp[gl] = v;
  if (units > 0) {
    for (const [gl, rate] of Object.entries(corp)) {
      if (!coaByCode.has(gl) || isSet(gl) || (!rate.perUnitYr && !rate.flatMo)) continue;
      const mo = r2((units * (rate.perUnitYr || 0)) / 12 + (rate.flatMo || 0));
      mk(gl, Array(12).fill(mo) as Months, { method: 'corpRate', perUnitYr: rate.perUnitYr, flatMo: rate.flatMo });
    }
  }
  const sugg = tpl?.suggestions || {};
  const suggGls = inputs.suggestionGls || DEFAULT_SUGGESTION_GLS;
  for (const gl of suggGls) {
    const a = coaByCode.get(gl);
    const s = sugg[gl];
    if (!a || !s || !s.some((v) => v) || isSet(gl)) continue;
    const note = (tpl?.suggestionNotes?.[gl] || []).join('; ');
    if (gl === '6315') {
      // donations: PY actuals + the corporate line (Family Homestead in November)
      const cal = base[gl] || zero12();
      mk(gl, rotate12(cal, startMonth).map((v, i) => r2(v + s[i])), { method: 'suggested', note: `PY actuals + ${note}` });
    } else {
      const pct = gl === '6350' ? (bl.glGrowth?.[gl] ?? 0) : 0;
      mk(gl, s.map((v) => r2(v * (1 + pct))), { method: 'suggested', note });
    }
  }
  if (tpl?.softwareFixedMo && coaByCode.has('6331') && !isSet('6331')) {
    mk('6331', Array(12).fill(r2(tpl.softwareFixedMo)) as Months, { method: 'suggested', note: `fixed budgeted cost $${tpl.softwareFixedMo}/month` });
  }
  for (const gl of TEMPLATE_ZERO_GLS) if (coaByCode.has(gl) && !isSet(gl)) mk(gl, zero12(), { method: 'zero' });

  /* ---- payroll (Troy): wages FLAT by month — the payroll model's annual (March
     raise step) when a model is linked, else own trailing-12 × (1 + raise).
     Roster wages (the Pay-rates apply) already carry each person's raise
     prorated from its effective month, so they get NO second step.
     Every other payroll line = a historical % of wages × EACH MONTH's budgeted
     wages (Troy 2026-11-09: the ratio is monthly, not an annual total spread
     flat — so the lines step with the March raise) — the trailing-12 actual
     ratio, the CY budget ratio, or the average of the two (inputs.burdenBasis;
     Troy 2026-11-03 "a % of wages pulled from a mix of historicals") — so a
     change to wages (model, raise, or a hand-typed wage line) moves taxes /
     benefits / bonus / OT with it. Lines that aren't a function of wages
     (BURDEN_LAST_GLS, or a shape picked on the row) carry their own history. ---- */
  const wages = src.payrollWages;      // model wages, with hand-overridden wage lines folded in (overriddenWages)
  // Roster wages — the live Pay-rates link (the default, Troy 2026-11-09) or an applied
  // snapshot — carry their own raises: no March step, and the generic raise % is not used.
  const live = src.wagesLive || null;
  const rosterWages = inputs.wagesFromRoster === true || !!live;
  const raise = 1 + (inputs.payrollRaisePct ?? 0.035);
  const iMarch = (3 - startMonth + 12) % 12;
  const wagesMonthly = zero12();
  const addWages = (m: Months) => { for (let i = 0; i < 12; i++) wagesMonthly[i] = r2(wagesMonthly[i] + m[i]); };
  const rosterDriver = { method: 'payrollModel', ...(rosterWages ? { roster: true } : {}), ...(live ? { live: true, cycle: live.label, effective: live.effective, draft: live.draft } : {}) } as any;
  /* POSITION VACANCY (Troy 2026-12-02: an input box on the wages line): the share of a wage GL's wages left unpaid while
     seats sit open, typed per wage row (inputs.positionVacancy). Taken off that GL's months, whatever built them (roster,
     model, own history, a shape picked on the row); a hand-typed wage line is left alone. The burden lines below read the
     wages after it. The driver keeps the % and the full-staff year for the chip. */
  const vacate = (gl: string): void => {
    const pv = positionVacancyOf(inputs, gl), l = lines.get(gl);
    if (!pv || !l) return;
    const gross = sum(l.months);
    l.months = l.months.map((v) => r2(v * (1 - pv))) as Months;
    l.driver = { ...(l.driver as any), posVac: { pct: pv, gross: r2(gross) } } as any;
  };
  if (wages) {
    for (const [gl, annual] of Object.entries(wages)) {
      if (!coaByCode.has(gl)) continue;
      if (userShaped.has(gl)) continue;                             // built above on the row's own shape; added to the wage base below
      if (!annual) {
        // the roster is authoritative for every wage GL: one it books NOTHING to is a set
        // zero, so the trailing-12 fallback below cannot refill it (rovers book to 6407 and
        // grounds to 6404 — a T12 line on top would count them twice)
        if (rosterWages && WAGE_GLS.includes(gl) && annual === 0) mk(gl, zero12(), rosterDriver);
        continue;
      }
      // LIVE roster wages keep their month-by-month shape: the old rate until the raise's
      // effective month, the raised rate from it on — never the year's total smeared flat
      // (Troy 2026-11-09: "equal across the year, including months prior to the increases").
      // A wage total typed / overridden on the budget rides the same shape, scaled.
      const shape = live?.monthly?.[gl] ? rotate12(live.monthly[gl], startMonth) : null;
      const shapeSum = shape ? sum(shape) : 0;
      let months: Months;
      if (shape && shapeSum) {
        const k = r2(annual) / shapeSum;
        months = shape.map((v) => r2(v * k)) as Months;
        const drift = r2(r2(annual) - sum(months));               // penny-fix on the last month
        if (drift) months[11] = r2(months[11] + drift);
      } else {
        // payroll MODEL wages (no roster): the raise % phases in the same way — half in February, all of it from March
        const iFeb = (2 - startMonth + 12) % 12;
        months = spreadMonthly(r2(annual), CURVES.flat).map((v, i) => (rosterWages ? v : i === iFeb && iFeb < iMarch ? r2(v * (1 + (raise - 1) / 2)) : i >= iMarch ? r2(v * raise) : v)) as Months;
      }
      mk(gl, months, rosterDriver);
      vacate(gl);
      addWages(lines.get(gl)!.months);
    }
  }
  for (const gl of WAGE_GLS) {
    // wage GLs the model doesn't carry: own trailing-12 ÷ 12 flat × (1 + raise)
    const a = coaByCode.get(gl);
    if (!a) continue;
    if (userShaped.has(gl)) { vacate(gl); addWages(lines.get(gl)!.months); continue; }   // the row's shape is the wage line; burden follows it
    if (isSet(gl)) continue;
    if (baseline(a, 'flat', bl.glGrowth?.[gl] ?? (raise - 1))) { vacate(gl); addWages(lines.get(gl)!.months); }
  }
  const wagesTotal = sum(wagesMonthly);
  const burdenBasis: 't12' | 'budget' | 'mix' = inputs.burdenBasis || 't12';
  const ratioIn = (cal: Record<string, Months> | null | undefined, gl: string): number | null => {
    if (!cal) return null;
    const w = WAGE_GLS.reduce((acc, g) => acc + Math.abs(sum(cal[g] || zero12())), 0);
    const own = sum(cal[gl] || zero12());
    return w > 0 && own ? own / w : null;
  };
  /* SAME-MONTH ratio (Troy 2026-11-09, "the ratio is monthly, not annualized"):
     each calendar month's own % of wages, so quarterly NOI bonuses (Jan / Apr /
     Jul / Oct), summer leasing commissions and Q1 tax front-loading keep their
     shape instead of being smeared flat — a flat line guarantees a variance both
     ways every month. A month with no wages in the history falls back to the
     annual ratio. Returns calendar-indexed ratios (null = no wages that month). */
  const ratiosIn = (cal: Record<string, Months> | null | undefined, gl: string): (number | null)[] | null => {
    if (!cal) return null;
    const own = cal[gl] || zero12();
    if (!own.some((v) => v)) return null;
    return Array.from({ length: 12 }, (_, c) => {
      const w = WAGE_GLS.reduce((acc, g) => acc + Math.abs((cal[g] || zero12())[c]), 0);
      return w > 0 ? own[c] / w : null;
    });
  };
  const r5 = (v: number) => Math.round(v * 100000) / 100000;
  const pickRatio = <T,>(t12: T | null, bud: T | null, avg: (a: T, b: T) => T): T | null =>
    burdenBasis === 'budget' ? (bud ?? t12) : burdenBasis === 'mix' ? (t12 != null && bud != null ? avg(t12, bud) : (t12 ?? bud)) : (t12 ?? bud);
  for (const a of detail) {
    if (a.pcode !== '10' || WAGE_GLS.includes(a.code) || isSet(a.code)) continue;
    // not a % of wages: employee rent carries its last actual month flat (no
    // raise on it), and any payroll line whose row menu picked a shape keeps it
    const ownShape = bl.glShape?.[a.code] ?? (BURDEN_LAST_GLS.has(a.code) ? 'last' : undefined);
    if (ownShape && baseline(a, ownShape, bl.glGrowth?.[a.code] ?? (BURDEN_LAST_GLS.has(a.code) ? 0 : raise - 1))) continue;
    // the history the ratios are read from: this property's own, or the one picked to borrow from
    const donor = src.burdenGl?.[a.code] || src.burdenSrc || null;
    const rAct = donor ? donor.actual : src.actual, rBud = donor ? donor.budget : src.budget;
    const t12Ratio = ratioIn(rAct, a.code);
    const budgetRatio = ratioIn(rBud, a.code);
    const ratio = pickRatio(t12Ratio, budgetRatio, (x, y) => (x + y) / 2);
    const t12M = ratiosIn(rAct, a.code), budM = ratiosIn(rBud, a.code);
    if (ratio != null && wagesTotal > 0) {
      const monthly = Array.from({ length: 12 }, (_, c) => pickRatio(t12M?.[c] ?? null, budM?.[c] ?? null, (x, y) => (x + y) / 2) ?? ratio);
      const months = wagesMonthly.map((w, i) => r2(monthly[(startMonth - 1 + i) % 12] * w)) as Months;
      mk(a.code, months, {
        method: 'burdenRatio', ratio: r5(ratio), basis: burdenBasis, sameMonth: true, ratios: monthly.map(r5), ...(donor ? { from: donor.code } : {}),
        ...(t12Ratio != null ? { t12Ratio: r5(t12Ratio) } : {}), ...(budgetRatio != null ? { budgetRatio: r5(budgetRatio) } : {}),
      } as any);
    } else if (baseTotal(a.code)) baseline(a, 'flat', bl.glGrowth?.[a.code] ?? (raise - 1));
  }

  /* ---- utility reimbursements at a FLAT-FEE property (Troy 2026-11-09): residents pay an
     in-house flat utility fee per occupied unit (BCND; PHND / FHND since fall 2026 instead
     of Conservice RUBS), so the income is flat — the most recent actual month, scaled
     from that month's occupancy to each budget month's budgeted occupancy, so it ties
     to the vacancy assumption. No GPR link; a typed per-GL % is a fee increase. HAP
     utility allowance (5122) is not a fee and keeps its history. ---- */
  let flatShare: Months | null = null;
  if (flatFeeBilling(inputs, src.propertyCode)) {
    const act = src.actual || {};
    const lastAct = (gl: string): number => (act[gl] || zero12())[lastMonth - 1] || 0;
    const lastGprA = lastAct('4994') + lastAct('4995') + lastAct('4996');   // GPR + HAP, the vacancy base
    const occLast = lastGprA > 0 ? Math.min(1, Math.max(0.5, 1 - Math.abs(lastAct('5031')) / lastGprA)) : 1;
    // the package schedule, when entered: the total from fee x occupied units as leases switch over,
    // split across the reimbursement GLs by the last actual month's mix (else the last-month rule below)
    const sch = inputs.utilities?.feeSchedule;
    const feeGls = detail.filter((a) => a.pcode === '4' && a.code !== '5122' && !isSet(a.code) && (act[a.code] || []).some((v) => v) && lastAct(a.code));
    const lastTot = feeGls.reduce((x, a) => x + lastAct(a.code), 0);
    const fs = sch && feeGls.length && lastTot > 0 ? flatFeeFromSchedule(sch, { lastIncome: lastTot, occLast, units, vacPct: vacPct as Months, leases: src.leases, year: inputs.year, startMonth }) : null;
    if (fs) flatShare = fs.share;
    if (fs) {
      let left = fs.months.slice() as Months;
      feeGls.forEach((a, k) => {
        const w = lastAct(a.code) / lastTot;
        const m = k === feeGls.length - 1 ? left : fs.months.map((v) => r2(v * w)) as Months;
        if (k < feeGls.length - 1) left = left.map((v, i) => r2(v - m[i])) as Months;
        mk(a.code, m, { method: 'flatFee', schedule: true, F: fs.F, R: fs.R, share: fs.share.map((v) => Math.round(v * 1000) / 1000), weight: Math.round(w * 10000) / 10000, onFlatPct: sch!.onFlatPct, lastMonth } as any);
      });
    }
    for (const a of detail) {
      if (a.pcode !== '4' || a.code === '5122' || isSet(a.code)) continue;
      if (!act[a.code] || !act[a.code].some((v) => v)) continue;
      const feeBase = lastAct(a.code);
      const pct = bl.glGrowth?.[a.code] ?? 0;
      const months = Array.from({ length: 12 }, (_, i) => r2(feeBase * (1 + pct) * (1 - (vacPct[i] || 0)) / occLast)) as Months;
      mk(a.code, months, { method: 'flatFee', base: feeBase, lastMonth, occLast: Math.round(occLast * 10000) / 10000, pct } as any);
    }
  }

  // per occupied unit (spec §5.2): after the flat-fee block, so the pest fee is its own rate × occupied units
  {
    const per: Record<string, number> = { ...(PER_OCCUPIED_DEFAULTS[String(src.propertyCode || '').toLowerCase()] || {}), ...((inputs as any).perOccupiedUnit || {}) };
    for (const [gl, rate] of Object.entries(per)) {
      if (!coaByCode.has(gl) || !(Number(rate) > 0) || userShaped.has(gl) || (lines.get(gl)?.driver as any)?.method === 'contract' || !units) continue;
      mk(gl, perOccupiedMonths(Number(rate), units, vacPct as Months, flatShare), { method: 'perOccupiedUnit', rate: Number(rate), units, ...(flatShare ? { share: flatShare.map((v) => Math.round(v * 1000) / 1000) } : {}) } as any);
    }
  }

  /* ---- everything else with history: PY same month × factor (template default) ---- */
  for (const a of detail) {
    if (isSet(a.code) || BASELINE_SKIP_SECTIONS.has(a.section)) continue;
    if (a.code === '6112' || a.code === '7300') continue;
    if (a.pcode === '1' && a.code !== '4994') { baseline(a, 'last', 0); continue; }
    // payroll (no model): trailing-12 ÷ 12 flat × (1 + raise) — never the lumpy
    // same-month history (a row's shape menu can still switch it back)
    if (a.pcode === '10') { baseline(a, 'flat', bl.glGrowth?.[a.code] ?? inputs.payrollRaisePct ?? 0.035); continue; }
    baseline(a);
  }

  /* ---- known contracts and recurring costs (inputs.contracts): set the line, or sit on top of its
     formula. Before the fee, so a contracted income line (a commercial lease) is in its basis. ---- */
  for (const [gl, cs] of contractsByGl(inputs.contracts, (gl) => coaByCode.has(gl))) {
    const cl = contractLine(cs, units, startMonth, lines.get(gl) || null, Number(inputs.contractPct?.[gl]) || 0);
    mk(gl, cl.months, cl.driver as any);
  }

  /* ---- FIT TO T12 on any line (bl.glFit, else the formula set's rule.fit): the line keeps its year
     total; its months lean toward its own trailing-12 months. Curve / turnover baselines already
     blended inside annualBaseline. Not on contracts (known billing), debt, zero / dropped / empty
     lines. Before the fee so a fitted income line is in the fee's basis; the fee itself after. ---- */
  squareGpr();
  const FIT_SKIP = new Set(['manual', 'zero', 'dropped', 'contract', 'debtService', 'interest', ...CORP_FORMULA_METHODS]);
  const fitOf = (gl: string): number => Math.min(1, Math.max(0, Number(bl.glFit?.[gl] ?? (rules[gl] as any)?.fit ?? 0) || 0));
  const fitLine = (gl: string): void => {
    const ln = lines.get(gl); const d: any = ln?.driver || {};
    const f = fitOf(gl);
    if (!ln || !f || FIT_SKIP.has(d.method) || (d.method === 'baseline' && (d.shape === 'curve' || d.shape === 'turns'))) return;
    // toward the T12 months, or toward a flat month when the row says so (bl.glFitTo)
    const flat = bl.glFitTo?.[gl] === 'flat';
    const own = flat ? (Array(12).fill(1) as Months) : rotate12((src.actual || {})[gl] || zero12(), startMonth);
    const out = fitToT12(ln.months, own, f, d.mult || 0);
    if (!out) return;
    ln.months = out;
    ln.driver = { ...d, fitT12: Math.round(f * 1000) / 1000, ...(flat ? { fitTo: 'flat' } : {}) } as any;
  };
  for (const gl of [...lines.keys()]) if (gl !== '6112') fitLine(gl);
  // another property's monthly curve on the line's own total (inputs.shapeFromGl, spec §4): after the line's formula and
  // its fit, before the fee and the quarter shift. buildLines applies it again as one of its last steps (applyShapeFrom).
  for (const l of applyShapeFrom([...lines.values()], src.shapeGl || {}, startMonth)) lines.set(l.gl_code, l);

  /* ---- the delinquency chain (Troy 2026-11-12: "Collection fee is 50% of bad debt recovery. Bad debt recovery is
     based on uncollected debt over 60 days, which stems from Current DQ and Prior Period Collections"): 5110 BAD DEBT
     RECOVERY = the trailing-12's recovery rate × what is still uncollected 60 days on (dqChain); 6309 COLLECTION FEES =
     50% of the recovery (inputs.collectionFeePct). Rate = T12 recovery ÷ (T12 delinquency − T12 collections), not
     capped. A GL with a formula picked on the row keeps it. ---- */
  {
    const t12 = (gl: string) => sum((src.actual || {})[gl] || zero12());
    const lastDq = Math.abs(((src.actual || {})['5035'] || zero12())[lastMonth - 1] || 0);
    const lastPpc = Math.abs(((src.actual || {})['5036'] || zero12())[lastMonth - 1] || 0);
    const unc = Math.abs(t12('5035')) - Math.abs(t12('5036'));
    const recT12 = t12('5110');
    // the chain wins over a history formula from the defaults or a formula set; a formula picked on the row itself, a
    // known contract, a review line or a deliberate zero keeps its line
    const chainMay = (gl: string): boolean => { const d = lines.get(gl)?.driver as any; return !userShaped.has(gl) && !['contract', 'review', 'zero', 'dropped'].includes(d?.method); };
    // the review checklist (Troy 2026-11-18): recovery is about the T12 with no growth, so the chain is opt-in
    const chainOn = inputs.recoveryChain === true || inputs.recoveryPct != null;
    if (chainOn && coaByCode.has('5110') && chainMay('5110') && unc > 0 && recT12 > 0) {
      // not capped at 100%: recoveries also come off older written-off balances (CLND: $13,977 recovered on $574 left
      // uncollected), so the rate keeps the T12's level and moves with the 60-day uncollected
      const pct = inputs.recoveryPct != null ? Math.max(0, Number(inputs.recoveryPct)) : recT12 / unc;
      mk('5110', zero12(), { method: 'badDebtRecovery', pct: Math.round(pct * 100000) / 100000, startDq: r2(lastDq), lastPpc: r2(lastPpc), t12: r2(recT12), t12Uncollected: r2(unc) } as any);
    }
    // the fee follows the recovery line whatever built it once a % is typed on the budget (Kara Garrison 2026-11-23:
    // "Collection fee expense should be able to set to 50% of bad debt recovery income"); on the chain it always does
    const recL = lines.get('5110');
    const feeOn = (recL?.driver as any)?.method === 'badDebtRecovery' || (inputs.collectionFeePct != null && !!recL && recL.months.some((v) => v));
    if (coaByCode.has('6309') && chainMay('6309') && feeOn) {
      const fp = inputs.collectionFeePct != null ? Math.min(1, Math.max(0, Number(inputs.collectionFeePct))) : COLLECTION_FEE_PCT;
      mk('6309', zero12(), { method: 'collectionFee', pct: fp, ...(((recL?.driver as any)?.method !== 'badDebtRecovery') ? { of: (recL?.driver as any)?.method || 'line' } : {}) } as any);
    }
    for (const l of dqChain([...lines.values()])) lines.set(l.gl_code, l);
  }

  /* ---- WHEN THE MONEY LANDS (Troy 2026-11-18, the review checklist: rebates in January, dues and the 401(k) match in
     February, gift cards in November, bonuses the same each quarter; "If one time, I would like for it to say in which
     month"): the line keeps its year total; a 'once' line's one-time part (the share of its T12 that is a spike)
     moves to its month, a 'quarters' line carries the same amount each calendar quarter. Not on contracts, review
     lines, hand-typed or plan lines. Before the fee, so a moved income line is in the right month's basis. ---- */
  /* NOVEMBER GIFT CARDS (Troy 2026-11-18: "$500 per employee * allocation for november"): 6318 keeps its own months
     with last year's gift-card spike taken out, and November carries $ per employee x the employees the Pay-rates
     roster allocates here (two people at 50% count as one). No roster on file: the line falls back to moving its
     own spike to November (the timing default). */
  const giftDone = (() => {
    const gc = inputs.giftCards;
    const heads = Number(src.staffHeads) || 0;
    if (gc === false || !(heads > 0) || !coaByCode.has(GIFT_CARD_GL)) return false;
    const per = Number(gc?.perEmployee) > 0 ? Number(gc!.perEmployee) : GIFT_CARD_PER_EMPLOYEE;
    const month = Number(gc?.month) >= 1 && Number(gc?.month) <= 12 ? Math.round(Number(gc!.month)) : 11;
    const ln = lines.get(GIFT_CARD_GL);
    const d: any = ln?.driver || {};
    if (ln && (ln.override || d.acq || ['contract', 'review', 'zero'].includes(d.method))) return false;
    const cur = ln && ln.months.some((v) => v) && d.method !== 'dropped' ? ln.months : zero12();
    const hist = (src.actual || {})[GIFT_CARD_GL];
    const share = spikeShare(hist && hist.some((v) => v) ? hist : cur);
    const rest = cur.some((v) => v) ? (retimeOnce(cur, month, startMonth, share)?.months || cur) : zero12();
    const t = (month - startMonth + 12) % 12;
    const amount = r2(per * heads);
    const old = rest.some((v) => v) && share > 0 ? r2(sum(cur) * share) : 0;
    const months = rest.map((v, i) => r2(i === t ? v - old + amount : v)) as Months;
    mk(GIFT_CARD_GL, months, { ...(ln && d.method !== 'dropped' ? d : { method: 'baseline', shape: 'actual', pct: 0 }), giftCards: { perEmployee: per, heads, amount, month, replaced: old } } as any);
    return true;
  })();
  for (const [gl, ln] of lines) {
    if (gl === GIFT_CARD_GL && giftDone) continue;
    const t = timingFor(inputs, gl, src.timingDefaults || null);
    const d: any = ln.driver || {};
    if (!t || ln.override || d.acq || ['contract', 'review', 'zero', 'dropped', 'manual'].includes(d.method) || !ln.months.some((v) => v)) continue;
    // a formula picked on the row is taken literally (as with drift and the $1,000 floor): its months stay where its
    // history put them unless the month was typed for this line (inputs.timing); corporate lines keep their schedule
    const typedTiming = inputs.timing?.[gl] != null;
    if (!typedTiming && (bl.glShape?.[gl] || CORP_FORMULA_METHODS.has(d.method))) continue;
    if (t.kind === 'quarters') {
      const months = evenQuarters(ln.months, startMonth);
      if (months) { ln.months = months; ln.driver = { ...d, timing: { kind: 'quarters' } } as any; }
      continue;
    }
    const month = Math.round(Number(t.month) || 0);
    if (!(month >= 1 && month <= 12)) continue;
    const hist = (src.actual || {})[gl];
    const share = spikeShare(hist && hist.some((v) => v) ? hist : ln.months);   // its T12, else the line itself (order does not matter)
    const out = retimeOnce(ln.months, month, startMonth, share);
    // nothing one-time in its history (no spike): the line stays as built, with no chip claiming a month
    if (out && out.amount > 0) { ln.months = out.months; ln.driver = { ...d, timing: { kind: 'once', month, amount: out.amount, share: Math.round(share * 1000) / 1000 } } as any; }
  }

  /* ---- management fee: % of the PRIOR month's total income, rounded to the dollar
     (2027 template: the fee bills a month in arrears, so January runs on December's
     budgeted income; without a current-year budget January runs on its own income) ---- */
  const feeAlloc = allocOutFor(inputs, src.propertyCode);
  const feePct = inputs.mgmtPct || defaultMgmtPct(tpl, feeAlloc) || 0;
  const feeEngine = !isSet('6112') && !!feePct;
  const feeExtra = feeAlloc && feeAlloc.gls.includes('6112') ? allocFeeIncome(feeAlloc, startMonth) : null;
  const feeExtraFrom = feeAlloc ? feeAlloc.to : '';
  // rebuildable: the quarter shift below can move income between months, and the fee follows income
  const buildFee = (): void => {
    const monthsMap = new Map<string, Months>();
    for (const [gl, ln] of lines) monthsMap.set(gl, ln.months);
    const totalIncome = rollup(monthsMap).get('5500') || zero12();
    const prevCal = (startMonth + 10) % 12;                                   // calendar index of the month before the budget starts
    const budIncome = src.budget && Object.keys(src.budget).length ? rollup(new Map(Object.entries(src.budget) as [string, Months][])).get('5500') : null;
    const before = budIncome && budIncome[prevCal] ? budIncome[prevCal] : totalIncome[0];
    const own = totalIncome.map((v, i) => (i === 0 ? before : totalIncome[i - 1])) as Months;
    // a companion property's income in the basis (TPND + TPNDC): its prior month, January on its own January
    const extra = feeExtra;
    const basis = (extra ? own.map((v, i) => v + (i === 0 ? extra[0] : extra[i - 1])) : own) as Months;
    // first twelve months of ownership at the first-year rate (typed on the budget, else the
    // property's acquisition budget), the regular rate after
    const fy = { pct: inputs.mgmtFirstYear?.pct !== undefined ? inputs.mgmtFirstYear.pct : src.acquisition?.firstYearPct, start: inputs.mgmtFirstYear?.start || src.acquisition?.start };
    /* RETURNS BY QUARTER (Troy 2026-11-19: "an assumptions line that lets me enter % returns (shown as annualized) for
       each quarter. The fee should then follow suit based on those"): a typed quarter's fee % = the template's fee matrix
       at that return, on that quarter's fee months (budget months 1-3, 4-6, ...). A blank quarter keeps the fee %. */
    const rets = Array.isArray(inputs.mgmtReturns) ? [0, 1, 2, 3].map((q) => { const v = inputs.mgmtReturns![q]; return v == null || !Number.isFinite(Number(v)) ? null : Number(v); }) : null;
    const matrix = tpl?.mgmtFee?.matrix || null;
    const byQ = rets && rets.some((v) => v != null) ? rets.map((r) => (r == null ? null : { ret: r, pct: mgmtFeeFromMatrix(matrix, r) })) : null;
    /* THE TIER STARTS THE MONTH AFTER ITS QUARTER (Troy 2026-11-30: "Management fees should hit the month after the
       returns increase into next tier... if I go from 11% in Q1 to 13% in Q2, then the increased management fee should
       begin to take effect in July"): a quarter's return sets the rate on the INCOME from the first month after that
       quarter ends. The fee bills a month in arrears (Troy 2026-12-07: "it is still reflecting in the first month the
       next quarter (instead of 2nd month). This is different from new acquisitions" — the first-year rate already follows
       the income month, mgmtFeeRates), so fee month i takes the tier of the quarter before the one its income (month
       i - 1) falls in: Q1's tier on budget months 5-7, Q2's on 8-10, Q3's on 11-12. The first four months run at the
       fee %; a Q4 return sets next year's, so it does not move this budget. A blank quarter keeps the fee %. */
    const regular = byQ ? Array.from({ length: 12 }, (_, i) => { const q = i < 1 ? -1 : Math.floor((i - 1) / 3) - 1; return q < 0 ? feePct : byQ[q]?.pct ?? feePct; }) as Months : feePct;
    const fr = mgmtFeeRates(inputs.year, startMonth, regular, fy);
    // the fee picked for a quarter (Troy 2026-12-02) bills that quarter's own three months, over the automatic rate
    const picked = Array.isArray(inputs.mgmtQuarterPct) ? [0, 1, 2, 3].map((q) => { const v = Number(inputs.mgmtQuarterPct![q]); return inputs.mgmtQuarterPct![q] == null || !Number.isFinite(v) || v < 0 ? null : v; }) : null;
    const anyPick = !!picked && picked.some((v) => v != null);
    const rates = (anyPick ? fr.rates.map((r, i) => picked![Math.floor(i / 3)] ?? r) : fr.rates) as Months;
    mk('6112', basis.map((v, i) => Math.round(v * rates[i])) as Months, { method: 'mgmtPct', pct: feePct, priorMonth: true, ...(extra ? { feeExtra: extra, feeExtraFrom: feeExtraFrom } : {}), ...(fr.firstMonths ? { firstYear: { pct: fy.pct, months: fr.firstMonths, through: fr.through } } : {}),
      ...(byQ ? { byQuarter: byQ, ...(byQ.some((q) => q && q.pct == null) ? { noMatrix: true } : {}) } : {}),
      // each month's rate when they differ (quarterly returns, the first year): the workbook export writes it per month
      ...(anyPick ? { picked, autoRates: fr.rates } : {}),
      ...(byQ || fr.firstMonths || anyPick ? { rates } : {}) } as any);
  };
  if (isSet('6112')) {
    // a shape chosen on the row: already built above
  } else if (feePct) buildFee();
  else if (coaByCode.has('6112')) baseline(coaByCode.get('6112')!);
  fitLine('6112');

  /* ---- debt service: the Yardi amortization schedule; else loan × rate; else history ---- */
  if (isSet('7300')) {
    // a shape chosen on the row: already built above (principal still follows the schedule)
    const pGl = tpl?.debt?.principalGl || '3080';
    if (tpl?.debt && coaByCode.has(pGl) && !isSet(pGl) && tpl.debt.principal.some((v) => v)) mk(pGl, rotate12(tpl.debt.principal, startMonth), { method: 'debtService', kind: 'principal', loan: tpl.debt.loans.join('+') });
  } else if (tpl?.debt && tpl.debt.interest.some((v) => v)) {
    mk('7300', rotate12(tpl.debt.interest, startMonth), { method: 'debtService', kind: 'interest', loan: tpl.debt.loans.join('+') });
    // each loan's principal on the GL it books to (1st mortgage 3080, 2nd 3090...); the summed series when the sheet has no split
    const byGl = tpl.debt.principalByGl && Object.keys(tpl.debt.principalByGl).length ? tpl.debt.principalByGl : { [tpl.debt.principalGl || '3080']: tpl.debt.principal };
    for (const [pGl, pm] of Object.entries(byGl)) {
      if (coaByCode.has(pGl) && !isSet(pGl) && pm.some((v) => v)) mk(pGl, rotate12(pm, startMonth), { method: 'debtService', kind: 'principal', loan: tpl.debt.loans.join('+') });
    }
  } else if (inputs.loan && inputs.rate) {
    const int = zero12();
    for (let i = 0; i < 12; i++) int[i] = r2((inputs.loan * inputs.rate / 360) * daysInMonth(calYearOf(inputs.year, startMonth, i), calMonthOf(startMonth, i)));
    mk('7300', int, { method: 'interest', loan: inputs.loan, rate: inputs.rate });
  } else if (coaByCode.has('7300')) baseline(coaByCode.get('7300')!, 'last', 0);

  /* ---- recurring journal split (TPND -> TPNDC): the property keeps (1 - pct) of the engine-built
     lines on the split GLs. Lines built from its own history already post net of the journal. ---- */
  const alloc = allocOutFor(inputs, src.propertyCode);
  const allocLine = (gl: string): void => {
    if (!alloc || !alloc.gls.includes(gl)) return;
    const ln = lines.get(gl);
    const method = (ln?.driver as any)?.method;
    if (!ln || !ALLOC_ENGINE_METHODS.has(method)) return;
    const gross = sum(ln.months);
    ln.months = ln.months.map((v) => r2(v * (1 - alloc.pct))) as Months;
    ln.driver = { ...(ln.driver as any), allocOut: { to: alloc.to, pct: alloc.pct, gross: r2(gross), out: r2(gross - sum(ln.months)) } } as any;
  };
  if (alloc) for (const gl of alloc.gls) allocLine(gl);

  /* ---- QUARTER SHIFT (Troy 2026-11-11: "shift some of the NOI share from one quarter to another,
     ie, aggressive Q4 and conservative Q1"). `inputs.qShift` = the NOI share each quarter should carry
     (blank quarters absorb the rest in proportion) and the lines Troy picked to carry it: expense lines
     (their dollars move between quarters) and/or vacancy timing (the same annual vacancy, landing in
     other quarters). Every lever keeps its year total; inside a quarter its months keep their own
     pattern. Re-solved on every build so a recalc keeps the shares. No quarter of a lever goes below
     `floor` (default half) of what its formula gave; past that the shift stops short (driver
     qShift.capped) rather than forcing it. The fee is rebuilt when vacancy moves (it follows income). ---- */
  const qs = inputs.qShift;
  if (qs && Array.isArray(qs.targets) && qs.targets.some((v) => v != null && Number.isFinite(Number(v))) && ((qs.gls || []).length || qs.vacancy || qs.increases)) {
    const res = quarterShiftSolve(lines, coaByCode, qs, () => { if (feeEngine) { buildFee(); fitLine('6112'); allocLine('6112'); } },
      (gl) => (src.actual && src.actual[gl] ? rotate12(src.actual[gl], startMonth) : null));
    if (res) for (const gl of res.moved) {
      const ln = lines.get(gl);
      if (ln) ln.driver = { ...(ln.driver as any), qShift: { lam: res.lam, capped: res.lam < 0.999, targets: res.targets } } as any;
    }
  }

  // the small T12 lines stay at nothing whatever ran after them; the GLs that took their money say so
  for (const [gl, o] of Object.entries(small.out)) {
    const ln = lines.get(gl);
    if (ln && ((ln.driver as any)?.method !== 'zero' || ln.months.some((v) => v))) mk(gl, zero12(), { method: 'zero', small: o } as any);
  }
  for (const [gl, e] of Object.entries(small.inn)) {
    const ln = lines.get(gl);
    if (ln) ln.driver = { ...(ln.driver as any), movedIn: e } as any;
  }

  // every line whose history had one-time items taken out says how much
  for (const [gl, amt] of Object.entries(t12Adj.byGl)) {
    const ln = lines.get(gl);
    if (ln) ln.driver = { ...(ln.driver as any), oneTime: amt } as any;
  }

  return [...lines.values()];
}

/* ============================================================================
   YEAR-1 PLAN INSIDE THE ANNUAL BUDGET (Troy 2026-11-10: "We made Y1 Budgets for Bismarck and
   Jamestown. We need to incorporate those NOI's so that we have made promised returns by Y1.")
   A new acquisition's Y1 budget is 12 ownership months tied 100% to the UW Year-1 NOI
   (Aug-26..Jul-27 for an August close). Its calendar-year annual budget covers the tail of that
   window (Jan..Jul 2027). For those months every line that feeds NOI takes the Y1 plan's amount,
   so the two budgets never disagree and Year 1 as a whole still lands on the UW NOI. Months after
   Year 1 stay on the annual formulas. Lines below NOI (interest, principal, SP) are untouched.
   A locked (overridden) line is never moved: its difference shows in y1Check as variance.
   ========================================================================== */
export interface Y1Plan { year: number; startMonth: number; lines: { gl_code: string; months: Months }[] }
/* THE DELINQUENCY CHAIN (Troy 2026-11-12: "Need these to stay connected even if formula is changed (for example to
   weighted averages PPC still needs to be based on Current DQ). Collection fee is 50% of bad debt recovery. Bad debt
   recovery is based on uncollected debt over 60 days, which stems from Current DQ and Prior Period Collections").
   Re-run after every build and every hand edit (applyDependentPasses), so whatever formula 5035 is on:
     5036 PRIOR PERIOD COLLECTIONS (driver collections) = rate × |5035| of the PREVIOUS month (January: the last
          actual month's delinquency, `startDq`)
     5110 BAD DEBT RECOVERY (driver badDebtRecovery) = rate × uncollected over 60 days: month m = |5035| two months
          back − 5036 one month back (what was collected on it), never below zero; before the year starts the last
          actual month's delinquency and collections stand in
     6309 COLLECTION FEES (driver collectionFee) = pct (50%) × 5110
   A locked (typed) line is never moved; a line on another formula is left alone. Pure. */
export const COLLECTION_FEE_PCT = 0.5;
/* PER OCCUPIED UNIT (change spec 2026-11-13 §5.2): the pest fee is $5 / unit / month × occupied units, on its own line
   (5158 never folds into 5170). month = rate × units × (1 − that month's vacancy %), × the flat-fee conversion share where
   the package converts with renewals (FHND / PHND, `share`). A budget's inputs.perOccupiedUnit { gl: rate } wins; the
   default table covers the sites already billing it. */
export const PER_OCCUPIED_DEFAULTS: Record<string, Record<string, number>> = { bcnd: { '5158': 5 }, ecnd: { '5158': 5 } };
export function perOccupiedMonths(rate: number, units: number, vacPct: Months, share?: Months | null): Months {
  return vacPct.map((v, i) => r2(rate * units * (1 - (Number(v) || 0)) * (share ? Math.min(1, Math.max(0, Number(share[i]) || 0)) : 1))) as Months;
}
/* MONTHS FROM ANOTHER PROPERTY'S CURVE (change spec 2026-11-13 §4, Troy: "PHND and FHND can more or less be based off BCND or
   ECND for seasonality. ECND curve is generally safe. Please note i said curve, not value"). The line's year total stays
   what its own formula made; only the months move: month m = total × the donor's share of its year in calendar month m.
   Whole-dollar (or the line's MROUND) months, December absorbing the rounding so the year is exact. `curve` is calendar
   Jan..Dec; the result is in the budget's month order. Null when the donor has nothing to shape with. */
/* ANOTHER PROPERTY'S CURVE ON EVERY FORMULA (Troy 2026-11-17: "Half the formulas break it. The shape is needed mostly for
   PHND and FHND, and it is meant to account for seasonality for the 7 months we do not have"). The shape used to be laid
   on once, in the middle of the generator: anything rebuilt after it (utility recovery, the acquisition plan, the
   dependent passes) lost it, and every locked line (a row tool, a typed cell, smoothing) was skipped. Now it is one pure
   pass, applied in the generator and again near the end of buildLines:
   - a formula line: its year total, re-spread on the donors' curve;
   - a locked line with a record of its typed months (driver.hard): those months stay as typed, the rest of the year is
     re-spread on the curve over the other months; a smoothed line counts as nothing typed;
   - left alone: a locked line with no record of what was typed, contracts, review lines, zero-outs, the delinquency chain,
     the fee, debt service / interest, and a line carrying a quarter shift (the shift would be undone).
   A BUDGET WITH MONTHS IT DOES NOT HAVE (`liveIdx`, the months of the T12 the property really posted — PHND / FHND were
   bought in April, so the T12's other months are fills): its own months stay; the missing months follow the curve at the
   property's own level — level = its own months' total ÷ the curve's share of those months — so a winter month comes out
   winter-sized, not the average of the summer it does have. The year total moves with it (the fills were placeholders).
   The driver records `shapeFrom` and, then, `shapeMissing` (the months filled). Pure. */
/** Corporate formulas (Troy 2026-11-18: "Curve should not ever be applied to corporate formulas"): the corporate per-unit
    / flat rates and the BudgetSuggestions amounts keep the months corporate sets — no other property's curve, no fit
    to the T12. */
export const CORP_FORMULA_METHODS = new Set(['corpRate', 'suggested']);
const SHAPE_SKIP = new Set(['contract', 'zero', 'dropped', 'review', 'collections', 'badDebtRecovery', 'collectionFee', 'mgmtPct', 'debtService', 'interest', ...CORP_FORMULA_METHODS]);
export function applyShapeFrom(lines: BudgetLine[], shapeGl: Record<string, { code: string; months: Months }>, startMonth: number, opts: { liveIdx?: number[] | null } = {}): BudgetLine[] {
  if (!shapeGl || !Object.keys(shapeGl).length) return lines;
  const live = (opts.liveIdx || []).filter((i) => i >= 0 && i < 12);
  const partial = live.length > 0 && live.length < 12;
  return lines.map((l) => {
    const sh = shapeGl[l.gl_code];
    const d: any = l.driver || {};
    if (!sh || SHAPE_SKIP.has(d.method) || d.qShift || !l.months.some((v) => v)) return l;
    let hard: number[] = [];
    if (l.override) {
      if (Array.isArray(d.hard)) hard = d.hard;
      else if (!(d.smooth || d.method === 'smooth')) return l;           // typed, but which months is unknown
    }
    if (hard.length >= 12) return l;
    const mult = Number(d.mult) || Number(l.round) || 0;
    const cw = (i: number) => Math.max(0, Number(sh.months[(startMonth - 1 + i) % 12]) || 0);
    if (partial) {
      // only the months the property does not have; its own months (and any typed month) stay
      const keep = new Set([...live, ...hard]);
      const own = live.filter((i) => !hard.includes(i));
      const wOwn = own.reduce((a, i) => a + cw(i), 0);
      if (!(wOwn > 0)) return l;
      const level = own.reduce((a, i) => a + (Number(l.months[i]) || 0), 0) / wOwn;
      const miss = l.months.map((_, i) => i).filter((i) => !keep.has(i));
      if (!miss.length) return l;
      const rnd = (v: number) => (mult ? Math.round(v / mult) * mult : Math.round(v * 100) / 100);
      const out2 = [...l.months] as Months;
      for (const i of miss) out2[i] = r2(rnd(level * cw(i))) || 0;
      return { ...l, months: out2, driver: { ...d, shapeFrom: sh.code, shapeMissing: miss } as any };
    }
    let out: Months | null;
    if (!hard.length) out = reshapeToCurve(l.months, sh.months, startMonth, mult);
    else {
      // the typed months stay; the rest of the year goes on the curve over the other months
      const free = l.months.map((_, i) => i).filter((i) => !hard.includes(i));
      const rest = r2(free.reduce((a, i) => a + (Number(l.months[i]) || 0), 0));
      const w = free.map((i) => Math.max(0, Number(sh.months[(startMonth - 1 + i) % 12]) || 0));
      const ws = w.reduce((a, v) => a + v, 0);
      if (!(ws > 0)) return l;
      out = [...l.months] as Months;
      let cum = 0, prev = 0;
      free.forEach((i, k) => { cum += (rest * w[k]) / ws; const r = mult ? Math.round(cum / mult) * mult : Math.round(cum * 100) / 100; out![i] = r2(r - prev); prev = r; });
      out[free[free.length - 1]] = r2(out[free[free.length - 1]] + (rest - prev));
    }
    if (!out) return l;
    return { ...l, months: out, driver: { ...d, shapeFrom: sh.code } as any };
  });
}
export function reshapeToCurve(months: Months, curve: Months, startMonth: number, mult = 0): Months | null {
  const tot = curve.reduce((a, v) => a + Math.max(0, Number(v) || 0), 0);
  if (!(tot > 0)) return null;
  const total = r2(months.reduce((a, v) => a + (Number(v) || 0), 0));
  const round = (v: number) => (mult ? Math.round(v / mult) * mult : Math.round(v * 100) / 100);
  const decIdx = (11 - (startMonth - 1) + 12) % 12;   // budget index of calendar December
  const out = zero12();
  for (let i = 0; i < 12; i++) {
    if (i === decIdx) continue;
    const cal = (startMonth - 1 + i) % 12;
    out[i] = r2(round(total * Math.max(0, Number(curve[cal]) || 0) / tot));
  }
  out[decIdx] = r2(total - out.reduce((a, v, i) => (i === decIdx ? a : a + v), 0));
  return out;
}
/* A NEW ACQUISITION'S DELINQUENCY FROM WHAT HAS POSTED (Troy 2026-11-13: "Something is wrong with DQ for Newer
   acquisitions. Not pulling any DQ though, and collections is all in one month, with no dependency on prior month. That
   flows through into bad debt ... we should not have bad debt recovery if we do not have bad debt"). The acquisition
   plan carries no current delinquency, so the chain had nothing to follow. On a plan-run budget the four lines are
   built from the months posted since closing (`liveIdx`, calendar = budget order for a January budget):
     5035 = the posted delinquency rate (Σ 5035 ÷ Σ net rental over the live months) × each month's net rental
     5036 = collections chain: rate = what was collected in a live month ÷ the previous live month's delinquency (Oct
            collects Sep), held to 0..100%; else Σ 5036 ÷ Σ |5035|; January collects the last live month's delinquency
     5110 = recovery chain on the 60-day uncollected: rate = posted recovery ÷ posted uncollected; else the plan's own 5110
            ÷ the budget's uncollected (the UW level, tied to bad debt); no uncollected = no recovery
     6309 = 50% of the recovery
   then dqChain sets the months. A locked (typed) line is left alone. Nothing posted = the lines are left as they are. */
export const NET_RENTAL_GLS = (code: string, pcode: string | undefined): boolean => pcode === '1' || pcode === 'loss' || pcode === '2' || ['5031', '5032', '5033', '5034'].includes(code);
export function acqDelinquency(lines: BudgetLine[], coaList: CoaAccount[], actual: Record<string, Months> | null | undefined, liveIdx: number[], planRecovery: number,
  /** the budget's own typed rates win over the posted ones (Troy 2026-11-13: "Why cant I change CWND's DQ assumptions at
      all"): DQ as a share of net rental (signed, as inputs.pctGpr['5035']), collections, recovery, the collection fee */
  typed: { dqPct?: number | null; collectPct?: number | null; recoveryPct?: number | null; feePct?: number | null;
    /** the UW's vacancy + DQ share of GPR, blended Y1 / Y2 by months (uwDqBundle): DQ defaults to it less the budget's vacancy */
    uwBundle?: { pct: number; p1: number; p2: number; n1: number } | null;
    /** the acquisition plan's own collections ÷ its delinquency (the last fallback for the collection rate) */
    planCollect?: number | null } = {}): BudgetLine[] {
  const hasTyped = typed.dqPct != null || typed.collectPct != null || typed.recoveryPct != null || !!typed.uwBundle;
  if (!hasTyped && (!actual || !liveIdx.length)) return lines;
  const pc = new Map(coaList.map((a) => [a.code, a.pcode]));
  const isNet = (gl: string) => NET_RENTAL_GLS(gl, pc.get(gl) ?? undefined);
  const A = (gl: string, i: number) => Number(((actual || {})[gl] || [])[i]) || 0;
  const live = [...liveIdx].sort((a, b) => a - b);
  const liveNet = live.reduce((x, i) => x + Object.keys(actual || {}).filter(isNet).reduce((y, gl) => y + A(gl, i), 0), 0);
  const liveDq = live.reduce((x, i) => x + A('5035', i), 0);
  if (!hasTyped && (!(liveNet > 0) || !(liveDq < 0))) return lines;
  const out = lines.map((l) => ({ ...l }));
  const get = (gl: string) => out.find((l) => l.gl_code === gl);
  const free = (gl: string) => { const l = get(gl); return !l || !l.override; };
  const ensure = (gl: string): BudgetLine => { let l = get(gl); if (!l) { l = { gl_code: gl, months: zero12(), driver: { method: 'manual' } as Driver, override: false, note: '' }; out.push(l); } return l; };
  const strip = (d: any) => { const { y1: _y, acq: _a, ...rest } = d || {}; return rest; };
  // 5035: the posted rate on this budget's net rental
  /* 5035. Precedence: a typed % (of GPR) → the UW bundle less the budget's vacancy (of GPR) → the posted rate (of net
     rental). GPR = the category-1 lines (4994 + the HAP lines); vacancy = 5031 over the year. */
  const ub = typed.uwBundle || null;
  if (free('5035') && (typed.dqPct != null || ub || (liveNet > 0 && liveDq < 0))) {
    const net = zero12(), gpr = zero12();
    for (const l of out) {
      if (isNet(l.gl_code)) l.months.forEach((v, i) => { net[i] += Number(v) || 0; });
      if (pc.get(l.gl_code) === '1') l.months.forEach((v, i) => { gpr[i] += Number(v) || 0; });
    }
    const gprY = sum(gpr), vacY = -sum((get('5031')?.months || zero12()) as Months);
    const vac = gprY > 0 ? vacY / gprY : 0;
    const l = ensure('5035');
    if (typed.dqPct != null || (ub && gprY > 0)) {
      const pct = typed.dqPct != null ? -Math.abs(Number(typed.dqPct)) : -Math.max(0, ub!.pct - vac);
      l.months = gpr.map((v) => r2(pct * v) || 0) as Months;
      l.driver = { method: 'pctGpr', pct: Math.round(pct * 100000) / 100000, of: 'gpr', basis: typed.dqPct != null ? 'typed' : 'uw',
        ...(ub ? { uwBundle: ub, vac: Math.round(vac * 100000) / 100000 } : {}), months: live.length } as any;
    } else {
      const pct = liveDq / liveNet;
      l.months = net.map((v) => r2(pct * v)) as Months;
      l.driver = { method: 'pctGpr', pct: Math.round(pct * 100000) / 100000, of: 'net', basis: 'posted', months: live.length } as any;
    }
  }
  // 5036: what a live month collected against the previous live month's delinquency
  const lastDq = Math.abs(A('5035', live[live.length - 1]));
  /* THE COLLECTION RATE (Troy 2026-11-16: "NRND now just has 1.7% DQ w no budgeted collections"): typed → what the posted
     months collected against the month before (only when that is above zero: one or two months with nothing collected is
     not a rate) → the trailing-12's collections ÷ its delinquency (the seller's months before closing included) → the
     acquisition plan's own ratio. Capped at 100%. A zero last posted DQ leaves January on the budget's own first DQ. */
  if (free('5036')) {
    let col = 0, prior = 0;
    for (const i of live) if (live.includes(i - 1)) { col += A('5036', i); prior += Math.abs(A('5035', i - 1)); }
    const posted = prior > 0 ? col / prior : Math.abs(liveDq) > 0 ? live.reduce((x, i) => x + A('5036', i), 0) / Math.abs(liveDq) : 0;
    const t12Dq = Math.abs(sum(((actual || {})['5035'] || zero12()) as Months)), t12Col = sum(((actual || {})['5036'] || zero12()) as Months);
    const t12 = t12Dq > 0 && t12Col > 0 ? t12Col / t12Dq : 0;
    const plan = Number(typed.planCollect) > 0 ? Number(typed.planCollect) : 0;
    const [rate, basis] = typed.collectPct != null ? [Number(typed.collectPct), 'typed'] : posted > 0 ? [posted, 'posted'] : t12 > 0 ? [t12, 't12'] : plan > 0 ? [plan, 'plan'] : [0, 'none'];
    const l = ensure('5036');
    l.driver = { ...strip(l.driver), method: 'collections', pct: Math.round(Math.min(1, Math.max(0, rate)) * 100000) / 100000, startDq: r2(lastDq), basis,
      ...(basis !== 'posted' && basis !== 'typed' && live.length ? { postedRate: Math.round(posted * 100000) / 100000 } : {}) } as any;
  }
  // 5110 / 6309: recovery on the 60-day uncollected, collection fee on the recovery
  if (free('5110')) {
    // before the year: December collects November at the collection rate (the posted month alone can be a catch-up)
    const cr = Number((get('5036')?.driver as any)?.pct);
    const lastPpc = Number.isFinite(cr) && (get('5036')?.driver as any)?.method === 'collections' ? r2(cr * lastDq) : Math.abs(A('5036', live[live.length - 1]));
    // the posted 60-day uncollected: only months whose delinquency two months back and collections one month back posted
    let unc = 0; for (const i of live) if (live.includes(i - 2) && live.includes(i - 1)) unc += Math.max(0, Math.abs(A('5035', i - 2)) - Math.abs(A('5036', i - 1)));
    const rec = live.reduce((x, i) => x + A('5110', i), 0);
    const l = ensure('5110');
    // the budget's own uncollected (60 days on) for the plan fallback
    const probe = dqChain(out.map((x) => (x.gl_code === '5110' ? { ...x, override: false, driver: { method: 'badDebtRecovery', pct: 1, startDq: lastDq, lastPpc } as any } : x)));
    const budUnc = sum(probe.find((x) => x.gl_code === '5110')!.months);
    const pct = typed.recoveryPct != null ? Math.max(0, Number(typed.recoveryPct)) : rec > 0 && unc > 0 ? rec / unc : planRecovery > 0 && budUnc > 0 ? planRecovery / budUnc : 0;
    l.driver = { method: 'badDebtRecovery', pct: Math.round(pct * 100000) / 100000, startDq: r2(lastDq), lastPpc: r2(lastPpc), basis: typed.recoveryPct != null ? 'typed' : rec > 0 && unc > 0 ? 'posted' : planRecovery > 0 ? 'plan' : 'none' } as any;
    if (free('6309')) { const f = ensure('6309'); f.driver = { method: 'collectionFee', pct: typed.feePct != null ? Math.max(0, Number(typed.feePct)) : COLLECTION_FEE_PCT } as any; }
  }
  return dqChain(out);
}
/* THE UW BUNDLES VACANCY AND DELINQUENCY (Troy 2026-11-16: "Vacancy and DQ are bundled in the UW, meaning that if 5%
   was budgeted there for Y2, and I had 4% vacancy in the budget, default value for DQ should be 1%. Targets should be
   blended based on how many months covered as well."): the UW's category 3 (vacancy, delinquency & other loss) as a share
   of GPR, Year 1 and Year 2 — the UW basis when it says % of GPR, else category 3 $ / GPR $ of that year — blended by the
   months of the budget year inside ownership Year 1 (n1) and after it (12 - n1). No Year-2 column: Year 1 throughout. */
export function uwDqBundle(uw: { y1?: Record<string, number>; years?: Record<string, Record<string, number>>; basis?: Record<string, { y1?: any; y2?: any }> } | null | undefined, n1: number): { pct: number; p1: number; p2: number; n1: number } | null {
  if (!uw) return null;
  const of = (yr: Record<string, number> | undefined, b: any): number | null => {
    if (b && b.kind === 'pctGpr' && Number.isFinite(Number(b.value))) return Math.abs(Number(b.value));
    const g = Number(yr?.['1']) || 0, v = Number(yr?.['3']) || 0;
    return g > 0 && v ? Math.abs(v) / g : null;
  };
  const p1 = of(uw.y1, uw.basis?.['3']?.y1);
  if (p1 == null) return null;
  const p2 = of(uw.years?.y2, uw.basis?.['3']?.y2) ?? p1;
  const k = Math.min(12, Math.max(0, Math.round(n1)));
  const pct = (k * p1 + (12 - k) * p2) / 12;
  return { pct: Math.round(pct * 1e6) / 1e6, p1: Math.round(p1 * 1e6) / 1e6, p2: Math.round(p2 * 1e6) / 1e6, n1: k };
}
/** A calendar by GL with the given months taken from another (a new acquisition's part-year CY budget, its months
    before closing from the trailing-12 — Troy 2026-11-16). Every GL of either; the other months untouched. Pure. */
export function fillCalMonths(base: Record<string, Months>, from: Record<string, Months>, months: number[]): Record<string, Months> {
  const out: Record<string, Months> = {};
  for (const [gl, m] of Object.entries(base)) out[gl] = [...m] as Months;
  for (const [gl, m] of Object.entries(from)) {
    const row = out[gl] || (out[gl] = zero12());
    for (const i of months) row[i] = r2(Number(m[i]) || 0);
  }
  for (const row of Object.values(out)) for (const i of months) if (row[i] == null) row[i] = 0;
  return out;
}
export function dqChain(lines: BudgetLine[]): BudgetLine[] {
  const by = new Map(lines.map((l) => [l.gl_code, l]));
  const out = new Map(by);
  const live = (gl: string, method: string) => { const l = by.get(gl); return l && !l.override && (l.driver as any)?.method === method ? l : null; };
  const dqM = by.get('5035')?.months || zero12();
  const ppcL = live('5036', 'collections');
  let ppcM = by.get('5036')?.months || zero12();
  if (ppcL) {
    const d = ppcL.driver as any; const rate = Number(d.pct) || 0;
    const startDq = Math.abs(Number(d.startDq) || 0) || Math.abs(dqM[0]);
    ppcM = dqM.map((_, i) => r2(rate * (i === 0 ? startDq : Math.abs(dqM[i - 1])))) as Months;
    out.set('5036', { ...ppcL, months: ppcM });
  }
  const recL = live('5110', 'badDebtRecovery');
  let recM = by.get('5110')?.months || zero12();
  if (recL) {
    const d = recL.driver as any; const rate = Number(d.pct) || 0;
    const D = (i: number) => (i < 0 ? Math.abs(Number(d.startDq) || 0) : Math.abs(dqM[i] || 0));
    const P = (i: number) => (i < 0 ? Math.abs(Number(d.lastPpc) || 0) : Math.abs(ppcM[i] || 0));
    recM = dqM.map((_, i) => r2(rate * Math.max(0, D(i - 2) - P(i - 1)))) as Months;
    out.set('5110', { ...recL, months: recM });
  }
  const feeL = live('6309', 'collectionFee');
  if (feeL) out.set('6309', { ...feeL, months: recM.map((v) => r2((Number((feeL.driver as any).pct) || 0) * v)) as Months });
  return lines.map((l) => out.get(l.gl_code) || l);
}

/* NOT APPLIED since later 2026-11-12 (Troy: "Add HAP rent back in too" → the separate 4996 line again). Kept for reference.
   HAP IS GPR (Troy 2026-11-12: "HAP Rent is still causing issues. HAP rent should be treated as GPR. Really, you could
   back out HAP, just combine all of the market rents, and just look at it from the perspective of GPR. Either way it
   needs to be fixed"). Every budget carries HAP inside 4994 TENANT GROSS POTENTIAL: GPR = every unit's market rent,
   the HAP lines (4995 HAP CONTRACT RENT, 4996 HAP VOUCHER RENT) budget nothing. The reference columns (T12, CY
   budget, the acquisition plan) are folded the same way so 4994 compares like for like. Loss to lease is unchanged
   (market − resident rent − subsidy: the subsidy is rent, never burned). Income totals do not move. A locked HAP
   line, or a locked 4994, is left where it is. */
export const HAP_GLS = ['4995', '4996'];
/** A GL → months map with HAP moved into 4994 (and the HAP GLs dropped). */
export function foldHapCal<T extends Record<string, Months>>(cal: T | null | undefined): T | null {
  if (!cal) return null;
  if (!HAP_GLS.some((gl) => cal[gl]?.some((v) => v))) return cal;
  const out: Record<string, Months> = { ...cal };
  const g = [...(cal['4994'] || zero12())] as Months;
  for (const gl of HAP_GLS) { const m = cal[gl]; if (!m) continue; for (let i = 0; i < 12; i++) g[i] = r2(g[i] + (Number(m[i]) || 0)); delete out[gl]; }
  out['4994'] = g;
  return out as T;
}
/** The budget's HAP lines moved into 4994: 4994 carries them (`driver.hapIn` = $/mo moved), the HAP lines go to zero
    (`driver.hapInGpr`). Locked lines never move. */
export function foldHapLines(lines: BudgetLine[]): BudgetLine[] {
  const g = lines.find((l) => l.gl_code === '4994');
  if (g && g.override) return lines;
  const hap = lines.filter((l) => HAP_GLS.includes(l.gl_code) && !l.override && l.months.some((v) => v));
  if (!hap.length) return lines;
  const add = zero12();
  for (const l of hap) l.months.forEach((v, i) => { add[i] = r2(add[i] + (Number(v) || 0)); });
  const ids = new Set(hap.map((l) => l.gl_code));
  const hapIn = r2(sum(add) / 12);
  const out = lines.map((l) => {
    if (ids.has(l.gl_code)) return { ...l, months: zero12(), driver: { method: 'manual', hapInGpr: true } as unknown as Driver };
    if (l.gl_code !== '4994') return l;
    const { hap: _h, gross: _g, ...d } = l.driver as any;
    return { ...l, months: l.months.map((v, i) => r2(v + add[i])) as Months, driver: { ...d, hapIn } as Driver };
  });
  if (!g) out.push({ gl_code: '4994', months: add, driver: { method: 'manual', hapIn } as unknown as Driver, override: false, note: '' });
  return out;
}
/** A detail GL that feeds NOI: income 4994-5189, operating expense 6101-7069 (the rollup's ranges). */
export const feedsNoi = (code: string): boolean => { const n = parseInt(code, 10); return Number.isFinite(n) && ((n >= 4994 && n <= 5189) || (n >= 6101 && n <= 7069)); };
const noiSign = (code: string): number => (parseInt(code, 10) < 6000 ? 1 : -1);
/** Calendar-month indexes (0 = Jan) of `calYear` that fall inside the plan's 12 ownership months. */
export function y1MonthsIn(plan: Pick<Y1Plan, 'year' | 'startMonth'>, calYear: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 12; i++) if (calYearOf(plan.year, plan.startMonth, i) === calYear) out.push(calMonthOf(plan.startMonth, i) - 1);
  return out.sort((a, b) => a - b);
}
/** Undo a previous overlay on lines the engine did not rebuild (a GL only the Y1 plan carried): zero
    the plan months and drop the marker. Rebuilt lines never carry the marker; locked lines are left. */
export function clearY1Plan(lines: BudgetLine[]): BudgetLine[] {
  return lines.map((l) => {
    const y1 = (l.driver as Driver).y1; if (!y1 || l.override) return l;
    const m = [...l.months] as Months; for (const i of y1) m[i] = 0;
    const { y1: _drop, ...driver } = l.driver as any;
    return { ...l, months: m, driver };
  });
}
/** Put the Y1 plan's amounts into the months of `calYear` that are still ownership Year 1. */
export function applyY1Plan(lines: BudgetLine[], coaList: CoaAccount[], plan: Y1Plan, calYear: number): BudgetLine[] {
  const idx = y1MonthsIn(plan, calYear); if (!idx.length) return lines;
  const slice = new Map<string, Months>();
  for (const l of plan.lines) if (feedsNoi(l.gl_code)) slice.set(l.gl_code, calendarSlice(l.months, plan.year, plan.startMonth, calYear));
  return applyPlanSlice(lines, coaList, slice, idx);
}

/* ============================================================================
   THE WHOLE YEAR FROM THE ACQUISITION PLAN — rebuilt 2026-11-12 (Troy: "Even after reuploading, it still does not
   feel like it is considering past financials in any way. Everything is dead flat, and it shouldnt be. Also, it should
   not just map to Y1, as part of Y1 was already completed"; before that: "It needs to be weighted properly between
   years 1 and 2" and "making sure targets align to UW, how we get there is up for interpretation").
     LEVEL  per category, never from history: the plan's whole Year-1 total spread over the calendar year by
            months — the Year-1 months of this year get n1/12 of it, the months after get n2/12 of it on the UW
            book's Year-2 trend for the category. The plan is the acquisition budget tied to UW, so its category
            choices (an elevated insurance rate, a contract) carry; NOI for the year = n1/12 × Year 1 + n2/12 ×
            Year 2. The plan's own months are NOT copied (part of Year 1 is already behind us).
     SHAPE  when the money lands, from the property's own past financials: for utility income, other income,
            admin, marketing and utilities (ACQ_HISTORY_PCODES) the category's months since closing as posted,
            the seller T12's months for the rest (scaled to the posted level), smoothed when the months look like
            missed / catch-up billing. Turn GLs follow the turn curve; a GL with its own seasonal curve (snow) keeps
            it; rent, contra-income, insurance, management fee, taxes, payroll and flat-billed GLs keep the plan's
            own monthly pattern. No history on file = the plan's pattern.
     MIX    the GLs inside a category: the plan's Year-1 mix blended with the posted mix since closing by `fit`.
   `target` = fit 0 (the UW-tied target for the calendar year), `cal` = with the fit. Whole dollars; a segment's
   rounding goes on its largest month. Pure. */
export interface AcqPlan {
  /** the reshaped plan, calendar months of the budget year, by GL (NOI lines only) */
  cal: Map<string, Months>;
  /** the UW-tied target for the calendar year before the posted-mix fit, by GL */
  target: Map<string, Months>;
  y1Idx: number[]; afterIdx: number[];
  /** UW Year-2 over Year-1 change used per category (pcode); `trendFrom` says where it came from */
  trend: Record<string, number>; trendFrom: 'uw' | 'none';
  /** categories whose GL mix moved toward the posted actuals; GLs shaped on the turn curve */
  fitted: string[]; turnGls: string[];
  /** categories whose months follow the property's own history, and where it came from */
  shaped: Record<string, 'posted+seller' | 'seller' | 'posted'>;
  /** each category's PACE since closing: what posted over the live owned months ÷ what the UW-tied plan expected for
      those same months (on the category's monthly pattern), held to ACQ_PACE_BAND (0.75..1.33). `fit` moves the level this far toward it. */
  pace: Record<string, number>;
}
/** How far a category's pace since closing may count (posted ÷ expected is held inside this band). */
export const ACQ_PACE_BAND: [number, number] = [0.75, 1.33];   // two or three posted months carry start-up noise
/** Categories whose monthly pattern comes from the property's own financials (seller T12 + posted since closing). */
export const ACQ_HISTORY_PCODES = new Set(['4', '5', '9', '11', '12']);
/** Categories that keep the plan's own monthly pattern (rent roll, contra income, accrued fixed costs, payroll model). */
const ACQ_PLAN_SHAPE_PCODES = new Set(['1', 'loss', '2', '3', '6', '7', '8', '10']);
export interface AcqHistory {
  /** the seller T12 by category (pcode), calendar months Jan..Dec, as posted by the seller */
  seller?: Record<string, Months> | null;
  /** posted actuals by GL, calendar months (the trailing-12); only `ownedIdx` months are read */
  postedCal?: Record<string, Months> | null;
  /** calendar-month indexes (0 = Jan) of the trailing-12 that fall on or after the ownership start */
  ownedIdx?: number[] | null;
}
/** A category's monthly pattern from history (Jan..Dec weights summing to 1), or null when there is not enough.
    Months owned = as posted (a month with nothing posted takes the seller's); the rest = the seller's months scaled
    by posted / seller over the owned months. `sgn` = the category's sign in the plan. */
export function acqHistoryShape(p: string, gls: string[], sgn: number, h: AcqHistory | null | undefined): { shape: Months; from: 'posted+seller' | 'seller' | 'posted' } | null {
  if (!h) return null;
  const owned = new Set(h.ownedIdx || []);
  const post = zero12();
  if (h.postedCal) for (const gl of gls) { const m = h.postedCal[gl]; if (m) for (const i of owned) post[i] += (m[i] || 0) * sgn; }
  const selRaw = h.seller?.[p] || null;
  const selSgn = selRaw ? Math.sign(selRaw.reduce((a, v) => a + v, 0)) : 0;
  const sel = selRaw && selSgn ? (selRaw.map((v) => Math.max(0, v * selSgn)) as Months) : null;
  const ownPosted = [...owned].filter((i) => post[i] > 0);
  let raw: Months | null = null; let from: 'posted+seller' | 'seller' | 'posted' = 'seller';
  if (sel && sel.some((v) => v > 0)) {
    const ps = ownPosted.reduce((a, i) => a + post[i], 0), ss = ownPosted.reduce((a, i) => a + sel[i], 0);
    const k = ps > 0 && ss > 0 ? ps / ss : 1;
    raw = sel.map((v, i) => (owned.has(i) && post[i] > 0 ? post[i] : v * k)) as Months;
    from = ownPosted.length ? 'posted+seller' : 'seller';
  } else if (ownPosted.length === 12) { raw = post.map((v) => Math.max(0, v)) as Months; from = 'posted'; }
  if (!raw) return null;
  const tot = raw.reduce((a, v) => a + v, 0); if (!(tot > 0)) return null;
  const sm = shapeSmells(raw) ? smoothShape(raw) : raw;
  const st = sm.reduce((a, v) => a + v, 0);
  return { shape: sm.map((v) => v / st) as Months, from };
}
export function acqCalendarPlan(o: {
  plan: Y1Plan; calYear: number; coaList: CoaAccount[];
  uw?: { y1: Record<string, number>; years?: Record<string, Record<string, number>> } | null;
  /** GL -> $ posted over the months owned (actuals since closing); null = nothing posted yet */
  posted?: Record<string, number> | null;
  fit?: number; turns?: Months | null; turnGls?: Set<string>;
  /** the property's own past financials for the monthly pattern (seller T12 + posted since closing) */
  history?: AcqHistory | null;
}): AcqPlan {
  const { plan, calYear } = o;
  const fitIn = Math.min(1, Math.max(0, o.fit ?? ACQ_FIT_DEFAULT));
  const coa = new Map(o.coaList.map((a) => [a.code, a]));
  const y1Idx = y1MonthsIn(plan, calYear);
  const afterIdx = [...Array(12).keys()].filter((i) => !y1Idx.includes(i));
  // the UW trend by category; no Year-2 column = carried flat (said so in trendFrom)
  const trend: Record<string, number> = {};
  const y2 = o.uw?.years?.y2 || null;
  let trendFrom: 'uw' | 'none' = 'none';
  if (y2) for (const [p, v1] of Object.entries(o.uw!.y1 || {})) if (v1 && y2[p] != null && Number.isFinite(Number(y2[p]))) { trend[p] = Number(y2[p]) / v1 - 1; trendFrom = 'uw'; }
  const pOf = (gl: string): string => String(coa.get(gl)?.pcode || '');
  // the plan's own months laid on this calendar year (pattern only): Year-1 months = the plan's months of this year,
  // months after = the plan's same months a year earlier; and each GL's whole Year-1 total (the level)
  const planPat = new Map<string, Months>(); const planY1 = new Map<string, number>();
  for (const l of plan.lines) {
    if (!feedsNoi(l.gl_code)) continue;
    const tot = l.months.reduce((a, v) => a + (Number(v) || 0), 0);
    if (!tot && !l.months.some((v) => v)) continue;
    planY1.set(l.gl_code, tot);
    const now = calendarSlice(l.months, plan.year, plan.startMonth, calYear);
    const prev = calendarSlice(l.months, plan.year, plan.startMonth, calYear - 1);
    planPat.set(l.gl_code, Array.from({ length: 12 }, (_, i) => (y1Idx.includes(i) ? now[i] : prev[i])) as Months);
  }
  const turns = o.turns && o.turns.some((v) => v > 0) ? o.turns : null;
  const isTurn = (gl: string) => !!turns && !!o.turnGls?.has(gl);
  // categories: every pcode with planned or posted NOI lines
  const cats = new Map<string, Set<string>>();
  const addCat = (gl: string) => { const p = pOf(gl); if (!p || !feedsNoi(gl)) return; if (!cats.has(p)) cats.set(p, new Set()); cats.get(p)!.add(gl); };
  for (const gl of planY1.keys()) addCat(gl);
  if (o.posted) for (const [gl, v] of Object.entries(o.posted)) if (v && coa.has(gl)) addCat(gl);
  const shaped: AcqPlan['shaped'] = {};
  const pace: Record<string, number> = {};
  const fittedSet = new Set<string>(); const turnSet = new Set<string>();
  const build = (fit: number): Map<string, Months> => {
    const out = new Map<string, Months>();
    for (const [p, glSet] of cats) {
      const gls = [...glSet];
      const pY1 = gls.reduce((a, gl) => a + (planY1.get(gl) || 0), 0);
      if (!pY1) continue;
      const sgn = Math.sign(pY1);
      const g = trend[p] ?? 0;
      // the category's level in each segment: n/12 of the plan's Year 1, the months after on the UW trend
      const segs: { idx: number[]; total: number }[] = [
        { idx: y1Idx, total: (pY1 * y1Idx.length) / 12 },
        { idx: afterIdx, total: (pY1 * (1 + g) * afterIdx.length) / 12 },
      ].filter((s) => s.idx.length);
      const segsAt = (lv: number) => segs.map((sg) => ({ ...sg, total: sg.total * lv }));
      // the GL mix: the plan's Year-1 shares, moved toward the posted shares by `fit`
      const postedTot = o.posted ? gls.reduce((a, gl) => a + (o.posted![gl] || 0), 0) : 0;
      const planOk = gls.every((gl) => (planY1.get(gl) || 0) * sgn >= 0);
      const postOk = fit > 0 && !!postedTot && Math.sign(postedTot) === sgn && gls.every((gl) => (o.posted![gl] || 0) * sgn >= 0);
      const useFit = planOk && postOk;
      const share = (gl: string) => {
        const own = (planY1.get(gl) || 0) / pY1;
        return useFit ? (1 - fit) * own + fit * ((o.posted![gl] || 0) / postedTot) : own;
      };
      if (useFit && fit > 0) fittedSet.add(p);
      // the category's pattern from its own history (when it is one of those categories)
      const hist = ACQ_HISTORY_PCODES.has(p) ? acqHistoryShape(p, gls, sgn, o.history) : null;
      if (hist) shaped[p] = hist.from;
      /* LEVEL FIT (Troy 2026-11-12: "The comparison chart also still makes no sense. It just says everything is 0% from
         UW. That should not be the case"). The category's pace since closing: posted over the live owned months ÷ what
         the plan expected for the same months (the plan's Year 1 on the category's monthly pattern — its history when it
         has one, else the plan's own months). `fit` moves the level that far toward the pace, so a category running hot
         or cold shows against UW; the target (fit 0) stays on UW. Two posted months at least. */
      const ownIdx = o.history?.ownedIdx || [];
      if (o.history?.postedCal && ownIdx.length >= 2) {
        const posted = ownIdx.reduce((a, m) => a + gls.reduce((x, gl) => x + ((o.history!.postedCal![gl] || [])[m] || 0), 0), 0) * sgn;
        let expected = 0;
        if (hist) expected = Math.abs(pY1) * ownIdx.reduce((a, m) => a + hist.shape[m], 0);
        else for (const l of plan.lines) if (glSet.has(l.gl_code)) { const sl = calendarSlice(l.months, plan.year, plan.startMonth, calYear - 1); expected += ownIdx.reduce((a, m) => a + (sl[m] || 0), 0) * sgn; }
        if (expected > 0 && posted > 0) pace[p] = Math.round(Math.min(ACQ_PACE_BAND[1], Math.max(ACQ_PACE_BAND[0], posted / expected)) * 10000) / 10000;
      }
      const lvl = pace[p] != null ? 1 + fit * (pace[p] - 1) : 1;
      const catPat = Array.from({ length: 12 }, (_, i) => gls.reduce((a, gl) => a + ((planPat.get(gl) || zero12())[i] || 0) * sgn, 0)) as Months;
      const weightsFor = (gl: string): Months => {
        if (isTurn(gl)) return turns!;
        const own = planPat.get(gl);
        const flatBilled = ['flat', 'last'].includes(builtinShape(gl));
        if (ACQ_PLAN_SHAPE_PCODES.has(p) || flatBilled) return own && own.some((v) => v) ? (own.map((v) => v * sgn) as Months) : catPat;
        if (hist) return hist.shape;
        const curve = coa.get(gl)?.curve;
        if (curve && curve !== 'flat' && CURVES[curve]) return CURVES[curve];
        return own && own.some((v) => v) ? (own.map((v) => v * sgn) as Months) : catPat;
      };
      for (const seg of segsAt(lvl)) {
        const res = new Map<string, Months>();
        for (const gl of gls) {
          const amt = share(gl) * seg.total;
          let w = weightsFor(gl);
          let ws = seg.idx.reduce((a, i) => a + Math.max(0, w[i] || 0), 0);
          if (!(ws > 0)) { w = catPat; ws = seg.idx.reduce((a, i) => a + Math.max(0, w[i] || 0), 0); }
          if (!(ws > 0)) { w = CURVES.flat; ws = seg.idx.length; }
          const m = out.get(gl) ? ([...out.get(gl)!] as Months) : zero12();
          for (const i of seg.idx) m[i] = (amt * Math.max(0, w[i] || 0)) / ws;
          if (isTurn(gl) && amt) turnSet.add(gl);
          res.set(gl, m);
        }
        // whole dollars on a running total per GL; the category's last dollar or two of rounding on its largest month
        let big: { gl: string; i: number } | null = null, rounded = 0;
        for (const [gl, m] of res) {
          let cum = 0, prev = 0;
          for (const i of seg.idx) { cum += m[i]; const r = Math.round(cum); m[i] = r - prev; prev = r; rounded += m[i]; if (!big || Math.abs(m[i]) > Math.abs(res.get(big.gl)![big.i])) big = { gl, i }; }
        }
        const drift = Math.round(seg.total) - rounded;
        if (big && drift) res.get(big.gl)![big.i] += drift;
        for (const [gl, m] of res) out.set(gl, m);
      }
    }
    for (const [gl, m] of out) if (!m.some((v) => v)) out.delete(gl);
    return out;
  };
  const target = build(0);   // a fit of 0 never marks a category fitted
  const cal = fitIn > 0 && o.posted ? build(fitIn) : new Map([...target].map(([gl, m]) => [gl, [...m] as Months]));
  return { cal, target, y1Idx, afterIdx, trend, trendFrom, fitted: [...fittedSet], turnGls: [...turnSet], shaped, pace };
}
/** How far posted actuals move a category's GL mix by default (0 = the plan's mix, 1 = the posted mix). */
export const ACQ_FIT_DEFAULT = 0.5;
/** GL -> $ posted over the months owned: the calendar months of the trailing-12 that fall on or after the
    ownership start. `t12End` = the trailing-12's last month; `start` = 'YYYY-MM' (or a date). */
export function postedSinceClosing(actualCal: Record<string, Months> | null | undefined, t12End: { month: number; year: number } | null | undefined, start: string | null | undefined): { byGl: Record<string, number>; months: number; owned: { month: number; year: number }[] } | null {
  if (!actualCal || !t12End || !start) return null;
  const mm = String(start).match(/^(\d{4})-(\d{1,2})/); if (!mm) return null;
  const sKey = Number(mm[1]) * 12 + Number(mm[2]) - 1;
  const owned: number[] = [];
  for (let i = 0; i < 12; i++) { const yr = i + 1 <= t12End.month ? t12End.year : t12End.year - 1; if (yr * 12 + i >= sKey) owned.push(i); }
  if (!owned.length) return null;
  const byGl: Record<string, number> = {};
  for (const [gl, m] of Object.entries(actualCal)) { const v = owned.reduce((a, i) => a + (m[i] || 0), 0); if (v) byGl[gl] = r2(v); }
  return { byGl, months: owned.length, owned: owned.map((i) => ({ month: i + 1, year: i + 1 <= t12End.month ? t12End.year : t12End.year - 1 })) };
}

/* ============================================================================
   THE UW SCORECARD for a new acquisition (Troy 2026-11-12: "For new acquisitions, an annualized T12 means nothing,
   and makes everything look awful. I gave you the UW model w all financial metrics specifically so that you could
   try to wire in actual financials or at least proper targets" / "It needs to be weighted properly between years 1
   and 2"). In place of the T12 guidance, for a budget whose year runs off the acquisition plan:
     noi / income / expense  the budget against the UW target for the calendar year — month by month: the Year-1
                             plan's months, then the plan's months on the UW Year-2 trend (acqCalendarPlan.target)
     y1                      Year-1 NOI (the plan's months before this year + this budget's Year-1 months) vs UW Y1
     coc                     cash-on-cash vs the UW's, WEIGHTED by the months of each UW year in the calendar year:
                             (n1 × Y1 CoC + n2 × Y2 CoC) / 12 — the book's own CoC rows, else rebuilt from its NOI,
                             interest-only debt service (loan × rate × 365/360) and capital
     todate                  the actual financials: NOI posted since closing vs the plan for those same months
   Same shape as guidanceCheck (GuideResult), so the dashboard, Summary, compare card notes and export check read it.
   ========================================================================== */
export interface UwReturnsIn { coc?: Record<string, number>; debt?: Record<string, number>; noi?: Record<string, number>; capital?: number; loan?: number; rate?: number }
/** UW cash-on-cash by year: the book's rows, else NOI less I/O debt service (actual/360) over capital. */
export function uwCocByYear(r: UwReturnsIn): Record<string, number> {
  const out: Record<string, number> = {};
  for (const y of ['y1', 'y2', 'y3']) {
    if (r.coc?.[y]) { out[y] = r.coc[y]; continue; }
    const noi = r.noi?.[y], ds = r.debt?.[y] ?? (r.loan && r.rate ? (r.loan * r.rate * 365) / 360 : null);
    if (noi != null && ds != null && r.capital) out[y] = (noi - ds) / r.capital;
  }
  return out;
}
export function uwCheck(a: {
  lines: BudgetLine[]; startMonth?: number;
  /** the UW target by GL, calendar months (acqCalendarPlan.target) */
  target: Record<string, Months>;
  y1Idx: number[]; afterIdx: number[];
  y1: { y1Noi: number; uwNoi: number | null; variance: number } | null;
  capital: number; cashFlow: number;
  uw: UwReturnsIn;
  /** actual NOI posted since closing vs the plan's NOI for the same months */
  toDate?: { label: string; actualNoi: number; planNoi: number } | null;
}): GuideResult {
  const sm = a.startMonth || 1;
  const cal = (m: Months) => Array.from({ length: 12 }, (_, c) => m[(c - (sm - 1) + 12) % 12] || 0);
  const bud = rollup(new Map(a.lines.map((l) => [l.gl_code, cal(l.months) as Months])));
  const tgt = rollup(new Map(Object.entries(a.target)));
  const T = (m: Map<string, Months>, c: string) => sum(m.get(c) || zero12());
  const g = (b: number, t: number) => (t ? (b - t) / Math.abs(t) : null);
  const income = g(T(bud, '5500'), T(tgt, '5500')), expense = g(T(bud, '7279'), T(tgt, '7279')), noi = g(T(bud, '7280'), T(tgt, '7280'));
  const rental = g(T(bud, '5070'), T(tgt, '5070'));
  const items: GuideItem[] = [];
  const add = (key: string, label: string, value: string, target: string, status: GuideStatus, must = false) => items.push({ key, label, value, target, status, must });
  const n1 = a.y1Idx.length, n2 = a.afterIdx.length;
  const split = n2 ? `${n1} mo Year 1 + ${n2} mo Year 2` : `${n1} mo Year 1`;
  add('noi', 'NOI vs UW', pctTxt(noi), `UW ${Math.round(T(tgt, '7280')).toLocaleString('en-US')} (${split}) or better`, noi == null ? 'info' : noi >= -GUIDE_EPS ? 'ok' : 'bad', true);
  add('income', 'Total income vs UW', pctTxt(income), `UW ${Math.round(T(tgt, '5500')).toLocaleString('en-US')} or better`, income == null ? 'info' : income >= -GUIDE_EPS ? 'ok' : 'check', true);
  add('expense', 'Total expenses vs UW', pctTxt(expense), `UW ${Math.round(T(tgt, '7279')).toLocaleString('en-US')} or less`, expense == null ? 'info' : expense <= GUIDE_EPS ? 'ok' : 'check', true);
  if (a.y1 && a.y1.uwNoi != null) add('y1', 'Year-1 NOI vs UW', `${Math.round(a.y1.y1Noi).toLocaleString('en-US')} (${a.y1.variance >= 0 ? '+' : '−'}${Math.abs(Math.round(a.y1.variance)).toLocaleString('en-US')})`, `UW ${Math.round(a.y1.uwNoi).toLocaleString('en-US')}`, a.y1.variance >= -1 ? 'ok' : 'bad', true);
  // cash-on-cash, the UW's weighted by the months of each UW year in this calendar year
  const coc = uwCocByYear(a.uw);
  const uwCoc = coc.y1 != null ? ((n1 * coc.y1) + (n2 * (coc.y2 ?? coc.y1))) / ((n1 + n2) || 12) : null;
  const myCoc = a.capital ? a.cashFlow / a.capital : null;
  if (uwCoc != null) add('coc', 'Cash-on-cash vs UW', myCoc == null ? 'no capital on file' : `${(myCoc * 100).toFixed(2)}%`, `UW ${(uwCoc * 100).toFixed(2)}% = ${n1}/12 × ${(coc.y1 * 100).toFixed(2)}%${n2 ? ` + ${n2}/12 × ${((coc.y2 ?? coc.y1) * 100).toFixed(2)}%` : ''}`, myCoc == null ? 'info' : myCoc >= uwCoc - GUIDE_EPS ? 'ok' : 'check', true);
  if (a.toDate) {
    const v = g(a.toDate.actualNoi, a.toDate.planNoi);
    add('todate', `Actual NOI since closing (${a.toDate.label})`, `${Math.round(a.toDate.actualNoi).toLocaleString('en-US')}${v != null ? ` (${pctTxt(v)})` : ''}`, `plan ${Math.round(a.toDate.planNoi).toLocaleString('en-US')} for the same months`, v == null ? 'info' : v >= -0.02 ? 'ok' : 'check');
  }
  const flags = items.filter((i) => i.status === 'check').length, bad = items.filter((i) => i.status === 'bad').length;
  return { growth: { rental, income, expense, noi, noiVsCy: null }, items, quarters: [], q4VsQ1: null, flags, bad, kind: 'uw', coc: { budget: myCoc, uw: uwCoc } };
}
/** NOI posted since closing (the trailing-12's owned months, as posted — not annualized) vs the acquisition plan's NOI
    for the same calendar months. */
export function sinceClosing(plan: Y1Plan, actualCal: Record<string, Months> | null | undefined, t12End: { month: number; year: number } | null | undefined, start: string | null | undefined): { label: string; actualNoi: number; planNoi: number } | null {
  const p = postedSinceClosing(actualCal, t12End, start);
  if (!p || !p.owned.length) return null;
  const noiOf = (byGl: (gl: string) => number, gls: string[]) => gls.reduce((s, gl) => s + (feedsNoi(gl) ? noiSign(gl) * byGl(gl) : 0), 0);
  const actualNoi = noiOf((gl) => p.byGl[gl] || 0, Object.keys(p.byGl));
  const planNoi = noiOf((gl) => {
    const l = plan.lines.find((x) => x.gl_code === gl);
    if (!l) return 0;
    return p.owned.reduce((s, o) => s + (calendarSlice(l.months, plan.year, plan.startMonth, o.year)[o.month - 1] || 0), 0);
  }, plan.lines.map((l) => l.gl_code));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const f = p.owned[0], l = p.owned[p.owned.length - 1];
  return { label: `${MON[f.month - 1]}${f === l ? '' : `–${MON[l.month - 1]}`} ${l.year}`, actualNoi: r2(actualNoi), planNoi: r2(planNoi) };
}
/** The overlay itself: these GLs take `slice` in the `idx` months; a GL the slice lacks is zero there, a GL only
    the slice has is added. Locked (overridden) lines are never moved. Marks the months on `driver.y1`. */
/** A category tied to UW on a budget run off the acquisition plan (Troy 2026-11-13: "or tie any categories to UW"):
    the plan lines of each tied category (pcode → factor, inputs.acqTie) scaled by its factor. Only lines the plan laid
    over in this pass move (`laid[i] !== before[i]`, or appended by the plan); lines off the plan, contracts and locked
    lines keep their own numbers. Pure. */
export function scalePlanLines(before: BudgetLine[], laid: BudgetLine[], pcodeOf: (gl: string) => string, tie: Record<string, number> | null | undefined): BudgetLine[] {
  if (!tie || !Object.keys(tie).length) return laid;
  return laid.map((l, i) => {
    if (i < before.length && l === before[i]) return l;
    const d = l.driver as any, k = Number(tie[pcodeOf(l.gl_code)]);
    if (!d?.acq || !Number.isFinite(k) || k === 1) return l;
    return { ...l, months: l.months.map((v) => r2(v * k)) as Months, driver: { ...d, acq: { ...d.acq, tie: k } } as any };
  });
}
export function applyPlanSlice(lines: BudgetLine[], coaList: CoaAccount[], slice: Map<string, Months>, idx: number[], meta?: (gl: string) => Record<string, any> | null,
  /** GLs the plan never touches (a new acquisition's rent-roll GPR / LTL: Troy 2026-11-12, "items like GPR still need to
      make sense. A feb increase should flow through") */
  skip?: Set<string>): BudgetLine[] {
  if (!idx.length) return lines;
  const coa = new Set(coaList.map((a) => a.code)); const seen = new Set<string>();
  const mark = (gl: string) => { const x = meta ? meta(gl) : null; return x ? { y1: idx, acq: x } : { y1: idx }; };
  const out = lines.map((l) => {
    seen.add(l.gl_code);
    // locked lines and CONTRACT lines are never moved: a known cost wins over the plan (Troy 2026-11-12)
    if (!feedsNoi(l.gl_code) || l.override || (l.driver as any)?.method === 'contract' || skip?.has(l.gl_code)) return l;
    const s = slice.get(l.gl_code); const m = [...l.months] as Months; let touched = false;
    for (const i of idx) { const v = s ? s[i] : 0; if (v || m[i]) touched = true; m[i] = v; }
    if (!touched) return l;
    const { acq: _old, ...d0 } = l.driver as any;
    return { ...l, months: m, driver: { ...d0, ...mark(l.gl_code) } as Driver };
  });
  for (const [gl, s] of slice) {
    if (seen.has(gl) || !coa.has(gl) || skip?.has(gl) || !idx.some((i) => s[i])) continue;
    const m = zero12(); for (const i of idx) m[i] = s[i];
    out.push({ gl_code: gl, months: m, driver: { method: 'manual', ...mark(gl) } as Driver, override: false, note: '' });
  }
  return out;
}
export interface Y1Check {
  /** calendar-month indexes of this budget's year inside ownership Year 1 */
  months: number[];
  /** the Y1 plan's NOI: all 12 ownership months, the part before this calendar year, the part inside it */
  planNoi: number; planBefore: number; planIn: number;
  /** this budget's NOI over the same months, and Year 1 as it now stands: the months already posted as actuals,
      the plan for the rest before this year, this budget for this year's Year-1 months */
  budgetIn: number; y1Noi: number;
  /** Year-1 months already completed and posted (Troy 2026-11-12: "part of Y1 was already completed"): their actual
      NOI and the plan's NOI for the same months; 0 months when nothing has posted */
  actualMonths: number; actualNoi: number; planForActual: number;
  uwNoi: number | null;
  /** y1Noi minus the UW Year-1 NOI (minus the plan's NOI when no UW is on file) */
  variance: number;
  /** locked lines that differ from the plan in those months */
  locked: { gl: string; diff: number }[];
}
export function y1Check(lines: BudgetLine[], plan: Y1Plan, calYear: number, uwNoi: number | null,
  actual?: { cal: Record<string, Months>; owned: { month: number; year: number }[] } | null): Y1Check {
  const idx = y1MonthsIn(plan, calYear);
  // the Year-1 months before this calendar year that have posted: actuals in place of the plan
  const done = (actual?.owned || []).filter((o) => o.year < calYear && o.year * 12 + o.month - 1 >= plan.year * 12 + plan.startMonth - 1);
  const noiAt = (get: (gl: string) => number, gls: string[]) => gls.reduce((a, gl) => a + (feedsNoi(gl) ? noiSign(gl) * get(gl) : 0), 0);
  const actualNoi = r2(done.reduce((a, o) => a + noiAt((gl) => actual!.cal[gl]?.[o.month - 1] || 0, Object.keys(actual!.cal)), 0));
  const planForActual = r2(done.reduce((a, o) => a + noiAt((gl) => { const l = plan.lines.find((x) => x.gl_code === gl); return l ? calendarSlice(l.months, plan.year, plan.startMonth, o.year)[o.month - 1] || 0 : 0; }, plan.lines.map((l) => l.gl_code)), 0));
  const over = (ls: { gl_code: string; months: Months }[], pick: (m: Months, gl: string) => number) => r2(ls.reduce((a, l) => (feedsNoi(l.gl_code) ? a + noiSign(l.gl_code) * pick(l.months, l.gl_code) : a), 0));
  const planNoi = over(plan.lines, (m) => sum(m));
  const planIn = over(plan.lines, (m) => sum(calendarSlice(m, plan.year, plan.startMonth, calYear)));
  const budgetIn = over(lines, (m) => idx.reduce((a, i) => a + m[i], 0));
  const planBefore = r2(planNoi - planIn); const y1Noi = r2(planBefore - planForActual + actualNoi + budgetIn);
  const byGl = new Map(plan.lines.map((l) => [l.gl_code, calendarSlice(l.months, plan.year, plan.startMonth, calYear)]));
  const locked = lines.filter((l) => l.override && feedsNoi(l.gl_code)).map((l) => { const s = byGl.get(l.gl_code); return { gl: l.gl_code, diff: r2(idx.reduce((a, i) => a + l.months[i] - (s ? s[i] : 0), 0)) }; }).filter((x) => x.diff);
  return { months: idx, planNoi, planBefore, planIn, budgetIn, y1Noi, actualMonths: done.length, actualNoi, planForActual, uwNoi, variance: r2(y1Noi - (uwNoi ?? planNoi)), locked };
}

export function regenerateAnnual(existing: BudgetLine[], coaList: CoaAccount[], inputs: BudgetInputs, src: AnnualSources): BudgetLine[] {
  const effWages = overriddenWages(existing, src.payrollWages);
  return mergeFresh(existing, coaList, generateAnnualLines(coaList, withoutHandVacancy(existing, inputs), { ...src, payrollWages: effWages }));
}

/** Default inputs for an annual budget — the template's own defaults where a
    template is linked (renewal %, burnoffs, GPR % changes, vacancy %, Q4 fee
    %, units, capital), the property's trailing-12 ratios otherwise, and the
    rent roll driving GPR when one is linked. Nothing ties. */
export function defaultAnnualInputs(year: number, units: number, actual: Record<string, Months> | null, rent: { marketMonthly: number; inPlaceMonthly: number; gapMonthly?: number } | null, coaList: CoaAccount[], tpl?: TemplateData | null, lastMonth?: number, alloc?: AllocOut | null): BudgetInputs {
  const cal = actual || {};
  const last = (lastMonth || tpl?.lastActual.month || 10) - 1;
  const tot = (gl: string) => sum(cal[gl] || zero12());
  const lastOf = (gl: string) => (cal[gl] || zero12())[last] || 0;
  const coa = new Map(coaList.map((a) => [a.code, a]));
  const catTot = (p: string) => Object.entries(cal).reduce((a, [gl, m]) => (coa.get(gl)?.pcode === p ? r2(a + sum(m)) : a), 0);
  const gpr = tot('4994');
  const ratio = (v: number, lo = 0, hi = 1) => (gpr ? Math.min(hi, Math.max(lo, Math.abs(v) / gpr)) : 0);
  const income = ['1', 'loss', '2', '3', '4', '5'].reduce((a, p) => r2(a + catTot(p)), 0);
  const mgmt = tot('6112');
  // vacancy %: the TRAILING-12 ratio (Troy — not the template's October %), of GPR + HAP (the vacancy base)
  const gprHap = gpr + tot('4995') + tot('4996');
  const vac = gprHap ? Math.min(0.5, Math.abs(tot('5031')) / gprHap) : 0.05;
  return {
    mode: 'annual',
    year, units: units || tpl?.units || 0, capital: tpl?.capital || 0, loan: 0, rate: 0, startMonth: 1,
    tieNoi: false, tieIncome: false,
    gpr: { baseMonthly: rent ? rent.marketMonthly : 0, growthPct: (tpl?.gprPct && tpl.gprPct.some((v) => v) ? tpl.gprPct : zero12()) as Months },
    ltl: {
      mode: 'leases', renewalPct: tpl?.renewalPct ?? 0.65, burnoffRenew: tpl?.burnoffRenew ?? 0.75, burnoffNew: tpl?.burnoffNew ?? 1, followGpr: true,
      // the loss to lease is on OCCUPIED units (market − rent per lease); market −
      // in-place over the whole roll would count the vacant units' market too
      startMonthly: rent ? -Math.max(0, r2(rent.gapMonthly ?? (rent.marketMonthly - rent.inPlaceMonthly))) : 0,
      targetPct: ratio(tot('5003'), 0, 0.3), rampMonths: 12,
    },
    vacancyPct: Array(12).fill(Math.round(vac * 10000) / 10000) as Months,
    concessionPct: ratio(catTot('2'), 0, 0.2),
    rentalLossPct: ratio(catTot('3'), 0, 0.5),
    mgmtPct: defaultMgmtPct(tpl, alloc) ?? (income > 0 && mgmt > 0 && !(alloc && alloc.gls.includes('6112')) ? Math.round((mgmt / income) * 10000) / 10000 : 0.04),
    utilities: { source: 'baseline', growthPct: 0.03, recoveryPct: null },
    // growthPct stays EMPTY: a category % is only set when the user types one (it then
    // outranks every GL's foundation factor in that category)
    baseline: { ...DEFAULT_BASELINE, growthPct: {} },
    refSource: 'actual',
    expirations: tpl?.leaseExpirations?.some((v) => v) ? tpl.leaseExpirations : null,
    uwAbs: {},
  };
}

/* ============================================================================
   nd-budget-tool domain: chart-of-accounts math, budget generation engines,
   UW tie-out. Pure functions only — no DB, no IO — so everything here is
   unit-testable and shared conceptually with the client.

   Money convention: all amounts are dollars (2dp), income positive,
   contra-income (loss to lease, concessions, vacancy, delinquency) negative,
   expenses positive. Matches the Yardi upload CSV and the FHND/PHND workbooks.
   ========================================================================== */

export interface CoaAccount {
  code: string;
  name: string;
  kind: 'detail' | 'header' | 'total';
  section: string;
  pcode: string | null;       // UW category: '1','loss','2'..'14'; null = below-the-line
  csv_order: number | null;   // position in Yardi upload CSV; null = not uploadable
  display_order: number;
  curve: string | null;       // monthly spread curve name
  active: boolean;
}

export type Months = number[]; // always length 12

export interface BudgetLine {
  gl_code: string;
  months: Months;
  driver: Driver;
  override: boolean;
  note: string;
  /** standing MROUND multiple (0/undefined = none) — applied after the
      formula computes, re-applies on every regeneration; NOT a lock */
  round?: number;
}

/** ROUNDING THAT KEEPS THE YEAR (Troy 2026-11-30: "any rounding is set to be to the nearest $10 by default, not $250
    ever... 3% growth should result in T12 3% growth"): every month on a multiple of `mult`, the year landing on the raw
    year rounded to the nearest `mult` (largest-remainder: the months closest to rounding up take the spare multiples),
    so rounding never drifts the year more than half a multiple. `mult` 0 = cents. Pure. */
export function mroundKeep(raw: number[], mult: number): Months {
  if (!(mult > 0)) return raw.map((v) => r2(v)) as Months;
  const units = raw.map((v) => v / mult);
  const target = Math.round(units.reduce((a, b) => a + b, 0));
  const out = units.map((u) => Math.floor(u + 1e-9));
  let left = target - out.reduce((a, b) => a + b, 0);
  const order = units.map((u, i) => [u - out[i], i] as [number, number]).sort((a, b) => (left > 0 ? b[0] - a[0] : a[0] - b[0]));
  for (let k = 0; left !== 0 && k < order.length * 4; k++) { const i = order[k % order.length][1]; out[i] += left > 0 ? 1 : -1; left += left > 0 ? -1 : 1; }
  return out.map((u) => r2(u * mult) || 0) as Months;
}
/** The rounding multiple a formula set or template rule carries is at most $10 (Troy 2026-11-30: "not $250 ever"). */
export const MAX_RULE_MROUND = 10;
export const ruleMround = (m: number | null | undefined): number => { const v = Number(m) || 0; return v > 0 ? Math.min(v, MAX_RULE_MROUND) : 0; };

/** Apply each line's standing MROUND to its months (the final pipeline step —
    ties run first, so rounding drift shows as small honest variance). */
export function applyRounding(lines: BudgetLine[]): BudgetLine[] {
  return lines.map((l) => {
    if (!l.round || l.round <= 0) return l;
    return { ...l, months: mroundKeep(l.months, l.round) };
  });
}

/* `revised` marks a formula line whose cells were hand-edited afterwards —
   the formula identity is kept (chip shows a *), never demoted to manual. */
export type Driver = { revised?: boolean; /** month indexes (0-11) typed by hand on this line; absent on a hand-fixed line = every month (a tool rewrote the line, or it predates the record) */ hard?: number[]; /** calendar-month indexes (0-11) taken from the property's Year-1 plan (annual budgets, shared/annual.ts applyY1Plan) */ y1?: number[]; /** the whole year came from the acquisition plan (acqCalendarPlan): trend applied after Year 1, posted-mix fit, turn curve */ acq?: { trend?: number; fit?: number; turns?: boolean; after?: number[] } } & (
  | { method: 'manual' }
  | { method: 'gpr' }
  | { method: 'ltl' }
  | { method: 'vacancy' }
  | { method: 'catShare'; pcode: string; share: number }     // share of a UW-tied category
  | { method: 'perUnitComp'; pcode: string; perUnit: number } // comp $/unit × subject units
  | { method: 'payrollModel' }                                 // property-level wages from the ND payroll model
  | { method: 'burdenRatio'; ratio: number }                   // Minot benefit/bonus ratio × subject wage total
  | { method: 'mgmtPct'; pct: number; priorMonth?: boolean }
  | { method: 'interest'; loan: number; rate: number }
  | { method: 'sellerUtil' }                                   // seller-statement utility level
  | { method: 'recovery'; pct: number }                        // % of prior-month utility billing
  | { method: 'charges'; codes: string }                       // rent-roll charge codes × 12
  /** ANNUAL mode: the property's OWN statement line (trailing-12 actuals or
      the current-year budget) × (1+growth), on a shape — Troy's 1-2-1 weighted
      distribution by default, optionally MROUNDed. */
  | { method: 'baseline'; src: 'actual' | 'budget'; pct: number; shape: BaselineShape; mult?: number; base: number; pcts?: Months; rule?: string }
  /** ANNUAL mode: a line at its ratio to GPR (or net GPR / net rental income) × the budget's own */
  | { method: 'pctGpr'; pct: number; of?: 'gpr' | 'netgpr' | 'net'; basis?: 'last' | 't12' }
  /** ANNUAL mode (Yardi budget template rules) */
  | { method: 'suggested'; note?: string }                       // corporate BudgetSuggestions amounts
  | { method: 'corpRate'; perUnitYr?: number; flatMo?: number }   // corporate per-unit / flat monthly rate
  | { method: 'debtService'; kind: 'interest' | 'principal'; loan?: string }  // amortization schedule from Yardi
  | { method: 'perTurn'; amount: number; turns: number; startTurns?: number; t12?: number; typed?: boolean;
      /** 5157: $ = the move-in setup fee, plus VCR admin fees (count × fee) */
      admin?: boolean; vcr?: { count: number; fee: number; current: number; cap: number | null; increase: number; amount: number } | null }   // $ per new move-in × projected move-ins (default $ = T12 ÷ the starting move-ins)
  | { method: 'recapture'; pct: number }                          // concession recapture % of the other concessions
  | { method: 'zero' }
  | { method: 'collections'; pct: number; startDq: number }   // prior-period collections = rate x the previous month's delinquency
  | { method: 'dropped'; t12: number; limit: number }   // annual: T12 at or under the template's $1,000 cut-off — budgeted at zero, shown as dropped
  /** annual: known contract / recurring cost amounts (inputs.contracts) set the line ('replace') or sit on top of its formula ('add') */
  | { method: 'contract'; mode: 'replace' | 'add'; items: { vendor: string; annual: number; kind: string }[]; base?: any });   // annual: T12 at or under the template's $1,000 cut-off — budgeted at zero, shown as dropped

/** One-time amount removed from a trailing-12 month before the formulas read it. */
export interface T12Adjust { gl: string; month: number; amount: number; note?: string }
/** A known contract or recurring cost (annual budgets). Amounts are positive for expense AND
    income lines. `kind`: 'monthly' = `amount` each billed month (or, with per 'total', the total
    spread evenly over the billed months); 'annual' = one invoice of `amount` in `billMonth`;
    'perUnit' = `amount` $/unit/yr accrued evenly over the billed months. `months` = calendar months
    billed (1-12, default all). `stepMonth`/`stepPct` = an escalator from that calendar month of the
    budget year on. `mode` 'replace' (default) = the contracts ARE the line; 'add' = on top of its formula. */
export interface Contract {
  id?: string; vendor: string; gl: string;
  kind: 'monthly' | 'annual' | 'perUnit';
  amount: number; per?: 'month' | 'total';
  months?: number[] | null; billMonth?: number | null;
  stepMonth?: number | null; stepPct?: number | null;
  mode?: 'replace' | 'add'; source?: string;
  /** free text, shown on the Contracts page (Troy 2026-11-17) */
  note?: string;
  /** set when the contract came from the ND budget review workbook's Apply tab: the row behind it, for the bold teal
      cells and their hover (what the number is tied to) */
  review?: { rowId: string; item: string; action: string; firmness: string; basis: string; source: string; contractsRow: string; file?: string };
}
/** Flat-fee utility package schedule: $/month per occupied unit by bedroom count, the unit count by
    bedroom count, the share of occupied units already on the flat fee at the last actual month,
    and the first month leases switch at expiration ('YYYY-MM'). */
export interface FeeSchedule { fees: Record<string, number>; units: Record<string, number>; onFlatPct: number; convertFrom?: string | null }

/** 'actual' = same calendar month of the statement; 'wavg' = Troy's cyclic
    1-2-1 weighted distribution; 'flat' = annual total / 12; 'curve' = total on
    the GL's named curve; 'last' = the last actual month, flat; 'avgnz' =
    average of the non-zero months, flat. */
export type BaselineShape = 'wavg' | 'actual' | 'flat' | 'curve' | 'last' | 'avgnz' | 'turns';

/** Everything the generator needs. Stored on budgets.inputs (jsonb). */
/** A recurring journal split to a companion property (TPND → TPNDC). `feeIncome`: the companion's
    monthly income that sits in the management-fee basis (TPND's fee is the agreement rate on TPND +
    TPNDC income, and the split then moves its share of the fee); `stepTo` from calendar `stepMonth`. */
export interface AllocOut {
  to: string;
  pct: number;
  gls: string[];
  feeIncome?: { monthly: number; stepMonth?: number | null; stepTo?: number | null; note?: string } | null;
  /** the companion's NOI for the year, added to this property's cash flow for CASH ON CASH only (Troy 2026-11-18:
      "TPND COC return needs to reflect commercial income" — the capital bought both, TPNDC's budget is not built here) */
  cocNoi?: number | null;
}
/** The companion NOI a budget's cash on cash counts (TPNDC on TPND), 0 when none is typed. */
export function companionNoiOf(inputs: { allocOut?: AllocOut | null } | null | undefined): number {
  const v = Number(inputs?.allocOut?.cocNoi);
  return Number.isFinite(v) ? v : 0;
}

export interface BudgetInputs {
  /** bad debt recovery rate on the 60-day uncollected (dqChain); unset = the trailing-12's */
  recoveryPct?: number | null;
  /** collection fees as a share of bad debt recovery (dqChain); unset = COLLECTION_FEE_PCT 50% */
  collectionFeePct?: number | null;
  /** per-budget wage adjustments by GL ($/yr) — override the linked payroll
      model's aggregates; a GL not present here keeps the model value. Burden
      (benefits/bonuses) re-derives from the ADJUSTED wage total. */
  wages?: Record<string, number> | null;
  /** per-budget recovery mapping overrides: reim GL → the utility expense GLs
      it recovers (exclusive claims). Reims not listed use the default named
      claims; an empty list zeroes that reim. */
  recMap?: Record<string, string[]> | null;
  /** NOI tie may also scale FORMULA-driven overrides in the chosen flex
      categories (manual/typed/zero lines are never touched). */
  noiFlexFormulas?: boolean;
  /** annual payroll raise applied to model wages from MARCH onward within the
      ownership year (Monarch raises hit in March). Default 3.5%. */
  payrollRaisePct?: number;
  /** POSITION VACANCY by wage GL (Troy 2026-12-02): a share of the GL's wages left unpaid for seats that sit open part of
      the year (0.05 = 5%). The engine takes it off that GL's wages, every month; taxes, benefits and the other
      %-of-wages lines follow the lower wages. Typed in the wage row's box. */
  positionVacancy?: Record<string, number>;
  /** wages came from the Pay-rates roster apply: each person's raise is already
      prorated from its effective month, so the engine adds NO March step. */
  wagesFromRoster?: boolean;
  /** annual budgets: 'payroll' (default) = wages follow the Pay-rates tab's roster + raise entries whenever a cycle is effective in the budget year; 'manual' = never (payroll model / own trailing-12 x raise %) */
  wageSource?: 'payroll' | 'manual';
  /** the Summary panel's column headers when typed ("Nov. 23 T12", "Nov. T4 Ann.", "Draft #2") */
  summaryLabels?: { t12?: string; t4?: string; draft?: string } | null;
  /** annual: property code whose statements supply the non-wage payroll lines' % of wages and
      monthly shape (blank / own code = this property's own history) */
  burdenFrom?: string | null;
  /** annual, new acquisitions: how many start-up months of operations are left out of the
      trailing-12 history (default 1 — the first month; 0-3) */
  startupExclude?: number;
  /** annual: the month the trailing-12 ENDS ('YYYY-MM'); null/unset = the latest posted month. Pinning an earlier
      month (Troy 2026-12-02: "regress back to Nov '25 for calculations, T12 basis, etc") moves the whole history —
      the T12 column, the last-actual month every formula starts from, T3/T4 — to that window. */
  t12Through?: string | null;
  /** annual: the T12 end the LINES are built on when it is behind the one shown (Import, no recalculation — Troy
      2026-12-02: the labels, emails and reports move to the new month, the lines stay). Unset = the shown one. */
  t12CalcThrough?: string | null;
  /** annual: single GLs whose lines are built on a later T12 end than t12CalcThrough ({ gl: 'YYYY-MM' }), accepted line by
      line in the T12 review */
  t12GlThrough?: Record<string, string> | null;
  /** annual: GLs put on the prior T12 by hand (row menu, section header): the T12 review's small-line default leaves them */
  t12GlPrior?: string[] | null;
  /** annual: the T12 review held on the budget — the lines a newer T12 would change, each to accept / flag / deny */
  t12Review?: any;
  /** annual: the first-year management fee — `pct` for the first 12 months of ownership starting
      `start` ('YYYY-MM'). Unset = the property's acquisition budget / the template's acquisition
      date; pct null or 0 = no first-year rate. */
  mgmtFirstYear?: { pct?: number | null; start?: string | null };
  /** returns by budget quarter (annualized cash-on-cash, e.g. 0.16), typed on the budget (Troy 2026-11-19). A typed
      quarter's fee % comes off the template's fee matrix; a blank quarter keeps mgmtPct. */
  mgmtReturns?: (number | null)[] | null;
  /** THE FEE PICKED FOR EACH QUARTER (Troy 2026-12-02: "I should be able to select it for each quarter"): budget quarters
      1-4, the fee % billed in that quarter's own months. A picked quarter wins over everything else (the first-year rate,
      a return's tier, the fee %); null = automatic. */
  mgmtQuarterPct?: (number | null)[] | null;
  /** annual: false = do NOT take the months still inside ownership Year 1 from the property's Y1 budget (default: take them) */
  y1Plan?: boolean;
  /** annual, new acquisition (Troy 2026-11-12): how far the posted months since closing move each category's GL mix
      away from the acquisition plan's (0 = the plan's mix, 1 = the posted mix; unset = ACQ_FIT_DEFAULT 50%) */
  acqFit?: number;
  /** annual (Troy 2026-11-12): per payroll line, the properties its % of wages and monthly shape are borrowed from
      (several = pooled: their wages and that GL added together). Wins over burdenFrom for that line. */
  burdenFromGl?: Record<string, string[]>;
  /** per GL, the properties whose monthly CURVE the line takes (its total stays its own) — change spec 2026-11-13 §4 */
  shapeFromGl?: Record<string, string[]>;
  /** a budget run off the acquisition plan: GLs taken off the plan by hand (their own formula shows) — Troy 2026-11-13 */
  offPlan?: string[];
  /** a budget run off the acquisition plan: per category (pcode), the factor its plan lines are scaled by so the category
      ties to UW ("tie" on the compare card) — Troy 2026-11-13 */
  acqTie?: Record<string, number>;
  /** vacancy % of GPR typed for single months (budget month order, null = the formula) — overrides whatever built the
      month (Troy 2026-11-16) */
  vacancyMonthPct?: (number | null)[];
  /** annual: where the vacancy carry-over chain starts — the last actual month's % (default) or the chain's own steady
      state, so every month scales with the average (Riley Combs 2026-11-24) */
  vacancyStart?: 'last' | 'steady';
  /** annual: utility recovery target per group (water / sewer / gas / flat fee...): the reimbursements set to this share of
      the group's expense, above 90% included (Kara Garrison 2026-11-23); null / absent = the formula (over 100% resets to 90%) */
  utilRecovery?: Record<string, number | null> | null;
  /** annual: share of the previous month's delinquency (5035) collected as prior-period collections (5036); unset = the trailing-12 rate, capped at 100% */
  collectPct?: number;
  /** annual budgets: the per-GL formula rules this budget runs on — a COPY of the saved formula
      set it was given (or {} for the template's built-in defaults). Absent = the old silent
      default (the 2026 GRKS draft's rules), kept only for budgets created before sets existed. */
  rules?: Record<string, any>;
  /** which saved formula set `rules` came from, and when */
  rulesFrom?: { id: number | string | null; name: string; at?: string };
  /** GLs whose formula was copied INTO this budget on purpose (Copy section formulas): the shared default formulas never replace these */
  rulesOwn?: string[];
  /** sign-off on the defaults in use (who, when, a fingerprint of what they were) */
  defaultsAck?: { by: string; at: string; hash: string } | null;
  /** annual budgets: how much of the vacancy average follows lease expirations month by month (1 = fully, the default; 0 = flat every month) */
  vacancyExpWeight?: number;
  /** which historical % of wages sizes every non-wage payroll line (taxes,
      benefits, bonus, OT …): the trailing-12 actual ratio (default), the
      current-year budget ratio, or the average of the two. */
  burdenBasis?: 't12' | 'budget' | 'mix';
  year: number;
  units: number;
  capital: number;            // equity, for CoC
  loan: number;
  rate: number;               // interest rate, e.g. 0.06
  startMonth: number;         // 1..12 — first month the budget is "live" (1 = full year)
  /** Closed months budgeted 1:1 to posted Cash actuals, keyed by calendar
      month "YYYY-MM" (the partial-month rule). Overlaid on read/export only —
      budget_lines stay the pure plan. See applyActuals / injectPreStartActuals. */
  actuals?: Record<string, ActualizedMonth> | null;
  gpr: { baseMonthly: number; growthPct: Months;
    /** annual: the first month's 4994 typed on the row (net of HAP); the monthly steps compound from it (Kara / Riley 2026-11-24). null = the roll */
    month0?: number | null };  // monthly % change, compounding off base
  ltl: {
    /** 'leases' = per-lease burnoff at each lease's turnover month (needs a
        unit-level rent roll); 'ramp' = simple linear ramp fallback. */
    /** 'pct' = a share of each month's GPR (typed `pct`, else the trailing-12 ratio) — Riley Combs 2026-11-24 */
    mode?: 'leases' | 'ramp' | 'flat' | 'pct';
    /** 'pct' mode: loss to lease as a share of GPR (positive fraction, e.g. 0.04); unset = the trailing-12's own ratio */
    pct?: number | null;
    startMonthly: number; targetPct: number; rampMonths: number;   // ramp params
    renewalPct?: number;      // share of expiring leases that renew (default .70)
    burnoffRenew?: number;    // LTL share burned at a renewal (default .50 — "half")
    burnoffNew?: number;      // LTL share burned at a new move-in (default 1.00)
    /** ANNUAL: market rent growth deepens the loss to lease 1:1 (the Yardi
        template's "change in market rent" row). Default true. */
    followGpr?: boolean;
    /** the first month TYPED on the grid (negative $): every mode starts there and runs on from it
        (per-lease: each lease's gap is scaled to land on it). null / absent = the formula's own start. */
    month0?: number | null;
  };
  vacancyPct: Months;         // positive fractions, e.g. 0.05
  concessionPct: number;      // of GPR (positive fraction) — UW-derived
  rentalLossPct: number;      // TOTAL cat-3 % of GPR incl. vacancy — UW-derived
  mgmtPct: number;            // of total income — UW-derived (3% Y1)
  /** absolute UW Year-1 category totals for the abs-tied categories */
  uwAbs: Partial<Record<string, number>>;  // pcodes 4,5,6,8,9,10,11,12,13,14 → annual $
  /** per-category level basis: 'uw' (default — hard tie to uwAbs, comp-weighted)
      or 'perUnit' (each line = comp $/unit × subject units; UW shown as variance) */
  catBasis?: Partial<Record<string, 'uw' | 'perUnit'>>;
  /** NOI must tie 100% to UW: the gap is absorbed by scaling the non-overridden
      lines of the flex categories at (re)generation. Default true. */
  tieNoi?: boolean;
  /** Total Income ties to (prorated) UW EGI at generation — GPR stays on the
      rent roll, loss-to-lease absorbs the gap. Default true. */
  tieIncome?: boolean;
  /** which contra-income GL absorbs the income tie (default 5003 LTL) */
  tieIncomeGl?: string;
  /** categories that flex to absorb the NOI gap (default 9, 11, 13, 14) */
  noiFlexPcodes?: string[];
  /** utilities model: 'seller' = levels from the seller statements with
      recovery-lag income (default when a seller T12 is linked); 'uw' = UW
      allocation like other categories. */
  /** billing (annual): 'flat' = residents pay an in-house flat utility fee per occupied unit (BCND; PHND/FHND from
      fall 2026), so reimbursement income = last actual month scaled to budgeted occupancy; default = RUBS/history */
  utilities?: { source?: 'seller' | 'uw' | 'baseline' | 'recovery'; growthPct?: number; recoveryPct?: number | null; billing?: 'flat' | 'rubs'; feeSchedule?: FeeSchedule | null };
  /** annual: one-time amounts taken OUT of the trailing-12 before any formula reads it (Troy 2026-11-11;
      KB 2027 Budget notes A4 — e.g. MWND October one-timers, ECND unreversed accruals). Each removes
      `amount` from the posted figure of calendar month `month` (1-12) of `gl`. Picked by hand only. */
  t12Adjust?: T12Adjust[] | null;
  /** annual: small trailing-12 lines (Troy 2026-11-23: "zero out any T12 item under $200 in total, or move all of those
      balances into another GL (or multiple)"). gl → 'zero' (budgeted at nothing; its history stays) or another GL code
      (its trailing-12 is moved onto that GL, month by month, before any formula reads the history; the line itself is
      budgeted at nothing). Only the lines picked in More → Small T12 lines (applySmallT12). */
  smallT12?: Record<string, string> | null;
  /** the "under $X of T12" limit the Small T12 lines dialog lists by (default SMALL_T12_LIMIT, $200) */
  smallT12Limit?: number | null;
  /** annual: known contracts and recurring costs (snow, elevators, SmartRent, annual invoices, a
      commercial lease…) — see contractMonths in shared/annual.ts */
  contracts?: Contract[] | null;
  /** annual: % increase over contract cost by GL (Troy 2026-11-18): each month = that month's contract cost x (1 + %),
      the contracts' billing months kept. Applies to the contract part only ('add' lines keep their formula as built). */
  contractPct?: Record<string, number> | null;
  /** annual: when a line's money lands (Troy 2026-11-18, the review checklist): 'once' = the one-time part of the
      line (its T12 spike) in `month` (1-12), the rest as built; 'quarters' = the same amount each calendar quarter.
      null turns a default off (TIMING_DEFAULTS in shared/annual.ts). */
  timing?: Record<string, { kind: 'once' | 'quarters'; month?: number } | null> | null;
  /** annual: smooth a monthly bill's trailing-12 before the formula reads it (catch-up bills spread back to the
      months they cover, credits netted, a month nothing caught up filled), per GL: true on, false off. The defaults
      cover the utility bills (GAP_FILL_GLS, smoothBills in shared/annual.ts) */
  gapFill?: Record<string, boolean> | null;
  /** annual: build bad-debt recovery (5110) on the delinquency chain (T12 rate x 60-day uncollected) instead of the
      T12 average; a typed recoveryPct does the same */
  recoveryChain?: boolean | null;
  /** annual: the November gift cards on 6318 (Troy 2026-11-18: "$500 per employee * allocation for november"): $ per
      employee (default GIFT_CARD_PER_EMPLOYEE), x the employees the Pay-rates roster allocates to the property; false
      turns it off (the line keeps its own months) */
  giftCards?: { perEmployee?: number | null; month?: number | null } | false | null;
  /** annual: share of chosen GLs allocated out to a companion property by recurring journal
      (TPND → TPNDC 41.11%). Applies to engine-built lines only (corporate rate, fee, contracts):
      history-based lines already post net of the journal. Unset = the site default (ALLOC_OUT_DEFAULTS). */
  allocOut?: AllocOut | null;
  /** annual: NOI share by quarter (blank = absorbs the rest) carried by the picked expense lines and/or
      vacancy timing — year totals kept (shared/annual.ts quarterShiftSolve) */
  qShift?: { targets: (number | null)[]; gls?: string[]; vacancy?: boolean; floor?: number; increases?: boolean } | null;
  /** annual: the lever the Total Rental Income / Total Income ties move ('vacancy' | 'gpr'), last picked */
  tieLevers?: Partial<Record<'rental' | 'income', 'vacancy' | 'gpr'>>;
  /** legacy field from the (removed) stub-proration design — ignored. */
  uwProration?: Record<string, number>;

  /* ---- ANNUAL (non-acquisition) mode — see generateAnnualLines ---- */
  /** 'annual' = calendar-year operating budget for a property Monarch already
      runs: levels come from the property's OWN statements, not a UW book. */
  mode?: 'new_acq' | 'annual';
  /** How every "ordinary" GL is budgeted in annual mode: its own statement
      line × (1+growth) on a shape. growthPct is keyed by pcode with '*' as
      the default; glGrowth overrides one GL (the inline chip input). */
  baseline?: {
    source: 'actual' | 'budget';
    growthPct: Record<string, number>;
    glGrowth?: Record<string, number>;
    /** per-GL shape override (the row menu's "Own T12 → shape × factor") */
    glShape?: Record<string, BaselineShape>;
    /** per-GL MROUND override */
    glMround?: Record<string, number>;
    /** per-GL "fit to T12" (0..1) for a line on a curve (turnover curve / seasonal curve): the share of the
        monthly shape taken from the GL's OWN trailing-12 months instead of the curve. Total unchanged. */
    glFit?: Record<string, number>;
    /** per GL: what the fit leans toward — the GL's own T12 months (default) or a flat month (Kara Garrison 2026-11-23) */
    glFitTo?: Record<string, 't12' | 'flat'>;
    /** increase % typed on a SECTION header (chart `section`: admin, utilities, in_house_maint…) — every
        history-based line of the subsection takes it unless the row has its own % or is hand-typed */
    secGrowth?: Record<string, number>;
    /** within-year drift on history-based expense lines: December runs this much above January, year total unchanged (default 0.03; 0 = off) */
    costDrift?: number;
    shape: BaselineShape;
    /** budget-wide MROUND (0 = each GL's foundation-rule multiple) */
    mround: number;
    /** apply the template's Conservice per-month utility forecast % instead of
        the flat factor (the GRKS foundation used the flat factor) */
    useUtilForecast?: boolean;
  };
  /** per-GL override of the contra-income % of GPR (cats 2 & 3) */
  pctGpr?: Record<string, number>;
  /** which reference the tie-out compares to: trailing-12 actuals, the
      current-year budget, or typed EGI/NOI targets (actual by category). */
  refSource?: 'actual' | 'budget' | 'target';
  targets?: { egi?: number | null; noi?: number | null };
  /** annual: growth targets vs the reference per subtotal (pcode, plus 'opex'
      and 'noi'); "tie" shifts the T12-based lines' growth factors to land there */
  growthTargets?: Record<string, number>;
  /** annual: what the Target column ties to (Troy 2026-11-12) — the T12 (default) or the T3 annualized.
      T3 targets are growth over the T3 and live apart from the T12 ones. */
  tieBasis?: 't12' | 't3';
  growthTargetsT3?: Record<string, number>;
  /** lease expirations per budget month (Yardi template LeaseExpirations;
      derived from the unit-level rent roll when no template is linked) */
  expirations?: Months | null;
  /** per-GL $ per new move-in for the turnover-driven income lines
      (application fee 5105, deposit forfeiture 5152, admin fee 5157) */
  turnFees?: Record<string, number>;
  /** 5157 VCR admin fees: $ added to the current fee (the template's "enter $ increase"), held to the cap */
  vcrFeeIncrease?: number | null;
  /** corporate per-unit / flat rates (insurance $/unit, IT, legal, marketing
      allocations) — defaults from the Yardi template year */
  corpRates?: Record<string, { perUnitYr?: number; flatMo?: number }>;
  /** GLs that take the corporate BudgetSuggestions amounts (default: the
      template's own set — accounting, third-party billing, donations) */
  suggestionGls?: string[];
}

/* ============================================================================
   OWNERSHIP YEAR — a budget IS UW Year 1: 12 months starting at
   inputs.startMonth of inputs.year (Aug 2026 → Jul 2027 for an August close).
   Month index 0 = the start month. The full window ties to UW Y1 100%.
   Calendar-year Yardi uploads are SLICES of this plan (calendarSlice).
   ========================================================================== */

/** ownership month index → calendar month 1-12 */
export const calMonthOf = (startMonth: number, i: number): number => ((startMonth - 1 + i) % 12) + 1;
/** ownership month index → calendar year */
export const calYearOf = (year: number, startMonth: number, i: number): number => year + Math.floor((startMonth - 1 + i) / 12);
/** rotate a Jan-Dec calendar array into ownership-month order */
export const rotate12 = (arr: Months, startMonth: number): Months =>
  arr.map((_, i) => arr[(startMonth - 1 + i) % 12]);
/** "Aug-26" style labels for the 12 ownership months */
export function monthLabels(year: number, startMonth: number): string[] {
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return Array.from({ length: 12 }, (_, i) => `${names[calMonthOf(startMonth, i) - 1]}-${String(calYearOf(year, startMonth, i)).slice(2)}`);
}

/* ---------------- utilities from seller statements ---------------- */

/** Seller utility line (from the T12 statement, pcode 4 or 12): name + one
    value per statement column + the calendar month of each column. */
export interface SellerUtilRow { name: string; months: number[]; monthCal: number[]; pcode: string }

/** Seller line name → closest Monarch GL. First keyword match wins. */
export const UTIL_EXPENSE_MAP: [RegExp, string][] = [
  [/electric/i, '6604'], [/gas/i, '6608'], [/water/i, '6622'], [/sewer|storm/i, '6614'],
  [/trash|garbage|waste/i, '6620'], [/phone|telephone|cell/i, '6618'],
  [/internet|cable|wifi/i, '6619'],
];
export const UTIL_INCOME_MAP: [RegExp, string][] = [
  [/water/i, '5174'], [/sewer|storm/i, '5167'], [/trash|valet|garbage|waste/i, '5169'],
  [/gas/i, '5171'], [/electric|vacant/i, '5170'],
];
const UTIL_EXPENSE_FALLBACK = '6665'; // OTHER UTILITY
const UTIL_INCOME_FALLBACK = '5170';  // UTILITIES REIM

/** Utility model per Troy (2026-08-21): expense levels come from the seller's
    actual statements — each seller line lands on its closest Monarch GL at the
    same calendar month × (1+growth). Utility INCOME = recoveryPct × the PRIOR
    month's total utility billing (RUBS bills in arrears), distributed across
    income GLs by the seller's own income mix. recoveryPct null → derived from
    the seller's actual income/expense ratio. */
export function buildUtilityModel(
  rows: SellerUtilRow[], year: number, startMonth: number,
  opts: { growthPct?: number; recoveryPct?: number | null } = {}
): { expense: Record<string, Months>; income: Record<string, Months>; recoveryPct: number; expenseTotal: Months } {
  const growth = 1 + (opts.growthPct ?? 0.03);
  // seller values by calendar month (Jan..Dec), summed onto their Monarch GL
  const calByGl: Record<string, Months> = {};
  const incomeMixByGl: Record<string, number> = {};
  let sellerExpTotal = 0, sellerIncTotal = 0;
  for (const row of rows) {
    const isExp = row.pcode === '12';
    if (!isExp && row.pcode !== '4') continue;
    const map = isExp ? UTIL_EXPENSE_MAP : UTIL_INCOME_MAP;
    let gl = isExp ? UTIL_EXPENSE_FALLBACK : UTIL_INCOME_FALLBACK;
    for (const [re, code] of map) if (re.test(row.name)) { gl = code; break; }
    const cal = zero12();
    row.months.forEach((v, i) => { cal[(row.monthCal[i] || i + 1) - 1] += v || 0; });
    if (isExp) {
      if (!calByGl[gl]) calByGl[gl] = zero12();
      cal.forEach((v, i) => { calByGl[gl][i] = r2(calByGl[gl][i] + v); });
      sellerExpTotal += cal.reduce((a, b) => a + b, 0);
    } else {
      const tot = cal.reduce((a, b) => a + b, 0);
      incomeMixByGl[gl] = (incomeMixByGl[gl] || 0) + Math.abs(tot);
      sellerIncTotal += tot;
    }
  }
  const recoveryPct = opts.recoveryPct ?? (sellerExpTotal > 0 ? Math.round((sellerIncTotal / sellerExpTotal) * 10000) / 10000 : 0);

  // expense: ownership month i = seller's same calendar month × growth
  const expense: Record<string, Months> = {};
  const expenseTotal = zero12();
  const calTotal = zero12();
  for (const [gl, cal] of Object.entries(calByGl)) {
    expense[gl] = zero12();
    for (let i = 0; i < 12; i++) {
      const c = calMonthOf(startMonth, i) - 1;
      expense[gl][i] = r2(Math.max(0, cal[c]) * growth);
      expenseTotal[i] = r2(expenseTotal[i] + expense[gl][i]);
    }
    cal.forEach((v, i) => { calTotal[i] += Math.max(0, v); });
  }
  // income: recovery % of the PRIOR month's billing (month 0 recovers the
  // calendar month before the start, from seller actuals × growth)
  const incomeTot = zero12();
  const priorCal = ((startMonth - 2) + 12) % 12;
  incomeTot[0] = r2(recoveryPct * r2(calTotal[priorCal] * growth));
  for (let i = 1; i < 12; i++) incomeTot[i] = r2(recoveryPct * expenseTotal[i - 1]);
  const mixSum = Object.values(incomeMixByGl).reduce((a, b) => a + b, 0);
  const income: Record<string, Months> = {};
  const mixEntries = mixSum > 0 ? Object.entries(incomeMixByGl) : [[UTIL_INCOME_FALLBACK, 1]] as [string, number][];
  const mixTotal = mixSum > 0 ? mixSum : 1;
  for (const [gl, w] of mixEntries) {
    income[gl] = incomeTot.map((v) => r2((v * w) / mixTotal));
  }
  return { expense, income, recoveryPct, expenseTotal };
}

/* ---------------- other income from rent-roll charge codes ---------------- */

/** Rent-roll charge code → Monarch other-income GL (first match wins). */
export const CHARGE_GL_MAP: [RegExp, string][] = [
  [/pet/i, '5165'], [/garage|park/i, '5160'], [/storage/i, '5136'],
  [/corpfurn|furn/i, '5121'], [/mtm|month/i, '5150'], [/stlp|short/i, '5151'],
  // Yardi "Rent Roll with Lease Charges" utility-billing codes → utility income
  [/^ubtrash$|^trash$/i, '5169'], [/^ubutil$|^util$/i, '5170'], [/^subsidy$/i, '4996'],
];
/** Charge codes that are NOT recurring other income (base rent, deposits,
    one-time fees, employee/concession credits) — reported, never budgeted. */
export const CHARGE_SKIP = /^(rent|conc|emp|payroll|move-in|renewal|referral|appl|adminfee|trfr|pep)$/i;

/** charges: {PETRENT: monthly $, ...} → {gl: monthly $} for mapped codes. */
export function chargeGlMonthly(charges: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [code, v] of Object.entries(charges || {})) {
    if (!v || CHARGE_SKIP.test(code)) continue;
    for (const [re, gl] of CHARGE_GL_MAP) {
      if (re.test(code)) { out[gl] = r2((out[gl] || 0) + v); break; }
    }
  }
  return out;
}

/* ---------------- lease-level loss-to-lease burnoff ---------------- */

/** One lease off the unit-level rent roll: market rent, actual rent (the resident's 'rent' charge),
    lease end, and `s` = the unit's HAP / subsidy charge (the housing authority's share of the rent,
    budgeted on 4996). `s` is absent on rolls stored before 2026-11-11 (see withHap). */
export interface Lease { m: number; r: number; e?: string | null; s?: number }

/* HAP (Troy 2026-11-11, "a very critical issue with the way this is dealing with HAP rent"). On a
   HAP unit the roll's 'rent' charge is only the RESIDENT's share; the housing authority's share is a
   separate 'subsidy' charge that budgets on 4996 HAP VOUCHER RENT. So the unit's market − rent gap is
   mostly subsidy, not loss to lease. The per-lease model used to treat that whole gap as burnable:
   HAP units had the largest gaps, so they renewed FIRST and 75-100% of the subsidy "burned off" into
   rent — while 4996 still budgeted the same subsidy. Income was counted twice.
   Second pass, Troy 2026-11-11: "HAP + GPR should equal rent roll GPR. HAP should basically be treated
   as GPR/Rent. It should not be offset by LTL." So HAP is part of GPR: 4994 GPR = the rent roll's GPR
   less the HAP lines (4995/4996), and loss to lease is only market − resident rent − subsidy. */
export const HAP_CHARGE = /^(subsidy|hap|hud|voucher)/i;
/** The property's monthly HAP / subsidy charge total off the roll's charges. */
export function subsidyTotal(charges: Record<string, number> | null | undefined): number {
  return r2(Object.entries(charges || {}).reduce((a, [k, v]) => (HAP_CHARGE.test(k) ? a + (Number(v) || 0) : a), 0));
}
/** Leases with their HAP share. A roll stored with per-lease `s` is used as is. An older roll has only
    the property's subsidy total: it is laid on the leases whose rent is furthest below market (the HAP
    units), each up to its own gap. Returns what could not be placed (a fully-subsidized $0-rent unit was
    left off older rolls). */
export function withHap(leases: Lease[] | null | undefined, charges?: Record<string, number> | null): { leases: Lease[]; hap: number; estimated: boolean; unplaced: number } {
  const ls = (leases || []).map((l) => ({ ...l }));
  if (ls.some((l) => l.s != null)) return { leases: ls, hap: r2(ls.reduce((a, l) => a + (l.s || 0), 0)), estimated: false, unplaced: 0 };
  let left = subsidyTotal(charges);
  const total = left;
  if (!left) return { leases: ls, hap: 0, estimated: false, unplaced: 0 };
  const order = ls.map((l, i) => ({ i, ratio: l.m > 0 ? l.r / l.m : 1 })).filter((x) => x.ratio < 0.9).sort((a, b) => a.ratio - b.ratio);
  for (const { i } of order) {
    if (left <= 0) break;
    const gap = Math.max(0, ls[i].m - ls[i].r);
    const take = r2(Math.min(gap, left));
    if (take > 0) { ls[i].s = take; left = r2(left - take); }
  }
  return { leases: ls, hap: r2(total - left), estimated: true, unplaced: r2(left) };
}

/** A date string ('YYYY-MM-DD', 'M/D/YYYY', or anything Date parses) → a sortable
    y*10000+m*100+d key, null when unreadable. Year-month parsed directly: Date('YYYY-MM-DD')
    is UTC while the getters are local, which shifts month-firsts back a day. */
export function dateKey(v: string | null | undefined): number | null {
  if (!v) return null;
  const t = String(v).trim();
  const iso = t.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (iso) return +iso[1] * 10000 + +iso[2] * 100 + (+iso[3] || 1);
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (us) { let y = +us[3]; if (y < 100) y += 2000; return y * 10000 + +us[1] * 100 + +us[2]; }
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
/** A lease end → its month index relative to `startAbs` (year*12 + startMonth-1): negative =
    before the window, 0..11 inside, > 11 after; null when the date is unreadable. */
export function leaseEndIndex(e: string | null | undefined, startAbs: number): number | null {
  const k = dateKey(e);
  if (k == null) return null;
  const y = Math.floor(k / 10000), mo = Math.floor((k % 10000) / 100) - 1;
  return y * 12 + mo - startAbs;
}

/** Monthly LOSS/GAIN TO LEASE (signed, loss negative) from per-lease burnoff:
    a lease's LTL changes only in its turnover month — renewals burn
    `burnoffRenew` of their gap (default half), new move-ins burn `burnoffNew`
    (default all). Which expiring leases renew is chosen by `renewalPct`,
    weighted so the LARGEST-LTL leases renew first (deep discounts renew;
    GTL / low-LTL leases are likelier to leave). Leases already expired or
    month-to-month at the start turn over in month 0; leases ending after the
    window never burn inside it. */
export function ltlMonths(
  leases: Lease[], year: number, startMonth: number,
  opts: { renewalPct?: number; burnoffRenew?: number; burnoffNew?: number; asOf?: string | null } = {}
): Months {
  return ltlModel(leases, year, startMonth, opts).months;
}

/** The per-lease model behind ltlMonths, plus `openMarket[m]`: the market rent
    of the leases that have NOT yet reset (expired) by month m — the base that
    market-rent growth deepens the loss on (a unit that just renewed or turned
    is already at the new market). Leases already expired or month-to-month at
    the start are spread round-robin over the 12 months (largest gap first)
    instead of all resetting in month 0. With the roll's as-of date (`opts.asOf`)
    a lease ending BETWEEN the roll and the budget start is not month-to-month:
    it has already renewed or turned by month 0, so it resets there with the
    renewal mix (a 9/30 roll on a January budget carried two months of such
    leases as MTM, burning them off through the whole year). */
export function ltlModel(
  leases: Lease[], year: number, startMonth: number,
  opts: { renewalPct?: number; burnoffRenew?: number; burnoffNew?: number; asOf?: string | null; growth?: number[] | null;
    /** a TYPED first month (negative): the model starts there (Troy 2026-11-11: "if I manually adjust the
        first month of LTL, it flows through the rest of the months off of the new LTL") */
    month0?: number | null } = {}
): { months: Months; openMarket: Months; occupiedMarket: number; k?: number } {
  const want = opts.month0;
  if (want == null || !Number.isFinite(Number(want)) || !leases.length) return ltlModelCore(leases, year, startMonth, opts);
  // scale every lease's burnable gap by k (the HAP share is rent, never scaled), solving k on month 0
  const scaled = (k: number): Lease[] => leases.map((l) => { const s = Math.max(0, l.s || 0); return { ...l, r: (l.m || 0) - s - k * ((l.m || 0) - (l.r || 0) - s) }; });
  let k0 = 1, f0 = ltlModelCore(leases, year, startMonth, opts).months[0];
  if (!f0) return ltlModelCore(leases, year, startMonth, opts);
  let k1 = Number(want) / f0, res = ltlModelCore(scaled(k1), year, startMonth, opts);
  for (let pass = 0; pass < 6 && Math.abs(res.months[0] - Number(want)) > 0.5; pass++) {
    const f1 = res.months[0];
    const k2 = f1 !== f0 ? k1 + (Number(want) - f1) * (k1 - k0) / (f1 - f0) : k1 * (Number(want) / (f1 || 1));
    k0 = k1; f0 = f1; k1 = k2;
    res = ltlModelCore(scaled(k1), year, startMonth, opts);
  }
  return { ...res, k: Math.round(k1 * 10000) / 10000 };
}
function ltlModelCore(
  leases: Lease[], year: number, startMonth: number,
  opts: { renewalPct?: number; burnoffRenew?: number; burnoffNew?: number; asOf?: string | null;
    /** market-rent growth by month as a factor of month 0 (GPR[m] / GPR[0]); omitted = no growth.
        Each lease's gap is measured against the GROWN market, and a reset burns its share of
        that whole gap — so 0% burnoff keeps the gap, growth included (Troy 2026-11-09). */
    growth?: number[] | null } = {}
): { months: Months; openMarket: Months; occupiedMarket: number } {
  const renewalPct = opts.renewalPct ?? 0.7;
  const keepRenew = 1 - (opts.burnoffRenew ?? 0.5);
  const keepNew = 1 - (opts.burnoffNew ?? 1);
  const startAbs = year * 12 + (startMonth - 1);
  const asOfKey = dateKey(opts.asOf);
  const items = leases.map((l) => {
    let expM = -1; // -1 = no/invalid end date or already expired at the roll → month-to-month
    const idx = l.e ? leaseEndIndex(l.e, startAbs) : null;
    if (idx != null) {
      if (idx > 11) expM = 99;
      else if (idx >= 0) expM = idx;
      else if (asOfKey != null && (dateKey(l.e) ?? -1) >= asOfKey) expM = 0;   // turned between the roll and the start
    }
    // ltl = the BURNABLE gap (positive = loss to lease); the HAP share `s` is held outside it
    return { m: l.m || 0, r: l.r || 0, s: Math.max(0, l.s || 0), ltl: r2((l.m || 0) - (l.r || 0) - Math.max(0, l.s || 0)), expM };
  });
  const g = (m: number): number => { const v = Number(opts.growth?.[m]); return Number.isFinite(v) && v > 0 ? v : 1; };
  // month-to-month / already-expired: spread over months 0..10 so each re-prices inside the year
  const mtm = items.filter((it) => it.expM < 0).sort((a, b) => b.ltl - a.ltl);
  mtm.forEach((it, i) => { it.expM = i % 11; });
  const occupiedMarket = r2(items.reduce((a, it) => a + it.m, 0));
  const out = zero12();
  const open = zero12();
  /* MONTH 0 IS THE RENT ROLL (Troy 2026-11-11: "it should come from the damn rent roll"). A lease is
     re-priced the month AFTER it ends — it pays its current rent through its end month — so each month
     is read BEFORE that month's resets. Before this, every lease ending between the roll date and the
     start, every January expiration and the first MTM slot re-priced inside month 0, so CLND's January
     opened about a fifth below the roll's own loss to lease. */
  for (let m = 0; m < 12; m++) {
    // every lease's gap this month, against the market as it stands NOW: rent is fixed
    // between resets, so market growth deepens the gap on every lease — reset or not
    for (const it of items) it.ltl = r2(it.m * g(m) - it.r - it.s);
    // loss to lease is the burnable gap only: the HAP share is rent (4995/4996), carried out of GPR
    out[m] = r2(-items.reduce((a, it) => a + it.ltl, 0)) || 0;   // normalize -0
    open[m] = r2(items.reduce((a, it) => a + (it.expM >= m ? it.m : 0), 0));
    const expiring = items.filter((it) => it.expM === m);
    if (expiring.length) {
      // largest LTL renews first
      expiring.sort((a, b) => b.ltl - a.ltl);
      const nRenew = Math.round(renewalPct * expiring.length);
      // a reset burns its share of the WHOLE current gap (growth included) by re-pricing the
      // rent: 0% burnoff leaves the rent — and so the gap — exactly where it was
      // the new rent starts next month, so it is priced against next month's market (a January end
      // renews into the February step)
      const gn = g(Math.min(m + 1, 11));
      expiring.forEach((it, i) => { const gap = r2(it.m * gn - it.r - it.s); const kept = r2(gap * (i < nRenew ? keepRenew : keepNew)); it.r = it.m * gn - it.s - kept; });
    }
  }
  return { months: out, openMarket: open, occupiedMarket };
}

/** Slice the ownership-year plan into one CALENDAR year's Jan..Dec amounts.
    calYear must be inputs.year (first) or inputs.year+1 (second). */
export function calendarSlice(months: Months, year: number, startMonth: number, calYear: number): Months {
  const out = zero12();
  for (let i = 0; i < 12; i++) {
    if (calYearOf(year, startMonth, i) === calYear) out[calMonthOf(startMonth, i) - 1] = months[i];
  }
  return out;
}

/* ---------------- actualized months (closed month = posted actuals) ---------------- */

/** Troy's partial-month rule: once the first (partial) month of ownership has
    closed, that month's budget is re-uploaded 1:1 to what actually posted, so
    Yardi's variance reports stop comparing a full-month plan to a part-month
    of actuals. Stored on budgets.inputs.actuals keyed by CALENDAR month
    "YYYY-MM" so a closing month BEFORE the ownership window (close Aug 15,
    start Sep) is representable too — it never touches the 12 plan columns and
    only surfaces in the calendar-year CSV slice + review data. budget_lines
    always hold the pure plan; the overlay is applied on read/export. */
export interface ActualException { gl: string; name: string; amount: number; reason: string; to?: string }
export interface ActualizedMonth {
  period: string;                 // as printed on the report, e.g. "Aug 2026"
  book: string;                   // "Cash"
  source: string;                 // upload filename
  appliedAt: string;              // ISO timestamp
  appliedBy?: string;
  glMonths: Record<string, number>;   // upload-chart GL → posted amount (signed as posted)
  summary: { mirrored: number; remapped: ActualException[]; excluded: ActualException[]; unmapped: ActualException[]; subtotals: number };
}

/** Postings on accounts OUTSIDE the upload chart that belong on a chart line:
    a new acquisition's first-month rent posts to 5006 TENANT RENT (no
    GPR/LTL/vacancy split exists yet) → budget it on 4994 so net rental income
    equals what posted. */
export const ACTUAL_REMAP: Record<string, string> = { '5006': '4994' };

/** Chart sections whose postings are never mirrored: loan proceeds/principal
    (3080–3091) and depreciation/amortization. Neither is budgeted in the plan
    months, so mirroring them would CREATE variance instead of removing it. */
export const ACTUAL_EXCLUDED_SECTIONS: Record<string, string> = {
  principal: 'Loan proceeds / principal — financing, not budgeted',
  below_noi: 'Depreciation / amortization — non-cash, not budgeted',
};

export interface ActualRow { gl: string; name: string; amount: number }

export const actualKey = (calYear: number, calMonth: number): string => `${calYear}-${String(calMonth).padStart(2, '0')}`;
export const parseActualKey = (key: string): { calYear: number; calMonth: number } => {
  const [y, m] = String(key).split('-').map(Number);
  return { calYear: y, calMonth: m };
};

/** Ownership-month index of a calendar month, or -1 when it is outside the
    12-month window. */
export function ownershipIndexOf(year: number, startMonth: number, calYear: number, calMonth: number): number {
  for (let i = 0; i < 12; i++) if (calYearOf(year, startMonth, i) === calYear && calMonthOf(startMonth, i) === calMonth) return i;
  return -1;
}

const uploadableSet = (coaList: CoaAccount[]): Set<string> =>
  new Set(coaList.filter((a) => a.kind === 'detail' && a.csv_order != null).map((a) => a.code));

/** Posted actuals for ONE property/period → the upload-chart amounts to
    budget, plus everything deliberately not carried (shown to the user, never
    silently dropped). Pure — unit-tested against the real North Dakota Aug-26
    Cash comparison. */
export function actualizeFromComparison(coaList: CoaAccount[], rows: ActualRow[]): { glMonths: Record<string, number>; summary: ActualizedMonth['summary'] } {
  const coa = new Map(coaList.map((a) => [a.code, a]));
  const glMonths: Record<string, number> = {};
  const summary: ActualizedMonth['summary'] = { mirrored: 0, remapped: [], excluded: [], unmapped: [], subtotals: 0 };
  const add = (gl: string, v: number): void => { glMonths[gl] = r2((glMonths[gl] || 0) + v); };
  for (const row of rows) {
    const v = r2(Number(row.amount) || 0);
    if (!v) continue;
    const gl = String(row.gl);
    const ex = (reason: string, to?: string): ActualException => ({ gl, name: row.name, amount: v, reason, ...(to ? { to } : {}) });
    const to = ACTUAL_REMAP[gl];
    if (to) { add(to, v); summary.remapped.push(ex(`${gl} is not an upload-chart account — budgeted on ${to}`, to)); continue; }
    const a = coa.get(gl);
    if (a && a.kind === 'detail' && a.csv_order != null) {
      const why = ACTUAL_EXCLUDED_SECTIONS[a.section];
      if (why) { summary.excluded.push(ex(why)); continue; }
      add(gl, v); summary.mirrored++; continue;
    }
    if (a || /^(total|net |sub-total)/i.test(row.name)) { summary.subtotals++; continue; }   // report subtotal rows
    if (Number(gl) < 4000) { summary.excluded.push(ex('Balance-sheet / equity movement — not an operating budget line')); continue; }
    summary.unmapped.push(ex('Posted to an account outside the upload chart — review; add by hand if it belongs'));
  }
  return { glMonths, summary };
}

/** Write posted amounts into the given column of each upload-chart line (0
    where nothing posted); add a row for any posted GL the plan never had. */
function overlayColumns(lines: BudgetLine[], coaList: CoaAccount[], cols: { i: number; glMonths: Record<string, number> }[]): BudgetLine[] {
  const uploadable = uploadableSet(coaList);
  const seen = new Set<string>();
  const out = lines.map((l) => {
    seen.add(l.gl_code);
    if (!uploadable.has(l.gl_code)) return l;
    const months = [...l.months] as Months;
    for (const c of cols) months[c.i] = r2(c.glMonths[l.gl_code] || 0);
    return { ...l, months };
  });
  for (const c of cols) {
    for (const [gl, v] of Object.entries(c.glMonths)) {
      if (!v || seen.has(gl) || !uploadable.has(gl)) continue;
      seen.add(gl);
      const months = zero12();
      for (const c2 of cols) months[c2.i] = r2(c2.glMonths[gl] || 0);
      out.push({ gl_code: gl, months, driver: { method: 'zero' }, override: false, note: '' });
    }
  }
  return out;
}

/** Read/export overlay: every actualized month INSIDE the ownership window
    replaces that column of the plan. Plan lines are never mutated, so the
    other months stay live on their formulas and the locked month reads as
    honest tie-out variance. Returns the same array when nothing applies. */
export function applyActuals(lines: BudgetLine[], coaList: CoaAccount[], actuals: Record<string, ActualizedMonth> | null | undefined, year: number, startMonth: number): BudgetLine[] {
  const cols: { i: number; glMonths: Record<string, number> }[] = [];
  for (const [key, a] of Object.entries(actuals || {})) {
    const { calYear, calMonth } = parseActualKey(key);
    const i = ownershipIndexOf(year, startMonth, calYear, calMonth);
    if (i >= 0) cols.push({ i, glMonths: a.glMonths || {} });
  }
  return cols.length ? overlayColumns(lines, coaList, cols) : lines;
}

/** Calendar-year CSV slice: a PRE-START actualized month (the partial closing
    month, before the ownership window) is injected into its calendar column. */
export function injectPreStartActuals(sliced: BudgetLine[], coaList: CoaAccount[], actuals: Record<string, ActualizedMonth> | null | undefined, year: number, startMonth: number, calYear: number): BudgetLine[] {
  const cols: { i: number; glMonths: Record<string, number> }[] = [];
  for (const [key, a] of Object.entries(actuals || {})) {
    const { calYear: cy, calMonth } = parseActualKey(key);
    if (cy !== calYear || ownershipIndexOf(year, startMonth, cy, calMonth) >= 0) continue;
    cols.push({ i: calMonth - 1, glMonths: a.glMonths || {} });
  }
  return cols.length ? overlayColumns(sliced, coaList, cols) : sliced;
}

export const PCODES = ['1', 'loss', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14'] as const;
export const PCODE_LABELS: Record<string, string> = {
  '1': 'Gross Potential Rent', loss: 'Loss to Lease', '2': 'Concessions',
  '3': 'Rental Loss (Vacancy etc.)', '4': 'Utility Income', '5': 'Other Income',
  '6': 'Insurance', '7': 'Management Fee', '8': 'RE & PP Taxes',
  '9': 'Admin & Accounting', '10': 'Payroll & Benefits', '11': 'Marketing',
  '12': 'Utilities', '13': 'Repairs & Maintenance', '14': 'Rehab / Reserves',
};
export const INCOME_PCODES = new Set(['1', 'loss', '2', '3', '4', '5']);

/* When a comp set has no usable weights for a category, everything lands on
   one sensible default GL instead of vanishing. */
export const CATEGORY_FALLBACK_GL: Record<string, string> = {
  '2': '5024', '3': '5035', '4': '5170', '5': '5130', '6': '6108', '8': '6116',
  '9': '6365', '10': '6402', '11': '6501', '12': '6620', '13': '6765', '14': '7002',
};

/* Categories whose monthly spread comes from seller-T12 actuals when a T12 is
   linked. 13 (R&M) and 14 (rehab) are deliberately excluded: they mix lines
   with opposite seasonality (snow vs turnover), so per-GL curves stay smarter
   than the category's blended actual shape. */
export const T12_SHAPE_PCODES = new Set(['4', '5', '6', '8', '9', '10', '11', '12']);

export interface T12Row { gl: string; name: string; months: number[]; total: number }

/** Per-category monthly weights (calendar order, Jan..Dec) from seller-T12
    actuals. glToPcode comes from the UW book's coded T12 panel. */
/** Does a 12-month weight cycle look like NON-ACCRUAL billing rather than
    seasonality? Missing months, >3× median spikes, or >2.5× adjacent
    whipsaws (cyclical — Dec↔Jan are adjacent in a calendar shape). */
export function shapeSmells(w: number[]): boolean {
  const nz = w.filter((v) => v);
  if (nz.length < 3) return false;
  if (w.some((v) => !v)) return true;
  const abs = nz.map(Math.abs).sort((a, b) => a - b);
  const med = abs[Math.floor(abs.length / 2)];
  if (med > 0 && abs[abs.length - 1] > 3 * med) return true;
  for (let i = 0; i < 12; i++) {
    const a = Math.abs(w[i]), b = Math.abs(w[(i + 1) % 12]);
    if (a && b && Math.max(a, b) / Math.min(a, b) > 2.5) return true;
  }
  return false;
}

/** NO MONTH AGAINST THE LINE'S SIGN (Troy 2026-11-10: "We can not be budgeting negative numbers").
    History carries credit months (a refund, a reversed accrual, a reclass); copied forward they
    budget a negative expense. Months on the wrong side of `sign` are set to zero and the other
    months are scaled so the line's total is unchanged; a line whose whole total is on the wrong
    side is not budgeted at all. `mult` keeps a line's MROUND. Returns how many months were folded. */
export function foldCredits(months: Months, sign: 1 | -1, mult = 0): { months: Months; folded: number } {
  const bad = months.filter((v) => v * sign < 0).length;
  if (!bad) return { months, folded: 0 };
  const tot = sum(months);
  if (tot * sign <= 0) return { months: zero12(), folded: bad };
  const keep = months.map((v) => (v * sign > 0 ? v : 0));
  const k = tot / sum(keep as Months);
  const out = (mult ? mroundKeep(keep.map((v) => v * k), mult) : keep.map((v) => r2(v * k))) as Months;
  if (!mult) {
    const d = r2(tot - sum(out));
    if (d) { let bi = 0; out.forEach((v, i) => { if (Math.abs(v) > Math.abs(out[bi])) bi = i; }); out[bi] = r2(out[bi] + d); }
  }
  return { months: out, folded: bad };
}

/** Cyclical total-preserving 1-2-1 smoothing — melts a catch-up spike back
    into the low months around it. Repeats until the cycle stops smelling
    like missed bills (cap 8 passes); clean seasonal shapes pass through. */
export function smoothShape(w: Months): Months {
  let m = w.slice() as Months;
  for (let pass = 0; pass < 8 && shapeSmells(m); pass++) {
    m = m.map((_, i) => (2 * m[i] + m[(i + 11) % 12] + m[(i + 1) % 12]) / 4) as Months;
  }
  return m;
}

export function t12CategoryShapes(rows: T12Row[], monthCal: number[], glToPcode: Record<string, string>): Record<string, Months> {
  const acc: Record<string, Months> = {};
  for (const row of rows) {
    const p = glToPcode[row.gl];
    if (!p || !T12_SHAPE_PCODES.has(p)) continue;
    if (!acc[p]) acc[p] = zero12();
    row.months.forEach((v, i) => {
      const cal = (monthCal[i] || i + 1) - 1;
      acc[p][cal] += Math.abs(v);
    });
  }
  const out: Record<string, Months> = {};
  for (const [p, m] of Object.entries(acc)) {
    const tot = m.reduce((a, b) => a + b, 0);
    if (tot <= 0) continue;
    // sellers that don't accrue leave missing-bill dips and catch-up spikes
    // in the monthly actuals — as WEIGHTS those permanently distort every
    // dollar spread on the shape (e.g. utilities Aug 3.4% / Sep 12.4% put a
    // fake expense dip — an NOI spike — on the last ownership month)
    const smoothed = shapeSmells(m) ? smoothShape(m as Months) : m;
    out[p] = smoothed.map((v) => v / tot) as Months;
  }
  return out;
}

/* ---------------- seasonal spread curves (12 relative weights) ------------ */
/** The four wage GLs the payroll model / manual wage entries drive. */
export const WAGE_GLS = ['6402', '6404', '6405', '6407'];
/** a wage GL's position vacancy, 0-1 (inputs.positionVacancy); 0 when none is typed */
export function positionVacancyOf(inputs: { positionVacancy?: Record<string, number> } | null | undefined, gl: string): number {
  const v = Number(inputs?.positionVacancy?.[gl]);
  return Number.isFinite(v) && v > 0 ? Math.min(v, 1) : 0;
}

export const CURVES: Record<string, Months> = {
  flat:     [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  snow:     [2, 2, 1.5, 0.5, 0, 0, 0, 0, 0, 0.5, 1.5, 2],
  // flat-rate snow CONTRACT: equal monthly billing Nov 1 - Apr 30 (Riley Combs 2026-11-02: set
  // the 2027 curve to Nov-Apr; the Scherbenske bid bills six equal instalments). The weather-shaped
  // `snow` curve stays for supplies / ice melt (6818).
  snowContract: [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1],
  winter:   [2, 1.8, 1.3, 0.7, 0.4, 0.25, 0.2, 0.2, 0.35, 0.8, 1.5, 1.9], // winter-heavy with a year-round base (softer than snow, broader than heat)
  heat:     [1.8, 1.7, 1.4, 1, 0.6, 0.4, 0.3, 0.3, 0.5, 0.9, 1.4, 1.7],
  electric: [1.2, 1.1, 1, 0.9, 0.9, 1.1, 1.2, 1.2, 1, 0.9, 1, 1.1],
  summer:   [0.2, 0.2, 0.5, 1, 1.5, 1.8, 1.8, 1.7, 1.4, 1, 0.5, 0.4],
  turnover: [0.7, 0.7, 0.8, 0.9, 1.1, 1.3, 1.4, 1.4, 1.2, 1, 0.8, 0.7],
};

/* ---------------- small numeric helpers ---------------- */
export const zero12 = (): Months => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
export const r2 = (v: number): number => Math.round(v * 100) / 100;
export const sum = (m: Months): number => r2(m.reduce((a, b) => a + b, 0));
export const addM = (a: Months, b: Months): Months => a.map((v, i) => r2(v + b[i]));
export const daysInMonth = (year: number, m1: number): number => new Date(year, m1, 0).getDate();

/** Spread an annual amount across 12 months by weights, penny-exact (largest remainder). */
export function spreadMonthly(annual: number, weights: Months): Months {
  const wsum = weights.reduce((a, b) => a + b, 0);
  if (!wsum || !annual) return zero12();
  const cents = Math.round(annual * 100);
  const raw = weights.map((w) => (cents * w) / wsum);
  const base = raw.map(Math.floor);
  let rem = cents - base.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rem > 0; k = (k + 1) % 12, rem--) base[order[k].i] += 1;
  for (let k = 0; rem < 0; k = (k + 1) % 12, rem++) base[order[11 - k].i] -= 1;
  return base.map((c) => c / 100);
}

/** Split a total across items by weight, penny-exact. Returns amount per item key. */
export function allocateWeighted(total: number, items: { key: string; weight: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  const ws = items.map((it) => Math.max(0, it.weight));
  const wsum = ws.reduce((a, b) => a + b, 0);
  if (!items.length) return out;
  if (!wsum) { items.forEach((it) => (out[it.key] = 0)); return out; }
  const cents = Math.round(total * 100);
  const raw = ws.map((w) => (cents * w) / wsum);
  const base = raw.map(Math.floor);
  let rem = cents - base.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rem > 0; k = (k + 1) % items.length, rem--) base[order[k].i] += 1;
  for (let k = 0; rem < 0; k = (k + 1) % items.length, rem++) base[order[items.length - 1 - k].i] -= 1;
  items.forEach((it, i) => (out[it.key] = base[i] / 100));
  return out;
}

/* ============================================================================
   ROLLUP — compute every Monarch total row from detail lines.
   Section math mirrors FHNDBudget / the Yardi ysi_cf tree exactly.
   ========================================================================== */
const inRange = (code: string, lo: number, hi: number): boolean => {
  const n = parseInt(code, 10);
  return Number.isFinite(n) && n >= lo && n <= hi;
};

export function rollup(lines: Map<string, Months>): Map<string, Months> {
  const t = new Map<string, Months>();
  const sumRange = (lo: number, hi: number): Months => {
    let acc = zero12();
    for (const [code, m] of lines) if (inRange(code, lo, hi)) acc = addM(acc, m);
    return acc;
  };
  const g = (c: string): Months => t.get(c) || zero12();
  const subM = (a: Months, b: Months): Months => a.map((v, i) => r2(v - b[i]));

  // Ranges start just past each section's header code — header rows can never
  // carry amounts (the FHND workbook had values typed on 5100/7000 header rows;
  // Yardi's own section totals exclude them).
  t.set('5004', sumRange(4994, 5003));
  t.set('5029', sumRange(5018, 5028));
  t.set('5049', sumRange(5031, 5048));
  t.set('5070', addM(addM(g('5004'), g('5029')), g('5049')));
  t.set('5190', sumRange(5101, 5189));
  t.set('5500', addM(g('5070'), g('5190')));
  t.set('6170', sumRange(6101, 6169));
  t.set('6370', sumRange(6301, 6369));
  t.set('6399', sumRange(6374, 6398));
  t.set('6470', sumRange(6401, 6469));
  t.set('6570', sumRange(6501, 6569));
  t.set('6670', sumRange(6601, 6669));
  t.set('6770', sumRange(6701, 6769));
  t.set('6870', sumRange(6801, 6869));
  t.set('6970', sumRange(6901, 6969));
  t.set('7070', sumRange(7001, 7069));
  t.set('7098', addM(addM(g('6770'), g('6870')), addM(g('6970'), g('7070'))));
  t.set('7099', [g('6170'), g('6370'), g('6399'), g('6470'), g('6570'), g('6670'), g('7098')].reduce(addM, zero12()));
  t.set('7279', g('7099'));
  t.set('7280', subM(g('5500'), g('7279')));
  t.set('7315', sumRange(7300, 7314));
  t.set('7500', sumRange(7321, 7499));
  t.set('8200', subM(subM(g('7280'), g('7315')), g('7500')));
  t.set('8602', sumRange(8500, 8601));
  t.set('8950', sumRange(8901, 8949));
  t.set('9000', subM(subM(g('8200'), g('8602')), g('8950')));
  return t;
}

export interface Kpis {
  income: number; expense: number; noi: number; interest: number; sp: number;
  principal: number; cashFlow: number; coc: number | null; cocAfterSP: number | null;
  /** a companion's NOI counted in cash on cash (TPNDC on TPND); the property's own cash flow leaves it out */
  companionNoi: number;
  monthly: { income: Months; expense: Months; noi: Months; cashFlow: Months };
}

export function kpis(lines: Map<string, Months>, capital: number, companionNoi = 0): Kpis {
  const t = rollup(lines);
  const g = (c: string): Months => t.get(c) || zero12();
  let principal = zero12();
  for (const [code, m] of lines) if (inRange(code, 3080, 3091)) principal = addM(principal, m);
  const principalAbs = Math.abs(sum(principal));
  const noi = sum(g('7280'));
  const interest = sum(g('7315'));
  const sp = sum(g('7500'));
  const cashFlow = r2(noi - interest - principalAbs);
  const cfM = g('7280').map((v, i) => r2(v - g('7315')[i] - Math.abs(principal[i])));
  return {
    income: sum(g('5500')), expense: sum(g('7279')), noi, interest, sp,
    principal: principalAbs, cashFlow, companionNoi: r2(companionNoi || 0),
    coc: capital ? r2(((cashFlow + (companionNoi || 0)) / capital) * 10000) / 10000 : null,
    cocAfterSP: capital ? r2(((cashFlow + (companionNoi || 0) - sp) / capital) * 10000) / 10000 : null,
    monthly: { income: g('5500'), expense: g('7279'), noi: g('7280'), cashFlow: cfM },
  };
}

/* ============================================================================
   TIE-OUT — budget rolled to P-code categories vs the UW snapshot.
   ========================================================================== */
export interface UwSnapshotData {
  sheetName?: string;
  units: number;
  y1: Record<string, number>;            // pcode → Year-1 $ (contra negative)
  years?: Record<string, Record<string, number>>; // y2..y6
  egi: number; toe: number; noi: number;
  assumptions: Record<string, number | string>;
  unitMix?: { plan: string; units: number; sqft: number; street: number }[];
  t12?: { gl: string; name: string; total: number; pcode: string }[];
  /** how each category was underwritten, by pcode: Year 1 and Year 2 basis (per unit, % of GPR / EGI, % increase,
      an estimate) and the seller T12 the UW started from (Troy 2026-11-12). Older uploads lack it. */
  basis?: Record<string, { y1?: UwBasis; y2?: UwBasis; t12?: number }>;
  /** the pro forma's returns by year (y1..y6): debt service, cash flow, cash-on-cash (Troy 2026-11-12). Older uploads lack it. */
  returns?: { debt?: Record<string, number>; cashFlow?: Record<string, number>; coc?: Record<string, number> };
}
export type UwBasis = { kind: 'perUnit' | 'pctGpr' | 'pctEgi' | 'increase'; value: number } | { kind: 'estimate'; note: string };

export interface TieoutRow { pcode: string; label: string; budget: number; uw: number; variance: number; pct: number | null; }
export interface Tieout { rows: TieoutRow[]; egi: TieoutRow; toe: TieoutRow; noi: TieoutRow; }

export function categoryTotals(lines: BudgetLine[], coa: Map<string, CoaAccount>): Record<string, number> {
  const cat: Record<string, number> = {};
  for (const ln of lines) {
    const acc = coa.get(ln.gl_code);
    if (!acc || acc.kind !== 'detail' || !acc.pcode) continue;
    cat[acc.pcode] = r2((cat[acc.pcode] || 0) + sum(ln.months));
  }
  return cat;
}

export function computeTieout(lines: BudgetLine[], coa: Map<string, CoaAccount>, uw: UwSnapshotData | null): Tieout {
  const cat = categoryTotals(lines, coa);
  const rows: TieoutRow[] = PCODES.map((p) => {
    const budget = cat[p] || 0;
    const uwVal = uw ? (uw.y1[p] || 0) : 0;
    const variance = r2(budget - uwVal);
    return { pcode: p, label: PCODE_LABELS[p], budget, uw: uwVal, variance, pct: uwVal ? r2((variance / Math.abs(uwVal)) * 10000) / 10000 : null };
  });
  const pick = (ps: string[]) => ps.reduce((a, p) => r2(a + (cat[p] || 0)), 0);
  const pickUw = (ps: string[]) => (uw ? ps.reduce((a, p) => r2(a + (uw.y1[p] || 0)), 0) : 0);
  const mk = (label: string, budget: number, uwVal: number): TieoutRow => ({ pcode: label, label, budget, uw: uwVal, variance: r2(budget - uwVal), pct: uwVal ? r2(((budget - uwVal) / Math.abs(uwVal)) * 10000) / 10000 : null });
  const incomeP = ['1', 'loss', '2', '3', '4', '5'];
  const expenseP = ['6', '7', '8', '9', '10', '11', '12', '13', '14'];
  const egi = mk('Effective Gross Income', pick(incomeP), uw ? uw.egi : 0);
  const toe = mk('Total Operating Expenses', pick(expenseP), uw ? uw.toe : 0);
  const noi = mk('Net Operating Income', r2(egi.budget - toe.budget), uw ? uw.noi : 0);
  return { rows, egi, toe, noi };
}

/* ============================================================================
   GENERATION — build all detail lines from inputs + UW + comp weights.
   ========================================================================== */
export interface CompWeights {
  /** gl code → SIGNED annual $ across the comp set (weights take abs of this). */
  byGl: Record<string, number>;
  /** gl code → normalized monthly weights (12 Month Budget uploads only). */
  glShapes?: Record<string, Months>;
  /** total units across the comp set — enables the per-unit basis. */
  units?: number;
}

/** Default inputs derived from a UW snapshot (+ rent roll when available). */
export function defaultInputs(year: number, uw: UwSnapshotData, rent: { marketMonthly: number; inPlaceMonthly: number } | null): BudgetInputs {
  const gpr1 = uw.y1['1'] || 0;
  const pctOf = (p: string) => (gpr1 ? Math.abs(uw.y1[p] || 0) / gpr1 : 0);
  const baseMonthly = rent ? rent.marketMonthly : r2(gpr1 / 12);
  const startLtl = rent ? -Math.max(0, r2(rent.marketMonthly - rent.inPlaceMonthly)) : -r2((Math.abs(uw.y1['loss'] || 0)) / 12);
  const ltlDefaults = { mode: 'leases' as const, renewalPct: 0.7, burnoffRenew: 0.5, burnoffNew: 1 };
  // financing from the UW book: loan + rate drive interest. Capital = the Fee
  // Breakdown's per-property "capital to close" (incl. closing costs and
  // immediate needs) when the book has it; the price−loan LTV estimate is
  // only the fallback.
  const loan = Number(uw.assumptions['loanAmount']) || 0;
  const rate = Number(uw.assumptions['interestRate']) || 0.06;
  const ltv = Number(uw.assumptions['ltv']) || 0;
  const capital = Number(uw.assumptions['capitalToClose']) || (loan && ltv ? r2(loan / ltv - loan) : 0);
  const vac = Number(uw.assumptions['vacancyPct']) || 0.05;
  const uwAbs: Partial<Record<string, number>> = {};
  for (const p of ['4', '5', '6', '8', '9', '10', '11', '12', '13', '14']) uwAbs[p] = r2(uw.y1[p] || 0);
  const egi = uw.egi || 1;
  return {
    // tieIncome defaults OFF: LTL is purely mechanical (rent-roll burnoff) and
    // income variance stays visible until Troy places it via the chooser
    year, units: uw.units, capital, loan, rate, startMonth: 1, tieNoi: true, tieIncome: false,
    gpr: { baseMonthly, growthPct: zero12() },
    ltl: { ...ltlDefaults, startMonthly: startLtl, targetPct: pctOf('loss'), rampMonths: 12 },
    vacancyPct: Array(12).fill(vac) as Months,
    concessionPct: pctOf('2'),
    rentalLossPct: pctOf('3'),
    mgmtPct: (uw.y1['7'] || 0) / egi,
    utilities: { source: 'seller', growthPct: 0.03, recoveryPct: null },
    uwAbs,
  };
}

/** Weights for detail GLs of one category, from a comp set (abs $), with fallback.
    Inactive GLs are excluded — deactivating a GL (Settings) removes its comp
    weight from the spread, e.g. the Minot comps' $1.07M COMMERCIAL RENT (5118)
    that subject properties without commercial space must never inherit. */
function categoryItems(pcode: string, coa: CoaAccount[], comps: CompWeights | null, exclude?: Set<string>): { key: string; weight: number }[] {
  const members = coa.filter((a) => a.kind === 'detail' && a.pcode === pcode && a.csv_order != null && a.active !== false && !(exclude?.has(a.code)));
  // byGl is signed — weights are magnitudes
  let items = members.map((a) => ({ key: a.code, weight: comps ? Math.abs(comps.byGl[a.code] || 0) : 0 }));
  if (!items.some((it) => it.weight > 0)) {
    const fb = CATEGORY_FALLBACK_GL[pcode];
    items = members.map((a) => ({ key: a.code, weight: a.code === fb ? 1 : 0 }));
    if (!items.some((it) => it.weight > 0) && items.length) items[0].weight = 1;
  }
  return items;
}

export function generateLines(coaList: CoaAccount[], inputs: BudgetInputs, uw: UwSnapshotData | null, comps: CompWeights | null, catShapes?: Record<string, Months> | null, payrollWages?: Record<string, number> | null, leases?: Lease[] | null, sellerUtil?: SellerUtilRow[] | null, charges?: Record<string, number> | null, rollAsOf?: string | null): BudgetLine[] {
  /* THE 12 MONTHS ARE THE OWNERSHIP YEAR (UW Year 1): index 0 = the start
     month of inputs.year, wrapping into the next calendar year. Seasonal
     calendar shapes are rotated into ownership order. The whole window ties
     to UW Y1 in full — no proration, ever. */
  const lines = new Map<string, BudgetLine>();
  const mk = (gl: string, months: Months, driver: Driver, note = ''): void => {
    lines.set(gl, { gl_code: gl, months: months.map(r2), driver, override: false, note });
  };
  // start every uploadable detail GL at zero/manual
  for (const a of coaList) if (a.kind === 'detail') mk(a.code, zero12(), { method: 'manual' });

  const startMonth = inputs.startMonth || 1;

  /* ---- income ---- */
  const gpr = zero12();
  let cum = inputs.gpr.baseMonthly;
  for (let i = 0; i < 12; i++) {
    cum = i === 0 ? inputs.gpr.baseMonthly * (1 + (inputs.gpr.growthPct[0] || 0)) : cum * (1 + (inputs.gpr.growthPct[i] || 0));
    gpr[i] = r2(cum);
  }
  // HAP is part of the rent roll's GPR: 4994 carries the rest, 4996 the HAP charge (below), so
  // 4994 + 4996 = the rent roll GPR (Troy 2026-11-11)
  const hapMo = r2((charges ? chargeGlMonthly(charges) : {})['4996'] || 0);
  if (hapMo) for (let i = 0; i < 12; i++) gpr[i] = r2(gpr[i] - hapMo);
  mk('4994', gpr, { method: 'gpr', ...(hapMo ? { hap: hapMo } : {}) } as any);

  const gprAnnual = sum(gpr);

  // Loss to lease is ALWAYS rent-roll anchored: per-lease burnoff when a
  // unit-level roll is linked; otherwise a uniform-expiry burnoff of the
  // actual market-vs-in-place gap (1/12 of leases turn each month, renewals
  // burn burnoffRenew, move-ins burn burnoffNew). 'ramp' keeps the legacy
  // linear ramp to a % of GPR.
  if (inputs.ltl.mode !== 'ramp' && leases && leases.length) {
    mk('5003', ltlMonths(withHap(leases, charges).leases, inputs.year, startMonth, { ...inputs.ltl, asOf: rollAsOf }), { method: 'ltl' });
  } else if (inputs.ltl.mode !== 'ramp') {
    const rp = inputs.ltl.renewalPct ?? 0.7;
    const blend = rp * (inputs.ltl.burnoffRenew ?? 0.5) + (1 - rp) * (inputs.ltl.burnoffNew ?? 1);
    const g0 = Math.abs(inputs.ltl.startMonthly || 0);   // starting gap from the rent roll
    const ltl = zero12();
    for (let i = 0; i < 12; i++) ltl[i] = -r2(Math.max(0, g0 * (1 - (blend * (i + 1)) / 12)));
    mk('5003', ltl, { method: 'ltl' });
  } else {
    const ltl = zero12();
    for (let i = 0; i < 12; i++) {
      const t = inputs.ltl.rampMonths > 1 ? Math.min(1, i / (inputs.ltl.rampMonths - 1)) : 1;
      const target = -inputs.ltl.targetPct * gpr[i];
      ltl[i] = r2(inputs.ltl.startMonthly + (target - inputs.ltl.startMonthly) * t);
    }
    mk('5003', ltl, { method: 'ltl' });
  }

  // Concessions: UW % of budget GPR, split across cat-2 GLs by comp weights
  const concTotal = -r2(inputs.concessionPct * gprAnnual);
  const concAlloc = allocateWeighted(concTotal, categoryItems('2', coaList, comps));
  for (const [gl, amt] of Object.entries(concAlloc)) {
    if (!amt) continue;
    mk(gl, spreadMonthly(amt, gpr.map((v) => (v > 0 ? v : 0))), { method: 'catShare', pcode: '2', share: concTotal ? amt / concTotal : 0 });
  }

  // Rental loss: vacancy is its own driver; the rest of the UW cat-3 % goes to bad debt GLs
  const vac = gpr.map((v, i) => -r2((inputs.vacancyPct[i] || 0) * v));
  mk('5031', vac, { method: 'vacancy' });
  const cat3Total = -r2(inputs.rentalLossPct * gprAnnual);
  const rest3 = r2(cat3Total - sum(vac));
  if (rest3 < 0) {
    const items = categoryItems('3', coaList, comps).filter((it) => it.key !== '5031');
    const alloc = allocateWeighted(rest3, items);
    for (const [gl, amt] of Object.entries(alloc)) {
      if (!amt) continue;
      mk(gl, spreadMonthly(amt, gpr.map((v) => (v > 0 ? v : 0))), { method: 'catShare', pcode: '3', share: rest3 ? amt / rest3 : 0 });
    }
  }

  /* ---- absolute categories (income 4 & 5, expenses 6, 8..14 minus specials) ----
     Basis per category: 'uw' = hard tie to the UW total, comp-weighted across GLs;
     'perUnit' = each GL at comp $/unit × subject units (UW becomes a variance). */
  const curveOf = (a: CoaAccount): Months => CURVES[a.curve || 'flat'] || CURVES.flat;
  const coaByCode = new Map(coaList.map((a) => [a.code, a]));
  // shapes are Jan-Dec calendar arrays → rotate into ownership-month order
  const shapeFor = (gl: string, p: string): Months => {
    const glShape = comps?.glShapes?.[gl];
    if (glShape && glShape.some((v) => v > 0)) return rotate12(glShape, startMonth);
    if (catShapes && T12_SHAPE_PCODES.has(p) && catShapes[p]) return rotate12(catShapes[p], startMonth);
    return rotate12(curveOf(coaByCode.get(gl)!), startMonth);
  };

  // Payroll model (category 10 only): wage GLs come straight from the regional
  // payroll model's property-level aggregates; the rest of the category (taxes,
  // benefits, fees) still follows the basis. Wage $ never comes from comps/UW.
  const modelWageGls = new Set(Object.keys(payrollWages || {}));
  let wagesTotal = 0;
  if (payrollWages) {
    // wages step up by payrollRaisePct from MARCH onward (Monarch raise month) —
    // the model carries current-rate annualized wages
    const raise = 1 + (inputs.payrollRaisePct ?? 0.035);
    const iMarch = (3 - startMonth + 12) % 12;   // ownership index of March
    for (const [gl, annual] of Object.entries(payrollWages)) {
      if (!annual) continue;
      const base = spreadMonthly(r2(annual), rotate12((comps?.glShapes?.[gl]) || CURVES.flat, startMonth));
      const pv = positionVacancyOf(inputs, gl);
      const months = base.map((v, i) => r2((i >= iMarch ? r2(v * raise) : v) * (1 - pv))) as Months;
      wagesTotal = r2(wagesTotal + sum(months));
      mk(gl, months, { method: 'payrollModel', ...(pv ? { posVac: pv } : {}) } as any);
    }
  }

  /* Payroll benefits/bonuses (Troy's rule): every non-wage cat-10 GL follows
     Minot's ratio to wages — (comp GL $ / comp wage $) × subject wage total.
     Cat 10 is therefore NOT UW-tied when a payroll model + comps are linked;
     the NOI tie (below) absorbs the difference. */
  let cat10Done = false;
  if (payrollWages && comps) {
    const compWages = WAGE_GLS.reduce((a, g) => a + Math.abs(comps.byGl[g] || 0), 0);
    if (compWages > 0) {
      cat10Done = true;
      const members = coaList.filter((a) => a.kind === 'detail' && a.pcode === '10' && a.csv_order != null && !modelWageGls.has(a.code));
      for (const a of members) {
        const ratio = Math.abs(comps.byGl[a.code] || 0) / compWages;
        const annual = r2(ratio * wagesTotal);
        if (!annual) continue;
        mk(a.code, spreadMonthly(annual, shapeFor(a.code, '10')), { method: 'burdenRatio', ratio: Math.round(ratio * 100000) / 100000 } as any);
      }
    }
  }

  /* Utilities (Troy 2026-08-21): expense levels from the seller statements,
     each seller line on its closest Monarch GL; utility income = recovery % of
     the PRIOR month's billing. Cats 4 & 12 skip the UW allocation when active
     (UW stays visible as tie-out variance; the NOI tie absorbs). */
  let utilDone = false;
  if (inputs.utilities?.source !== 'uw' && sellerUtil && sellerUtil.length) {
    const model = buildUtilityModel(sellerUtil, inputs.year, startMonth, {
      growthPct: inputs.utilities?.growthPct ?? 0.03,
      recoveryPct: inputs.utilities?.recoveryPct ?? null,
    });
    if (Object.keys(model.expense).length) {
      utilDone = true;
      for (const [gl, months] of Object.entries(model.expense)) {
        if (coaByCode.has(gl)) mk(gl, months, { method: 'sellerUtil' } as any);
      }
      for (const [gl, months] of Object.entries(model.income)) {
        if (coaByCode.has(gl)) mk(gl, months, { method: 'recovery', pct: model.recoveryPct } as any);
      }
    }
  }

  /* Other income from actual rent-roll charges (pet rent, garage, parking,
     storage…): those GLs take charge × 12; the rest of cat 5 still follows
     its basis on the remaining target. */
  const chargeGls = charges ? chargeGlMonthly(charges) : {};
  let chargesTotal = 0;
  for (const [gl, monthly] of Object.entries(chargeGls)) {
    if (!coaByCode.has(gl)) continue;
    chargesTotal = r2(chargesTotal + monthly * 12);
    mk(gl, Array(12).fill(r2(monthly)) as Months, { method: 'charges', codes: gl } as any);
  }
  const chargeGlSet = new Set(Object.keys(chargeGls));

  for (const p of ['4', '5', '6', '8', '9', '10', '11', '12', '13', '14']) {
    if (p === '10' && cat10Done) continue;
    if ((p === '4' || p === '12') && utilDone) continue;
    const skipGls = p === '10' ? modelWageGls : p === '5' ? chargeGlSet : new Set<string>();
    const basis = inputs.catBasis?.[p] === 'perUnit' && comps?.units && inputs.units ? 'perUnit' : 'uw';
    if (basis === 'perUnit') {
      const members = coaList.filter((a) => a.kind === 'detail' && a.pcode === p && a.csv_order != null && !skipGls.has(a.code));
      for (const a of members) {
        const compVal = comps!.byGl[a.code] || 0;
        if (!compVal) continue;
        const annual = r2((compVal / comps!.units!) * inputs.units);
        if (!annual) continue;
        mk(a.code, spreadMonthly(annual, shapeFor(a.code, p)),
          { method: 'perUnitComp', pcode: p, perUnit: r2(compVal / comps!.units!) } as any);
      }
      continue;
    }
    let target = r2(inputs.uwAbs[p] || 0);
    if (p === '10' && payrollWages) target = Math.max(0, r2(target - wagesTotal)); // remainder after model wages
    if (p === '5' && chargesTotal) target = Math.max(0, r2(target - chargesTotal)); // remainder after charge-driven GLs
    if (!target) continue;
    const items = categoryItems(p, coaList, comps, skipGls);
    const alloc = allocateWeighted(target, items);
    for (const [gl, amt] of Object.entries(alloc)) {
      if (!amt) continue;
      mk(gl, spreadMonthly(amt, shapeFor(gl, p)), { method: 'catShare', pcode: p, share: target ? amt / target : 0 });
    }
  }

  /* ---- management fee: % of total income, monthly ---- */
  const linesMonths = new Map<string, Months>();
  for (const [gl, ln] of lines) linesMonths.set(gl, ln.months);
  const totalIncome = rollup(linesMonths).get('5500') || zero12();
  mk('6112', totalIncome.map((v) => r2(v * inputs.mgmtPct)), { method: 'mgmtPct', pct: inputs.mgmtPct });

  /* ---- interest: loan × rate / 360 × days (ownership months, calendar-aware) ---- */
  if (inputs.loan && inputs.rate) {
    const int = zero12();
    for (let i = 0; i < 12; i++) {
      int[i] = r2((inputs.loan * inputs.rate / 360) * daysInMonth(calYearOf(inputs.year, startMonth, i), calMonthOf(startMonth, i)));
    }
    mk('7300', int, { method: 'interest', loan: inputs.loan, rate: inputs.rate });
  }

  return [...lines.values()];
}

/** Re-generate all non-overridden lines; keep overrides untouched.
    EXCEPTION: an inactive GL is dead — deactivating it (Settings) is the
    explicit instruction that it must carry nothing, so even an overridden
    inactive line regenerates to the fresh zero. */
export function regenerate(existing: BudgetLine[], coaList: CoaAccount[], inputs: BudgetInputs, uw: UwSnapshotData | null, comps: CompWeights | null, catShapes?: Record<string, Months> | null, payrollWages?: Record<string, number> | null, leases?: Lease[] | null, sellerUtil?: SellerUtilRow[] | null, charges?: Record<string, number> | null, rollAsOf?: string | null): BudgetLine[] {
  const effWages = overriddenWages(existing, payrollWages);
  return mergeFresh(existing, coaList, generateLines(coaList, withoutHandVacancy(existing, inputs), uw, comps, catShapes, effWages, leases, sellerUtil, charges, rollAsOf));
}

/** A wage line typed by hand is the wages Troy set: its position vacancy is not taken off again (its total reaches the
    engine through overriddenWages as the wages themselves, and the burden lines read it as typed). */
export function withoutHandVacancy<T extends { positionVacancy?: Record<string, number> }>(existing: BudgetLine[], inputs: T): T {
  const pv = inputs.positionVacancy;
  if (!pv) return inputs;
  const hand = new Set(existing.filter((l) => l.override && WAGE_GLS.includes(l.gl_code)).map((l) => l.gl_code));
  if (![...hand].some((gl) => pv[gl])) return inputs;
  return { ...inputs, positionVacancy: Object.fromEntries(Object.entries(pv).filter(([gl]) => !hand.has(gl))) };
}

/** MANUAL wage-line overrides feed the burden base: benefits/bonuses (ratio ×
    wage total) must follow the wages actually budgeted, not the model's stale
    number (Troy 2026-08-21). */
export function overriddenWages(existing: BudgetLine[], payrollWages?: Record<string, number> | null): Record<string, number> | null | undefined {
  let effWages = payrollWages;
  for (const gl of WAGE_GLS) {
    const old = existing.find((l) => l.gl_code === gl);
    if (old && old.override) effWages = { ...(effWages || {}), [gl]: r2(sum(old.months)) };
  }
  return effWages;
}

/** Merge freshly generated lines over the existing ones: overrides survive
    (unless the GL is inactive), notes and standing MROUNDs carry over. */
export function mergeFresh(existing: BudgetLine[], coaList: CoaAccount[], freshLines: BudgetLine[]): BudgetLine[] {
  const fresh = new Map(freshLines.map((l) => [l.gl_code, l]));
  const inactive = new Set(coaList.filter((a) => a.active === false).map((a) => a.code));
  const out: BudgetLine[] = [];
  const seen = new Set<string>();
  for (const old of existing) {
    seen.add(old.gl_code);
    if (old.override && !inactive.has(old.gl_code)) { out.push(old); continue; }
    const f = fresh.get(old.gl_code);
    out.push(f ? { ...f, note: old.note, round: old.round } : old);   // standing round survives
  }
  for (const [gl, f] of fresh) if (!seen.has(gl)) out.push(f);
  return out;
}

/** GLs that may absorb the income tie — contra-income lines by nature. */
export const INCOME_ABSORB_GLS = ['5003', '5031', '5035', '5036', '5040', '5020', '5021'];

/** Tie Total Income to UW Y1 EGI by adjusting ONE absorber line (Troy picks
    which — default loss-to-lease; vacancy, delinquency, write-offs and
    concessions are the alternatives). GPR stays anchored to the rent roll.
    When the absorber already has a modeled shape it is SCALED so the pattern
    survives; otherwise the gap is spread ∝ GPR. Skipped if it's overridden. */
export function tieIncomeToUw(lines: BudgetLine[], coa: Map<string, CoaAccount>, targetEgi: number, absorbGl = '5003'): BudgetLine[] {
  const line = lines.find((l) => l.gl_code === absorbGl);
  if (!line || line.override) return lines;
  const monthsMap = new Map(lines.map((l) => [l.gl_code, l.months]));
  const income = sum(rollup(monthsMap).get('5500') || zero12());
  const gap = r2(targetEgi - income);
  if (Math.abs(gap) < 0.01) return lines;
  let newMonths: Months | null = null;
  const cur = sum(line.months);
  const newSum = r2(cur + gap);
  if (cur !== 0 && cur * newSum > 0) {
    // proportional rescale keeps the line's monthly pattern
    const f = newSum / cur;
    newMonths = line.months.map((v) => r2(v * f));
    const drift = r2(newSum - sum(newMonths));
    if (drift !== 0) {
      let idx = 11;
      for (let i = 11; i >= 0; i--) if (newMonths[i] !== 0) { idx = i; break; }
      newMonths[idx] = r2(newMonths[idx] + drift);
    }
  } else {
    const gpr = lines.find((l) => l.gl_code === '4994')?.months || zero12();
    const weights = gpr.map((v) => Math.max(0, v));
    if (!weights.some((w) => w > 0)) return lines;
    const adj = spreadMonthly(gap, weights);
    newMonths = line.months.map((v, i) => r2(v + adj[i]));
  }
  // absorbers are contra-income lines — never let a tie fabricate positive
  // income on them; an unabsorbable remainder stays as visible variance
  newMonths = newMonths.map((v) => Math.min(0, v));
  return lines.map((l) => (l.gl_code === absorbGl ? { ...l, months: newMonths! } : l));
}

export const DEFAULT_NOI_FLEX = ['9', '11', '13', '14'];

/** Force NOI to equal the UW NOI exactly by scaling the non-overridden lines of
    the flex categories. Overrides and every other category stay untouched; the
    scaled flex total gets a penny-fix so the tie is exact. If the gap exceeds
    the whole flex pool, flex is floored at zero and a residual variance remains. */
/** Formula-driven override methods the NOI tie MAY scale when the user opts
    in — manual cells, typed totals, zeros and linked lines are never touched. */
export const TIE_SCALABLE_FORMULAS = new Set(['wavg', 't3avg', 'sellerLine', 'perUnitComp', 't12curve', 'smooth']);

export function tieNoiToUw(lines: BudgetLine[], coa: Map<string, CoaAccount>, uwNoi: number, flexPcodes: string[] = DEFAULT_NOI_FLEX, includeFormulas = false): BudgetLine[] {
  const monthsMap = new Map(lines.map((l) => [l.gl_code, l.months]));
  const noi = sum(rollup(monthsMap).get('7280') || zero12());
  const gap = r2(uwNoi - noi);            // positive → lower expenses to raise NOI
  if (Math.abs(gap) < 0.01) return lines;
  const flex = lines.filter((l) => {
    const a = coa.get(l.gl_code);
    if (!(a?.kind === 'detail' && a.pcode != null && flexPcodes.includes(a.pcode)) || sum(l.months) === 0) return false;
    if (!l.override) return true;
    // opt-in: formula-driven overrides in the CHOSEN categories may scale
    // (copied budgets can have every flex line on a formula — without this
    // the tie silently has nothing to move)
    return includeFormulas && TIE_SCALABLE_FORMULAS.has((l.driver as any)?.method);
  });
  const flexSum = flex.reduce((a, l) => r2(a + sum(l.months)), 0);
  if (flexSum <= 0) return lines;
  const targetFlex = Math.max(0, r2(flexSum - gap));
  const f = targetFlex / flexSum;
  const scaled = new Map<string, Months>(flex.map((l) => [l.gl_code, l.months.map((v) => r2(v * f))]));
  let newSum = 0;
  for (const m of scaled.values()) newSum = r2(newSum + sum(m));
  const drift = r2(targetFlex - newSum);
  if (drift !== 0 && flex.length) {
    const host = flex.reduce((a, b) => (Math.abs(sum(scaled.get(a.gl_code)!)) >= Math.abs(sum(scaled.get(b.gl_code)!)) ? a : b));
    const m = scaled.get(host.gl_code)!.slice();
    let idx = 11;
    for (let i = 11; i >= 0; i--) if (m[i] !== 0) { idx = i; break; }
    m[idx] = r2(m[idx] + drift);
    scaled.set(host.gl_code, m);
  }
  return lines.map((l) => (scaled.has(l.gl_code)
    ? { ...l, months: scaled.get(l.gl_code)!, driver: l.override ? ({ ...(l.driver as any), revised: true } as Driver) : l.driver }
    : l));
}

/** Scale the non-overridden lines of one category so its annual total hits `target`. */
export function rebalanceCategory(lines: BudgetLine[], coa: Map<string, CoaAccount>, pcode: string, target: number): BudgetLine[] {
  const members = lines.filter((l) => coa.get(l.gl_code)?.pcode === pcode && coa.get(l.gl_code)?.kind === 'detail');
  const fixed = members.filter((l) => l.override);
  const free = members.filter((l) => !l.override);
  const fixedSum = fixed.reduce((a, l) => r2(a + sum(l.months)), 0);
  const freeSum = free.reduce((a, l) => r2(a + sum(l.months)), 0);
  const want = r2(target - fixedSum);
  if (!free.length) return lines;
  const scaled = new Map<string, Months>();
  if (freeSum) {
    const f = want / freeSum;
    for (const l of free) scaled.set(l.gl_code, l.months.map((v) => r2(v * f)));
  } else {
    // nothing to scale from — dump the whole remainder on the fallback GL, flat
    const fb = CATEGORY_FALLBACK_GL[pcode] || free[0].gl_code;
    const host = free.find((l) => l.gl_code === fb) || free[0];
    scaled.set(host.gl_code, spreadMonthly(want, CURVES.flat));
  }
  // penny-fix: adjust the largest free line's last nonzero month so the category ties exactly
  let after = fixedSum;
  for (const l of free) after = r2(after + sum(scaled.get(l.gl_code) || l.months));
  let drift = r2(target - after);
  if (drift !== 0 && free.length) {
    const host = free.reduce((a, b) => (Math.abs(sum(scaled.get(a.gl_code) || a.months)) >= Math.abs(sum(scaled.get(b.gl_code) || b.months)) ? a : b));
    const m = (scaled.get(host.gl_code) || host.months).slice();
    let idx = 11;
    for (let i = 11; i >= 0; i--) if (m[i] !== 0) { idx = i; break; }
    m[idx] = r2(m[idx] + drift);
    scaled.set(host.gl_code, m);
  }
  return lines.map((l) => (scaled.has(l.gl_code) ? { ...l, months: scaled.get(l.gl_code)! } : l));
}

/* ---------------- recalculation review (Troy 2026-11-30: "a good way to review what all changes are being made
   before a recalc") ----------------
   Saved lines vs what a recalculation would build: every GL whose months move (by half a cent or more in any month,
   GLs on either side), largest year change first, plus income / expense / NOI before and after. Pure; nothing saved. */
export interface RecalcReviewRow {
  gl: string;
  before: Months;
  after: Months;
  /** the line's formula before / after (driver.method); differs when the recalculation changes how the line is built */
  methodBefore: string;
  methodAfter: string;
  /** hand-typed (locked) line: a recalculation keeps its months, so it only shows here if something else moved it */
  override: boolean;
  /** nothing about the line's formula changed but its rounding multiple (the old $50-$300 MROUND going to $10): the
      review folds these away from the real changes */
  rounding?: boolean;
}
export interface RecalcReview {
  rows: RecalcReviewRow[];
  income: { before: number; after: number };
  expense: { before: number; after: number };
  noi: { before: number; after: number };
}
/* ROUNDING-ONLY MOVES (Troy 2026-11-30: "a bunch of previously applied WAVG formula cards carrying the old mrounds. That
   shows as a 'change' when I reset it"): the same formula (every driver field equal but the multiple), a rounding
   multiple on the line (changed, or the same one re-rounded to keep the year), and no month moving by more than the
   larger multiple — the line is only re-rounded. */
export function roundingOnly(o: BudgetLine, n: BudgetLine, before: number[], after: number[]): boolean {
  const { mult: mb, ...db } = (o.driver || {}) as any, { mult: ma, ...da } = (n.driver || {}) as any;
  const xb = Number(mb) || 0, xa = Number(ma) || 0;
  // the same multiple counts too when it is a real one: months re-rounded so the year keeps its growth (mroundKeep)
  if ((xb === xa && !(xa > 0)) || !!o.override !== !!n.override) return false;
  // key order does not count, at any depth (a saved driver comes back from Postgres jsonb with its keys reordered)
  const canon = (v: any): any => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.keys(v).sort().map((k) => [k, canon(v[k])]) : v);
  if (JSON.stringify(canon(db)) !== JSON.stringify(canon(da))) return false;
  const lim = Math.max(xb, xa, 1) + 0.005;
  return before.every((v, i) => Math.abs(v - after[i]) <= lim);
}
export function recalcReview(beforeLines: BudgetLine[], afterLines: BudgetLine[]): RecalcReview {
  const b = new Map(beforeLines.map((l) => [l.gl_code, l]));
  const a = new Map(afterLines.map((l) => [l.gl_code, l]));
  const rows: RecalcReviewRow[] = [];
  for (const gl of new Set([...b.keys(), ...a.keys()])) {
    const o = b.get(gl), n = a.get(gl);
    const before = (o?.months || zero12()).map((v) => Number(v) || 0);
    const after = (n?.months || zero12()).map((v) => Number(v) || 0);
    if (!before.some((v, i) => Math.abs(v - after[i]) >= 0.005)) continue;
    rows.push({ gl, before, after, methodBefore: String(o?.driver?.method || ''), methodAfter: String(n?.driver?.method || ''), override: !!(n || o)?.override,
      ...(o && n && roundingOnly(o, n, before, after) ? { rounding: true } : {}) });
  }
  rows.sort((x, y) => Math.abs(sum(y.after) - sum(y.before)) - Math.abs(sum(x.after) - sum(x.before)) || x.gl.localeCompare(y.gl));
  const tot = (lines: BudgetLine[]) => rollup(new Map(lines.map((l) => [l.gl_code, l.months])));
  const tb = tot(beforeLines), ta = tot(afterLines);
  const pair = (code: string) => ({ before: sum(tb.get(code) || zero12()), after: sum(ta.get(code) || zero12()) });
  return { rows, income: pair('5500'), expense: pair('7279'), noi: pair('7280') };
}

/* ---------------- import review: which months of a draft line are a change (Troy 2026-11-30: "A lot of items being
   flagged that are not changing at all") ----------------
   A month counts only when the file differs from what it was exported with (someone typed it) AND from what the budget
   has now. A budget that moved since the export (a recalc, an earlier import accepted, a line typed in the tool) can
   already hold the file's number: that month changes nothing, so it is not flagged and Accept does not hard-code it.
   Months closed to actuals never count. */
export function draftChangedMonths(file: number[], exported: number[] | undefined | null, now: number[] | undefined | null, closed: Set<number> = new Set()): number[] {
  const n = (v: unknown) => Number(v) || 0;
  const out: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (closed.has(i)) continue;
    const f = n(file[i]);
    if (Math.abs(f - n(exported?.[i])) < 0.01) continue;
    if (Math.abs(f - n(now?.[i])) < 0.01) continue;
    out.push(i);
  }
  return out;
}
/** AN IMPORTED NUMBER DELETED IN THE WORKBOOK (Troy 2026-12-03: "a cell that previously held a value that has been
    deleted (meaning no $0, empty cell), the import is not catching it"). The RM keeps working in the same workbook: a month
    that was $0 when it was exported, typed in, imported, then emptied (or set to $0) matches the export again, so
    draftChangedMonths sees no change while the budget still holds the earlier import's number. A month the file has at $0
    that an import set on the line (`imported`) and that is not $0 in the budget now is a change. Months the budget moved on
    its own (a formula, typed in the tool) are not: the file's $0 there is only what it was exported with. Pure. */
export function clearedImportMonths(file: number[], now: number[] | undefined | null, imported: number[] | undefined | null, closed: Set<number> = new Set()): number[] {
  const n = (v: unknown) => Number(v) || 0;
  return (imported || []).filter((i) => i >= 0 && i < 12 && !closed.has(i) && Math.abs(n(file[i])) < 0.01 && Math.abs(n(now?.[i])) >= 0.01).sort((a, b) => a - b);
}
/** A year scaled to a new total in the same shape (Troy 2026-12-03: "change the total of any GL, and apply it by month
    maintaining the same shape. For ex, 5% example increases all months by 5%"): every open month times one factor —
    1 + `pct` (0.05 = +5%), or the factor that brings the year to `total`; closed months stay as they are. Open months
    with nothing in them take the change evenly. Cents; the rounding goes on the largest open month so the year lands
    on the total. Pure. */
export function scaleKeepShape(months: number[], closed: Set<number>, to: { total?: number; pct?: number }): number[] {
  const m = Array.from({ length: 12 }, (_, i) => Number(months[i]) || 0);
  const open = m.map((_, i) => i).filter((i) => !closed.has(i));
  if (!open.length) return m;
  const fixed = m.reduce((a, v, i) => a + (closed.has(i) ? v : 0), 0);
  const openSum = open.reduce((a, i) => a + m[i], 0);
  const want = to.pct != null ? openSum * (1 + to.pct) : Number(to.total) - fixed;
  const out = [...m];
  if (Math.abs(openSum) < 0.005) open.forEach((i) => { out[i] = r2(want / open.length); });
  else { const f = want / openSum; open.forEach((i) => { out[i] = r2(m[i] * f); }); }
  const diff = r2(want - open.reduce((a, i) => a + out[i], 0));
  if (diff) { const big = open.reduce((b, i) => (Math.abs(out[i]) > Math.abs(out[b]) ? i : b), open[0]); out[big] = r2(out[big] + diff); }
  return out;
}
/** WHICH FORMULA AN IMPORTED LINE READS AS (Troy 2026-12-04: "When I take an import line, It should get rid of all chips
    that are no longer applicable ... it would discern the closest formula and notate that as the chip. For example, if it
    was flatlined in the excel file over a WAVG, it ideally shows Import chip and flatline"). The line's open months (closed
    months are posted actuals) against each shape, scaled to the same open-month total: flat; the formula the import
    replaced (`formula`, its months before the import); the GL's own trailing-12 month by month (`t12`, budget month
    order: 'actual'); and the trailing-12 on the 1-2-1 weighted distribution ('wavg'). A shape fits when no month sits
    further from it than the tolerance (2% of the average month, at least $1; a small line gets up to $5 of MROUND slack).
    Flat wins when it fits; otherwise the closest fit, ties to the earlier shape. Every open month $0 is 'zero'. Null =
    nothing fits (or fewer than two open months). Pure. */
export type ImportShape = 'zero' | 'flat' | 'formula' | 'actual' | 'wavg';
export function wavg121(m: number[]): number[] {
  const v = (i: number) => Number(m[(i + 12) % 12]) || 0;
  return Array.from({ length: 12 }, (_, i) => (v(i - 1) + 2 * v(i) + v(i + 1)) / 4);
}
export function importShapeOf(months: number[], closed: Set<number>, cands: { formula?: number[] | null; t12?: number[] | null } = {}): ImportShape | null {
  const n = (v: unknown) => Number(v) || 0;
  const open = Array.from({ length: 12 }, (_, i) => i).filter((i) => !closed.has(i));
  if (open.length < 2) return null;
  if (open.every((i) => Math.abs(n(months[i])) < 0.5)) return 'zero';
  const tot = open.reduce((a, i) => a + n(months[i]), 0);
  const mean = Math.abs(tot) / open.length;
  const tol = Math.max(1, mean * 0.02, Math.min(5, mean * 0.1));
  const devOf = (shape: number[]): number => {
    const s = open.reduce((a, i) => a + n(shape[i]), 0);
    if (Math.abs(s) < 0.005) return Infinity;
    const k = tot / s;
    return Math.max(...open.map((i) => Math.abs(n(months[i]) - k * n(shape[i]))));
  };
  if (devOf(Array(12).fill(1)) <= tol) return 'flat';
  const list: [ImportShape, number[]][] = [];
  if (cands.formula && cands.formula.length === 12) list.push(['formula', cands.formula]);
  if (cands.t12 && cands.t12.length === 12) { list.push(['actual', cands.t12]); list.push(['wavg', wavg121(cands.t12)]); }
  let best: ImportShape | null = null, bestDev = Infinity;
  for (const [k, s] of list) { const d = devOf(s); if (d <= tol && d < bestDev - 1e-9) { best = k; bestDev = d; } }
  return best;
}
/** HAP OUT OF GPR FOR THE YARDI CSV (Troy 2026-12-03: "In the csv export, HAP needs to be subtracted out of GPR based on
    most recent month of financials. Can be set equal to that month for entire year"). The books post 4994 net of HAP and
    the HAP on 4995 / 4996, while a budget whose HAP lines are $0 carries the whole UAD GPR, HAP included, on 4994. For
    each HAP line that is $0 all year in the budget, the last posted month's HAP (`actualCal`, calendar months, `lastMonth`
    1-12) goes on that line every month and comes off 4994 every month, so GPR + HAP is unchanged. A HAP line the budget
    already carries is left alone (4994 is already net of it). Pure; returns new lines and the monthly amount moved per GL. */
export const HAP_LINE_GLS = ['4995', '4996'];
export function hapOutOfGpr(lines: BudgetLine[], actualCal: Record<string, number[]> | null | undefined, lastMonth: number | null | undefined): { lines: BudgetLine[]; moved: Record<string, number> } {
  const moved: Record<string, number> = {};
  const gpr = lines.find((l) => l.gl_code === '4994');
  const lm = Number(lastMonth) || 0;
  if (!gpr || !actualCal || lm < 1 || lm > 12) return { lines, moved };
  for (const gl of HAP_LINE_GLS) {
    const have = lines.find((l) => l.gl_code === gl);
    if (have && have.months.some((v) => Math.abs(Number(v) || 0) >= 0.005)) continue;
    const last = r2(Number(actualCal[gl]?.[lm - 1]) || 0);
    if (last) moved[gl] = last;
  }
  if (!Object.keys(moved).length) return { lines, moved };
  const total = Object.values(moved).reduce((a, v) => a + v, 0);
  const out = lines.map((l) => (l.gl_code === '4994' ? { ...l, months: l.months.map((v) => r2((Number(v) || 0) - total)) as Months }
    : moved[l.gl_code] != null ? { ...l, months: Array(12).fill(moved[l.gl_code]) as Months } : l));
  for (const gl of Object.keys(moved)) if (!out.some((l) => l.gl_code === gl)) out.push({ ...gpr, gl_code: gl, months: Array(12).fill(moved[gl]) as Months, driver: { method: 'manual' } as any, note: '', override: false });
  return { lines: out, moved };
}
/** A held review row's months that still change the budget as it stands now (the budget can have moved since it was held). */
export function stillChanging(typed: number[], file: number[], now: number[] | undefined | null): number[] {
  return typed.filter((i) => Math.abs((Number(file[i]) || 0) - (Number(now?.[i]) || 0)) >= 0.01);
}

/* LINE NOTES FROM A PASTED BREAKDOWN BY GL (Troy 2026-12-04: "make sure you have a solid way to inject those notes in
   for when I send the breakdown by GL"). One row per line of text: a 4-digit GL, then any cells. The note is the last
   cell that is not only a dollar figure; the items' amount is the last dollar-only cell (before the note, else after it);
   a text cell between the GL and the note is the line's name. Cells split on tabs (Excel, a pasted table), '|'
   (markdown) or 2+ spaces; a CSV file (quoted cells with commas, e.g. "2027 SP notes by GL - ND.csv") is read as CSV.
   A 4-letter property code before the GL ("clnd,7324,...") sends the row to that property's budget; '' = the budget
   it was pasted on. Rows with no GL (headers, Total) are skipped and listed. A GL given twice for a property joins its
   notes with " · " and adds its amounts. A note that is only the account's name (`names`) is no note. Notes only:
   nothing here touches a line's dollars. Pure. */
export type NoteRow = { property: string; gl: string; name: string; amount: number | null; note: string };
const NOTE_MONEY = /^\(?-?\$?\s*\d[\d,]*(\.\d+)?\)?$/;
const noteMoney = (s: string): number => {
  const v = Number(s.replace(/[^\d.]/g, '')) || 0;
  return /^\(.*\)$/.test(s) || s.includes('-') ? -v : v;
};
const nameKey = (s: string) => String(s || '').toUpperCase().replace(/[^A-Z0-9/]+/g, ' ').replace(/\s*\/\s*/g, '/').trim();
/** CSV records (RFC 4180: quoted cells may hold commas, quotes as "", line breaks). */
function csvRecords(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell.trim() === '') { q = true; cell = ''; }
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out;
}
/** Is the text a CSV file (no tabs; its first line, read as CSV, has 3+ cells and a "gl" header or a bare 4-digit GL)? */
function looksCsv(text: string): boolean {
  if (text.includes('\t')) return false;
  const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
  if (first.includes('|')) return false;
  const cells = csvRecords(first)[0] || [];
  return cells.length >= 3 && cells.some((c) => /^(gl|gl[ _]?code|\d{4})$/i.test(c.trim()));
}
export function parseNoteBreakdown(text: string, names: Record<string, string> = {}): { rows: NoteRow[]; skipped: string[] } {
  const rows = new Map<string, NoteRow>();
  const skipped: string[] = [];
  const src = String(text || '').replace(/^﻿/, '');
  const records: { line: string; cells: string[] }[] = looksCsv(src)
    ? csvRecords(src).map((cells) => ({ line: cells.join(', '), cells }))
    : src.split(/\r?\n/).map((raw) => {
      const line = raw.trim();
      return { line, cells: line.includes('\t') ? line.split('\t') : line.includes('|') ? line.split('|') : line.split(/\s{2,}/) };
    });
  for (const rec of records) {
    const line = rec.line.trim();
    if (!line || /^\|?[\s:|,-]+$/.test(line)) continue;              // blank, or a markdown rule
    let cells = rec.cells.map((c) => c.trim()).filter((c) => c !== '');
    let gi = cells.findIndex((c) => /^\d{4}$/.test(c));
    if (gi < 0 && cells.length) {                                     // "7325 SP General allowance" (single spaces)
      const m = cells[0].match(/^(\d{4})\s+(.+)$/);
      if (m) { cells = [m[1], m[2], ...cells.slice(1)]; gi = 0; }
    }
    if (gi < 0 || gi > 1) { skipped.push(line); continue; }
    // a property code before the GL ("clnd,7324,..." — the ND notes file): its rows go to that property's budget
    const property = gi === 1 && /^[a-z]{4}$/i.test(cells[0]) ? cells[0].toLowerCase() : '';
    if (gi === 1 && !property) { skipped.push(line); continue; }
    const gl = cells[gi];
    const rest = cells.slice(gi + 1);
    let ni = -1;
    for (let i = rest.length - 1; i >= 0; i--) if (!NOTE_MONEY.test(rest[i])) { ni = i; break; }
    const note = ni >= 0 ? rest[ni] : '';
    if (!note || (names[gl] && nameKey(note) === nameKey(names[gl]))) { skipped.push(line); continue; }
    const before = rest.slice(0, ni), after = rest.slice(ni + 1);
    const amtBefore = before.filter((c) => NOTE_MONEY.test(c)), amtAfter = after.filter((c) => NOTE_MONEY.test(c));
    const amtCell = amtBefore.length ? amtBefore[amtBefore.length - 1] : amtAfter.length ? amtAfter[amtAfter.length - 1] : null;
    const amount = amtCell == null ? null : noteMoney(amtCell);
    const name = before.find((c) => !NOTE_MONEY.test(c)) || '';
    const key = `${property}|${gl}`;
    const was = rows.get(key);
    if (was) {
      was.note = `${was.note} · ${note}`;
      was.amount = was.amount == null && amount == null ? null : (was.amount || 0) + (amount || 0);
    } else rows.set(key, { property, gl, name, amount, note });
  }
  return { rows: [...rows.values()], skipped };
}
/** The note a line takes: the pasted text, plus "Line $X vs items $Y" when the line's year differs from the items' sum
    by a dollar or more (Troy 2026-12-04). A check already on the note is replaced, so pasting again does not stack. */
const NOTE_CHECK = /\s*·\s*Line -?\$[\d,]+ vs items -?\$[\d,]+\s*$/;
export const stripNoteCheck = (note: string): string => String(note || '').replace(NOTE_CHECK, '');
/** Both notes (Troy 2026-12-04: "Make it so that I can combine the notes too"): the line's note, then the new one, with
    the new "Line $X vs items $Y" check (if any) last. A note already holding the new text is not doubled. */
export function combineNotes(was: string, next: string): string {
  const a = stripNoteCheck(was).trim(), nb = stripNoteCheck(next), b = nb.trim();
  const check = next.slice(nb.length);
  if (!a) return next;
  if (!b || a.toLowerCase().includes(b.toLowerCase())) return `${a}${check}`;
  return `${a} · ${b}${check}`;
}
export function noteWithCheck(note: string, lineTotal: number, items: number | null): string {
  const base = stripNoteCheck(note).trim();
  if (items == null || Math.abs(Math.round(lineTotal) - Math.round(items)) < 1) return base;
  const usd = (v: number) => `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  return `${base} · Line ${usd(lineTotal)} vs items ${usd(items)}`;
}

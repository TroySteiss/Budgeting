/* THE COMPANION BOOK BUILT FROM ITS PARENT (TPNDC on TPND; HANDOFF_TPNDC_2027.md, Troy 2026-12-04: "I would rather we
   do a pass off ... into the budget tool as an add on to TPND, that way we can link anything we need to").

   TPNDC (The Plaza Commercial) is one NNN office lease (Chevron). Its budget is NOT a budget row of its own: it lives on
   the TPND budget as `inputs.companion` and is rebuilt from TPND's lines every time either is read, so nothing it links
   to can go stale. Pure; the route layer feeds it TPND's lines, the journal split and the Payroll tab's TPNDC wages.

   - 5118 rent from the lease schedule (base monthly, a step in a calendar month); 4994 = rent, 5003 = −rent (Kara's
     template; nets to zero).
   - Split GLs (inputs.allocOut.gls): TPNDC's month = TPND's month × pct / (1 − pct). TPND's line is what TPND keeps
     (engine-built lines keep 1 − pct of the gross; history-built lines already post net), so TPND + TPNDC = gross in
     every month. RE tax can instead come from a typed total for the Plaza (decision D2).
   - Payroll from the Payroll tab's TPNDC allocation (the people ticked to TPNDC), the non-wage payroll lines at TPND's
     own ratio to wages; or a typed share of the Plaza's payroll (decision D5).
   - TPNDC's own lines (HVAC contract, R&R, ...) are typed in the panel.
   - 5183 CAM recovery = recoverable opex (no RE tax) ÷ 12, flat (how Chevron is billed); 5185 tax recovery = 6116 ÷ 12.
     The pool is TPNDC's own GL (D1 a, Kara) or the true-up pool: + pct of TPND's common items nothing journals (D1 b);
     allocable SP in the pool or not (D4).
   - SP below the line: typed lines, TPND SP lines whose share posts here, the SP minimums (D6), the true-up on 7490 (D3).

   Nothing here changes a TPND line. Where a TPNDC choice implies a different TPND number (a typed RE-tax total, a payroll
   share), the gap is returned as a check for Troy to act on. */
import { r2, sum, zero12, rollup, type BudgetLine, type Months, type AllocOut } from './domain.js';

export interface CompanionLineInput {
  gl: string;
  /** budget-month order (month 1 of the budget first) */
  months: number[];
  note?: string;
  /** opex only: in the CAM pool (default true except admin / marketing) */
  recoverable?: boolean;
  /** SP only: in the CAM pool, so Chevron reimburses it (default: `spInCam`, D4) */
  cam?: boolean;
}

/** One TPND special project's treatment at TPNDC (the SP review, Troy 2026-12-04: "The SP review needs WAY more
    information and a way better way to review"):
    - 'none'    TPND only; TPNDC carries nothing.
    - 'share'   TPND's line is TPND's own share of a Plaza project: TPNDC = TPND's line × pct / (1 − pct), month by month.
    - 'project' a Plaza project of `total`: TPNDC = pct × total in TPND's line's months (December when TPND has none),
                and TPND's line should be (1 − pct) × total. The gap is shown; TPND's line changes only on Troy's click.
    `cam`: in the CAM pool, so Chevron reimburses TPNDC's share (default `spInCam`, D4). */
export interface SpProject { how: 'none' | 'share' | 'project'; total?: number | null; cam?: boolean; note?: string }

export interface CompanionInputs {
  /** the companion's property code (default: the journal split's `to`) */
  code?: string;
  /** 5118: `monthly` until calendar month `stepMonth`, `stepTo` from it (else monthly × (1 + stepPct)) */
  lease: { gl?: string; monthly: number; stepMonth?: number | null; stepTo?: number | null; stepPct?: number | null; note?: string };
  /** 4994 = rent and 5003 = −rent, as Kara's template (default true) */
  mirrorGpr?: boolean;
  parking?: { gl: string; monthly: number } | null;
  /** D1: 'gl' = TPNDC's own GL (Kara: opex − RE tax); 'pool' = the true-up pool (+ pct of TPND's common items) */
  camBasis?: 'gl' | 'pool';
  /** D1 b: TPND GL → the share of that TPND line in the common pool, before × pct (6922 janitorial: 15% is common area) */
  poolGls?: Record<string, number>;
  /** D2: the Plaza's RE tax for the year (both parcels); null = TPND's own 6116 line, grossed up */
  reTaxTotal?: number | null;
  /** D3: the prior year's true-up on 7490 (+ = refund paid to the tenant, − = received), in calendar month `month` */
  trueUp?: { amount: number; month: number; note?: string } | null;
  /** D4: allocable SP in the CAM pool */
  spInCam?: boolean;
  /** D5: 'roster' = the Payroll tab's TPNDC allocation; 'share' = `pct` of the Plaza's payroll; 'none' */
  payroll?: { mode: 'roster' | 'share' | 'none'; pct?: number | null };
  /** D6: 'own' = the SP minimums apply to TPNDC on its own; 'plaza' = the Plaza is one site (TPND carries them) */
  spMinimums?: 'plaza' | 'own';
  lines?: CompanionLineInput[];
  sp?: CompanionLineInput[];
  /** TPND SP GLs whose companion share posts here: TPNDC = TPND's line × pct / (1 − pct). Kept for books saved before
      the SP review; `spProjects` wins for a GL in both. */
  spSplit?: string[];
  /** TPND SP GL → its treatment at TPNDC (the SP review) */
  spProjects?: Record<string, SpProject>;
  /** GL → growth: built from the companion's OWN T12, the same calendar month a year back × (1 + growth), in place of
      TPND's line × the split (a split GL) or TPND's line × the wage ratio (a payroll GL). Troy 2026-12-07: "There should
      not be nearly that much deviation from prior years without reason" — TPND's electric carries power that is not
      journaled; TPND's bonus and commissions are residential leasing pay. Without a T12 on file the GL builds as before. */
  ownHistory?: Record<string, number>;
}

/** Every TPND SP GL's treatment: the old `spSplit` list read as 'share', `spProjects` on top. */
export function spPlanOf(cfg: CompanionInputs): Record<string, SpProject> {
  const out: Record<string, SpProject> = {};
  for (const gl of cfg.spSplit || []) out[gl] = { how: 'share' };
  for (const [gl, p] of Object.entries(cfg.spProjects || {})) if (p && p.how) out[gl] = { ...p };
  return out;
}

/** D1 b defaults: the 2025 true-up's 41.11% items posted at TPND that nothing journals (fire/safety, exterminating,
    garage door, inspections, plumbing, windows, electrical (Butler generator), snow) and common-area janitorial. */
export const COMPANION_POOL_DEFAULT: Record<string, number> = {
  '6914': 1, '6917': 1, '6918': 1, '6919': 1, '6921': 1, '6928': 1, '6936': 1, '6818': 1, '6934': 1, '6922': 0.15,
};
/** D6: the per-site SP minimums (concrete → SP SIDEWALKS, asphalt → SP PARKING, general → SP GENERAL), in December */
export const SP_MINIMUMS: Record<string, number> = { '7430': 10000, '7338': 10000, '7325': 5000 };
/** Wage GLs (the Payroll tab books these; the other payroll lines follow them) */
export const WAGE_GLS = ['6402', '6404', '6405', '6407'];

const n = (s: string): number => Number(s);
const inR = (gl: string, lo: number, hi: number): boolean => { const v = n(gl); return v >= lo && v <= hi; };
const isOpex = (gl: string): boolean => inR(gl, 6101, 7069);
const isPayroll = (gl: string): boolean => inR(gl, 6401, 6469);
const isSp = (gl: string): boolean => inR(gl, 7321, 7499);
/** admin and marketing are not recoverable (the 2025 true-up pool has neither) */
export const notRecoverable = (gl: string): boolean => inR(gl, 6301, 6398) || inR(gl, 6501, 6569);
const m12 = (a: any): Months => Array.from({ length: 12 }, (_, i) => r2(Number(Array.isArray(a) ? a[i] : 0) || 0)) as Months;
/** budget-month index of calendar month `cal` (1-12) */
const idxOfCal = (cal: number, startMonth: number): number => (((Math.round(cal) - startMonth) % 12) + 12) % 12;
/** an annual amount flat over 12 months, cents, the last month taking the rounding so the year is exact */
export function flat12(total: number): Months {
  const m = r2(total / 12);
  const out = Array(12).fill(m) as Months;
  out[11] = r2(total - m * 11);
  return out;
}

/** A Plaza project's companion share: pct × total in the months TPND's line has (its shape), else all in `fallbackIdx`;
    cents, the last month taking the rounding so the share is exact. */
export function projectShare(total: number, pct: number, shape: Months, fallbackIdx: number): Months {
  const share = r2(total * pct);
  const m = zero12();
  if (!share) return m;
  const base = sum(shape);
  if (!base) { m[fallbackIdx] = share; return m; }
  let last = -1, acc = 0;
  shape.forEach((v, i) => { if (v) { m[i] = r2(share * v / base); acc = r2(acc + m[i]); last = i; } });
  m[last] = r2(m[last] + share - acc);
  return m;
}

export interface CompanionSplit { gl: string; tpnd: number; tpndc: number; gross: number; how: 'engine' | 'history' | 'typed'; driverGross?: number | null;
  /** typed on the companion's own budget: the split's TPNDC amount it stands in for */
  onBudget?: number }
export interface CompanionCheck { key: string; ok: boolean; label: string; detail: string }
export interface BillingSegment { from: number; to: number; rent: number; parking: number; cam: number; tax: number; total: number }
/** One SP amount TPNDC carries, by where it came from (the SP review lists these; CAM reads `cam`). */
/** typed = a line typed on the companion's own budget, standing in for every other part on its GL (`formula` = their total) */
export interface SpPart { gl: string; source: 'tpnd' | 'own' | 'minimum' | 'trueUp' | 'typed'; how?: SpProject['how']; idx?: number; months: Months; amount: number; cam: boolean; note?: string | null; formula?: number }
export interface CompanionBuild {
  code: string; pct: number; startMonth: number;
  spParts: SpPart[];
  lines: BudgetLine[];
  income: Months; opex: Months; noi: Months; noiTotal: number; sp: number;
  recoverable: { total: number; items: { gl: string; amount: number; from: 'tpndc' | 'pool' | 'sp' }[]; tax: number };
  billing: BillingSegment[];
  splits: CompanionSplit[];
  checks: CompanionCheck[];
}

export interface CompanionArgs {
  tpnd: BudgetLine[];
  split: AllocOut;
  cfg: CompanionInputs;
  startMonth?: number;
  /** the Payroll tab's wages booked to the companion, by wage GL, CALENDAR month order (RosterLink.monthly) */
  wages?: Record<string, number[]> | null;
  /** the companion's own T12 on file: calendar months (Jan..Dec) by GL, and the year each calendar month is from */
  ownT12?: { cal: Record<string, Months>; years?: (number | null)[]; period?: string } | null;
  /** the PARENT's wages on the Payroll tab, by wage GL, CALENDAR month order (its RosterLink.monthly): TPNDC's wages
      carry TPND's budget ÷ these, so TPND's position vacancy and typed wage lines apply to TPNDC too */
  parentWages?: Record<string, number[]> | null;
  /** lines typed on the companion's OWN budget (the linked TPNDC budget, Troy 2026-12-08: "It should show exactly like
      the normal grid once created"), GL → budget-month order: they replace the formula's line (shown MAN, the formula
      kept as `linked`), and CAM, income and NOI read them. Typed 5183 / 5185 replace the recoveries too. */
  typed?: Record<string, { months: number[]; note?: string | null }> | null;
}

/** The companion's lines, totals, recoveries, the tenant billing block and the checks. Pure. */
export function buildCompanion(a: CompanionArgs): CompanionBuild {
  const cfg = a.cfg;
  const pct = Number(a.split.pct) || 0;
  const ratio = pct > 0 && pct < 1 ? pct / (1 - pct) : 0;
  const sm = Number(a.startMonth) || 1;
  const code = String(cfg.code || a.split.to || 'companion').toLowerCase();
  const tp = new Map(a.tpnd.map((l) => [l.gl_code, l]));
  const tpm = (gl: string): Months => m12(tp.get(gl)?.months);
  const out = new Map<string, BudgetLine>();
  const put = (gl: string, months: Months, driver: Record<string, any>, note?: string): void => {
    const prev = out.get(gl);
    if (prev) { prev.months = prev.months.map((v, i) => r2(v + months[i])) as Months; (prev.driver as any).parts = [...((prev.driver as any).parts || [(prev.driver as any).kind]), driver.kind]; return; }
    out.set(gl, { gl_code: gl, months: m12(months), driver: { method: 'companion', ...driver } as any, override: false, note: note || null, round: 0 } as BudgetLine);
  };
  const checks: CompanionCheck[] = [];
  const money = (v: number): string => `$${Math.round(v).toLocaleString('en-US')}`;
  // the companion's own T12, budget-month order, × (1 + growth) for a GL in cfg.ownHistory (null = build it as before)
  const ownH = cfg.ownHistory || {}, ownUsed = new Set<string>();
  const fromOwn = (gl: string): Months | null => {
    if (!(gl in ownH) || !a.ownT12) return null;
    const c = a.ownT12.cal[gl] || zero12(), g = 1 + (Number(ownH[gl]) || 0);
    ownUsed.add(gl);
    return Array.from({ length: 12 }, (_, i) => r2((Number(c[(sm - 1 + i) % 12]) || 0) * g)) as Months;
  };

  /* ---- income: the lease, GPR mirror, parking ---- */
  const L = cfg.lease || ({ monthly: 0 } as CompanionInputs['lease']);
  const base = r2(Number(L.monthly) || 0);
  const stepTo = Number(L.stepTo) > 0 ? r2(Number(L.stepTo)) : Number(L.stepPct) ? r2(base * (1 + Number(L.stepPct))) : 0;
  const stepIdx = Number(L.stepMonth) >= 1 && Number(L.stepMonth) <= 12 && stepTo > 0 ? idxOfCal(Number(L.stepMonth), sm) : 12;
  const rent = Array.from({ length: 12 }, (_, i) => (i >= stepIdx ? stepTo : base)) as Months;
  const rentGl = String(L.gl || '5118');
  put(rentGl, rent, { kind: 'lease', monthly: base, stepMonth: stepIdx < 12 ? Number(L.stepMonth) : null, stepTo: stepIdx < 12 ? stepTo : null }, L.note);
  if (cfg.mirrorGpr !== false) {
    put('4994', rent, { kind: 'gprMirror', of: rentGl });
    put('5003', rent.map((v) => -v) as Months, { kind: 'gprMirror', of: rentGl });
  }
  const park = cfg.parking && Number(cfg.parking.monthly) ? r2(Number(cfg.parking.monthly)) : 0;
  if (park) put(String(cfg.parking!.gl || '5160'), Array(12).fill(park) as Months, { kind: 'parking', monthly: park });

  /* ---- the journal-split GLs: TPND's line × pct / (1 − pct) ---- */
  const splits: CompanionSplit[] = [];
  const reTax = Number(cfg.reTaxTotal) > 0 ? r2(Number(cfg.reTaxTotal)) : 0;
  for (const gl of a.split.gls || []) {
    const t = tpm(gl);
    const d: any = tp.get(gl)?.driver || {};
    if (gl === '6116' && reTax) {
      const mine = r2(reTax * pct);
      const months = flat12(mine);
      put(gl, months, { kind: 'reTaxTotal', total: reTax, pct });
      splits.push({ gl, tpnd: sum(t), tpndc: mine, gross: r2(sum(t) + mine), how: 'typed' });
      const tpndShould = r2(reTax - mine);
      const gap = r2(sum(t) - tpndShould);
      checks.push({ key: 'reTax', ok: Math.abs(gap) < 1, label: 'RE tax: one total for both books (D2)',
        detail: `Plaza total ${money(reTax)}: TPNDC ${money(mine)}, so TPND's share is ${money(tpndShould)}. TPND's 6116 line is ${money(sum(t))}${Math.abs(gap) < 1 ? ' — they agree.' : ` — ${money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'}. Change TPND's line to match (the tool does not change it).`}` });
      continue;
    }
    const own = fromOwn(gl);
    if (own) {
      put(gl, own, { kind: 'ownHistory', growth: Number(ownH[gl]) || 0, was: 'split' });
      splits.push({ gl, tpnd: sum(t), tpndc: sum(own), gross: r2(sum(t) + sum(own)), how: 'history' });
      continue;
    }
    const months = t.map((v) => r2(v * ratio)) as Months;
    const how: CompanionSplit['how'] = d.allocOut ? 'engine' : 'history';
    put(gl, months, { kind: 'split', from: 'tpnd', pct, how, ...(how === 'engine' ? { driverGross: Number(d.allocOut.gross) || 0 } : {}) });
    splits.push({ gl, tpnd: sum(t), tpndc: sum(months), gross: r2(sum(t) + sum(months)), how, driverGross: how === 'engine' ? Number(d.allocOut.gross) || 0 : null });
  }

  /* ---- payroll (D5) ---- */
  const pay = cfg.payroll || { mode: 'roster' };
  if (pay.mode !== 'none') {
    const cal = a.wages || {};
    const rot = (m: number[] | undefined): Months => Array.from({ length: 12 }, (_, i) => r2(Number(m?.[(sm - 1 + i) % 12]) || 0)) as Months;
    const coWage = new Map<string, Months>();
    /* TPND's budget, not just the Payroll tab (Troy 2026-12-08: "wages should factor in what is budgeted for TPND, not
       just directly what is on the payroll sheet"): each wage GL's TPNDC wages × TPND's line ÷ TPND's Payroll-tab wages,
       month by month, so TPND's position vacancy and a hand-typed TPND wage line carry to TPNDC in proportion. A month
       where TPND has no Payroll-tab wages on the GL, or a GL TPND has no line for, keeps the Payroll tab's figure. */
    const pw = a.parentWages || null;
    const wageAdj: Record<string, number> = {};
    for (const gl of WAGE_GLS) {
      let m = rot(cal[gl]);
      if (!m.some((v) => v)) continue;
      // only against a TPND line that exists (a TPND budget without the GL says nothing about it)
      if (pw && tp.has(gl)) {
        const base = rot(pw[gl]), tl = tpm(gl);
        const f = base.map((v, i) => (Math.abs(v) >= 0.005 ? tl[i] / v : 1));
        const scaled = m.map((v, i) => r2(v * f[i])) as Months;
        if (Math.abs(sum(scaled) - sum(m)) >= 0.5) wageAdj[gl] = sum(m) ? Math.round((sum(scaled) / sum(m)) * 1000) / 1000 : 1;
        m = scaled;
      }
      coWage.set(gl, m);
    }
    const wageTot = (get: (gl: string) => Months): Months => WAGE_GLS.reduce((acc, gl) => acc.map((v, i) => r2(v + get(gl)[i])) as Months, zero12());
    const tpWage = wageTot(tpm);
    const coW = wageTot((gl) => coWage.get(gl) || zero12());
    const r = tpWage.map((v, i) => (v ? coW[i] / v : 0));
    // the roster's TPNDC payroll: wages from the Payroll tab, every other payroll line at TPND's own ratio to wages
    const roster = new Map<string, Months>();
    for (const [gl, m] of coWage) roster.set(gl, m);
    const ownPay = new Set<string>();
    for (const l of a.tpnd) if (isPayroll(l.gl_code) && !WAGE_GLS.includes(l.gl_code)) {
      const own = pay.mode === 'roster' ? fromOwn(l.gl_code) : null;
      if (own) { ownPay.add(l.gl_code); if (own.some((v) => v)) roster.set(l.gl_code, own); continue; }
      const m = l.months.map((v, i) => r2((Number(v) || 0) * r[i])) as Months;
      if (m.some((v) => v)) roster.set(l.gl_code, m);
    }
    if (pay.mode === 'share') {
      const s = Math.min(1, Math.max(0, Number(pay.pct) || 0));
      const gls = new Set([...roster.keys(), ...a.tpnd.filter((l) => isPayroll(l.gl_code)).map((l) => l.gl_code)]);
      let gap = 0;
      for (const gl of gls) {
        const plaza = tpm(gl).map((v, i) => r2(v + (roster.get(gl)?.[i] || 0))) as Months;
        const m = plaza.map((v) => r2(v * s)) as Months;
        if (m.some((v) => v)) put(gl, m, { kind: 'payrollShare', pct: s });
        gap += sum(tpm(gl)) - sum(plaza) * (1 - s);
      }
      // no figures in the label: payroll stays on screen only
      checks.push({ key: 'payroll', ok: Math.abs(gap) < 1, label: `Payroll: ${Math.round(s * 10000) / 100}% of the Plaza (D5)`,
        detail: Math.abs(gap) < 1 ? 'TPND carries the rest of the Plaza\'s payroll.' : `TPND's payroll lines carry ${money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than ${Math.round((1 - s) * 10000) / 100}% of the Plaza. Tick people to TPNDC on the Payroll tab or change TPND's lines (the tool does not change them).` });
    } else {
      for (const [gl, m] of roster) put(gl, m, ownPay.has(gl) ? { kind: 'ownHistory', growth: Number(ownH[gl]) || 0, was: 'payroll' }
        : { kind: 'payroll', from: 'roster', ...(gl in wageAdj ? { tpndAdj: wageAdj[gl] } : {}) });
      checks.push({ key: 'payroll', ok: true, label: 'Payroll: the Payroll tab\'s TPNDC allocation (D5)',
        detail: coWage.size ? `Wages of the people ticked to TPNDC; the other payroll lines at TPND's ratio to wages${ownPay.size ? ` (${[...ownPay].sort().join(', ')} from ${code.toUpperCase()}'s own T12)` : ''}.` : "Nobody is ticked to TPNDC on the Payroll tab, so TPNDC carries no payroll (the staffing file's own TPNDC column books to TPND)." });
      // the Payroll tab's wages against what the companion has been charged (Troy 2026-12-07): ratios only, no pay figures
      if (a.ownT12) {
        const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const off: string[] = [];
        for (const gl of WAGE_GLS) {
          const h = a.ownT12.cal[gl] || zero12(), bud = sum(coWage.get(gl) || zero12());
          const posted = h.map((v, c) => ({ v, c })).filter((x) => Math.abs(x.v) >= 0.5);
          if (!posted.length && !bud) continue;
          const run = posted.length ? sum(h) / posted.length * 12 : 0;
          if (!run) { off.push(`${gl} is budgeted but ${code.toUpperCase()} was charged none in its T12`); continue; }
          const x = bud / run;
          if (x > 1.25 || x < 0.75) {
            const yrs = a.ownT12.years || [];
            const first = posted.length < 12 ? posted.slice().sort((p, q) => ((yrs[p.c] ?? 0) * 12 + p.c) - ((yrs[q.c] ?? 0) * 12 + q.c))[0] : null;
            off.push(`${gl} is ${x.toFixed(1)}× ${code.toUpperCase()}'s posted run rate${first ? ` (charged from ${MON[first.c]}${yrs[first.c] != null ? `-${String(yrs[first.c]).slice(2)}` : ''} on, annualized)` : ''}`);
          }
        }
        if (off.length) checks.push({ key: 'payrollHist', ok: false, label: `Payroll tab vs ${code.toUpperCase()}'s T12`,
          detail: `${off.join('; ')}. Check the people ticked to ${code.toUpperCase()} on the Payroll tab (the tool does not change them).` });
      }
    }
  }

  for (const gl of Object.keys(ownH)) {
    if (ownUsed.has(gl) || out.has(gl) || WAGE_GLS.includes(gl)) continue;
    const own = fromOwn(gl);
    if (own && own.some((v) => v)) put(gl, own, { kind: 'ownHistory', growth: Number(ownH[gl]) || 0 });
  }
  if (Object.keys(ownH).length && !a.ownT12) checks.push({ key: 'ownHistory', ok: false, label: `${code.toUpperCase()}'s own T12 not on file`,
    detail: `${Object.keys(ownH).sort().join(', ')} build from TPND's lines until ${code.toUpperCase()}'s T12 is loaded on the Data page.` });

  /* ---- TPNDC's own lines ---- */
  for (const ln of cfg.lines || []) {
    const gl = String(ln.gl || '').trim();
    if (!gl) continue;
    put(gl, m12(ln.months), { kind: 'own', ...(ln.recoverable === false ? { recoverable: false } : {}) }, ln.note);
  }

  /* ---- SP below the line: TPND's projects with a TPNDC share, typed, the minimums (D6), the true-up (D3) ---- */
  const spParts: SpPart[] = [];
  const camDefault = !!cfg.spInCam;
  const plan = spPlanOf(cfg);
  for (const [gl, p] of Object.entries(plan).sort(([x], [y]) => n(x) - n(y))) {
    if (p.how === 'none') continue;
    const t = tpm(gl);
    let m: Months;
    if (p.how === 'share') m = t.map((v) => r2(v * ratio)) as Months;
    else m = projectShare(Number(p.total) || 0, pct, t, idxOfCal(12, sm));
    if (!m.some((v) => v)) continue;
    put(gl, m, p.how === 'share' ? { kind: 'spSplit', from: 'tpnd', pct } : { kind: 'spProject', from: 'tpnd', pct, total: r2(Number(p.total) || 0) }, p.note);
    spParts.push({ gl, source: 'tpnd', how: p.how, months: m, amount: sum(m), cam: p.cam ?? camDefault, note: p.note || null });
  }
  (cfg.sp || []).forEach((ln, idx) => {
    const gl = String(ln.gl || '').trim();
    if (!gl) return;
    const m = m12(ln.months);
    put(gl, m, { kind: 'sp' }, ln.note);
    spParts.push({ gl, source: 'own', idx, months: m, amount: sum(m), cam: ln.cam ?? camDefault, note: ln.note || null });
  });
  if (cfg.spMinimums === 'own') {
    const dec = idxOfCal(12, sm);
    for (const [gl, min] of Object.entries(SP_MINIMUMS)) {
      const have = sum(out.get(gl)?.months || zero12());
      if (have < min) {
        const m = zero12(); m[dec] = r2(min - have); put(gl, m, { kind: 'spMinimum', min });
        spParts.push({ gl, source: 'minimum', months: m, amount: sum(m), cam: plan[gl]?.cam ?? camDefault });
      }
    }
  }
  if (cfg.trueUp && Number(cfg.trueUp.amount)) {
    const m = zero12(); m[idxOfCal(Number(cfg.trueUp.month) || 2, sm)] = r2(Number(cfg.trueUp.amount));
    put('7490', m, { kind: 'trueUp' }, cfg.trueUp.note);
    spParts.push({ gl: '7490', source: 'trueUp', months: m, amount: sum(m), cam: false, note: cfg.trueUp.note || null });
  }

  /* ---- lines typed on the companion's own budget: they stand in for the formula (recoveries come after) ---- */
  const typed = a.typed || {};
  const RECOVERY = new Set(['5183', '5185']);
  const typeOver = (gl: string): void => {
    const t = typed[gl];
    if (!t || !Array.isArray(t.months)) return;
    const prev = out.get(gl);
    const linked = prev ? { ...(prev.driver as any), months: prev.months } : null;
    out.set(gl, { gl_code: gl, months: m12(t.months), driver: { method: 'manual', ...(linked ? { linked } : {}), ...(linked && (linked as any).recoverable === false ? { recoverable: false } : {}) } as any,
      override: true, note: t.note ?? prev?.note ?? null, round: 0 } as BudgetLine);
  };
  for (const gl of Object.keys(typed)) if (!RECOVERY.has(gl)) typeOver(gl);
  /* A typed SP line stands in for every SP amount the formula put on its GL (Troy 2026-12-08: "TPNDC Changes are not
     flowing through to SP"): one 'typed' part replaces them, so the SP review, its totals and the CAM pool all read what
     was typed. It keeps the formula's total to show beside it, and the row's CAM tick (D4 when the GL had none). */
  for (const gl of Object.keys(typed)) {
    if (!isSp(gl) || !out.get(gl)?.override) continue;
    const was = spParts.filter((x) => x.gl === gl);
    for (let i = spParts.length - 1; i >= 0; i--) if (spParts[i].gl === gl) spParts.splice(i, 1);
    const m = out.get(gl)!.months;
    spParts.push({ gl, source: 'typed', months: m, amount: sum(m), formula: r2(was.reduce((s, x) => s + x.amount, 0)),
      cam: gl === '7490' ? false : (plan[gl]?.cam ?? was[0]?.cam ?? camDefault), note: out.get(gl)!.note || null });
  }
  // a split GL typed on the companion's budget: TPND + TPNDC is what was typed, the split's own figure kept beside it
  for (const s of splits) {
    const t = typed[s.gl];
    if (!t || !Array.isArray(t.months)) continue;
    s.onBudget = s.tpndc; s.tpndc = sum(m12(t.months)); s.gross = r2(s.tpnd + s.tpndc);
  }

  /* ---- recoveries: CAM = recoverable opex (no RE tax) ÷ 12; tax = 6116 ÷ 12 ---- */
  const items: CompanionBuild['recoverable']['items'] = [];
  for (const l of out.values()) {
    if (!isOpex(l.gl_code) || l.gl_code === '6116' || notRecoverable(l.gl_code) || (l.driver as any).recoverable === false) continue;
    const v = sum(l.months);
    if (v) items.push({ gl: l.gl_code, amount: v, from: 'tpndc' });
  }
  if (cfg.camBasis === 'pool') {
    for (const [gl, share] of Object.entries(cfg.poolGls || COMPANION_POOL_DEFAULT)) {
      const v = r2(sum(tpm(gl)) * (Number(share) || 0) * pct);
      if (v) items.push({ gl, amount: v, from: 'pool' });
    }
  }
  // SP in the pool, project by project (D4 is the default for a row nobody ticked); never the true-up or SP income
  const spCam = new Map<string, number>();
  for (const x of spParts) {
    if (!x.cam || !isSp(x.gl) || x.gl === '7490' || x.gl === '7491' || x.gl === '7499') continue;
    spCam.set(x.gl, r2((spCam.get(x.gl) || 0) + x.amount));
  }
  for (const [gl, v] of [...spCam].sort(([x], [y]) => n(x) - n(y))) if (v) items.push({ gl, amount: v, from: 'sp' });
  const recTotal = r2(items.reduce((s, x) => s + x.amount, 0));
  const tax = sum(out.get('6116')?.months || zero12());
  const camM = r2(recTotal / 12), taxM = r2(tax / 12);
  if (recTotal) put('5183', Array(12).fill(camM) as Months, { kind: 'cam', basis: cfg.camBasis === 'pool' ? 'pool' : 'gl', pool: recTotal, spInCam: spCam.size > 0 });
  if (tax) put('5185', Array(12).fill(taxM) as Months, { kind: 'taxRecovery', of: '6116' });
  for (const gl of RECOVERY) typeOver(gl);

  /* ---- totals ---- */
  const lines = [...out.values()].sort((x, y) => n(x.gl_code) - n(y.gl_code));
  const t = rollup(new Map(lines.map((l) => [l.gl_code, l.months])));
  const income = t.get('5500') || zero12(), opex = t.get('7099') || zero12(), noi = t.get('7280') || zero12();
  const g = (gl: string): Months => out.get(gl)?.months || zero12();
  const parkGl = cfg.parking?.gl || '5160';

  /* ---- the tenant billing block (rent, parking, CAM and tax estimates), one row per run of equal months ---- */
  const billing: BillingSegment[] = [];
  for (let i = 0; i < 12; i++) {
    const row = { rent: g(rentGl)[i], parking: park ? g(parkGl)[i] : 0, cam: g('5183')[i], tax: g('5185')[i] };
    const total = r2(row.rent + row.parking + row.cam + row.tax);
    const last = billing[billing.length - 1];
    if (last && last.rent === row.rent && last.parking === row.parking && last.cam === row.cam && last.tax === row.tax) last.to = i;
    else billing.push({ from: i, to: i, ...row, total });
  }

  /* ---- checks ---- */
  const rentTot = sum(rent);
  checks.unshift({ key: 'lease', ok: rentTot > 0, label: `Rent ${money(rentTot)}`, detail: stepIdx < 12 ? `${money(base)}/mo, ${money(stepTo)}/mo from budget month ${stepIdx + 1}.` : `${money(base)}/mo, no step this year.` });
  // TPND + TPNDC = gross holds by construction; what can differ is an engine-built TPND line typed over after its split
  // (its gross no longer the formula's): TPNDC follows TPND's line as it stands, and the gap is shown
  const off = splits.filter((s) => s.how === 'engine' && s.onBudget == null && s.driverGross && Math.abs(s.gross - s.driverGross) >= 1);
  const onB = splits.filter((s) => s.onBudget != null);
  checks.push({ key: 'split', ok: !off.length, label: 'Split GLs: TPND + TPNDC = gross',
    detail: `Every split GL, every month (TPNDC = TPND × ${Math.round(pct * 10000) / 100}/${Math.round((1 - pct) * 10000) / 100})${[...ownUsed].filter((gl) => (a.split.gls || []).includes(gl)).length ? `, except ${[...ownUsed].filter((gl) => (a.split.gls || []).includes(gl)).sort().join(', ')} from ${code.toUpperCase()}'s own T12` : ''}.` + off.map((s) => ` ${s.gl}: TPND's line was changed after its split, so the gross is ${money(s.gross)} against its formula's ${money(s.driverGross!)}; TPNDC follows TPND's line (${money(s.tpndc)}).`).join('')
      + onB.map((s) => ` ${s.gl}: typed on the ${code.toUpperCase()} budget (${money(s.tpndc)}; the split would be ${money(s.onBudget!)}), so TPND + ${code.toUpperCase()} = ${money(s.gross)}.`).join('') });
  const recGap = r2(sum(g('5183')) + sum(g('5185')) - recTotal - tax);
  checks.push({ key: 'recovery', ok: Math.abs(recGap) < 1, label: 'Recoveries = recoverable opex + RE tax',
    detail: `CAM ${money(sum(g('5183')))} + tax ${money(sum(g('5185')))} vs pool ${money(recTotal)} + RE tax ${money(tax)}${Math.abs(recGap) >= 1 ? ` (off ${money(recGap)})` : ''}.` });

  return {
    code, pct, startMonth: sm, spParts, lines, income, opex, noi, noiTotal: sum(noi), sp: sum(t.get('7500') || zero12()),
    recoverable: { total: recTotal, items, tax }, billing, splits, checks,
  };
}

/** The companion's monthly income in the parent's fee basis. */
export const companionIncome = (b: CompanionBuild): Months => b.income;

/* THE FEE'S FIXED POINT (handoff §3: "4% × (TPND income + TPNDC income) × 41.11% to TPNDC. This is circular, because
   TPNDC income includes CAM, and CAM includes TPNDC's fee"). The parent's fee is rebuilt on its own income plus the
   companion's (driver.feeExtra), the companion is rebuilt on the new fee, and so on until the fee stops moving (whole
   dollars: a change under $1). `rebuildFee` is mgmtFeeOnIncome bound to the budget's rates; `companionOf` rebuilds the
   companion on a set of parent lines. A fee that is typed, locked or not a % of income is left alone. */
export function solveCompanionFee(
  lines: BudgetLine[],
  companionOf: (ls: BudgetLine[]) => CompanionBuild,
  rebuildFee: (ls: BudgetLine[]) => BudgetLine[],
  maxIter = 30,
): { lines: BudgetLine[]; iterations: number; moved: number; solved: boolean } {
  const fee0 = lines.find((l) => l.gl_code === '6112');
  const d0: any = fee0?.driver || {};
  if (!fee0 || fee0.override || d0.method !== 'mgmtPct' || !d0.priorMonth) return { lines, iterations: 0, moved: 0, solved: false };
  let cur = lines;
  let it = 0, moved = 0;
  for (; it < maxIter; it++) {
    const co = companionOf(cur);
    const i6112 = cur.findIndex((l) => l.gl_code === '6112');
    const fee = cur[i6112];
    const extra = co.income.map((v) => r2(v));
    const withExtra = [...cur];
    withExtra[i6112] = { ...fee, driver: { ...(fee.driver as any), feeExtra: extra, feeExtraFrom: co.code } as any };
    const next = rebuildFee(withExtra);
    const nf = next.find((l) => l.gl_code === '6112')!;
    moved += Math.abs(sum(nf.months) - sum(fee.months));
    cur = next;
    // the fee did not move, so the companion built on it is the one its basis already carries
    if (nf.months.every((v, i) => Math.abs(v - fee.months[i]) < 1)) return { lines: cur, iterations: it + 1, moved: r2(moved), solved: true };
  }
  return { lines: cur, iterations: it, moved: r2(moved), solved: false };
}

/** Check 4: parent fee + companion fee against the rate on the combined prior-month income (whole dollars). */
export function feeCheck(parent: BudgetLine[], co: CompanionBuild, rates: number[], before: number | null): { expected: number; actual: number; diff: number } | null {
  const fee = parent.find((l) => l.gl_code === '6112');
  const coFee = co.lines.find((l) => l.gl_code === '6112');
  if (!fee || !coFee) return null;
  const inc = rollup(new Map(parent.map((l) => [l.gl_code, l.months]))).get('5500') || zero12();
  const ex = co.income;
  const expected = r2(inc.reduce((s, _v, i) => s + Math.round(((i === 0 ? (before || inc[0]) : inc[i - 1]) + (i === 0 ? ex[0] : ex[i - 1])) * (Number(rates[i]) || 0)), 0));
  const actual = r2(sum(fee.months) + sum(coFee.months));
  return { expected, actual, diff: r2(actual - expected) };
}

/** Defaults for a new TPNDC add-on (handoff 2026-12-04): the Chevron lease as amended 8/1/2026, parking, Kara's basis;
    the open decisions start where Kara's 2026 template was (D1 a, no true-up, no SP in CAM, Payroll tab, Plaza minimums). */
/** Months for a typed line: `annual` flat, quarterly from calendar `month`, or once in `month` (budget-month order). The
    panel keeps annual / spread / month on the line so it can be edited again (mirrored by coMonths in public/app.js). */
export function spreadMonths(annual: number, spread: 'flat' | 'q' | 'once', month: number | null, startMonth = 1): Months {
  const m = zero12(), a = r2(Number(annual) || 0);
  if (!a) return m;
  const idx = (cal: number): number => idxOfCal(cal, startMonth);
  if (spread === 'once') m[idx(month || 12)] = a;
  else if (spread === 'q') { const q = r2(a / 4); for (let k = 0; k < 4; k++) m[idx(((Number(month) || 2) - 1 + 3 * k) % 12 + 1)] = k === 3 ? r2(a - q * 3) : q; }
  else return flat12(a);
  return m;
}
const typedLine = (gl: string, annual: number, spread: 'flat' | 'q' | 'once', month: number | null, note: string, startMonth: number) =>
  ({ gl, annual, spread, month, note, months: spreadMonths(annual, spread, month, startMonth) });

export function companionDefaults(code: string, startMonth = 1): CompanionInputs {
  if (code === 'tpndc') return {
    code,
    lease: { gl: '5118', monthly: 90497.63, stepMonth: 8, stepTo: 93122.06, note: 'Chevron (CUSA) NNN office lease through 7/31/2031, 3% every 8/1; all suites one rent since the 8/1/2026 amendment' },
    mirrorGpr: true,
    parking: { gl: '5161', monthly: 2200 },
    camBasis: 'gl', reTaxTotal: null, trueUp: null, spInCam: false, payroll: { mode: 'roster' }, spMinimums: 'plaza',
    // 6920 at the clean run rate (handoff): Kevin's quarterly PM $7,137.50 + 3%, a heat-pump repair allowance, Butler
    // generator inspections. Not the Nov T12's $41,669 (five PM invoices, one paid late). Edit or remove before Build.
    lines: [
      typedLine('6920', 29406.52, 'q', 2, "Kevin's Plumbing & Heating geothermal PM: $6,500 HVAC + $637.50 cooling tower per quarter, + 3%", startMonth),
      typedLine('6920', 5000, 'flat', null, 'Heat-pump repair allowance (T12: $4,884 incl. a glycol refill)', startMonth),
      typedLine('6920', 2400, 'flat', null, 'Butler generator inspections (T12: $2,373)', startMonth),
    ],
    sp: [], spSplit: [], spProjects: {},
    // Troy 2026-12-07 ("Fix 1", "Fix 3"): electric off TPNDC's own T12 + 3%; bonus and commissions off its own T12
    ownHistory: { '6604': 0.03, '6408': 0, '6410': 0 },
  };
  return { code, lease: { gl: '5118', monthly: 0 }, mirrorGpr: true, parking: null, camBasis: 'gl', payroll: { mode: 'roster' }, spMinimums: 'plaza', lines: [], sp: [], spSplit: [] };
}

/** How a companion line is built, in words (the panel's grid and the Excel TPNDC tab). */
export function companionDriverLabel(l: BudgetLine, b: Pick<CompanionBuild, 'pct' | 'recoverable'>, monthName: (budgetIdx: number) => string = (i) => `month ${i + 1}`): string {
  // a line typed on the companion's budget: what was typed, and the formula it stands in for
  if (l.override && (l.driver as any)?.linked) {
    const lk = (l.driver as any).linked;
    const f = companionDriverLabel({ ...l, override: false, months: lk.months || l.months, driver: lk } as BudgetLine, b, monthName);
    return `Typed on the TPNDC budget; the formula would be ${f} ($${Math.round(sum(m12(lk.months))).toLocaleString('en-US')}). Unlock to go back to it.`;
  }
  if (l.override && (l.driver as any)?.method === 'manual' && !(l.driver as any)?.kind) return 'Typed on the TPNDC budget (no formula for this GL).';
  const d: any = l.driver || {};
  const p = Math.round(b.pct * 10000) / 100, k = Math.round((1 - b.pct) * 10000) / 100;
  const $ = (v: number, c = false): string => `$${Number(v || 0).toLocaleString('en-US', c ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
  const one = (kind: string): string => {
    switch (kind) {
      case 'lease': return `Lease: ${$(d.monthly, true)}/mo${d.stepTo ? `, ${$(d.stepTo, true)}/mo from ${monthName(l.months.findIndex((v) => v === d.stepTo))}` : ''}`;
      case 'gprMirror': return `${l.gl_code === '5003' ? 'minus' : 'equals'} the rent on ${d.of} (4994 + 5003 net to 0, as Kara's template)`;
      case 'parking': return `${$(d.monthly, true)}/mo flat`;
      case 'split': return `TPND's line × ${p}/${k} (${d.how === 'engine' ? 'engine-built: the split-out of the gross' : 'history-built: TPND posts net of the journal'})`;
      case 'reTaxTotal': return `${p}% of the Plaza's ${$(d.total)} RE tax, flat (D2)`;
      case 'payroll': return WAGE_GLS.includes(l.gl_code) ? `Payroll tab: the people ticked to TPNDC${d.tpndAdj != null ? ` × TPND's budget ÷ its Payroll-tab wages (${Number(d.tpndAdj).toFixed(2)}: TPND's position vacancy / typed line)` : ''}` : 'TPND\'s line × TPNDC wages ÷ TPND wages';
      case 'payrollShare': return `${Math.round(Number(d.pct) * 10000) / 100}% of the Plaza's payroll on this GL (D5)`;
      case 'own': return `typed in the TPNDC panel${d.recoverable === false ? '; not recoverable' : ''}`;
      case 'ownHistory': return `TPNDC's own T12, the same month a year back${Number(d.growth) ? ` + ${Math.round(Number(d.growth) * 10000) / 100}%` : ''}${d.was === 'split' ? ' (not TPND × the split: TPND carries amounts the journal does not move)' : d.was === 'payroll' ? ' (not TPND × the wage ratio: TPND\'s is residential pay)' : ''}`;
      case 'sp': return 'typed SP';
      case 'spSplit': return `TPND's SP line × ${p}/${k} (TPND's line is its ${k}% share)`;
      case 'spProject': return `${p}% of a ${$(d.total)} Plaza project, in TPND's months`;
      case 'spMinimum': return `SP minimum ${$(d.min)} on TPNDC alone (D6)`;
      case 'trueUp': return 'prior-year true-up (D3; + refund paid, − received)';
      case 'cam': return `recoverable opex ÷ 12, flat: ${$(b.recoverable.total)} pool (D1 ${d.basis === 'pool' ? 'b, the true-up pool' : 'a, TPNDC GL'}${d.spInCam ? ' + SP' : ''})`;
      case 'taxRecovery': return '6116 ÷ 12, flat (the tax estimate billed)';
      default: return kind;
    }
  };
  const parts: string[] = Array.isArray(d.parts) ? d.parts : [d.kind];
  return parts.map(one).join(' + ');
}

/* THE SP REVIEW (Troy 2026-12-04: "The SP review needs WAY more information and a way better way to review than it
   currently does. Please make sure the interface is very easy to understand and work."). One row per special project
   either book carries or either book's history shows: what it is, when it lands, TPND's line, its treatment, each book's
   share, whether Chevron reimburses it through CAM, the T12s and last year's budgets, and what (if anything) is left to
   do. Pure; the route layer passes the history by GL (annual totals). */
export interface SpHistory { label: string; period?: string; by: Record<string, number> }
export interface SpReviewRow {
  key: string; gl: string;
  /** tpnd = a TPND SP line (or one with a saved treatment); own = typed at TPNDC (`idx` into cfg.sp); minimum = D6 top-up;
      trueUp = D3; history = no budget in either book this year, only history; typed = typed on the companion's own
      budget on a GL no other row carries */
  kind: 'tpnd' | 'own' | 'minimum' | 'trueUp' | 'history' | 'typed';
  idx?: number;
  how: SpProject['how'] | null;
  /** budget-month indexes TPND's / TPNDC's amount lands in */
  tpnd: number; tpndMonths: number[];
  tpndc: number; tpndcMonths: number[];
  plaza: number;
  total: number | null;
  /** project: what TPND's line should be, and TPND's line less that (0 = agrees) */
  tpndShould: number | null; gap: number;
  cam: boolean; camExplicit: boolean;
  hist: (number | null)[];
  about: string; note: string | null;
  /** what to do next, in words ('' = nothing) */
  todo: string;
  /** the companion's amount was typed on its own budget: what the formula would be (null = not typed) */
  typedFormula?: number | null;
  /** the companion's months (budget order) */
  tpndcM?: number[];
}
export interface SpReview {
  pct: number; rows: SpReviewRow[]; histLabels: { label: string; period?: string }[];
  totals: { tpnd: number; tpndc: number; plaza: number; cam: number; camMonthly: number; hist: (number | null)[]; open: number };
  camDefault: boolean; minimums: 'plaza' | 'own';
}

export function companionSpReview(a: {
  tpnd: BudgetLine[]; build: CompanionBuild; cfg: CompanionInputs;
  /** e.g. TPND T12, TPNDC T12, TPND last year's budget, TPNDC last year's budget (any may be missing) */
  history?: SpHistory[];
  /** what TPND's line is built from, in words (its note, contract vendors); the route layer fills it */
  about?: Record<string, string>;
}): SpReview {
  const { build: b, cfg } = a;
  const pct = b.pct, k = 1 - pct;
  const hist = a.history || [];
  const tp = new Map(a.tpnd.map((l) => [l.gl_code, l]));
  const plan = spPlanOf(cfg);
  const camDefault = !!cfg.spInCam;
  const isSpRow = (gl: string): boolean => inR(gl, 7321, 7499) && gl !== '7491' && gl !== '7499';
  const idxs = (m: number[]): number[] => m.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const hOf = (gl: string): (number | null)[] => hist.map((h) => (h.by[gl] != null ? r2(h.by[gl]) : null));
  const rows: SpReviewRow[] = [];
  const seen = new Set<string>();
  // TPND's projects: every TPND SP line with money, every GL with a saved treatment
  const tpGls = new Set<string>([...a.tpnd.filter((l) => isSpRow(l.gl_code) && l.gl_code !== '7490' && l.months.some((v) => v)).map((l) => l.gl_code), ...Object.keys(plan).filter((gl) => plan[gl].how !== 'none')]);
  for (const gl of [...tpGls].sort((x, y) => n(x) - n(y))) {
    const t = m12(tp.get(gl)?.months);
    const p = plan[gl] || { how: 'none' as const };
    const part = b.spParts.find((x) => x.source === 'tpnd' && x.gl === gl);
    const ty = b.spParts.find((x) => x.source === 'typed' && x.gl === gl);
    const co = ty ? ty.months : part ? part.months : zero12();
    const tpTot = sum(t), coTot = sum(co);
    const total = p.how === 'project' ? r2(Number(p.total) || 0) : null;
    const should = p.how === 'project' ? r2((total || 0) * k) : null;
    const gap = should != null ? r2(tpTot - should) : 0;
    const money = (v: number): string => `$${Math.round(v).toLocaleString('en-US')}`;
    let todo = '';
    if (p.how === 'project' && Math.abs(gap) >= 1) todo = `TPND's line is ${money(tpTot)}; its ${Math.round(k * 10000) / 100}% share is ${money(should!)}.`;
    else if (p.how === 'share' && !tpTot && !ty) todo = 'TPND has no line here, so TPNDC carries nothing.';
    rows.push({ key: `tpnd:${gl}`, gl, kind: 'tpnd', how: p.how, tpnd: tpTot, tpndMonths: idxs(t), tpndc: coTot, tpndcMonths: idxs(co), tpndcM: [...co],
      plaza: p.how === 'project' ? r2(total || 0) : r2(tpTot + coTot), total, tpndShould: should, gap,
      cam: ty ? ty.cam : p.how === 'none' ? false : (p.cam ?? camDefault), camExplicit: p.cam != null, hist: hOf(gl), about: (a.about || {})[gl] || '', note: p.note || null, todo,
      typedFormula: ty ? ty.formula ?? 0 : null });
    seen.add(gl);
  }
  // typed at TPNDC
  for (const x of b.spParts.filter((s) => s.source === 'own')) {
    const ln = (cfg.sp || [])[x.idx!];
    rows.push({ key: `own:${x.idx}`, gl: x.gl, kind: 'own', idx: x.idx, how: null, tpnd: 0, tpndMonths: [], tpndc: x.amount, tpndcMonths: idxs(x.months),
      plaza: x.amount, total: null, tpndShould: null, gap: 0, cam: x.cam, camExplicit: ln?.cam != null, hist: hOf(x.gl), about: '', note: x.note || null, todo: x.amount ? '' : 'Type the amount.' });
    seen.add(x.gl);
  }
  // typed rows with no amount yet are not in spParts: show them so they can be filled in
  const typedPart = (gl: string): SpPart | undefined => b.spParts.find((x) => x.source === 'typed' && x.gl === gl);
  (cfg.sp || []).forEach((ln, idx) => {
    if (b.spParts.some((x) => x.source === 'own' && x.idx === idx)) return;
    const gl = String(ln.gl || '').trim();
    // its GL typed on the companion's budget: that line stands in for this one (shown on its own row below)
    const ty = gl ? typedPart(gl) : undefined;
    if (ty) {
      rows.push({ key: `own:${idx}`, gl, kind: 'own', idx, how: null, tpnd: 0, tpndMonths: [], tpndc: 0, tpndcMonths: [], plaza: 0, total: null, tpndShould: null, gap: 0,
        cam: ln.cam ?? camDefault, camExplicit: ln.cam != null, hist: hOf(gl), about: '', note: ln.note || null, todo: '', typedFormula: r2(sum(m12(ln.months))) });
      return;
    }
    rows.push({ key: `own:${idx}`, gl, kind: 'own', idx, how: null, tpnd: 0, tpndMonths: [], tpndc: 0, tpndcMonths: [], plaza: 0, total: null, tpndShould: null, gap: 0,
      cam: ln.cam ?? camDefault, camExplicit: ln.cam != null, hist: gl ? hOf(gl) : hist.map(() => null), about: '', note: ln.note || null, todo: gl ? 'Type the amount.' : 'Pick the GL and type the amount.' });
  });
  for (const x of b.spParts.filter((s) => s.source === 'minimum')) {
    rows.push({ key: `min:${x.gl}`, gl: x.gl, kind: 'minimum', how: null, tpnd: 0, tpndMonths: [], tpndc: x.amount, tpndcMonths: idxs(x.months), plaza: x.amount, total: null,
      tpndShould: null, gap: 0, cam: x.cam, camExplicit: false, hist: hOf(x.gl), about: `Tops TPNDC up to the ${'$' + Number(SP_MINIMUMS[x.gl] || 0).toLocaleString('en-US')} minimum (D6)`, note: null, todo: '' });
    seen.add(x.gl);
  }
  for (const x of b.spParts.filter((s) => s.source === 'trueUp')) {
    rows.push({ key: 'trueUp', gl: '7490', kind: 'trueUp', how: null, tpnd: 0, tpndMonths: [], tpndc: x.amount, tpndcMonths: idxs(x.months), plaza: x.amount, total: null,
      tpndShould: null, gap: 0, cam: false, camExplicit: false, hist: hOf('7490'), about: 'Prior-year true-up (D3): + refund paid to Chevron, − received', note: x.note || null, todo: '' });
    seen.add('7490');
  }
  // typed on the companion's own budget, on a GL no TPND row shows: its own row (it replaced any own / minimum / true-up)
  for (const x of b.spParts.filter((s) => s.source === 'typed')) {
    if (rows.some((r) => r.kind === 'tpnd' && r.gl === x.gl)) continue;
    rows.push({ key: `typed:${x.gl}`, gl: x.gl, kind: 'typed', how: null, tpnd: 0, tpndMonths: [], tpndc: x.amount, tpndcMonths: idxs(x.months), tpndcM: [...x.months],
      plaza: x.amount, total: null, tpndShould: null, gap: 0, cam: x.cam, camExplicit: plan[x.gl]?.cam != null, hist: hOf(x.gl), about: '', note: x.note || null, todo: '',
      typedFormula: x.formula ?? 0 });
    seen.add(x.gl);
  }
  // history only: spent at either book (or budgeted last year), nothing budgeted this year
  const hGls = new Set<string>();
  for (const h of hist) for (const [gl, v] of Object.entries(h.by)) if (isSpRow(gl) && Math.abs(Number(v) || 0) >= 1) hGls.add(gl);
  for (const gl of [...hGls].filter((g) => !seen.has(g)).sort((x, y) => n(x) - n(y))) {
    rows.push({ key: `hist:${gl}`, gl, kind: 'history', how: null, tpnd: 0, tpndMonths: [], tpndc: 0, tpndcMonths: [], plaza: 0, total: null, tpndShould: null, gap: 0,
      cam: false, camExplicit: false, hist: hOf(gl), about: '', note: null, todo: '' });
  }
  const pool = b.recoverable.items.filter((x) => x.from === 'sp').reduce((s, x) => s + x.amount, 0);
  const T = (f: (r: SpReviewRow) => number): number => r2(rows.reduce((s, r) => s + f(r), 0));
  return {
    pct, rows, histLabels: hist.map((h) => ({ label: h.label, period: h.period })),
    totals: { tpnd: T((r) => r.tpnd), tpndc: T((r) => r.tpndc), plaza: T((r) => r.plaza), cam: r2(pool), camMonthly: r2(pool / 12),
      hist: hist.map((_h, i) => { const vs = rows.map((r) => r.hist[i]).filter((v) => v != null) as number[]; return vs.length ? r2(vs.reduce((s, v) => s + v, 0)) : null; }),
      open: rows.filter((r) => r.todo).length },
    camDefault, minimums: cfg.spMinimums === 'own' ? 'own' : 'plaza',
  };
}

/* THE HISTORY COMPARISON (Troy 2026-12-07: "I would like to be able to compare this budget draft to historical before
   generating. Ideally, add an exclusion toggle for the December, which would move any totals to T11. If it works better,
   we could use Dec '26 Budget instead as well."). The companion's own statement grid gets the T12 beside each line, with
   three December choices:
     keep   — the T12 as posted, against the budget's 12 months;
     drop   — the T11 (the T12 less its December), against the budget's 11 months less its December (like for like);
     budget — the T11 plus the companion's budget for the December after the T12's, against the budget's 12 months.
   Display only: nothing here changes a line. Pure; the route layer passes the statements as calendar months by GL. */
export type HistDecMode = 'keep' | 'drop' | 'budget';
/** A statement on file as calendar series (Jan..Dec) by GL, and the year each calendar month's column is from. */
export interface HistStmt { label: string; period: string; cal: Record<string, Months>; years: (number | null)[] }
export interface HistCompareCell { budget: number; hist: number; diff: number; pct: number | null; /** the history by budget month (the same calendar month a year or two back) */ histMonths?: Months }
export interface HistCompareRow extends HistCompareCell { gl: string; inBudget: boolean; inHist: boolean; folded?: string[] }
export interface HistCompare {
  mode: HistDecMode;
  /** what the history column is (e.g. "T11 Jan–Nov 2026") and what the budget figure it is set against is */
  histLabel: string; budgetLabel: string;
  /** budget-month indexes left out of the budget figure (drop: the budget's December) */
  budgetSkip: number[];
  /** which month each budget month's history is, e.g. "Jan-26", "Dec-25", "Dec-26 bud" ('' = none: drop's December) */
  histMonthLabels: string[];
  rows: HistCompareRow[];
  totals: { income: HistCompareCell; opex: HistCompareCell; noi: HistCompareCell; sp: HistCompareCell };
}
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The GLs a comparison carries: income, operating expense and special projects, detail lines only (no subtotals). */
const HIST_TOTAL_CODES = new Set([...rollup(new Map()).keys()]);
const histGlShown = (gl: string): boolean => !HIST_TOTAL_CODES.has(gl) && (inR(gl, 4994, 5189) || inR(gl, 6101, 7069) || inR(gl, 7321, 7499));
const cell = (budget: number, hist: number): HistCompareCell => {
  const b = r2(budget), h = r2(hist), diff = r2(b - h);
  return { budget: b, hist: h, diff, pct: Math.abs(h) >= 0.5 ? r2((diff / Math.abs(h)) * 10000) / 10000 : null };
};
/** null when the mode cannot be built (budget: no companion budget on file with the December after the T12's). */
export function companionHistCompare(a: {
  lines: BudgetLine[]; startMonth: number; t12: HistStmt; bud?: HistStmt | null; mode: HistDecMode;
  /** GLs compared under another (the Yardi export's fold, 5160 → 5161), on both sides */
  fold?: Record<string, string>;
}): HistCompare | null {
  const { t12, mode } = a;
  const decYear = t12.years[11];
  if (mode === 'budget') {
    if (!a.bud) return null;
    const by = a.bud.years[11];
    if (decYear != null && by != null && by !== decYear + 1) return null;
    if (!Object.values(a.bud.cal).some((m) => Math.abs(m[11]) >= 0.005)) return null;
  }
  // the budget's December (its budget-month index) is left out only in drop
  const decIdx = (11 - ((Number(a.startMonth) || 1) - 1) + 12) % 12;
  const budgetSkip = mode === 'drop' ? [decIdx] : [];
  const budMap = new Map<string, Months>(), histMap = new Map<string, Months>();
  const fold = a.fold || {}, folded = new Map<string, Set<string>>();
  const add = (map: Map<string, Months>, gl: string, m: Months) => {
    const to = fold[gl] || gl;
    if (to !== gl && m.some((v) => Math.abs(v) >= 0.005)) { if (!folded.has(to)) folded.set(to, new Set()); folded.get(to)!.add(gl); }
    const cur = map.get(to);
    map.set(to, cur ? cur.map((v, i) => r2(v + m[i])) as Months : m);
  };
  for (const l of a.lines) if (histGlShown(l.gl_code)) add(budMap, l.gl_code, l.months.map((v, i) => (budgetSkip.includes(i) ? 0 : v)) as Months);
  const histGls = new Set(Object.keys(t12.cal));
  if (mode === 'budget') for (const [gl, m] of Object.entries(a.bud!.cal)) if (Math.abs(m[11]) >= 0.005) histGls.add(gl);
  for (const gl of histGls) {
    if (!histGlShown(gl)) continue;
    const h = (t12.cal[gl] || zero12()).slice() as Months;
    if (mode !== 'keep') h[11] = mode === 'budget' ? r2(a.bud?.cal[gl]?.[11] ?? 0) : 0;
    add(histMap, gl, h);
  }
  const gls = [...new Set([...budMap.keys(), ...histMap.keys()])].sort((x, y) => +x - +y);
  // history months in budget-month order: budget month i is calendar month (start − 1 + i) % 12
  const sm = Number(a.startMonth) || 1;
  const byBudget = (m: Months | undefined): Months => Array.from({ length: 12 }, (_, i) => r2((m || zero12())[(sm - 1 + i) % 12])) as Months;
  const rows: HistCompareRow[] = gls.map((gl) => ({
    gl, inBudget: budMap.has(gl), inHist: histMap.has(gl), ...(folded.has(gl) ? { folded: [...folded.get(gl)!].sort() } : {}),
    ...cell(sum(budMap.get(gl) || zero12()), sum(histMap.get(gl) || zero12())), histMonths: byBudget(histMap.get(gl)),
  })).filter((r) => Math.abs(r.budget) >= 0.005 || Math.abs(r.hist) >= 0.005);
  const rb = rollup(budMap), rh = rollup(histMap);
  const tot = (c: string): HistCompareCell => ({ ...cell(T(rb, c), T(rh, c)), histMonths: byBudget(rh.get(c)) });
  const budYr = a.bud?.years[11] ?? (decYear != null ? decYear + 1 : null);
  const histMonthLabels = Array.from({ length: 12 }, (_, i) => {
    const c = (sm - 1 + i) % 12, y = c === 11 && mode === 'budget' ? budYr : t12.years[c];
    if (c === 11 && mode === 'drop') return '';
    return `${MON3[c]}${y != null ? `-${String(y).slice(2)}` : ''}${c === 11 && mode === 'budget' ? ' bud' : ''}`;
  });
  const T = (m: Map<string, Months>, c: string) => sum(m.get(c) || zero12());
  const yy = (y: number | null | undefined) => (y != null ? ` ${y}` : '');
  // the T12's first and last calendar month by year (its columns run e.g. Dec 2025 – Nov 2026)
  const order = t12.years.map((y, c) => ({ c, k: (y ?? 0) * 12 + c })).filter((x) => t12.years[x.c] != null).sort((p, q) => p.k - q.k);
  const first = order[0], last = order[order.length - 1];
  const span = (from: { c: number } | undefined, to: { c: number } | undefined) => from && to ? `${MON3[from.c]}${yy(t12.years[from.c])} – ${MON3[to.c]}${yy(t12.years[to.c])}` : t12.period;
  const noDec = order.filter((x) => x.c !== 11);
  const histLabel = mode === 'keep' ? `T12 ${span(first, last)}`
    : mode === 'drop' ? `T11 ${span(noDec[0], noDec[noDec.length - 1])} (no Dec${yy(decYear)})`
    : `T11 + Dec${yy(decYear != null ? decYear + 1 : a.bud?.years[11])} budget`;
  const budgetLabel = mode === 'drop' ? 'Budget less December' : 'Budget';
  return {
    mode, histLabel, budgetLabel, budgetSkip, histMonthLabels, rows,
    totals: { income: tot('5500'), opex: tot('7279'), noi: tot('7280'), sp: tot('7500') },
  };
}
/** A statement's calendar series and the year of each calendar month's column (the latest column that lands on it). */
export function histStmtOf(label: string, period: string, stmt: { monthCal: number[]; monthYear?: number[]; rows: { gl: string | number; months: number[] }[] }): HistStmt {
  const cal: Record<string, Months> = {};
  const years: (number | null)[] = Array(12).fill(null);
  const hasData = (i: number) => stmt.rows.some((r) => Math.abs(Number(r.months?.[i]) || 0) >= 0.005);
  stmt.monthCal.forEach((m, i) => {
    const c = ((m || i + 1) - 1 + 12) % 12, y = stmt.monthYear?.[i];
    if (y != null && hasData(i) && (years[c] == null || y > years[c]!)) years[c] = y;
  });
  for (const r of stmt.rows) {
    const m = zero12();
    (r.months || []).forEach((v, i) => { const c = ((stmt.monthCal?.[i] || i + 1) - 1 + 12) % 12; m[c] = r2(m[c] + (Number(v) || 0)); });
    if (m.some((v) => v)) cal[String(r.gl)] = m;
  }
  return { label, period, cal, years };
}

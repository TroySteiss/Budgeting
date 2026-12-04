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
}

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
  /** TPND SP GLs whose companion share posts here: TPNDC = TPND's line × pct / (1 − pct) */
  spSplit?: string[];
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

export interface CompanionSplit { gl: string; tpnd: number; tpndc: number; gross: number; how: 'engine' | 'history' | 'typed'; driverGross?: number | null }
export interface CompanionCheck { key: string; ok: boolean; label: string; detail: string }
export interface BillingSegment { from: number; to: number; rent: number; parking: number; cam: number; tax: number; total: number }
export interface CompanionBuild {
  code: string; pct: number; startMonth: number;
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
    for (const gl of WAGE_GLS) { const m = rot(cal[gl]); if (m.some((v) => v)) coWage.set(gl, m); }
    const wageTot = (get: (gl: string) => Months): Months => WAGE_GLS.reduce((acc, gl) => acc.map((v, i) => r2(v + get(gl)[i])) as Months, zero12());
    const tpWage = wageTot(tpm);
    const coW = wageTot((gl) => coWage.get(gl) || zero12());
    const r = tpWage.map((v, i) => (v ? coW[i] / v : 0));
    // the roster's TPNDC payroll: wages from the Payroll tab, every other payroll line at TPND's own ratio to wages
    const roster = new Map<string, Months>();
    for (const [gl, m] of coWage) roster.set(gl, m);
    for (const l of a.tpnd) if (isPayroll(l.gl_code) && !WAGE_GLS.includes(l.gl_code)) {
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
      for (const [gl, m] of roster) put(gl, m, { kind: 'payroll', from: 'roster' });
      checks.push({ key: 'payroll', ok: true, label: 'Payroll: the Payroll tab\'s TPNDC allocation (D5)',
        detail: coWage.size ? 'Wages of the people ticked to TPNDC; the other payroll lines at TPND\'s ratio to wages.' : 'Nobody on the Payroll tab is allocated to TPNDC, so TPNDC carries no payroll.' });
    }
  }

  /* ---- TPNDC's own lines ---- */
  for (const ln of cfg.lines || []) {
    const gl = String(ln.gl || '').trim();
    if (!gl) continue;
    put(gl, m12(ln.months), { kind: 'own', ...(ln.recoverable === false ? { recoverable: false } : {}) }, ln.note);
  }

  /* ---- SP below the line: typed, TPND's share-split lines, the minimums (D6), the true-up (D3) ---- */
  for (const ln of cfg.sp || []) {
    const gl = String(ln.gl || '').trim();
    if (gl) put(gl, m12(ln.months), { kind: 'sp' }, ln.note);
  }
  for (const gl of cfg.spSplit || []) {
    const m = tpm(gl).map((v) => r2(v * ratio)) as Months;
    if (m.some((v) => v)) put(gl, m, { kind: 'spSplit', from: 'tpnd', pct });
  }
  if (cfg.spMinimums === 'own') {
    const dec = idxOfCal(12, sm);
    for (const [gl, min] of Object.entries(SP_MINIMUMS)) {
      const have = sum(out.get(gl)?.months || zero12());
      if (have < min) { const m = zero12(); m[dec] = r2(min - have); put(gl, m, { kind: 'spMinimum', min }); }
    }
  }
  if (cfg.trueUp && Number(cfg.trueUp.amount)) {
    const m = zero12(); m[idxOfCal(Number(cfg.trueUp.month) || 2, sm)] = r2(Number(cfg.trueUp.amount));
    put('7490', m, { kind: 'trueUp' }, cfg.trueUp.note);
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
  if (cfg.spInCam) for (const l of out.values()) {
    if (!isSp(l.gl_code) || l.gl_code === '7490' || l.gl_code === '7491' || l.gl_code === '7499') continue;
    const v = sum(l.months);
    if (v) items.push({ gl: l.gl_code, amount: v, from: 'sp' });
  }
  const recTotal = r2(items.reduce((s, x) => s + x.amount, 0));
  const tax = sum(out.get('6116')?.months || zero12());
  const camM = r2(recTotal / 12), taxM = r2(tax / 12);
  if (recTotal) put('5183', Array(12).fill(camM) as Months, { kind: 'cam', basis: cfg.camBasis === 'pool' ? 'pool' : 'gl', pool: recTotal, spInCam: !!cfg.spInCam });
  if (tax) put('5185', Array(12).fill(taxM) as Months, { kind: 'taxRecovery', of: '6116' });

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
  const off = splits.filter((s) => s.how === 'engine' && s.driverGross && Math.abs(s.gross - s.driverGross) >= 1);
  checks.push({ key: 'split', ok: !off.length, label: 'Split GLs: TPND + TPNDC = gross',
    detail: `Every split GL, every month (TPNDC = TPND × ${Math.round(pct * 10000) / 100}/${Math.round((1 - pct) * 10000) / 100}).` + off.map((s) => ` ${s.gl}: TPND's line was changed after its split, so the gross is ${money(s.gross)} against its formula's ${money(s.driverGross!)}; TPNDC follows TPND's line (${money(s.tpndc)}).`).join('') });
  const recGap = r2(sum(g('5183')) + sum(g('5185')) - recTotal - tax);
  checks.push({ key: 'recovery', ok: Math.abs(recGap) < 1, label: 'Recoveries = recoverable opex + RE tax',
    detail: `CAM ${money(sum(g('5183')))} + tax ${money(sum(g('5185')))} vs pool ${money(recTotal)} + RE tax ${money(tax)}${Math.abs(recGap) >= 1 ? ` (off ${money(recGap)})` : ''}.` });

  return {
    code, pct, startMonth: sm, lines, income, opex, noi, noiTotal: sum(noi), sp: sum(t.get('7500') || zero12()),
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
    sp: [], spSplit: [],
  };
  return { code, lease: { gl: '5118', monthly: 0 }, mirrorGpr: true, parking: null, camBasis: 'gl', payroll: { mode: 'roster' }, spMinimums: 'plaza', lines: [], sp: [], spSplit: [] };
}

/** How a companion line is built, in words (the panel's grid and the Excel TPNDC tab). */
export function companionDriverLabel(l: BudgetLine, b: Pick<CompanionBuild, 'pct' | 'recoverable'>, monthName: (budgetIdx: number) => string = (i) => `month ${i + 1}`): string {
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
      case 'payroll': return WAGE_GLS.includes(l.gl_code) ? 'Payroll tab: the people ticked to TPNDC' : 'TPND\'s line × TPNDC wages ÷ TPND wages';
      case 'payrollShare': return `${Math.round(Number(d.pct) * 10000) / 100}% of the Plaza's payroll on this GL (D5)`;
      case 'own': return `typed in the TPNDC panel${d.recoverable === false ? '; not recoverable' : ''}`;
      case 'sp': return 'typed SP';
      case 'spSplit': return `TPND's SP line × ${p}/${k}`;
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

import { rosterWagesFor, rosterCoverage, type RosterLink } from './payroll-data.js';
import { contractsFor, contractsForYear, contractYears, saveContract, deleteContract, syncContractList, getContract } from './contracts.js';
import { contractMonths as contractMonthsOf } from '../shared/annual.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { query, tx, inRegion, regionOfRequest, currentRegion, REGIONS } from './db.js';
import { buildContractsWorkbook } from './contracts-xlsx.js';
import { logChange, withChangeCtx, changeLabel, noteLineDiffs, trackingChanges, diffLines, flushChangeLog } from './change-log.js';
import { requireAuth, requireAdmin, login, logout, status } from './auth.js';
import { parseUwBook, parseUad, parseComparison, parseSellerT12, parsePayrollModel, parseReviewDraft, parseReviewDrafts, type ReviewDraft, parseComparisonActuals, type ComparisonActualsParsed, parseBudgetCsvBlocks, budgetCsvBlockText, parseMonarchStatement, parseYardiBudgetTemplate, parsePayrollTemplate, detectUploadKind, parseReviewApply, type BudgetCsvParsed } from './importers.js';
import {
  generateAnnualLines, regenerateAnnual, defaultAnnualInputs, copyFormulas, sectionFormulaSource, applyY1Plan, clearY1Plan, y1Check, type Y1Plan, stmtCalendar, trailing12, monthKey, monthStatement, t12ReviewRows, T12_REVIEW_MIN, rebaseT12, t12EndOf, annualizedFromCal,
  acqCalendarPlan, applyPlanSlice, postedSinceClosing, type AcqHistory, sellerFillT12, dqChain, fitToT12, acqDelinquency, applyT12Adjust, FIXED_ANNUAL_GLS, y1MonthsIn, uwCheck, sinceClosing, contractLine, ACQ_FIT_DEFAULT, TURN_EXPENSE_GLS, expirationsFromLeases, lagMonths, type AcqPlan,
  refFromCalendar, refColumn, ENGINE_VERSION, changesSince, effectiveRules, followsDefaults, builtinShape, shapeRule, ruleShapeOf, isEngineRule, CORP_RATES, type AnnualRule, budgetRefLabel, formulaSetFromBudget, applyFormulaSet, formulaOverride, formulaSetGls, corpGuidanceLine, scalePlanLines, taxFloor, uwDqBundle, fillCalMonths, mgmtFeeOnIncome, mgmtFeeRates, vacancyMonthOverride, fillDeadMonths, capUtilityRecovery, timingDefaultsFromRules, flatFeeBilling, applyShapeFrom, summaryColumn, summaryLabels, NOI_XFIX_GLS, type SummaryCol, type FormulaSet, type TemplateData, type StmtData, type AnnualSources, gprStepsForTarget, gprStepsSummary, FLAT_FEE_PROPERTIES, ALLOC_OUT_DEFAULTS, allocOutFor, guidanceCheck, DEFAULT_GUIDANCE, normalizeGuidance, elevatedInsuranceRate, type BudgetGuidance, noiQuarters, refollowMgmtFee, spikeShare, isFyBudgetStmt, clearRowFormula, defaultMgmtPct } from '../shared/annual.js';
import { loadAnnualRules } from './annual-rules.js';
import { reviewCell, normalizeReviewRules, DEFAULT_REVIEW_RULES, REVIEW_KINDS, REVIEW_FIX_KINDS, type ReviewRule, type ReviewResult } from '../shared/review.js';
import { planApply, refileReviewLine, type ApplyRow, type ApplyPlan } from '../shared/reviewApply.js';
import { buildBudgetCsv, reviseBudgetCsv, CSV_FOLD } from './csv-export.js';
import { buildCompanion, solveCompanionFee, feeCheck, companionDefaults, companionDriverLabel, companionSpReview, companionHistCompare, histStmtOf, type HistStmt, type HistCompare, type HistDecMode, type SpHistory, type SpReview, type CompanionInputs, type CompanionBuild } from '../shared/companion.js';
import { buildReviewWorkbook, buildPortfolioWorkbook, type ReviewArgs } from './xlsx-export.js';
import { budgetEmail, toEml, BUDGET_EMAIL_TO, BUDGET_EMAIL_CC } from './budget-email.js';
import {
  CoaAccount, BudgetLine, BudgetInputs, UwSnapshotData, CompWeights, Months,
  generateLines, regenerate, rebalanceCategory, defaultInputs, computeTieout, PCODES,
  kpis, categoryTotals, t12CategoryShapes, tieNoiToUw, tieIncomeToUw, DEFAULT_NOI_FLEX,
  calendarSlice, monthLabels, applyRounding, zero12, r2, sum, rollup, rotate12, CURVES, WAGE_GLS, type Lease, type SellerUtilRow,
  actualizeFromComparison, applyActuals, injectPreStartActuals, ownershipIndexOf, actualKey, parseActualKey, type ActualizedMonth,
  calYearOf, calMonthOf,
 companionNoiOf, recalcReview, draftChangedMonths, stillChanging, scaleKeepShape, hapOutOfGpr, clearedImportMonths, importShapeOf, parseNoteBreakdown, noteWithCheck, stripNoteCheck, combineNotes,
} from '../shared/domain.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });
export const router = Router();

/* async error wrapper → JSON 500 */
/* every handler runs inside its request's region (db.ts): queries hit only that region's schema.
   Re-entered here, not just in a middleware, because multer's stream callbacks drop the async context.
   It also opens the request's change context (change-log.ts): saved lines are logged with the action. */
const h = (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, next: NextFunction) => inRegion(regionOfRequest(req), () =>
    withChangeCtx(req.session?.username || '', changeLabel(req), () => fn(req, res))).catch(next);

// logChange: change-log.ts (queued, saved in batches; tagged with the budget and whether it came from a file)

/* ---------------- auth ---------------- */
router.post('/login', h(login as any));
router.post('/logout', logout);
router.get('/auth/status', h(status as any));
router.use(requireAuth);

/* ---------------- state ---------------- */
async function loadCoa(): Promise<CoaAccount[]> {
  return (await query<CoaAccount>('select code, name, kind, section, pcode, csv_order, display_order, curve, active from gl_accounts order by display_order')).rows;
}

router.get('/state', h(async (_req, res) => {
  const [coa, portfolios, properties, budgets, uws, comps, t12s, payrolls, rents] = await Promise.all([
    loadCoa(),
    query('select * from portfolios order by name'),
    query('select * from properties order by code'),
    query(`select b.id, b.property_code, b.year, b.label, b.budget_type, b.status, b.updated_at,
                  b.uw_snapshot_id, b.comp_set_id, b.rent_snapshot_id, b.payroll_model_id, b.t12_snapshot_id,
                  b.py_stmt_id, b.cy_budget_stmt_id, b.template_id,
                  b.inputs, p.name as property_name, p.units
           from budgets b join properties p on p.code=b.property_code order by b.updated_at desc`),
    query(`select u.id, u.property_code, u.label, u.created_at,
                  (u.data->>'noi')::numeric as noi, (u.data->>'egi')::numeric as egi, (u.data->>'units')::int as units
           from uw_snapshots u order by u.created_at desc`),
    query('select id, name, period, book, created_at from comp_sets order by created_at desc'),
    query('select id, property_code, label, period, book, created_at from t12_snapshots order by created_at desc'),
    query('select id, label, created_at from payroll_models order by created_at desc'),
    query(`select id, property_code, as_of, created_at,
                  (data->>'marketMonthly')::numeric as market_monthly,
                  (data->>'inPlaceMonthly')::numeric as inplace_monthly,
                  (data->>'units')::int as units,
                  -- which report it came from: uploads since 2026-11-23 say so; older ones by the file name Yardi gives a UAD
                  coalesce(data->>'report', case when exists (select 1 from uploads u where u.id = rent_snapshots.upload_id and u.filename ~* 'unit ?availability')
                                                 then 'uad' else 'rent_roll' end) as report
           from rent_snapshots order by created_at desc`),
  ]);
  // dashboard breakdown of each budget's CURRENT iteration: totals, ties vs
  // UW, override mix, save-point count — computed from the live lines
  const allLines = (await query('select budget_id, gl_code, months, override, driver from budget_lines')).rows;
  const spCounts = new Map((await query('select budget_id, count(*)::int as n from budget_snapshots group by 1')).rows.map((r: any) => [r.budget_id, r.n]));
  const byBudget = new Map<number, any[]>();
  for (const l of allLines) {
    if (!byBudget.has(l.budget_id)) byBudget.set(l.budget_id, []);
    byBudget.get(l.budget_id)!.push(l);
  }
  const uwById = new Map(uws.rows.map((u: any) => [u.id, u]));
  // annual budgets compare to their trailing-12 statement (or CY budget) — load the referenced statements once
  const refIds = [...new Set((budgets.rows as any[]).filter((b) => b.budget_type === 'annual').flatMap((b) => [b.py_stmt_id, b.cy_budget_stmt_id]).filter(Boolean))];
  const stmtById = new Map<number, any>();
  if (refIds.length) for (const r of (await query('select id, data from stmt_snapshots where id = any($1)', [refIds])).rows) stmtById.set(r.id, r.data);
  // every actual statement per property — the trailing-12 window is composed across them
  // budget statements per property: the guidance's NOI vs the current-year budget reads the FY one (Troy 2026-11-19)
  const budStmtsByProp = new Map<string, any[]>();
  if (refIds.length) for (const r of (await query(`select id, property_code, period, data from stmt_snapshots where kind='budget' order by created_at desc`)).rows) {
    if (!budStmtsByProp.has(r.property_code)) budStmtsByProp.set(r.property_code, []);
    budStmtsByProp.get(r.property_code)!.push(r);
  }
  const actualsByProp = new Map<string, any[]>();
  if (refIds.length) for (const r of (await query(`select id, property_code, data from stmt_snapshots where kind='actual' order by created_at desc`)).rows) {
    if (!actualsByProp.has(r.property_code)) actualsByProp.set(r.property_code, []);
    actualsByProp.get(r.property_code)!.push(r);
  }
  const [stmts, templates] = await Promise.all([
    query('select id, property_code, upload_id, kind, label, period, book, created_at from stmt_snapshots order by created_at desc'),
    // each template carries the two statements parsed out of its PriorFinancials (same upload)
    query(`select t.id, t.property_code, t.upload_id, t.budget_year, t.label, t.created_at,
                  a.id as py_stmt_id, a.period as actual_period, b.id as cy_budget_stmt_id, b.period as budget_period
             from template_snapshots t
             left join lateral (select id, period from stmt_snapshots s where s.upload_id = t.upload_id and s.property_code = t.property_code and s.kind = 'actual' order by id limit 1) a on true
             left join lateral (select id, period from stmt_snapshots s where s.upload_id = t.upload_id and s.property_code = t.property_code and s.kind = 'budget' order by id limit 1) b on true
            order by t.created_at desc`),
  ]);
  const stateGuidance = await loadGuidance();
  // every budget's inputs, kept before the loop below strips them from the payload (an annual budget reads its
  // acquisition budget's start month); and the UW snapshots behind those acquisition budgets (their Year-2 trend)
  const inputsById = new Map((budgets.rows as any[]).map((b) => [b.id, b.inputs || {}]));
  const acqUwIds = [...new Set((budgets.rows as any[]).filter((b) => b.budget_type !== 'annual' && b.uw_snapshot_id).map((b) => b.uw_snapshot_id))];
  const uwData = new Map<number, any>();
  if (acqUwIds.length) for (const r of (await query('select id, data from uw_snapshots where id = any($1)', [acqUwIds])).rows) uwData.set(r.id, r.data);
  for (const b of budgets.rows as any[]) {
    const ls = b.inputs?.companionOf ? ((await loadBudget(Number(b.id)).catch(() => null))?.lines || byBudget.get(b.id) || []) : byBudget.get(b.id) || [];
    const monthsMap = new Map(ls.map((l: any) => [l.gl_code, l.months]));
    const coSplitB = b.budget_type === 'annual' ? allocOutFor(b.inputs, b.property_code) : null;
    const builtCo = coSplitB && !companionNoiOf(b.inputs) ? await companionOf(b.inputs, coSplitB, ls as BudgetLine[], Number(b.year), String(b.property_code), undefined, Number(b.id)) : null;
    const k = kpis(monthsMap as any, Number(b.inputs?.capital) || 0, companionNoiOf(b.inputs) || builtCo?.build.noiTotal || (coSplitB ? (await companionT12Noi(coSplitB.to))?.amount || 0 : 0));
    let uw: any = b.uw_snapshot_id ? uwById.get(b.uw_snapshot_id) : null;
    let refLabel = 'UW';
    let guide: any = null;
    if (b.budget_type === 'annual') {
      // the guidance scorecard always reads the October T12 and the current budget, whatever the tie reference
      const py = stmtById.get(b.py_stmt_id);
      const own = actualsByProp.get(b.property_code) || [];
      const t12g = py ? trailing12([py, ...own.filter((r) => r.id !== b.py_stmt_id).map((r) => r.data)], { through: guideT12Key(Number(b.year), stateGuidance) }) : null;
      const fyStmts = budStmtsByProp.get(b.property_code) || [];
      const linkedB = fyStmts.find((r) => r.id === b.cy_budget_stmt_id);
      const fyRow = linkedB && isFyBudgetStmt(linkedB.data, linkedB.period, Number(b.year) - 1) ? linkedB : fyStmts.find((r) => isFyBudgetStmt(r.data, r.period, Number(b.year) - 1));
      const cyd = fyRow?.data || stmtById.get(b.cy_budget_stmt_id);
      // the site's own UW insurance rate (its acquisition budget's UW model), as in the editor's scorecard
      const acqAny = (budgets.rows as any[]).filter((x) => x.property_code === b.property_code && x.budget_type !== 'annual' && x.uw_snapshot_id)
        .sort((x, y) => (y.year - x.year) || (new Date(y.updated_at).getTime() - new Date(x.updated_at).getTime()))[0];
      const ud0 = acqAny ? uwData.get(acqAny.uw_snapshot_id) : null;
      const insB = ud0?.basis?.['6']?.y1;
      const insRate = elevatedInsuranceRate(insB && insB.kind === 'perUnit' ? Number(insB.value) : ud0 && Number(ud0.units) && ud0.y1?.['6'] ? Math.abs(Number(ud0.y1['6'])) / Number(ud0.units) : null, stateGuidance);
      const gr = t12g ? guidanceCheck({ lines: ls as any, coaList: coa, t12: t12g.cal, cyBudget: cyd ? stmtCalendar(cyd) : null, lastMonth: t12g.lastMonth || 10,
        startMonth: Number(b.inputs?.startMonth) || 1, units: Number(b.inputs?.units) || Number(b.units) || 0, capital: Number(b.inputs?.capital) || 0, guidance: stateGuidance, insurancePerUnit: insRate }) : null;
      if (gr) guide = { growth: gr.growth, flags: gr.flags, bad: gr.bad, miss: gr.items.filter((i) => i.status === 'check' || i.status === 'bad').map((i) => i.label) };
      const useBudget = b.inputs?.refSource === 'budget';
      const sd = stmtById.get(useBudget ? b.cy_budget_stmt_id : b.py_stmt_id) || stmtById.get(b.py_stmt_id);
      // a new acquisition whose year runs off its acquisition plan: UW for the calendar year, as in the editor
      const uwRefPick = b.inputs?.refSource == null || b.inputs?.refSource === 'uw';
      const acqB = b.inputs?.y1Plan !== false && (Number(b.inputs?.startMonth) || 1) === 1
        ? (budgets.rows as any[]).filter((x) => x.property_code === b.property_code && x.budget_type !== 'annual' && (inputsById.get(x.id)?.mode || '') !== 'annual')
            .sort((x, y) => (y.year - x.year) || (new Date(y.updated_at).getTime() - new Date(x.updated_at).getTime()))[0] : null;
      const acqStart = acqB ? Number(inputsById.get(acqB.id)?.startMonth) || 1 : 1;
      const acqPlan = acqB && acqStart > 1 && Number(acqB.year) + 1 === Number(b.year) && (byBudget.get(acqB.id) || []).length
        ? { year: Number(acqB.year), startMonth: acqStart, lines: (byBudget.get(acqB.id) || []).map((l: any) => ({ gl_code: l.gl_code, months: (l.months as any[]).map(Number) as Months })) } : null;
      if (acqPlan) {
        const ud = acqB.uw_snapshot_id ? uwData.get(acqB.uw_snapshot_id) : null;
        const ap = acqCalendarPlan({ plan: acqPlan, calYear: Number(b.year), coaList: coa, uw: ud ? { y1: ud.y1 || {}, years: ud.years } : null, fit: 0 });
        if (uwRefPick) { uw = refFromCalendar(coa, Object.fromEntries(ap.target), Number(b.units) || 0); refLabel = `UW ${b.year}`; }
        // the UW scorecard replaces the T12 guidance for a new acquisition (Troy 2026-11-12: "an annualized T12 means
        // nothing"): as in the editor, from the raw lines here
        const R = uwReturnsOf(ud);
        const capital = Number(b.inputs?.capital) || R.capital || 0;
        const ug = uwCheck({ lines: ls as any, startMonth: Number(b.inputs?.startMonth) || 1, target: Object.fromEntries(ap.target), y1Idx: ap.y1Idx, afterIdx: ap.afterIdx,
          y1: y1Check(ls as any, acqPlan, Number(b.year), ud && Number(ud.noi) ? Number(ud.noi) : null, (() => { const ps = t12g ? postedSinceClosing(t12g.cal, { month: t12g.lastMonth, year: t12g.lastYear }, `${acqPlan.year}-${String(acqPlan.startMonth).padStart(2, '0')}`) : null; return ps ? { cal: t12g!.cal, owned: ps.owned } : null; })()), capital, cashFlow: kpis(monthsMap as any, capital).cashFlow, uw: R,
          toDate: t12g ? sinceClosing(acqPlan, t12g.cal, { month: t12g.lastMonth, year: t12g.lastYear }, `${acqPlan.year}-${String(acqPlan.startMonth).padStart(2, '0')}`) : null });
        guide = { growth: ug.growth, flags: ug.flags, bad: ug.bad, miss: ug.items.filter((i) => i.status === 'check' || i.status === 'bad').map((i) => i.label), kind: 'uw', coc: ug.coc };
      }
      if (!acqPlan || !uwRefPick) {
        if (sd && !(useBudget && stmtById.has(b.cy_budget_stmt_id))) {
          const own = actualsByProp.get(b.property_code) || [];
          const t12 = trailing12([sd, ...own.filter((r) => r.id !== b.py_stmt_id).map((r) => r.data)]);
          uw = t12 ? refFromCalendar(coa, t12.cal, Number(b.units) || 0) : null;
        } else uw = sd ? refFromCalendar(coa, stmtCalendar(sd), Number(b.units) || 0) : null;
        refLabel = sd ? (useBudget && stmtById.has(b.cy_budget_stmt_id) ? 'CY budget' : 'T12') : '—';
      }
    }
    const ovF = ls.filter((l: any) => l.override && l.driver?.method && l.driver.method !== 'manual' && l.driver.method !== 'setTotal' && l.driver.method !== 'zero').length;
    const ovAll = ls.filter((l: any) => l.override).length;
    b.dash = {
      income: k.income, expense: k.expense, noi: k.noi, cashFlow: k.cashFlow, coc: k.coc,
      capital: Number(b.inputs?.capital) || 0,
      egiVar: uw?.egi != null ? r2(k.income - Number(uw.egi)) : null,
      noiVar: uw?.noi != null ? r2(k.noi - Number(uw.noi)) : null,
      overridesFormula: ovF, overridesFixed: ovAll - ovF,
      savePoints: spCounts.get(b.id) || 0,
      startMonth: Number(b.inputs?.startMonth) || 1,
      ltlMode: b.inputs?.ltl?.mode === 'ramp' ? 'ramp' : 'leases',
      refLabel,
      guide,
      // an imported draft still held for its GL-by-GL review: GLs waiting (+1 for a capital change) — the dashboard's note
      // (only rows that still change something against the budget as it stands, as on the review itself)
      importWaiting: (b.inputs?.importReview?.rows?.length ? liveReviewRows(b.inputs.importReview.rows, ls.map((l: any) => ({ gl_code: l.gl_code, months: (l.months as any[]).map(Number) })) as BudgetLine[]).length : 0)
        + (b.inputs?.importReview?.capital ? 1 : 0),
      // a T12 review held on the budget: the lines waiting for a decision (not the ones that follow)
      t12Waiting: ((b.inputs?.t12Review?.rows || []) as any[]).filter((r) => !r.follows).length,
    };
    delete b.inputs;   // keep /state light
  }
  res.json({
    coa, portfolios: portfolios.rows, properties: properties.rows,
    budgets: budgets.rows, uwSnapshots: uws.rows, compSets: comps.rows,
    t12Snapshots: t12s.rows, payrollModels: payrolls.rows, rentSnapshots: rents.rows,
    // which properties the Pay-rates tab feeds, per budget year (codes + draft flags only) — the dashboard's Payroll wages item
    rosterYears: await rosterCoverage().catch(() => ({})),
    stmtSnapshots: stmts.rows, templates: templates.rows,
    // saved formula sets (name + size only) — picked when a budget is started
    formulaSets: (await query(`select id, name, created_by, created_at, source, (select count(*)::int from jsonb_object_keys(coalesce(data->'rules','{}'::jsonb))) as rules from formula_sets order by created_at desc`)).rows,
    curves: CURVES,   // named seasonal shapes (Jan-Dec weights) for client-side spread tools
    // lines every annual budget must carry (Troy 2026-11-11, KB 2027 notes: annual fire inspections...)
    requiredLines: await loadRequiredLines(),
    guidance: stateGuidance,
  });
}));

/* ---- budget review checklist (Troy 2026-11-12, the "Budget Review" workbook): per region, null = the region's
   built-in rules (shared/review.ts). The Summary tab's Review view checks every budget against them. ---- */
async function loadReviewRules(): Promise<{ rules: ReviewRule[]; isDefault: boolean }> {
  const region = currentRegion();
  try {
    const v = (await query('select review_rules from app_meta where id=1')).rows[0]?.review_rules;
    const r = normalizeReviewRules(v);
    if (r) return { rules: r, isDefault: false };
  } catch { /* column not migrated yet */ }
  return { rules: DEFAULT_REVIEW_RULES[region], isDefault: true };
}
/* CHECKS MARKED N/A BY HAND (Troy 2026-11-18: "Need to be able to mark NA"): per region, rule id -> property code ->
   who / when / note. For the property, so it carries to next year's budgets. */
type ReviewNa = Record<string, Record<string, { by: string; at: string; note?: string }>>;
async function loadReviewNa(): Promise<ReviewNa> {
  try {
    const v = (await query('select review_na from app_meta where id=1')).rows[0]?.review_na;
    return v && typeof v === 'object' ? v as ReviewNa : {};
  } catch { return {}; }   // column not migrated yet
}
router.post('/review-na', h(async (req, res) => {
  const ruleId = String(req.body?.ruleId || '').slice(0, 40);
  const code = String(req.body?.code || '').trim().toLowerCase();
  if (!ruleId || !/^[a-z0-9]{2,8}$/.test(code)) return res.status(400).json({ error: 'ruleId and a property code are required' });
  const na = await loadReviewNa();
  if (req.body?.na === false) {
    if (na[ruleId]) { delete na[ruleId][code]; if (!Object.keys(na[ruleId]).length) delete na[ruleId]; }
  } else {
    na[ruleId] = { ...(na[ruleId] || {}), [code]: { by: req.session.username || '', at: new Date().toISOString(), ...(req.body?.note ? { note: String(req.body.note).slice(0, 200) } : {}) } };
  }
  await query('update app_meta set review_na=$1 where id=1', [Object.keys(na).length ? JSON.stringify(na) : null]);
  logChange(req.session.username || '', 'review n/a', { ruleId, code, na: req.body?.na !== false });
  res.json({ ok: true, reviewNa: na });
}));
router.get('/review-rules', h(async (_req, res) => {
  const r = await loadReviewRules();
  res.json({ ...r, kinds: REVIEW_KINDS, defaults: DEFAULT_REVIEW_RULES[currentRegion()] });
}));
/* ONE MONTH, ONE CLICK (Troy 2026-11-25: "Make it easier to adjust the checklist for rebates and other things"): any
   signed-in user can move a 'peak' check's month (vendor rebates to March, dues to the region's own month…) from the
   budget's timing chip or the Review view, without the full editor. The region's list is saved with just that change
   (the built-in rules become the region's own list on first use); a GL with no peak check gets one. Logged. */
router.post('/review-rules/month', h(async (req, res) => {
  const gl = String(req.body?.gl || '').trim();
  const id = String(req.body?.id || '').trim();
  const month = Math.round(Number(req.body?.month));
  if (!(month >= 1 && month <= 12)) return res.status(400).json({ error: 'month must be 1-12' });
  const cur = await loadReviewRules();
  const rules = cur.rules.map((r) => ({ ...r }));
  let rule = (id && rules.find((r) => r.id === id)) || (gl && rules.find((r) => r.gl === gl && r.kind === 'peak')) || null;
  if (!rule) {
    if (!/^\d{4}$/.test(gl)) return res.status(400).json({ error: 'no such check; give a four-digit GL to add one' });
    const name = (await loadCoa()).find((a) => a.code === gl)?.name || gl;
    rule = { id: `m${Date.now().toString(36)}`, gl, label: `${name}: one-time month`, kind: 'peak', month, amount: null, pct: null, props: [] };
    rules.push(rule);
  }
  const was = rule.month;
  rule.month = month;
  await query('update app_meta set review_rules=$1 where id=1', [JSON.stringify(rules)]);
  logChange(req.session.username || '', 'budget review month', { gl: rule.gl, id: rule.id, from: was, to: month });
  res.json({ ...(await loadReviewRules()), kinds: REVIEW_KINDS, changed: { id: rule.id, gl: rule.gl, from: was, to: month } });
}));
router.put('/review-rules', requireAdmin, h(async (req, res) => {
  // { rules: [...] } saves this region's list; { reset: true } goes back to the built-in rules
  const rules = req.body?.reset ? null : normalizeReviewRules(req.body?.rules);
  if (!req.body?.reset && !rules) return res.status(400).json({ error: 'rules must be a list' });
  await query('update app_meta set review_rules=$1 where id=1', [rules ? JSON.stringify(rules) : null]);
  logChange(req.session.username || '', 'budget review rules', { n: rules ? rules.length : 'defaults' });
  res.json({ ...(await loadReviewRules()), kinds: REVIEW_KINDS });
}));

/* ---- ND 2027 Budget Review -> Apply (Troy 2026-11-12: upload + preview + apply). The workbook's Apply tab, planned
   on each site's latest annual budget for the year (shared/reviewApply.ts), shown first; only what Troy ticks is
   written, after a save point, as locked lines that say which review rows set which months. ---- */
async function applyTargets(rows: ApplyRow[], year: number) {
  const sites = [...new Set(rows.map((r) => r.site))].sort();
  const out: { site: string; budgetId: number | null; why?: string; lb?: LoadedBudget }[] = [];
  for (const site of sites) {
    const b = (await query(`select id from budgets where lower(property_code)=$1 and year=$2 and budget_type='annual' order by updated_at desc limit 1`, [site, year])).rows[0];
    if (!b) { out.push({ site, budgetId: null, why: `no ${year} annual budget for ${site.toUpperCase()} yet — the workbook goes in automatically when it is made` }); continue; }
    const lb = await loadBudget(Number(b.id));
    if (!lb) { out.push({ site, budgetId: null, why: 'budget not found' }); continue; }
    out.push({ site, budgetId: Number(b.id), lb });
  }
  return out;
}
/** The budget's lines by GL laid out Jan..Dec (the workbook's months), and back. */
const calOfLine = (m: Months, sm: number): number[] => Array.from({ length: 12 }, (_, c) => Number(m[(c - (sm - 1) + 12) % 12]) || 0);
const budOfCal = (c: number[], sm: number): Months => Array.from({ length: 12 }, (_, i) => r2(c[(sm - 1 + i) % 12] || 0)) as Months;
function planFor(rows: ApplyRow[], lb: LoadedBudget): ApplyPlan {
  const sm = Number(lb.budget.inputs?.startMonth) || 1;
  const lines = new Map(lb.lines.map((l) => [l.gl_code, { months: calOfLine(l.months, sm), override: l.override, driver: l.driver }]));
  const ins = uwInsuranceRate(lb), units = Number(lb.budget.inputs?.units) || 0;
  const floors = ins && units ? { '6108': { annual: ins * units, why: `the UW model carries $${ins}/unit insurance for this site` } } : undefined;
  return planApply(rows, { site: String(lb.budget.property_code), lines, t12: lb.actualCal || null, floors, contracts: lb.budget.inputs?.contracts || [] });
}
function noiWith(lb: LoadedBudget, changes: ApplyPlan['changes']): number {
  const sm = Number(lb.budget.inputs?.startMonth) || 1;
  const m = new Map(lb.lines.map((l) => [l.gl_code, l.months]));
  for (const c of changes) m.set(c.gl, budOfCal(c.newMonths, sm));
  return kpis(m, 0).noi;
}
/** The budget year a saved review workbook is for: the year in its name ("ND 2027 Budget Review"), else next year. */
const reviewYear = (filename: string): number => { const m = String(filename || '').match(/20\d\d/); return m ? Number(m[0]) : new Date().getFullYear() + 1; };
/** A new annual budget takes the saved review workbook's rows for its site straight away (Troy 2026-11-13) — the same
    plan Preview & apply would make, every change but a hand-typed line; recorded on the workbook like any apply. */
async function autoApplyReview(budgetId: number, user: string): Promise<any[] | null> {
  const st = await storedReview(null);
  if (!st) return null;
  const lb = await loadBudget(budgetId);
  if (!lb || !lb.annual || Number(lb.budget.year) !== reviewYear(st.filename)) return null;
  const site = String(lb.budget.property_code).toLowerCase();
  const rows = st.rows.filter((r) => String(r.site).toLowerCase() === site);
  if (!rows.some((r) => r.push)) return null;
  const entries = await applyReviewToBudget(lb, st.rows, st.filename, user, null, 'when the budget was made');
  if (!entries.length) return null;
  const cur = (await query('select payload from uploads where id=$1', [st.id])).rows[0]?.payload || {};
  const applied = { ...(cur.applied || {}), [String(budgetId)]: { at: new Date().toISOString(), by: user, site, gls: entries.map((c: any) => c.gl), auto: true } };
  await query('update uploads set payload=$2 where id=$1', [st.id, JSON.stringify({ ...cur, applied })]);
  logChange(user, 'ND review apply (new budget)', { id: budgetId, site, file: st.filename, changes: entries });
  return entries;
}
/** The review workbook saved on the Data page (newest, or by id): its rows and which budgets it has been applied to. */
async function storedReview(id?: number | null): Promise<{ id: number; filename: string; uploadedAt: string; uploadedBy: string; rows: ApplyRow[]; applied: Record<string, { at: string; by: string; gls: string[] }> } | null> {
  const r = (await query(`select id, filename, uploaded_at, uploaded_by, payload from uploads where kind='review_apply' ${id ? 'and id=$1' : ''} order by uploaded_at desc limit 1`, id ? [id] : [])).rows[0];
  if (!r) return null;
  return { id: r.id, filename: r.filename, uploadedAt: r.uploaded_at, uploadedBy: r.uploaded_by, rows: r.payload?.rows || [], applied: r.payload?.applied || {} };
}
router.get('/review-apply/stored', h(async (_req, res) => {
  const st = await storedReview();
  if (!st) return res.json({ stored: null });
  res.json({ stored: { id: st.id, filename: st.filename, uploadedAt: st.uploadedAt, uploadedBy: st.uploadedBy, rows: st.rows.length, push: st.rows.filter((r) => r.push).length, sites: [...new Set(st.rows.map((r) => r.site))].sort(), applied: st.applied } });
}));
router.post('/review-apply/preview', upload.single('file'), h(async (req, res) => {
  const f = (req as any).file as Express.Multer.File | undefined;
  let rows: ApplyRow[]; let filename = ''; let uploadId: number | null = null; let applied: any = {};
  if (f) {
    try { rows = parseReviewApply(f.buffer); } catch (e: any) { return res.status(400).json({ error: e?.message || String(e) }); }
    filename = f.originalname;
  } else {
    // the workbook saved on the Data page (Troy 2026-11-12: "drop it into data once")
    const st = await storedReview(Number(req.body?.uploadId) || null);
    if (!st) return res.status(400).json({ error: 'No review workbook on file — drop it on the Data page' });
    rows = st.rows; filename = st.filename; uploadId = st.id; applied = st.applied;
  }
  const year = Number(req.body?.year) || new Date().getFullYear() + 1;
  const sites = [];
  for (const t of await applyTargets(rows, year)) {
    if (!t.lb) { sites.push({ site: t.site, budgetId: null, why: t.why, rows: rows.filter((r) => r.site === t.site).length }); continue; }
    const plan = planFor(rows, t.lb);
    const noiBefore = kpis(new Map(t.lb.lines.map((l) => [l.gl_code, l.months])), 0).noi;
    sites.push({ site: t.site, budgetId: t.budgetId, label: `${String(t.lb.budget.property_code).toUpperCase()} ${t.lb.budget.year} ${t.lb.budget.label || ''}`.trim(), plan, noiBefore, noiAfter: noiWith(t.lb, plan.changes),
      startMonth: Number(t.lb.budget.inputs?.startMonth) || 1 });
  }
  res.json({ filename, uploadId, applied, year, rows: f ? rows : undefined, nRows: rows.length, nPush: rows.filter((r) => r.push).length, sites });
}));
/* Re-file what the saved workbook already put in as REVIEW lines under Contracts & known costs (refileReviewLine):
   every budget the workbook was applied to, every REVIEW line from that file whose rows are all set / at-least / add.
   A save point first on each budget changed. */
router.post('/review-apply/refile', h(async (req, res) => {
  const st = await storedReview(Number(req.body?.uploadId) || null);
  if (!st) return res.status(400).json({ error: 'No review workbook on file' });
  const user = req.session.username || '';
  const log: any[] = [];
  const ids = Array.isArray(req.body?.budgetIds) && req.body.budgetIds.length ? req.body.budgetIds.map(Number) : Object.keys(st.applied || {}).map(Number);
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const sm = Number(lb.budget.inputs?.startMonth) || 1;
    const site = String(lb.budget.property_code).toLowerCase();
    const rows = st.rows.filter((r) => String(r.site).toLowerCase() === site);
    let contracts: any[] = [...(lb.budget.inputs?.contracts || [])];
    const lines = lb.lines.map((l) => ({ ...l }));
    const entries: any[] = [];
    for (const ln of lines) {
      const d: any = ln.driver || {};
      if (d.method !== 'review' || !d.rev || (d.rev.file && d.rev.file !== st.filename)) continue;
      const keep = contracts.filter((c) => c && c.gl === ln.gl_code && !c.review);
      const r = refileReviewLine(ln.gl_code, ln.months, { ...d.rev, file: st.filename }, rows, keep, sm);
      if (!r) continue;
      const old = sum(ln.months);
      contracts = [...contracts.filter((c) => !(c && c.gl === ln.gl_code && c.review)), ...r.contracts];
      ln.months = r.months; ln.driver = r.driver as any; ln.override = false;
      entries.push({ gl: ln.gl_code, old: r2(old), new: r2(sum(ln.months)), rows: r.rowIds, contracts: r.contracts.length });
    }
    if (!entries.length) { log.push({ budgetId: id, site, changes: [] }); continue; }
    await captureSnapshot(lb, `Before re-filing review contracts (${st.filename})`, user);
    await saveLines(lb.budget.id, lines);
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify({ ...(lb.budget.inputs || {}), contracts })]);
    await syncContractList(String(lb.budget.property_code), Number(lb.budget.year), contracts, user, 'review');
    logChange(user, 'ND review re-file contracts', { id: lb.budget.id, site, file: st.filename, changes: entries });
    log.push({ budgetId: id, site, changes: entries });
  }
  res.json({ ok: true, log });
}));

/** Apply the review workbook's rows to one budget (the Preview & apply picks, or every change the plan makes on a budget
    just created — Troy 2026-11-13: "Why do I need a budget to populate for a property? It should all be stored and then
    applied accordingly when I make that budget"). `want` = the GLs picked; null = every change but a hand-typed line.
    A save point first. Returns what changed. */
async function applyReviewToBudget(lb: LoadedBudget, rows: ApplyRow[], filename: string, user: string, want: Set<string> | null, how = ''): Promise<any[]> {
  const plan = planFor(rows, lb);
  const changes = plan.changes.filter((c) => (want ? want.has(c.gl) : !c.locked));
  if (!changes.length) return [];
  await captureSnapshot(lb, `Before ND review apply${how ? ` ${how}` : ''} (${filename})`, user);
  const sm = Number(lb.budget.inputs?.startMonth) || 1;
  const at = new Date().toISOString();
  const lines = lb.lines.map((l) => ({ ...l }));
  const entries: any[] = [];
  // contracts go into Contracts & known costs (Troy 2026-11-12): on each picked GL built from contracts, the review
  // contracts of an earlier apply are replaced by this plan's; contracts typed by hand stay
  const conGls = new Set(changes.filter((c) => c.viaContracts).map((c) => c.gl));
  let contracts = [...(lb.budget.inputs?.contracts || [])].filter((c: any) => !(c && c.review && conGls.has(c.gl)));
  contracts = [...contracts, ...plan.contracts.filter((c) => conGls.has(c.gl)).map((c) => ({ ...c, review: { ...c.review!, file: filename } }))];
  const units = Number(lb.budget.inputs?.units) || 0;
  for (const c of changes) {
    if (c.viaContracts) {
      // built from its contracts exactly as the engine will on every recalculation: not locked, chip CONTRACT
      let ln = lines.find((l) => l.gl_code === c.gl);
      const old = ln ? sum(ln.months) : 0;
      const cl = contractLine(contracts.filter((x: any) => x.gl === c.gl), units, sm, ln && !ln.override ? { months: ln.months, driver: ln.driver } : null, Number(lb.budget.inputs?.contractPct?.[c.gl]) || 0);
      if (!ln) { ln = { gl_code: c.gl, months: zero12(), driver: { method: 'manual' } as any, override: false, note: '' }; lines.push(ln); }
      ln.months = cl.months; ln.driver = cl.driver as any; ln.override = false;
      entries.push({ gl: c.gl, old: r2(old), new: r2(sum(ln.months)), rows: c.rowIds, kinds: c.kinds, flags: c.flags, contracts: true });
      continue;
    }
    let ln = lines.find((l) => l.gl_code === c.gl);
    if (!ln) { ln = { gl_code: c.gl, months: zero12(), driver: { method: 'manual' } as any, override: false, note: '' }; lines.push(ln); }
    const old = sum(ln.months);
    const prev: any = ln.driver || {};
    // cells: budget-month index -> review rows (the workbook's months are calendar)
    const cells: Record<number, string[]> = {};
    for (const [ci, ids] of Object.entries(c.cells)) cells[(Number(ci) - (sm - 1) + 12) % 12] = ids;
    const rowInfo = Object.fromEntries(c.rowIds.map((id) => [id, plan.rows[id]]));
    ln.months = budOfCal(c.newMonths, sm);
    ln.override = true;
    // the REVIEW chip: the line keeps what it was (`from`) and which rows set which months; no cell is "typed"
    ln.driver = { method: 'review', from: prev.method === 'review' ? prev.from : (prev.method || null), rev: { cells, rows: rowInfo, kinds: c.kinds, file: filename, at, by: user }, hard: [] } as any;
    const tagNote = `ND review: ${c.rowIds.join(', ')}`;
    ln.note = ln.note && !ln.note.includes(tagNote) ? `${ln.note} · ${tagNote}` : (ln.note || tagNote);
    entries.push({ gl: c.gl, old: r2(old), new: r2(sum(ln.months)), rows: c.rowIds, kinds: c.kinds, flags: c.flags });
  }
  await saveLines(lb.budget.id, lines);
  if (conGls.size) {
    await query('update budgets set inputs=$2 where id=$1', [lb.budget.id, JSON.stringify({ ...(lb.budget.inputs || {}), contracts })]);
    await syncContractList(String(lb.budget.property_code), Number(lb.budget.year), contracts, user, 'review');
  }
  await query('update budgets set updated_at=now() where id=$1', [lb.budget.id]);
  logChange(user, 'ND review apply', { id: lb.budget.id, site: lb.budget.property_code, file: filename, changes: entries });
  return entries;
}
router.post('/review-apply/apply', h(async (req, res) => {
  // { year, filename, rows (from the preview), picks: [{ budgetId, gls: [...] }] } — re-planned here on the budget as it is now
  // the rows come from the saved workbook (uploadId); a client-held list is the fallback for a dropped file
  const st = req.body?.uploadId ? await storedReview(Number(req.body.uploadId)) : null;
  const rows: ApplyRow[] = st ? st.rows : Array.isArray(req.body?.rows) ? req.body.rows : [];
  const picks: { budgetId: number; gls: string[] }[] = Array.isArray(req.body?.picks) ? req.body.picks : [];
  if (!rows.length || !picks.length) return res.status(400).json({ error: 'Nothing picked' });
  const user = req.session.username || '';
  const filename = String(st?.filename || req.body?.filename || 'ND 2027 Budget Review').slice(0, 160);
  const log: any[] = [];
  for (const pk of picks) {
    const lb = await loadBudget(Number(pk.budgetId));
    if (!lb) continue;
    const entries = await applyReviewToBudget(lb, rows, filename, user, new Set((pk.gls || []).map(String)));
    if (!entries.length) continue;
    log.push({ budgetId: lb.budget.id, site: lb.budget.property_code, changes: entries });
  }
  // the saved workbook remembers where it has gone in
  if (st && log.length) {
    const cur = (await query('select payload from uploads where id=$1', [st.id])).rows[0]?.payload || {};
    const applied = { ...(cur.applied || {}) };
    for (const l of log) applied[String(l.budgetId)] = { at: new Date().toISOString(), by: user, site: l.site, gls: l.changes.map((c: any) => c.gl) };
    await query('update uploads set payload=$2 where id=$1', [st.id, JSON.stringify({ ...cur, applied })]);
  }
  res.json({ ok: true, log });
}));

/* ---- budget guidance ranges (per region; exec team 2027 guidance by default) ---- */
/** The month key (year × 12 + month − 1) of the T12 end the guidance reads: guidance.t12Month of the year before the budget. */
function guideT12Key(year: number, g: BudgetGuidance): number {
  const m = Math.min(12, Math.max(1, Math.round(Number(g.t12Month) || 10)));
  return (year - 1) * 12 + (m - 1);
}
async function loadGuidance(): Promise<BudgetGuidance> {
  try {
    const v = (await query('select guidance from app_meta where id=1')).rows[0]?.guidance;
    return normalizeGuidance(v && typeof v === 'object' ? v : {});
  } catch { return { ...DEFAULT_GUIDANCE }; }
}
router.put('/guidance', requireAdmin, h(async (req, res) => {
  const body = req.body?.guidance || {};
  const clean: Record<string, any> = {};
  for (const k of Object.keys(DEFAULT_GUIDANCE) as (keyof BudgetGuidance)[]) {
    if (body[k] === undefined) continue;
    if (typeof DEFAULT_GUIDANCE[k] === 'boolean') clean[k] = !!body[k];
    else if (Number.isFinite(Number(body[k]))) clean[k] = Number(body[k]);
  }
  await query('update app_meta set guidance=$1 where id=1', [JSON.stringify(clean)]);
  logChange(req.session.username || '', 'budget guidance', clean);
  res.json({ guidance: normalizeGuidance(clean) });
}));

/* ---- required budget lines (per region): flagged in Defaults in use and before a Yardi export ---- */
async function loadRequiredLines(): Promise<{ gl: string; why: string }[]> {
  try {
    const v = (await query('select required_lines from app_meta where id=1')).rows[0]?.required_lines;
    return Array.isArray(v) ? v.filter((x: any) => x && x.gl).map((x: any) => ({ gl: String(x.gl), why: String(x.why || '') })) : [];
  } catch { return []; }
}
router.put('/required-lines', requireAdmin, h(async (req, res) => {
  const list = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const clean = list.filter((x: any) => x && /^\d{4}$/.test(String(x.gl || '').trim()))
    .map((x: any) => ({ gl: String(x.gl).trim(), why: String(x.why || '').slice(0, 300) }));
  await query('update app_meta set required_lines=$1 where id=1', [JSON.stringify(clean)]);
  logChange(req.session.username || '', 'required lines', { n: clean.length });
  res.json({ lines: clean });
}));

/* ---------------- uploads ---------------- */
router.post('/uploads/parse', upload.single('file'), h(async (req, res) => {
  const kind = String(req.query.kind || req.body?.kind || '');
  if (!req.file) return res.status(400).json({ error: 'No file' });
  const buf = req.file.buffer;
  if (kind === 'uw_book') {
    const sheets = parseUwBook(buf);
    if (!sheets.length) return res.status(422).json({ error: 'No UW pro forma sheets recognized in this workbook' });
    return res.json({ kind, filename: req.file.originalname, sheets });
  }
  if (kind === 'rent_roll') {
    // a Unit Availability Details exported as is, nothing else (Troy 2026-11-23)
    let props;
    try { props = parseUad(buf); } catch (e: any) { return res.status(422).json({ error: String(e?.message || e) }); }
    return res.json({ kind, filename: req.file.originalname, properties: props });
  }
  if (kind === 'comparison') {
    const parsed = parseComparison(buf);
    return res.json({ kind, filename: req.file.originalname, comparison: parsed });
  }
  if (kind === 'month_actuals') {
    let p;
    try { p = parseComparisonActuals(buf); } catch (e: any) { return res.status(422).json({ error: String(e?.message || e) }); }
    // the review is computed once and KEPT (Troy 2026-12-02: "I should be able to drop in, leave the page or look at one
    // specifically, then come back and not have to redrop and redo the report"); a newer drop of the same month replaces it
    const review = await monthActualsPreview(p);
    const period = monthPeriod(p);
    await query(`delete from uploads where kind in ('month_actuals_review','month_actuals_hold') and payload->>'period' = $1`, [period]);
    const id = (await query('insert into uploads(kind, filename, uploaded_by, payload) values($1,$2,$3,$4) returning id',
      ['month_actuals_review', req.file.originalname, req.session.username || '', JSON.stringify({ period, comparison: p, review, ...reviewDefaults(review), computedAt: new Date().toISOString() })])).rows[0].id;
    logChange(req.session.username || '', 'month actuals review', { period, filename: req.file.originalname, id });
    return res.json(await reviewResponse(id));
  }
  if (kind === 'seller_t12') {
    const parsed = parseSellerT12(buf);
    return res.json({ kind, filename: req.file.originalname, t12: parsed });
  }
  if (kind === 'payroll') {
    // importer returns property-level aggregates only — restricted individual
    // compensation never leaves the parser
    const parsed = parsePayrollModel(buf);
    return res.json({ kind, filename: req.file.originalname, payroll: parsed });
  }
  if (kind === 'statement' || kind === 'yardi_template' || kind === 'payroll_template') {
    const coa = await loadCoa();
    return res.json({ kind, files: parseAnnualFiles(kind, req.file.originalname, buf, coa) });
  }
  if (kind === 'review_apply') {
    // the ND budget review workbook: its Apply tab only (Troy 2026-11-12: "drop it into data once")
    const rows = parseReviewApply(buf);
    return res.json({ kind, filename: req.file.originalname, rows, sites: [...new Set(rows.map((r) => r.site))].sort(), push: rows.filter((r) => r.push).length });
  }
  if (kind === 'staffing') {
    // individual pay never flows through the Data page — the Payroll tab's own
    // gated endpoint parses AND stores in one step (no roster in any response)
    return res.status(400).json({ error: 'This is a staffing report (individual pay) — load it from the Payroll tab, which sits behind the payroll sign-in.' });
  }
  res.status(400).json({ error: `Unknown upload kind "${kind}"` });
}));

/** Annual-mode data files: a Monarch 12 Month Statement / 12 Month Budget
    export, or the Yardi budget template workbook (one property each). */
function parseAnnualFiles(kind: string, filename: string, buf: Buffer, coa: CoaAccount[]): any[] {
  if (kind === 'payroll_template') {
    // one workbook may carry several property sheets; §1/§2 (individual pay) are never read
    return parsePayrollTemplate(buf).map((t) => ({ filename: `${filename} › ${t.sheet}`, statement: t, propertyGuess: t.propertyGuess }));
  }
  return [parseAnnualFile(kind, filename, buf, coa)];
}
function parseAnnualFile(kind: string, filename: string, buf: Buffer, coa: CoaAccount[]): any {
  const detail = new Set(coa.filter((a) => a.kind === 'detail').map((a) => a.code));
  if (kind === 'statement') {
    const st = parseMonarchStatement(buf, detail);
    return { filename, statement: st, propertyGuess: st.propertyGuess };
  }
  const t = parseYardiBudgetTemplate(buf, detail);
  // the parsed payload carries NO payroll roster data — that sheet is never read
  return { filename, template: t.template, actual: t.actual, budget: t.budget, skippedSheets: t.skippedSheets, propertyGuess: t.template.code };
}

/** Several annual-mode files in one go (one per property). A file that fails
    to parse is reported, not fatal. */
router.post('/uploads/parse-many', upload.array('files', 40), h(async (req, res) => {
  const kind = String(req.query.kind || req.body?.kind || '');
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) return res.status(400).json({ error: 'No files' });
  if (kind !== 'statement' && kind !== 'yardi_template' && kind !== 'payroll_template') return res.status(400).json({ error: `Unknown upload kind "${kind}"` });
  const coa = await loadCoa();
  const out: any[] = [];
  for (const f of files) {
    try { out.push(...parseAnnualFiles(kind, f.originalname, f.buffer, coa)); }
    catch (e: any) { out.push({ filename: f.originalname, error: e?.message || String(e) }); }
  }
  res.json({ kind, files: out });
}));

/** Guess each file's upload kind from its contents (Data page: drop any file). */
router.post('/uploads/detect', upload.array('files', 40), h(async (req, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) return res.status(400).json({ error: 'No files' });
  res.json({ files: files.map((f) => { try { return { filename: f.originalname, kind: detectUploadKind(f.buffer) }; } catch (e: any) { return { filename: f.originalname, kind: null, error: e?.message || String(e) }; } }) });
}));

router.post('/uploads/apply', h(async (req, res) => {
  const { kind, filename, payload, mappings, name } = req.body || {};
  const user = req.session.username || '';
  const uploadId = (await query(
    'insert into uploads(kind, filename, uploaded_by, payload) values($1,$2,$3,$4) returning id',
    [kind, filename || '', user, JSON.stringify(payload || {})]
  )).rows[0].id;

  if (kind === 'month_actuals') {
    /* THE REVIEW'S ACTIONS (Troy 2026-12-02: "Prior to applying those actuals, I should have some form of a review, as
       well as a set of actions … apply changes, hold, import no recalculation, and no import"; then "review similar to the
       import function … flags each line in the budget that changes for review and apply" and "Import no Recalc changes
       the headers, emails, reports, and all other T12 labels"). mappings = { reviewId, actions: { code: 'apply'|'import'|
       'hold'|'skip' }, budgets: [ids to review] }; the comparison comes from the stored review.
       import = save the month. Every budget of the property SHOWS the new T12 (column, labels, growth over T12, emails,
                reports); its lines stay built on the T12 they had (inputs.t12CalcThrough). Nothing is recalculated.
       apply  = import, and each budget ticked holds a T12 review: the lines the new T12 changes, GL by GL, to accept /
                flag / deny on the budget (nothing changes in it until a line is accepted)
       hold   = nothing saved; the property stays in this review on the Data page
       skip   = nothing saved */
    const rv = mappings?.reviewId ? (await query(`select id, payload from uploads where id=$1 and kind='month_actuals_review'`, [Number(mappings.reviewId)])).rows[0] : null;
    if (!rv) return res.status(404).json({ error: 'That review is gone (carried out or discarded) — drop the file again' });
    const p = rv.payload.comparison as ComparisonActualsParsed;
    if (!p || !Array.isArray(p.rows) || !(p.calMonth >= 1 && p.calMonth <= 12) || !(p.calYear > 2000)) return res.status(400).json({ error: 'No month to apply' });
    const coa = await loadCoa();
    const detail = new Set(coa.filter((a) => a.kind === 'detail').map((a) => a.code));
    const actions: Record<string, string> = Object.fromEntries(Object.entries((mappings?.actions || {}) as Record<string, string>).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
    const tick = new Set(((mappings?.budgets || []) as any[]).map(Number).filter(Boolean));
    const known = new Set((await query('select code from properties')).rows.map((r: any) => r.code));
    const period = monthPeriod(p);
    const key = p.calYear * 12 + p.calMonth - 1;
    const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
    const codes = p.properties.map((c) => c.toLowerCase()).filter((c) => known.has(c));
    const saved: { code: string; stmtId: number; replaced: number; rows: number }[] = [];
    const reviewed: { id: number; code: string; lines: number; follows: number; kept: number }[] = [];
    const pinned: { id: number; code: string; through: string }[] = [];
    const held: string[] = [];
    for (const code of codes) {
      const act = actions[code] || 'skip';
      if (act === 'hold') { held.push(code); continue; }
      if (act !== 'apply' && act !== 'import') continue;
      const { stmt, kept } = monthStatement(p.rows, code, p.calYear, p.calMonth, detail);
      if (!kept) continue;
      // each annual budget's lines' T12 end BEFORE the month goes in — where its lines stay
      const bs = (await query(`select id, py_stmt_id, inputs from budgets where property_code=$1 and (budget_type='annual' or inputs->>'mode'='annual')`, [code])).rows as any[];
      const before = new Map<number, string | null>();
      for (const b of bs) {
        const sa = b.py_stmt_id ? (await query('select data from stmt_snapshots where id=$1', [b.py_stmt_id])).rows[0]?.data : null;
        const w = sa ? await composeT12(code, b.py_stmt_id, sa, undefined, 0, monthKey(b.inputs?.t12CalcThrough || b.inputs?.t12Through)) : null;
        before.set(b.id, w && w.lastYear ? ym(w.lastYear * 12 + w.lastMonth - 1) : null);
      }
      // the same month dropped in before is REPLACED (a re-published month); other statements stay as they were
      const del = await query(`delete from stmt_snapshots where property_code=$1 and kind='actual' and data->>'source'='month'
        and (data->'monthCal'->>0)::int=$2 and (data->'monthYear'->>0)::int=$3`, [code, p.calMonth, p.calYear]);
      const id = (await query(
        'insert into stmt_snapshots(property_code, upload_id, kind, label, period, book, data) values($1,$2,$3,$4,$5,$6,$7) returning id',
        [code, uploadId, 'actual', `${filename || 'Property Comparison'} — ${period} actuals`, period, p.book || '', JSON.stringify(stmt)]
      )).rows[0].id;
      saved.push({ code, stmtId: id, replaced: del.rowCount || 0, rows: kept });
      for (const b of bs) {
        // the T12 shown moves to the new month (a whole-basis pin gives way: the month was imported to be seen);
        // the lines stay on the end they were built on until a line is accepted in the T12 review
        const inp = { ...(b.inputs || {}) };
        const end = before.get(b.id);
        let moved = false;
        if (inp.t12Through) { delete inp.t12Through; moved = true; }
        if (end && (monthKey(end) ?? 0) < key && inp.t12CalcThrough !== end) { inp.t12CalcThrough = end; moved = true; }
        if (moved) {
          await query('update budgets set inputs=$2, updated_at=now() where id=$1', [b.id, JSON.stringify(inp)]);
          // the new month is the base (Troy 2026-12-04: "default should be Nov T12 ... October will be one offs"): every
          // line stays on the end it had, stored as a one-off against the new month; nothing is recalculated
          const lbN = await loadBudget(Number(b.id));
          if (lbN?.annual) {
            const nx = rebasedInputs(lbN, lbN.budget.inputs, null);
            await query('update budgets set inputs=$2, updated_at=now() where id=$1', [b.id, JSON.stringify(nx)]);
          }
          logChange(user, 'T12 shown moves to the new month; lines kept', { lines: end, month: period }, b.id);
          if (end) pinned.push({ id: b.id, code, through: end });
        }
        if (act === 'apply' && tick.has(Number(b.id))) {
          const t = await t12ReviewBuild(Number(b.id), `${period} actuals`, user);
          const own = t ? t.rows.filter((r: any) => !r.follows).length : 0;
          reviewed.push({ id: b.id, code, lines: own, follows: t ? t.rows.length - own : 0, kept: t ? t.kept.length : 0 });
        }
      }
    }
    // the review keeps only what is held; nothing held = the review is done
    if (held.length) {
      const pl = rv.payload;
      const review = { ...pl.review, properties: (pl.review.properties || []).filter((x: any) => held.includes(x.code)) };
      const heldBudgets = new Set(review.properties.flatMap((x: any) => (x.budgets || []).map((b: any) => b.id)));
      await query('update uploads set payload=$2 where id=$1', [rv.id, JSON.stringify({ ...pl, review, actions: Object.fromEntries(held.map((c) => [c, 'hold'])), ticks: ((mappings?.budgets || []) as any[]).map(Number).filter((b) => heldBudgets.has(b)) })]);
    } else await query('delete from uploads where id=$1', [rv.id]);
    logChange(user, 'month actuals', { filename, period, actions, saved: saved.map((x) => x.code), reviewed: reviewed.map((b) => b.id), pinned: pinned.map((b) => b.id), held });
    return res.json({ ok: true, uploadId, period, saved, reviewed, pinned, held, reviewId: held.length ? rv.id : null });
  }
  if (kind === 'review_apply') {
    // saved as the upload itself (payload.rows); applying works off the newest one, from the Data page
    logChange(user, 'upload review workbook', { filename, rows: (payload?.rows || []).length });
    return res.json({ ok: true, uploadId });
  }
  if (kind === 'uw_book') {
    // mappings: [{sheetName, propertyCode}] — sheets come from the parse payload
    const created: any[] = [];
    for (const m of mappings || []) {
      const sheet = (payload.sheets || []).find((x: any) => x.sheetName === m.sheetName);
      if (!sheet || !m.propertyCode) continue;
      const row = (await query(
        'insert into uw_snapshots(property_code, upload_id, label, data) values($1,$2,$3,$4) returning id',
        [m.propertyCode, uploadId, `${filename || 'UW'} — ${m.sheetName}`, JSON.stringify(sheet.data)]
      )).rows[0];
      created.push({ id: row.id, propertyCode: m.propertyCode });
    }
    logChange(user, 'upload uw_book', { filename, created });
    return res.json({ ok: true, uploadId, created });
  }
  if (kind === 'rent_roll') {
    const created: any[] = [];
    for (const m of mappings || []) {
      const p = (payload.properties || []).find((x: any) => (x.code && x.code === m.sourceCode) || x.name === m.sourceName);
      if (!p || !m.propertyCode) continue;
      const data = { report: 'uad', units: p.units, marketMonthly: p.marketMonthly, inPlaceMonthly: p.inPlaceMonthly, occupiedUnits: p.occupiedUnits, source: p.source, leases: p.leases || null, charges: p.charges || null };
      const row = (await query(
        'insert into rent_snapshots(property_code, upload_id, as_of, data) values($1,$2,$3,$4) returning id',
        [m.propertyCode, uploadId, p.asOf ? new Date(p.asOf) : null, JSON.stringify(data)]
      )).rows[0];
      created.push({ id: row.id, propertyCode: m.propertyCode });
    }
    // opt-in: point existing budgets at the new snapshots and regenerate.
    // GPR follows the new roll (loadBudget always takes the linked roll's market total); overrides/MROUNDs are kept by
    // buildLines — unit-level leases flip LTL to the per-lease burnoff.
    let relinked = 0;
    if (req.body?.relink) {
      for (const c of created) {
        const budgets = await query('select id from budgets where property_code=$1', [c.propertyCode]);
        for (const b of budgets.rows) {
          await query('update budgets set rent_snapshot_id=$2, updated_at=now() where id=$1', [b.id, c.id]);
          const lb = (await loadBudget(b.id))!;
          const built = buildLines(lb, lb.budget.inputs, lb.lines);
          await saveLines(b.id, built.lines, true);
          relinked++;
        }
      }
      if (relinked) logChange(user, 'relink budgets to new UAD', { filename, relinked });
    }
    logChange(user, 'upload rent_roll', { filename, created });
    return res.json({ ok: true, uploadId, created, relinked });
  }
  if (kind === 'comparison') {
    const c = payload.comparison;
    if (!c) return res.status(400).json({ error: 'No comparison payload' });
    // comp-set units: explicit from the client, else summed from matched property codes
    let units = Number(req.body?.units) || 0;
    if (!units && Array.isArray(c.properties)) {
      const r = await query('select coalesce(sum(units),0)::int as u from properties where code = any($1)', [c.properties]);
      units = r.rows[0].u;
    }
    const row = (await query(
      'insert into comp_sets(name, upload_id, period, book, data) values($1,$2,$3,$4,$5) returning id',
      [name || c.label || filename || 'Comp set', uploadId, c.period || '', c.book || '',
       JSON.stringify({ properties: c.properties, rows: c.rows, monthly: !!c.monthly, monthCal: c.monthCal || null, units })]
    )).rows[0];
    logChange(user, 'upload comparison', { filename, compSetId: row.id, units });
    return res.json({ ok: true, uploadId, compSetId: row.id, units });
  }
  if (kind === 'seller_t12') {
    const t = payload.t12;
    const propertyCode = (mappings && mappings[0]?.propertyCode) || null;
    if (!t || !propertyCode) return res.status(400).json({ error: 'seller_t12 needs a parsed payload and a property mapping' });
    const row = (await query(
      'insert into t12_snapshots(property_code, upload_id, label, period, book, data) values($1,$2,$3,$4,$5,$6) returning id',
      [propertyCode, uploadId, t.label || filename || 'T12', t.period || '', t.book || '',
       JSON.stringify({ monthCal: t.monthCal, rows: t.rows })]
    )).rows[0];
    logChange(user, 'upload seller_t12', { filename, propertyCode, t12Id: row.id });
    return res.json({ ok: true, uploadId, t12Id: row.id });
  }
  if (kind === 'payroll') {
    const p = payload.payroll;
    if (!p) return res.status(400).json({ error: 'No payroll payload' });
    // store ONLY the aggregates (uploads.payload also gets just the aggregates)
    const row = (await query(
      'insert into payroll_models(upload_id, label, data) values($1,$2,$3) returning id',
      [uploadId, name || p.label || filename || 'ND Payroll', JSON.stringify({ properties: p.properties, unmappedPositions: p.unmappedPositions, employeeRows: p.employeeRows })]
    )).rows[0];
    // opt-in: point every budget of a property the model covers at the NEW
    // model and regenerate — without this, budgets keep the stale model and a
    // re-upload changes nothing (per-budget wage adjustments in inputs.wages
    // survive: they overlay whichever model is linked)
    let relinked = 0;
    if (req.body?.relink) {
      const codes = Object.keys(p.properties || {});
      if (codes.length) {
        const budgets = await query('select id from budgets where property_code = any($1)', [codes]);
        for (const b of budgets.rows) {
          await query('update budgets set payroll_model_id=$2, updated_at=now() where id=$1', [b.id, row.id]);
          const lb = (await loadBudget(b.id))!;
          const built = buildLines(lb, lb.budget.inputs, lb.lines);
          await saveLines(b.id, built.lines, true);
          relinked++;
        }
      }
      if (relinked) logChange(user, 'relink budgets to new payroll model', { filename, relinked });
    }
    logChange(user, 'upload payroll model', { filename, payrollModelId: row.id });
    return res.json({ ok: true, uploadId, payrollModelId: row.id, relinked });
  }
  if (kind === 'statement' || kind === 'yardi_template' || kind === 'payroll_template') {
    // mappings: [{index, propertyCode}] over payload.files; a property the
    // chart doesn't know yet (a non-ND site's template) is created on the fly
    const created: any[] = [];
    let relinked = 0;
    for (const m of mappings || []) {
      const f = (payload.files || [])[Number(m.index)];
      const code = String(m.propertyCode || '').toLowerCase();
      if (!f || f.error || !code) continue;
      const tplName = f.template?.name || f.statement?.label || code;
      const exists = (await query('select code, units from properties where code=$1', [code])).rows[0];
      if (kind === 'payroll_template') {
        // a tie-out reference for a property we budget: never creates a property, never relinks
        if (!exists) continue;
        const t = f.statement;
        const id = (await query(
          'insert into stmt_snapshots(property_code, upload_id, kind, label, period, book, data) values($1,$2,$3,$4,$5,$6,$7) returning id',
          [code, uploadId, 'payroll_template', `${t.label || f.filename} — payroll template ${t.year}`.trim(), t.period || '', '',
           JSON.stringify({ monthCal: t.monthCal, monthYear: t.monthYear, rows: t.rows, total: t.total, year: t.year, sheet: t.sheet })]
        )).rows[0].id;
        created.push({ propertyCode: code, payrollTemplateId: id, year: t.year });
        continue;
      }
      if (!exists) {
        await query(`insert into properties(code, name, units, market, role) values($1,$2,$3,'',$4) on conflict (code) do nothing`,
          [code, String(tplName).replace(/\s*\([^)]*\)\s*$/, ''), Number(f.template?.units) || 0, 'subject']);
      } else if (f.template?.units && !Number(exists.units)) {
        await query('update properties set units=$2 where code=$1', [code, Number(f.template.units)]);
      }
      const saveStmt = async (st: any): Promise<number> => (await query(
        'insert into stmt_snapshots(property_code, upload_id, kind, label, period, book, data) values($1,$2,$3,$4,$5,$6,$7) returning id',
        [code, uploadId, st.kind, `${st.label || f.filename} — ${st.kind === 'budget' ? 'budget' : 'actuals'} ${st.period || ''}`.trim(), st.period || '', st.book || '',
         JSON.stringify({ monthCal: st.monthCal, monthYear: st.monthYear || null, rows: st.rows })]
      )).rows[0].id;
      const ids: any = { propertyCode: code };
      if (kind === 'statement') {
        ids[f.statement.kind === 'budget' ? 'cyBudgetStmtId' : 'pyStmtId'] = await saveStmt(f.statement);
      } else {
        ids.pyStmtId = await saveStmt(f.actual);
        ids.cyBudgetStmtId = await saveStmt(f.budget);
        ids.templateId = (await query(
          'insert into template_snapshots(property_code, upload_id, budget_year, label, data) values($1,$2,$3,$4,$5) returning id',
          [code, uploadId, Number(f.template.budgetYear) || new Date().getFullYear() + 1, `${f.filename} — ${f.template.name || code} ${f.template.budgetYear || ''}`.trim(), JSON.stringify(f.template)]
        )).rows[0].id;
      }
      created.push(ids);
      // opt-in: point this property's ANNUAL budgets at the new data and regenerate (overrides kept)
      if (req.body?.relink) {
        const budgets = await query(`select id, py_stmt_id from budgets where property_code=$1 and budget_type='annual'`, [code]);
        // a prior-year T12 dropped in for the trend chart must not repoint a budget off its newer T12
        const endOf = (d: StmtData | null | undefined): number => { const t = d ? trailing12([d]) : null; return t ? t.lastYear * 12 + t.lastMonth : -1; };
        const newEnd = kind === 'statement' && f.statement.kind !== 'budget' ? endOf(f.statement) : null;
        for (const b of budgets.rows) {
          if (newEnd != null && b.py_stmt_id) {
            const curD = (await query('select data from stmt_snapshots where id=$1', [b.py_stmt_id])).rows[0]?.data as StmtData | undefined;
            if (endOf(curD) > newEnd) continue;
          }
          await query(
            `update budgets set py_stmt_id = coalesce($2, py_stmt_id), cy_budget_stmt_id = coalesce($3, cy_budget_stmt_id),
                                template_id = coalesce($4, template_id), updated_at = now() where id=$1`,
            [b.id, ids.pyStmtId ?? null, ids.cyBudgetStmtId ?? null, ids.templateId ?? null]
          );
          const lb = (await loadBudget(b.id))!;
          const built = buildLines(lb, lb.budget.inputs, lb.lines);
          await saveLines(b.id, built.lines, true);
          relinked++;
        }
      }
    }
    if (!created.length) return res.status(400).json({ error: 'Map at least one file to a property' });
    logChange(user, `upload ${kind}`, { filename, created, relinked });
    return res.json({ ok: true, uploadId, created, relinked });
  }
  res.status(400).json({ error: `Unknown upload kind "${kind}"` });
}));

/* ---------------- budgets ---------------- */
interface RefCol { key: string; label: string; period: string; byGl: Record<string, number>; totals: Record<string, number>;
  /** months with amounts on the NOI lines (the CY budget: fewer than 12 when it only covers the months owned) */
  nMonths?: number;
  /** category totals (pcode → $) + EGI / TOE / NOI of this column — the tie card's comparison columns */
  cat?: { y1: Record<string, number>; egi: number; toe: number; noi: number } }
interface LoadedBudget {
  budget: any; lines: BudgetLine[]; coa: CoaAccount[]; coaMap: Map<string, CoaAccount>;
  uw: UwSnapshotData | null; comps: CompWeights | null; catShapes: Record<string, Months> | null;
  payrollWages: Record<string, number> | null; leases: Lease[] | null;
  /** the linked rent roll's as-of date (ISO) — leases ending between it and the budget start have already turned */
  rollAsOf: string | null;
  /** the linked rent roll's market total ($/mo, all units) — always the GPR base; 0 = no roll linked */
  rollMarket: number;
  sellerUtil: SellerUtilRow[] | null; charges: Record<string, number> | null;
  savePoints?: any[];
  sellerRows: any[] | null;
  /** the shared default formulas (Default formulas screen); used only by a budget not on a named saved set */
  defaultRules?: Record<string, AnnualRule> | null;
  /** when a line's money lands by default: from the region's review checklist (timingDefaultsFromRules) */
  timingDefaults?: Record<string, { kind: 'once' | 'quarters'; month?: number }> | null;
  /* ---- annual (non-acquisition) mode ---- */
  annual: boolean;
  stmtActual: StmtData | null; stmtBudget: StmtData | null; template: TemplateData | null;
  actualCal: Record<string, Months> | null; budgetCal: Record<string, Months> | null; lastMonth: number; t12Missing: string[]; t12Dead: string[]; t12Startup: string[]; t12Early: string[];
  /** the CY budget as a REFERENCE (column, compare card, history rows): a new acquisition's part-year budget with the
      months before closing taken from the trailing-12 (the seller's actuals by GL). The engine still reads budgetCal. */
  budgetRefCal: Record<string, Months> | null;
  /** THE FY BUDGET (Troy 2026-11-19): the calendar year before this budget's (2026 for a 2027 budget), for the Summary's
      NOI vs the current-year budget and the guidance check. The linked CY budget when it is that calendar year, else the
      newest budget statement on file that is; none on file = the linked one (isFy false, its own window). `cal` carries a
      new acquisition's pre-closing months from the T12, as budgetRefCal does; `rawCal` does not. Nothing is built from it. */
  fyBudget: { stmtId: number; label: string; period: string; cal: Record<string, Months>; rawCal: Record<string, Months>; nMonths: number; isFy: boolean; linked: boolean } | null;
  /** NOI of the T12 windows ending 2 / 1 / 0 months before the last posted month (null = not fully on file) */
  noiTrend: { back: number; label: string; noi: number | null }[]; t12End: { month: number; year: number } | null; t12Live: number;
  /** the T12 end the budget uses and the ones it can pick ('YYYY-MM'; through null = following the latest) */
  t12Basis: T12Basis | null;
  /** the lines' own T12 basis when it is behind the one shown (t12CalcThrough / t12GlThrough); null = the same. Read by
      buildLines only (engineView) — every label, column, email and report reads the shown one above. */
  calc: { actualCal: Record<string, Months>; lastMonth: number; t12End: { month: number; year: number }; t12Dead: string[]; t12Startup: string[];
    t12Filled: number[] | null; budgetCal: Record<string, Months> | null; through: string; gls: number; period: string;
    /** the older T12 some lines are still on (the base when it is behind the one shown, else the latest end a GL was
        left on), its window; null = every line is on the T12 shown */
    prior: { through: string; period: string; actualCal: Record<string, Months> } | null;
    /** GLs on another end than the base, built in their own engine run on that window */
    worlds: { gls: string[]; actualCal: Record<string, Months>; lastMonth: number; t12End: { month: number; year: number }; t12Dead: string[]; t12Startup: string[]; t12Filled: number[] | null; budgetCal: Record<string, Months> | null }[] } | null;
  /** the companion NOI cash on cash counts (TPNDC on TPND) and where it came from */
  companionNoi: { amount: number; from: 'typed' | 't12' | 'built'; to: string; period?: string } | null;
  /** the companion book built on this budget's lines (inputs.companion: TPNDC on TPND), with the Payroll tab's wages for it */
  companion: { cfg: CompanionInputs; build: CompanionBuild; wages: Record<string, number[]> | null; code: string; hist?: CompanionHist; parentWages?: Record<string, number[]> | null;
    /** the companion's own budget (built by Build TPNDC) and the lines typed on it */
    budgetId?: number | null; typed?: CompanionTyped | null } | null;
  /** A LINKED COMPANION BUDGET (TPNDC's own budget, Troy 2026-12-08: "It should show exactly like the normal grid once
      created"): its parent, and each line's formula in words. Its lines are the parent's companion build on every read;
      only typed lines (override) are its own. `removed` = the parent no longer has the book: the lines as last saved. */
  linkedTo?: { id: number; code: string; year: number; labels: Record<string, string>; removed?: boolean } | null;
  /** the companion's DRAFT (the TPNDC tab before Build: companionDefaults) when it is not built and 6112 is split: its
      income goes in the parent's fee basis (Troy 2026-12-08: "you literally have income in the TPNDC tab/draft, even if
      not generated"). Only the fee reads it; everything else still sees the companion as not built. */
  companionDraft?: LoadedBudget['companion'];
  /** prior-year trailing-12s (windows ending 12 / 24 / 36 months before the current one) with every month on
      file: monthly NOI by calendar month, for the trend chart's dotted lines (Troy 2026-11-11) */
  priorT12: { label: string; noi: Months; income: Months; expense: Months }[];
  /** the tie-out reference (trailing-12 / CY budget / typed targets) — the annual budget's "UW" */
  ref: UwSnapshotData | null; refLabel: string;
  refs: RefCol[];
  /** the Pay-rates roster wages for this property + year (annual budgets) — the default wage source unless inputs.wageSource is 'manual' */
  rosterLink: RosterLink | null;
  /** annual: another property's statements, when the non-wage payroll ratios are borrowed from it (inputs.burdenFrom) */
  burdenSrc: { code: string; actual: Record<string, Months> | null; budget: Record<string, Months> | null; period: string; found: boolean } | null;
  /** annual: per payroll line, the properties its % of wages is borrowed from, pooled (inputs.burdenFromGl) */
  burdenGlSrc: Record<string, { code: string; codes: string[]; missing: string[]; actual: Record<string, Months> | null; budget: Record<string, Months> | null }>;
  /** annual: per GL, another property's monthly curve (inputs.shapeFromGl, change spec §4): donors' trailing-12, pooled */
  shapeGlSrc: Record<string, { code: string; codes: string[]; missing: string[]; months: Months }>;
  /** annual: when ownership began + the acquisition budget's first-year management fee % */
  acquisition: { start: string | null; firstYearPct: number | null } | null;
  /** annual: the property's acquisition (UW Year-1) budget, when its 12 ownership months reach into this budget's year */
  y1Plan: (Y1Plan & { budgetId: number; uwNoi: number | null; seller?: Record<string, Months> | null; sellerPeriod?: string;
    /** trailing-12 months filled in (before ownership / the start-up month), calendar index: never counted as posted */
    t12Filled?: number[]; uw: { y1: Record<string, number>; years?: Record<string, Record<string, number>>; basis?: UwSnapshotData['basis']; units?: number; returns?: UwSnapshotData['returns']; noi?: number; capital?: number; loan?: number; rate?: number } | null }) | null;
  /** the property's latest UW upload that carries the per-category basis (older uploads lack it) */
  uwBasisLatest: { basis: NonNullable<UwSnapshotData['basis']>; label: string } | null;
  /** annual: which reference the compare card uses — inputs.refSource, else 'uw' when the acquisition plan runs the year */
  refKey: string;
  /** the latest Payroll Budget Workbook sheet for this property + year (stmt kind 'payroll_template') — a reference, never an input */
  payrollTpl: { id: number; label: string; period: string; total: number; cal: Record<string, Months> } | null;
  /** the region's budget guidance ranges (app_meta.guidance over DEFAULT_GUIDANCE) */
  guidance: BudgetGuidance;
  /** the T12 the guidance scorecard reads, when the T12 shown runs past it (guidance.t12Month of the year before); null = the T12 shown */
  guideT12?: { cal: Record<string, Months>; lastMonth: number; lastYear: number; period: string } | null;
}

/** A new acquisition's annual budget runs its whole year off the acquisition (Year-1) plan: on unless the
    Year-1 months are turned off (inputs.y1Plan false); calendar-year budgets only. */
/** A new acquisition's past financials for the monthly pattern: the seller T12 by category and what has posted since
    closing (acqCalendarPlan `history`), and the posted months for the Year-1 check. */
function acqHistoryOf(y1Plan: LoadedBudget['y1Plan'] | null, actualCal: Record<string, Months> | null, t12End: { month: number; year: number } | null, start: string | null | undefined) {
  const posted = postedSinceClosing(actualCal, t12End, start || (y1Plan ? `${y1Plan.year}-${String(y1Plan.startMonth).padStart(2, '0')}` : null));
  // months the trailing-12 filled in (the start-up month) are not what posted: left out
  const filled = new Set(y1Plan?.t12Filled || []);
  const live = posted ? posted.owned.filter((o) => !filled.has(o.month - 1)) : [];
  return {
    posted,
    history: { seller: y1Plan?.seller || null, postedCal: actualCal, ownedIdx: live.map((o) => o.month - 1) } as AcqHistory,
    actual: live.length && actualCal ? { cal: actualCal, owned: live } : null,
  };
}
const acqPlanOn = (inputs: any, y1Plan: LoadedBudget['y1Plan'] | null): boolean => !!y1Plan && inputs?.y1Plan !== false && (Number(inputs?.startMonth) || 1) === 1;

/** The tie-out reference: the UW snapshot for acquisitions, the chosen
    statement for annual budgets. */
const refOf = (lb: LoadedBudget): UwSnapshotData | null => (lb.annual ? lb.ref : lb.uw);

/** `opts.extraActual`: a statement composed in front of the ones on file (the month-actuals review's dry run — the
    budget as it would load once that month is in; nothing is saved). `opts.latest`: every T12 pin ignored (the whole
    basis on the latest posted month). `opts.calcShown`: the lines' own basis (t12CalcThrough / t12GlThrough) ignored —
    the lines built on the T12 the budget shows (the T12 review's "with every line accepted"). */
export async function loadBudget(id: number, opts: { extraActual?: StmtData | null; latest?: boolean; calcShown?: boolean } = {}): Promise<LoadedBudget | null> {
  const XA = opts.extraActual || null;
  const budget = (await query('select * from budgets where id=$1', [id])).rows[0];
  if (!budget) return null;
  // contracts come from the register (migration 019, Troy 2026-11-17), not the budget's own copy
  try { budget.inputs = { ...(budget.inputs || {}), contracts: await contractsFor(String(budget.property_code), Number(budget.year)) }; }
  catch (e) { console.warn('[contracts] register unavailable, using the budget\'s own list', (e as Error).message); }
  const [lineRows, coa] = await Promise.all([
    query('select gl_code, months, driver, override, note, round from budget_lines where budget_id=$1', [id]),
    loadCoa(),
  ]);
  let lines: BudgetLine[] = lineRows.rows.map((r: any) => ({
    gl_code: r.gl_code, months: r.months as Months, driver: r.driver, override: r.override, note: r.note,
    round: Number(r.round) || 0,
  }));
  const linked = budget.inputs?.companionOf ? await linkedCompanionLines(budget, lines) : null;
  if (linked && !linked.removed) lines = linked.lines;
  let uw: UwSnapshotData | null = null;
  if (budget.uw_snapshot_id) {
    const u = (await query('select data from uw_snapshots where id=$1', [budget.uw_snapshot_id])).rows[0];
    uw = u ? (u.data as UwSnapshotData) : null;
  }
  let comps: CompWeights | null = null;
  if (budget.comp_set_id) {
    const c = (await query('select data from comp_sets where id=$1', [budget.comp_set_id])).rows[0];
    if (c) {
      const byGl: Record<string, number> = {};
      const glShapes: Record<string, Months> = {};
      const monthCal: number[] = c.data.monthCal || [];
      for (const row of c.data.rows || []) {
        byGl[row.gl] = row.total || 0;                       // SIGNED comp totals
        if (c.data.monthly && Array.isArray(row.months)) {   // per-GL calendar shape
          const cal = Array(12).fill(0);
          row.months.forEach((v: number, i: number) => { cal[(monthCal[i] || i + 1) - 1] += Math.abs(v || 0); });
          const tot = cal.reduce((a: number, b: number) => a + b, 0);
          if (tot > 0) glShapes[row.gl] = cal.map((v: number) => v / tot);
        }
      }
      comps = { byGl, glShapes: c.data.monthly ? glShapes : undefined, units: Number(c.data.units) || undefined };
    }
  }
  // seller-T12 monthly shapes + utility lines (seller GL → pcode map comes
  // from the UW book's coded T12 panel)
  let catShapes: Record<string, Months> | null = null;
  let sellerUtil: SellerUtilRow[] | null = null;
  let sellerRows: any[] | null = null;
  if (budget.t12_snapshot_id && uw?.t12?.length) {
    const t = (await query('select data from t12_snapshots where id=$1', [budget.t12_snapshot_id])).rows[0];
    if (t?.data?.rows?.length) {
      const glToPcode: Record<string, string> = {};
      const glToName: Record<string, string> = {};
      for (const r of uw.t12) { glToPcode[r.gl] = r.pcode; glToName[r.gl] = r.name; }
      catShapes = t12CategoryShapes(t.data.rows, t.data.monthCal || [], glToPcode);
      sellerUtil = (t.data.rows as any[])
        .filter((r) => glToPcode[r.gl] === '4' || glToPcode[r.gl] === '12')
        .map((r) => ({ name: r.name || glToName[r.gl] || '', months: r.months, monthCal: t.data.monthCal || [], pcode: glToPcode[r.gl] }));
      if (!sellerUtil.length) sellerUtil = null;
      sellerRows = (t.data.rows as any[]).map((r) => ({
        gl: r.gl, name: (r.name || glToName[r.gl] || '').trim(), months: r.months,
        monthCal: t.data.monthCal || [], pcode: glToPcode[r.gl] || null, total: r.total || 0,
      }));
    }
  }
  // payroll model: property-level wage aggregates for this budget's property
  let payrollWages: Record<string, number> | null = null;
  if (budget.payroll_model_id) {
    const pm = (await query('select data from payroll_models where id=$1', [budget.payroll_model_id])).rows[0];
    const wages = pm?.data?.properties?.[budget.property_code];
    if (wages && Object.keys(wages).length) payrollWages = wages;
  }
  // per-lease detail + ancillary charges from the linked rent snapshot
  let leases: Lease[] | null = null;
  let charges: Record<string, number> | null = null;
  let rollAsOf: string | null = null;
  let rollMarket = 0;   // the linked roll's market total, all units — the GPR base
  if (budget.rent_snapshot_id) {
    const rs = (await query('select data, as_of from rent_snapshots where id=$1', [budget.rent_snapshot_id])).rows[0];
    /* GPR COMES FROM THE RENT ROLL, ALWAYS (Troy 2026-11-11: "Everyone should be using rent rolls only — an
       override should be a hard code in the sheet"). The base used to be saved into the inputs when the budget
       was made and never followed a relink, while loss to lease, HAP and lease ends did: CLND's January GPR sat
       ~$11K under its own roll. Every load now takes the linked roll's market total; a different number for a
       month is a hard-coded cell on the 4994 row. */
    rollMarket = Number(rs?.data?.marketMonthly) || 0;
    if (rollMarket > 0) budget.inputs = { ...(budget.inputs || {}), gpr: { ...((budget.inputs || {}).gpr || { growthPct: zero12() }), baseMonthly: rollMarket } };
    if (Array.isArray(rs?.data?.leases) && rs.data.leases.length) leases = rs.data.leases;
    if (rs?.data?.charges && Object.keys(rs.data.charges).length) charges = rs.data.charges;
    if (rs?.as_of) {
      const d = rs.as_of instanceof Date ? rs.as_of : new Date(rs.as_of);
      if (!isNaN(d.getTime())) rollAsOf = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
  const savePoints = (await query(
    'select id, name, created_by, created_at, summary from budget_snapshots where budget_id=$1 order by created_at desc limit 50',
    [id]
  )).rows;
  const coaMap = new Map(coa.map((a) => [a.code, a]));

  /* ---- annual mode: own statements + the Yardi template ---- */
  const annual = budget.budget_type === 'annual' || budget.inputs?.mode === 'annual';
  let stmtActual: StmtData | null = null, stmtBudget: StmtData | null = null, template: TemplateData | null = null;
  let actualCal: Record<string, Months> | null = null, budgetCal: Record<string, Months> | null = null, budgetRefCal: Record<string, Months> | null = null;
  let fyBudget: LoadedBudget['fyBudget'] = null;
  let lastMonth = 10, ref: UwSnapshotData | null = null, refLabel = 'UW', refKey = 'uw';
  let t12Missing: string[] = [], t12Dead: string[] = [], t12Live = 12, t12Startup: string[] = [], t12Early: string[] = [];
  let t12SellerShaped: string[] = [];
  const noiTrend: { back: number; label: string; noi: number | null }[] = [];
  const priorT12: { label: string; noi: Months; income: Months; expense: Months }[] = [];
  let t12End: { month: number; year: number } | null = null;
  let t12Basis: T12Basis | null = null;
  let calc: LoadedBudget['calc'] = null;
  let shownFy: number | null = null;
  let shownStmt: any = null;
  let payrollTpl: LoadedBudget['payrollTpl'] = null;
  // the default wage source for an annual budget: the Pay-rates tab's roster + raise entries
  // (Troy 2026-11-09). Aggregates by wage GL only; null = no cycle for the year / nobody booked here.
  // Always loaded for an annual budget; buildLines decides from the inputs it is GIVEN whether the
  // budget follows it (inputs.wageSource), so switching the source in one save works both ways.
  const rosterLink = annual ? await rosterWagesFor(String(budget.property_code), Number(budget.year)) : null;
  // payroll ratios borrowed from another property: its trailing-12 (composed from every actual
  // statement on file for it) and its latest budget statement. Property-level GL totals only.
  let burdenSrc: LoadedBudget['burdenSrc'] = null;
  const donorCode = String(budget.inputs?.burdenFrom || '').trim().toLowerCase();
  if (annual && donorCode && donorCode !== String(budget.property_code || '').toLowerCase()) {
    const rows = (await query(`select kind, data from stmt_snapshots where property_code=$1 and kind in ('actual','budget') order by created_at desc`, [donorCode])).rows as { kind: string; data: StmtData }[];
    const t = trailing12(rows.filter((r) => r.kind === 'actual').map((r) => r.data));
    const bud = rows.find((r) => r.kind === 'budget');
    burdenSrc = { code: donorCode, actual: t?.cal || null, budget: bud ? stmtCalendar(bud.data) : null, period: t?.period || '', found: !!t };
  }
  // PER-LINE donors (Troy 2026-11-12: "I should be able to take the ratio from Minot or BCND/ECND to calculate the
  // FHND pre-acquisition months for 401K contributions, as sites like Minot will have annual spikes reflected,
  // whereas FHND wont"): inputs.burdenFromGl { gl: [codes] }. Several donors are POOLED — their wages and that GL
  // added together month by month — so the ratio and its monthly shape (annual true-ups included) are the group's.
  const burdenGlSrc: LoadedBudget['burdenGlSrc'] = {};
  const perGl: Record<string, string[]> = annual && budget.inputs?.burdenFromGl && typeof budget.inputs.burdenFromGl === 'object' ? budget.inputs.burdenFromGl : {};
  if (Object.keys(perGl).length) {
    const own = String(budget.property_code || '').toLowerCase();
    const codes = [...new Set(Object.values(perGl).flat().map((c) => String(c).trim().toLowerCase()).filter((c) => c && c !== own))];
    const donors = new Map<string, { actual: Record<string, Months> | null; budget: Record<string, Months> | null; period: string }>();
    for (const c of codes) {
      const rows = (await query(`select kind, data from stmt_snapshots where property_code=$1 and kind in ('actual','budget') order by created_at desc`, [c])).rows as { kind: string; data: StmtData }[];
      const t = trailing12(rows.filter((r) => r.kind === 'actual').map((r) => r.data));
      const bud = rows.find((r) => r.kind === 'budget');
      donors.set(c, { actual: t?.cal || null, budget: bud ? stmtCalendar(bud.data) : null, period: t?.period || '' });
    }
    // a region named when the donors are exactly its properties (other than this one)
    const markets = (await query('select code, market from properties')).rows as { code: string; market: string | null }[];
    const regionOf = (list: string[]): string | null => {
      const ms = [...new Set(list.map((c) => markets.find((m) => m.code === c)?.market || ''))];
      if (ms.length !== 1 || !ms[0] || list.length < 2) return null;
      const all = markets.filter((m) => m.market === ms[0] && m.code !== own).map((m) => m.code);
      return all.length === list.length ? ms[0] : null;
    };
    for (const [gl, list0] of Object.entries(perGl)) {
      const list = [...new Set((list0 || []).map((c) => String(c).trim().toLowerCase()).filter((c) => c && c !== own))];
      const have = list.filter((c) => donors.get(c)?.actual);
      const pool = (key: 'actual' | 'budget'): Record<string, Months> | null => {
        const out: Record<string, Months> = {}; let n = 0;
        for (const c of have) {
          const cal = donors.get(c)![key]; if (!cal) continue; n++;
          for (const g of [...WAGE_GLS, gl]) { const m = cal[g]; if (!m) continue; out[g] = (out[g] || zero12()).map((v, i) => r2(v + (m[i] || 0))) as Months; }
        }
        return n ? out : null;
      };
      burdenGlSrc[gl] = { code: regionOf(list) || list.join('+'), codes: have, missing: list.filter((c) => !have.includes(c)), actual: have.length ? pool('actual') : null, budget: have.length ? pool('budget') : null };
    }
  }
  /* MONTHS FROM ANOTHER PROPERTY'S CURVE (change spec 2026-11-13 §4): inputs.shapeFromGl { gl: [codes] }. Each donor's composed
     trailing-12 for the GL, read AFTER the donor's own one-time items (its budget for this year, inputs.t12Adjust), pooled
     month by month. Only the shape is used; the line's total stays its own. */
  const shapeGlSrc: LoadedBudget['shapeGlSrc'] = {};
  const perShape: Record<string, string[]> = annual && budget.inputs?.shapeFromGl && typeof budget.inputs.shapeFromGl === 'object' ? budget.inputs.shapeFromGl : {};
  if (Object.keys(perShape).length) {
    const own = String(budget.property_code || '').toLowerCase();
    const codes = [...new Set(Object.values(perShape).flat().map((c) => String(c).trim().toLowerCase()).filter((c) => c && c !== own))];
    const donors = new Map<string, Record<string, Months> | null>();
    for (const c of codes) {
      const rows = (await query(`select data from stmt_snapshots where property_code=$1 and kind='actual' order by created_at desc`, [c])).rows as { data: StmtData }[];
      const t = trailing12(rows.map((r) => r.data));
      const adj = (await query(`select inputs->'t12Adjust' as a from budgets where lower(property_code)=$1 and year=$2 and budget_type='annual' order by updated_at desc limit 1`, [c, budget.year])).rows[0]?.a;
      donors.set(c, t ? applyT12Adjust(t.cal, Array.isArray(adj) ? adj : null).actual : null);
    }
    for (const [gl, list0] of Object.entries(perShape)) {
      const list = [...new Set((list0 || []).map((c) => String(c).trim().toLowerCase()).filter((c) => c && c !== own))];
      const have = list.filter((c) => donors.get(c)?.[gl]?.some((v) => v));
      if (!have.length) { shapeGlSrc[gl] = { code: list.join('+'), codes: [], missing: list, months: zero12() }; continue; }
      const m = zero12();
      for (const c of have) donors.get(c)![gl].forEach((v, i) => { m[i] = r2(m[i] + (Number(v) || 0)); });
      shapeGlSrc[gl] = { code: have.map((c) => c.toUpperCase()).join('+'), codes: have, missing: list.filter((c) => !have.includes(c)), months: m };
    }
  }
  // when ownership began and the first-year management fee: the Yardi template's acquisition
  // date wins for the date; the rate comes from the property's own acquisition budget (UW Y1)
  let acquisition: { start: string | null; firstYearPct: number | null } | null = null;
  let y1Plan: LoadedBudget['y1Plan'] = null;
  if (annual) {
    const acqB = (await query(
      `select id, uw_snapshot_id, t12_snapshot_id, year, inputs->>'startMonth' as sm, inputs->>'mgmtPct' as pct from budgets
        where property_code=$1 and budget_type <> 'annual' and coalesce(inputs->>'mode','') <> 'annual' order by year desc, updated_at desc limit 1`, [budget.property_code]
    )).rows[0];
    const tplAcq = budget.template_id ? (await query(`select data->>'acquisitionDate' as d from template_snapshots where id=$1`, [budget.template_id])).rows[0]?.d : null;
    const start = tplAcq || (acqB ? `${acqB.year}-${String(Number(acqB.sm) || 1).padStart(2, '0')}` : null);
    const pct = acqB && Number(acqB.pct) > 0 ? Number(acqB.pct) : null;
    if (start || pct != null) acquisition = { start, firstYearPct: pct };
    // the Y1 plan itself: the months of this budget's year that are still ownership Year 1 take its amounts
    if (acqB) {
      const plan = { year: Number(acqB.year), startMonth: Number(acqB.sm) || 1 };
      if (plan.startMonth > 1 && plan.year + 1 === Number(budget.year)) {
        const pl = (await query('select gl_code, months from budget_lines where budget_id=$1', [acqB.id])).rows;
        // the whole UW snapshot: its NOI is the Year-1 promise, its Year-2 column the trend after Year 1
        const ud = acqB.uw_snapshot_id ? (await query(`select data from uw_snapshots where id=$1`, [acqB.uw_snapshot_id])).rows[0]?.data : null;
        const uwNoi = ud && ud.noi != null && Number.isFinite(Number(ud.noi)) ? Number(ud.noi) : null;
        // the seller T12 by category, calendar months (Troy 2026-11-12: "it still does not feel like it is considering
        // past financials in any way. Everything is dead flat"): the monthly pattern before closing
        let seller: Record<string, Months> | null = null; let sellerPeriod = '';
        if (acqB.t12_snapshot_id && ud?.t12?.length) {
          const t = (await query('select data from t12_snapshots where id=$1', [acqB.t12_snapshot_id])).rows[0]?.data;
          if (t?.rows?.length) {
            const glToPcode: Record<string, string> = {};
            for (const r of ud.t12) glToPcode[r.gl] = r.pcode;
            const mc: number[] = t.monthCal || [], my: number[] = t.monthYear || [];
            const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            sellerPeriod = t.period || (mc.length ? `${MN[(mc[0] || 1) - 1]}${my[0] ? ' ' + my[0] : ''}–${MN[(mc[mc.length - 1] || 12) - 1]}${my[my.length - 1] ? ' ' + my[my.length - 1] : ''}` : '');
            seller = {};
            for (const r of t.rows as any[]) {
              const pc = glToPcode[r.gl]; if (!pc) continue;
              const m = (seller[pc] = seller[pc] || zero12());
              (r.months || []).forEach((v: any, i: number) => { const c = ((t.monthCal || [])[i] || i + 1) - 1; m[c] += Number(v) || 0; });
            }
          }
        }
        const plCal: Record<string, Months> = Object.fromEntries(pl.map((r: any) => [r.gl_code, (r.months as any[]).map(Number) as Months]));
        if (pl.length) y1Plan = { ...plan, budgetId: Number(acqB.id), uwNoi, seller, sellerPeriod, uw: ud ? { y1: ud.y1 || {}, years: ud.years || undefined, basis: ud.basis || undefined, units: Number(ud.units) || undefined, returns: ud.returns || undefined, noi: Number(ud.noi) || undefined, capital: Number(ud.assumptions?.capitalToClose) || undefined, loan: Number(ud.assumptions?.loanAmount) || undefined, rate: Number(ud.assumptions?.interestRate) || undefined } : null, lines: Object.entries(plCal).map(([gl_code, months]) => ({ gl_code, months })) };
      }
    }
  }
  const defaultRules: Record<string, AnnualRule> | null = annual ? await loadDefaultRules() : null;
  // when a line's money lands by default: the region's review checklist (Settings -> Budget review checklist)
  const timingDefaults = annual ? timingDefaultsFromRules((await loadReviewRules()).rules) : null;
  // the per-category UW basis from the property's newest UW upload that has it (Troy re-uploads the books; the
  // budgets stay linked to the snapshot they were built on)
  const ub = (await query(`select label, data->'basis' as basis from uw_snapshots where property_code=$1 and data ? 'basis' order by created_at desc limit 1`, [budget.property_code])).rows[0];
  const uwBasisLatest: LoadedBudget['uwBasisLatest'] = ub && ub.basis ? { basis: ub.basis, label: ub.label } : null;
  const refs: RefCol[] = [];
  if (annual) {
    const stmtRows = await query('select id, kind, period, data from stmt_snapshots where id = any($1)', [[budget.py_stmt_id, budget.cy_budget_stmt_id].filter(Boolean)]);
    const sa = stmtRows.rows.find((r: any) => r.id === budget.py_stmt_id);
    const sb = stmtRows.rows.find((r: any) => r.id === budget.cy_budget_stmt_id);
    stmtActual = sa?.data || null; stmtBudget = sb?.data || null;
    if (budget.template_id) template = (await query('select data from template_snapshots where id=$1', [budget.template_id])).rows[0]?.data || null;
    // the trailing-12 window is composed across every actual statement on file
    // for the property (the linked one wins): a Jan–Dec export in November
    // carries empty Nov–Dec, and those come from last year's statement
    const t12Latest = stmtActual ? await composeT12(budget.property_code, budget.py_stmt_id, stmtActual, budget.inputs?.startupExclude, 0, null, XA) : null;
    // the budget's chosen T12 end (inputs.t12Through, Troy 2026-12-02); unset = the latest posted month
    const thr = opts.latest ? null : monthKey(budget.inputs?.t12Through);   // opts.latest: as if following the latest (the review's dry run)
    const latestKey = t12Latest && t12Latest.lastYear ? t12Latest.lastYear * 12 + t12Latest.lastMonth - 1 : null;
    const pinned = thr != null && latestKey != null && thr < latestKey;
    const t12 = pinned && stmtActual ? (await composeT12(budget.property_code, budget.py_stmt_id, stmtActual, budget.inputs?.startupExclude, 0, thr, XA)) || t12Latest : t12Latest;
    if (latestKey != null) {
      // the ends a budget can pick: the latest, and each of the three before it whose whole window is on file
      const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
      // the ends a budget can pick: the latest, and the window each of the three months before it gives (the latest
      // posted month on or before it — so a property whose history stops short still offers where it stood)
      const ends: T12Basis['ends'] = [];
      const add = (w: typeof t12Latest, latest: boolean) => {
        if (!w || !w.lastYear) return;
        const e = ym(w.lastYear * 12 + w.lastMonth - 1);
        if (!ends.some((x) => x.ym === e)) ends.push({ ym: e, period: w.period, latest, missing: (w.missing || []).length });
      };
      add(t12Latest, true);
      for (const back of [1, 2, 3]) add(await composeT12(budget.property_code, budget.py_stmt_id, stmtActual!, budget.inputs?.startupExclude, 0, latestKey - back, XA), false);
      if (pinned) add(t12, false);
      ends.sort((a, b) => (a.ym < b.ym ? 1 : -1));
      const usedYm = t12 && t12.lastYear ? ym(t12.lastYear * 12 + t12.lastMonth - 1) : null;
      t12Basis = { through: pinned ? usedYm : null, used: usedYm, latest: ym(latestKey), ends };
    }
    // a new acquisition: the months before ownership follow the seller T12's pattern, not a flat average (sellerFillT12).
    // Per window: the shown T12 and the lines' own basis each fill their own pre-ownership months.
    const fillWin = (w: typeof t12) => {
      let cal = w?.cal || null; let shaped: string[] = []; let idx: number[] | null = null;
      if (cal && w && y1Plan && (w.dead.length || (w.startup || []).length)) {
        const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        idx = [...w.dead, ...(w.startup || [])].map((n) => MONS.indexOf(String(n).slice(0, 3))).filter((i) => i >= 0);
        if (y1Plan.seller) {
          // the seller's own dollars, split over our GLs by the tied-out 2026 acquisition budget (Troy 2026-11-12)
          // the 2026 budget's months laid on the calendar (its 12 ownership months cover each calendar month once)
          const planCal: Record<string, Months> = {};
          for (const l of y1Plan.lines) if (feedsNoiGl(l.gl_code)) { const m = zero12(); l.months.forEach((v, i) => { m[(y1Plan!.startMonth - 1 + i) % 12] = Number(v) || 0; }); planCal[l.gl_code] = m; }
          const f = sellerFillT12(cal, idx, y1Plan.seller, (gl) => String(coaMap.get(gl)?.pcode || ''), planCal);
          cal = f.cal; shaped = f.shaped;
        }
      }
      return { cal, shaped, idx };
    };
    const shownFill = fillWin(t12);
    actualCal = shownFill.cal; t12SellerShaped = shownFill.shaped;
    if (y1Plan && shownFill.idx) y1Plan.t12Filled = shownFill.idx;
    /* THE LINES' OWN BASIS (Troy 2026-12-02: "make sure that Import no Recalc changes the headers, emails, reports, and all
       other T12 labels … with a way to change the entire basis back along with labels"). Everything shown — the T12
       column, labels, growth over T12, emails, reports, hovers — reads the T12 above (t12Through, else the latest). The
       lines can stay built on an earlier one: inputs.t12CalcThrough (Import, no recalculation keeps them where they
       were), with single GLs moved onto a later end by inputs.t12GlThrough (accepted in the T12 review). buildLines
       reads this (engineView); nothing else does. */
    const shownKey = t12 && t12.lastYear ? t12.lastYear * 12 + t12.lastMonth - 1 : null;
    const calcThr = opts.latest || opts.calcShown ? null : monthKey(budget.inputs?.t12CalcThrough);
    const glThr: Record<string, string> = opts.latest || opts.calcShown ? {} : (budget.inputs?.t12GlThrough || {});
    if (t12 && stmtActual && shownKey != null && ((calcThr != null && calcThr < shownKey) || Object.keys(glThr).length)) {
      const wins = new Map<number, { w: NonNullable<typeof t12>; cal: Record<string, Months> | null; idx: number[] | null } | null>();
      wins.set(shownKey, { w: t12, cal: actualCal, idx: shownFill.idx });
      const winAt = async (k: number) => {
        const kk = Math.min(k, shownKey);
        if (!wins.has(kk)) {
          const w = await composeT12(budget.property_code, budget.py_stmt_id, stmtActual!, budget.inputs?.startupExclude, 0, kk, XA);
          wins.set(kk, w ? { w, ...fillWin(w) } : null);
        }
        return wins.get(kk) || null;
      };
      const base = (calcThr != null && calcThr < shownKey ? await winAt(calcThr) : null) || wins.get(shownKey)!;
      if (base.cal) {
        // a GL accepted in the T12 review is built whole on the window it was accepted on (its history, its % bases,
        // its last month — everything as the review showed it): one engine run per such window, its GLs taken from it
        const bk0 = base.w.lastYear * 12 + base.w.lastMonth - 1;
        const byWin = new Map<number, string[]>();
        for (const [gl, y] of Object.entries(glThr)) {
          const k = monthKey(y);
          if (k == null) continue;
          const kk = Math.min(k, shownKey);
          if (kk === bk0) continue;
          byWin.set(kk, [...(byWin.get(kk) || []), gl]);
        }
        const worlds: NonNullable<LoadedBudget['calc']>['worlds'] = [];
        let moved = 0;
        for (const [kk, gls] of byWin) {
          const g = await winAt(kk);
          if (!g || !g.cal) continue;
          worlds.push({ gls, actualCal: g.cal, lastMonth: g.w.lastMonth, t12End: { month: g.w.lastMonth, year: g.w.lastYear }, t12Dead: g.w.dead || [], t12Startup: g.w.startup || [], t12Filled: g.idx, budgetCal: null });
          moved += gls.length;
        }
        const cal: Record<string, Months> = { ...base.cal };
        const bk = base.w.lastYear * 12 + base.w.lastMonth - 1;
        const ymK = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
        // the older T12 still in play: the base when it is behind the T12 shown, else the latest end a GL was left on
        let prior: NonNullable<LoadedBudget['calc']>['prior'] = bk < shownKey ? { through: ymK(bk), period: base.w.period || '', actualCal: cal } : null;
        if (!prior) {
          const older = [...byWin.keys()].filter((k) => k < shownKey && wins.get(k)?.cal).sort((a, b) => b - a)[0];
          if (older != null) { const g = wins.get(older)!; prior = { through: ymK(older), period: g.w.period || '', actualCal: g.cal! }; }
        }
        calc = { actualCal: cal, lastMonth: base.w.lastMonth, t12End: { month: base.w.lastMonth, year: base.w.lastYear },
          t12Dead: base.w.dead || [], t12Startup: base.w.startup || [], t12Filled: base.idx, budgetCal: null, worlds, prior,
          through: ymK(bk), gls: moved, period: base.w.period || '' };
      }
    }
    t12Missing = t12?.missing || [];
    // NOI of the trailing-12 windows that ended 2, 1 and 0 months before the last posted month
    // (the Summary tab's trend columns) — only where every month of the window is on file
    if (stmtActual && t12) {
      // the trend columns stay on the LATEST posted month whatever T12 end the budget picked
      const tl = t12Latest || t12;
      for (const back of [2, 1, 0]) {
        const w = back === 0 ? tl : await composeT12(budget.property_code, budget.py_stmt_id, stmtActual, budget.inputs?.startupExclude, back, null, XA);
        const end = (tl.lastYear * 12 + (tl.lastMonth - 1)) - back;
        const label = `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][((end % 12) + 12) % 12]}.`;
        noiTrend.push({ back, label, noi: w ? r2(refColumn(w.cal).totals['7280'] || 0) : null });
      }
      t12End = { month: t12.lastMonth, year: t12.lastYear };
      // prior-year T12s dropped in on the Data page: the same window one, two, three years back,
      // only where every month is on file (no gaps filled in)
      for (const back of [12, 24, 36]) {
        const w = await composeT12(budget.property_code, budget.py_stmt_id, stmtActual, 0, back, pinned ? thr : null, XA);
        if (!w || (w.missing || []).length || (w.dead || []).length) continue;
        const end = (t12.lastYear * 12 + (t12.lastMonth - 1)) - back;
        const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        // income and expense too, for the trend chart's quarterly table (Troy 2026-11-12: "all years showing,
        // as well as whatever items are selected")
        const t = rollup(new Map(Object.entries(w.cal)));
        const of = (c: string) => (t.get(c) || zero12()).map(r2) as Months;
        priorT12.push({ label: `T12 to ${MON[((end % 12) + 12) % 12]}-${String(Math.floor(end / 12)).slice(2)}`, noi: of('7280'), income: of('5500'), expense: of('7279') });
      }
    }
    t12Dead = t12?.dead || [];
    t12Startup = t12?.startup || [];
    t12Early = t12?.early || [];
    t12Live = t12?.liveMonths || 12;
    /* THE CY BUDGET FOLLOWS THE T12 (Troy 2026-12-02: "'25 Budget needs to be changed as well, including any and all
       labels"). The budget statement compared against is the year the T12 ends in (never later than the year before
       this budget): a basis moved back to a T12 ending Nov 2025 shows — and, when the lines are on it, builds from —
       the 2025 budget on file, labels and all. On the usual basis nothing changes: the linked statement, as always. */
    const fyDefault = Number(budget.year) - 1;
    const budgetStmtOf = async (fy: number): Promise<any | null> => {
      if (sb && isFyBudgetStmt(sb.data, sb.period, fy)) return sb;
      return ((await query(`select id, period, data from stmt_snapshots where property_code=$1 and kind='budget' order by created_at desc`, [budget.property_code])).rows as any[])
        .find((r) => isFyBudgetStmt(r.data, r.period, fy)) || null;
    };
    shownFy = t12 && t12.lastYear ? Math.min(fyDefault, t12.lastYear) : fyDefault;
    const calcFy = calc ? Math.min(fyDefault, calc.t12End.year) : shownFy;
    const linkedCal = stmtBudget ? stmtCalendar(stmtBudget) : null;
    const calcStmt = calcFy !== fyDefault ? await budgetStmtOf(calcFy) : null;
    budgetCal = calcStmt ? stmtCalendar(calcStmt.data) : linkedCal;
    if (calc) {
      calc.budgetCal = budgetCal;
      for (const w of calc.worlds) { const fy = Math.min(fyDefault, w.t12End.year); const st = fy !== fyDefault ? await budgetStmtOf(fy) : null; w.budgetCal = st ? stmtCalendar(st.data) : linkedCal; }
    }
    shownStmt = shownFy !== fyDefault ? (calcFy === shownFy ? calcStmt : await budgetStmtOf(shownFy)) : null;
    if (t12Basis) t12Basis.budgetFy = { year: shownFy, found: shownFy === fyDefault || !!shownStmt, label: shownStmt ? budgetRefLabel(shownStmt.period) : budgetRefLabel(sb?.period) };
    // the base the lines are built on when it is behind the T12 shown (the Values on pick)
    if (t12Basis && calc && calc.through !== t12Basis.used) t12Basis.base = calc.through;
    if (t12Basis && calc?.prior) {
      t12Basis.calc = calc.prior.through; t12Basis.calcGls = calc.gls; t12Basis.calcPeriod = calc.prior.period;
      const yr = (m: number[] | undefined) => Math.round((m || []).reduce((a, v) => a + (Number(v) || 0), 0) * 100) / 100;
      const by: Record<string, number> = {};
      for (const [gl, m] of Object.entries(calc.prior.actualCal)) by[gl] = yr(m);
      t12Basis.priorByGl = by;
    }
    lastMonth = t12 ? t12.lastMonth : (template?.lastActual?.month || 10);
    const pt = (await query(
      `select id, label, period, data from stmt_snapshots where property_code=$1 and kind='payroll_template' and (data->>'year')::int = $2 order by created_at desc limit 1`,
      [budget.property_code, Number(budget.year)]
    )).rows[0];
    if (pt) {
      // calendar by GL, zero rows KEPT (a 0 on the template — 6450 allocations out — is a statement worth showing)
      const cal: Record<string, Months> = {};
      for (const r of (pt.data?.rows || []) as { gl: string; months: number[] }[]) {
        const m = zero12();
        (pt.data.monthCal as number[]).forEach((c: number, i: number) => { if (c >= 1 && c <= 12) m[c - 1] = r2(m[c - 1] + (r.months[i] || 0)); });
        cal[r.gl] = m;
      }
      payrollTpl = { id: pt.id, label: pt.label, period: pt.period, total: Number(pt.data?.total) || 0, cal };
    }
    const units = Number(budget.inputs?.units) || 0;
    const t12Label = t12 && t12.dead.length ? (t12SellerShaped.length ? `T12 actuals (${t12.liveMonths} mo posted + the seller's actuals before closing)` : `T12 actuals (${t12.liveMonths} mo annualized)`) : 'T12 actuals';
    const t12Period = t12 && t12SellerShaped.length ? String(t12.period || '').replace(/ · \d+ mo annualized$/, ` · ${t12.liveMonths} mo posted + seller actuals`) : (t12?.period || '');
    if (actualCal && t12) refs.push({ key: 'actual', label: t12Label, period: t12Period || sa?.period || '', ...refColumn(actualCal) });
    // T3 annualized (Troy 2026-11-09): the last three actual months × 4, shown right after the T12
    // in the grid and on the compare card — a reference column, never an input
    if (actualCal && t12) {
      const a3 = annualizedFromCal(actualCal, t12.lastMonth, 3);
      if (Object.keys(a3).length) {
        const mo = [2, 1, 0].map((j) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(((t12.lastMonth - 1 - j) % 12) + 12) % 12]);
        const c = refFromCalendar(coa, a3, units, 'T3 annualized');
        refs.push({ key: 'ann3', label: 'T3 annualized', period: `${mo[0]}–${mo[2]} actuals × 4`, ...refColumn(a3), cat: { y1: c.y1, egi: c.egi, toe: c.toe, noi: c.noi } });
      }
    }
    // spec 1.4: how many months of the CY budget carry NOI (a 2026 acquisition budget covers only the months owned)
    const covered = (cal: Record<string, Months>) => Array.from({ length: 12 }, (_, i) => Object.entries(cal).some(([gl, m]) => feedsNoiGl(gl) && Math.abs(Number(m[i]) || 0) > 0.5));
    /* the FY budget (see LoadedBudget.fyBudget): the linked statement when it is the calendar year before the budget's,
       else the newest one on file that is */
    {
      const fy = shownFy ?? Number(budget.year) - 1;
      let pick: any = sb && isFyBudgetStmt(sb.data, sb.period, fy) ? sb : null;
      if (!pick) pick = ((await query(`select id, period, data from stmt_snapshots where property_code=$1 and kind='budget' order by created_at desc`, [budget.property_code])).rows as any[])
        .find((r) => isFyBudgetStmt(r.data, r.period, fy)) || null;
      const use: any = pick || sb;
      const raw = use?.data ? stmtCalendar(use.data) : null;
      if (raw && Object.keys(raw).length) {
        let cal = raw, fillLabel = '';
        const first = covered(raw).indexOf(true);
        if (y1Plan && actualCal && t12End && t12End.year === fy && first > 0) {
          const fill = Array.from({ length: Math.min(first, t12End.month) }, (_, i) => i);
          if (fill.length) {
            cal = fillCalMonths(raw, actualCal, fill);
            const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            fillLabel = `${MON[fill[0]]}–${MON[fill[fill.length - 1]]} ${t12End.year} actuals (seller before closing) + `;
          }
        }
        fyBudget = { stmtId: Number(use.id), label: budgetRefLabel(use.period), period: `${fillLabel}${use.period || ''}`, cal, rawCal: raw,
          nMonths: covered(cal).filter(Boolean).length, isFy: !!pick, linked: Number(use.id) === Number(budget.cy_budget_stmt_id) };
      }
    }
    const shownBudgetCal = shownStmt ? stmtCalendar(shownStmt.data) : (stmtBudget ? stmtCalendar(stmtBudget) : null);
    const shownBudgetPeriod = shownStmt ? shownStmt.period : sb?.period;
    if (shownBudgetCal) {
      const cov = covered(shownBudgetCal);
      /* A NEW ACQUISITION'S CY BUDGET, WHOLE YEAR (Troy 2026-11-16: "I would like for those brand new properties to have
         Jan-Aug pulled into the 2026 budget comparison/reference per line"): the months of the CY before the budget's first
         month are taken from the trailing-12, GL by GL (the seller's actuals before closing, split over our GLs), so the
         column reads as a full 2026 instead of four months annualized. Only months the T12 holds for that calendar year;
         the engine's own budgetCal is unchanged. */
      budgetRefCal = shownBudgetCal;
      let fillLabel = '';
      const first = cov.indexOf(true);
      if (y1Plan && actualCal && t12End && t12End.year === shownFy && first > 0) {
        const fill = Array.from({ length: Math.min(first, t12End.month) }, (_, i) => i);
        if (fill.length) {
          budgetRefCal = fillCalMonths(shownBudgetCal, actualCal, fill);
          const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          fillLabel = `${MON[fill[0]]}–${MON[fill[fill.length - 1]]} ${t12End.year} actuals (seller before closing) + `;
        }
      }
      const nMonths = covered(budgetRefCal).filter(Boolean).length;
      refs.push({ key: 'budget', label: budgetRefLabel(shownBudgetPeriod), period: `${fillLabel}${shownBudgetPeriod || ''}`, ...refColumn(budgetRefCal), nMonths });
    }
    /* T3 FOR A NEW ACQUISITION (Troy 2026-12-07: "For new acquisitions, please make the T4 column in the summary based
       off of a T3 ... it is throwing those %'s off wildly"): when the closing month is one of the last four, the four
       months start on that partial month (Bismarck 4 / Jamestown 2 closed Aug 2026: their T4 was Aug–Nov), so the
       column is the last three months × 4. `nMonths` (3 or 4) names it T3 / T4 on the Summary, panel, email, workbook. */
    if (actualCal && t12) {
      const cl = /^(\d{4})-(\d{1,2})/.exec(acquisition?.start || '');
      const back = cl && t12End ? (t12End.year * 12 + t12End.month) - (Number(cl[1]) * 12 + Number(cl[2])) : null;
      const n4 = back != null && back >= 0 && back < 4 ? 3 : 4;
      const a4 = annualizedFromCal(actualCal, t12.lastMonth, n4);
      if (Object.keys(a4).length) refs.push({ key: 'ann4', label: `${n4} mo annualized`, period: n4 === 3 ? 'T3: the closing month left out' : '', ...refColumn(a4), nMonths: n4 });
    }
    // UW for the calendar year (Troy 2026-11-12, a new acquisition): each category n1/12 of the Year-1 plan plus n2/12
    // of it on the UW Year-2 trend, months shaped by the property's history (acqCalendarPlan.target). The default
    // reference while the acquisition plan runs the year; the T12 / T3 / CY budget stay selectable.
    let uwCal: Record<string, Months> | null = null; let uwLabel = '';
    if (acqPlanOn(budget.inputs, y1Plan)) {
      const ap = acqCalendarPlan({ plan: y1Plan!, calYear: Number(budget.year), coaList: coa, uw: y1Plan!.uw, fit: 0, history: acqHistoryOf(y1Plan, actualCal, t12End, acquisition?.start).history });
      uwCal = Object.fromEntries(ap.target);
      const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const span = (ix: number[]) => (ix.length ? `${MON[ix[0]]}–${MON[ix[ix.length - 1]]}` : '');
      uwLabel = `UW ${budget.year}`;
      const c = refFromCalendar(coa, uwCal, units, uwLabel);
      refs.push({ key: 'uw', label: uwLabel, period: `${ap.y1Idx.length}/12 of Year 1${ap.afterIdx.length ? ` + ${ap.afterIdx.length}/12 of Year 1 × UW Year-2 trend${ap.trendFrom === 'uw' ? '' : ' (no Year-2 column: held flat)'}` : ''}`, ...refColumn(uwCal), cat: { y1: c.y1, egi: c.egi, toe: c.toe, noi: c.noi } });
    }
    const src = budget.inputs?.refSource || (uwCal ? 'uw' : 'actual');
    refKey = src === 'uw' && !uwCal ? 'actual' : src;
    if (src === 'uw' && uwCal) { ref = refFromCalendar(coa, uwCal, units, uwLabel); refLabel = uwLabel; }
    else if (src === 'budget' && budgetCal) { ref = refFromCalendar(coa, budgetRefCal || budgetCal, units, 'CY budget'); refLabel = refs.find((r) => r.key === 'budget')?.label || 'CY budget'; }
    else if (actualCal) {
      ref = refFromCalendar(coa, actualCal, units, t12Label); refLabel = t12Label;
      if (src === 'target' && budget.inputs?.targets) {
        const t = budget.inputs.targets;
        if (t.egi != null) ref.egi = r2(Number(t.egi));
        if (t.noi != null) ref.noi = r2(Number(t.noi));
        ref.toe = r2(ref.egi - ref.noi);
        refLabel = 'targets';
      }
    }
    // the row tools (match a line, WAVG, T12-on-curve) take the property's OWN actuals as the source
    // Troy 2026-11-11: "The budget template has T12 data in it". The source is the SAME trailing-12 the grid's
    // T12 column shows (composed across the statements on file), by GL - not only the linked statement's rows,
    // so every GL with T12 on the template is its own source and nothing has to be picked.
    if (stmtActual?.rows?.length || actualCal) sellerRows = ownT12Rows(stmtActual, actualCal, (gl) => coaMap.get(gl) || null);
  }
  const guidance = await loadGuidance();
  // THE GUIDANCE'S OWN T12 (Troy 2026-12-07): the scorecard stays on the T12 the criteria were set on (October of the
  // year before, guidance.t12Month) after a newer T12 is uploaded; everything else reads the T12 shown
  let guideT12: LoadedBudget['guideT12'] = null;
  if (annual && stmtActual && t12End?.year) {
    const gk = guideT12Key(Number(budget.year), guidance);
    if (gk < t12End.year * 12 + t12End.month - 1) {
      const w = await composeT12(budget.property_code, budget.py_stmt_id, stmtActual, budget.inputs?.startupExclude, 0, gk, XA);
      if (w && w.lastYear) guideT12 = { cal: w.cal, lastMonth: w.lastMonth, lastYear: w.lastYear, period: w.period };
    }
  }
  // TPND COC (Troy 2026-11-18/19): the companion's NOI counted in cash on cash — typed on the journal split, else the
  // companion's own newest trailing-12 statement (TPNDC); none = the KPI tile says the commercial side is missing
  const coSplit = annual ? allocOutFor(budget.inputs, budget.property_code) : null;
  const typedCo = companionNoiOf(budget.inputs);
  // THE COMPANION BOOK (TPNDC on TPND, Troy 2026-12-04): built from this budget's lines on every read, so it never goes stale;
  // its NOI is what cash on cash counts unless a figure is typed on the split
  const companion = coSplit ? await companionOf(budget.inputs, coSplit, lines, Number(budget.year), String(budget.property_code), rosterLink, Number(budget.id)) : null;
  const coTo = coSplit ? String(coSplit.to).toLowerCase() : '';
  const companionDraft = annual && coSplit && !companion && coSplit.gls.includes('6112')
    ? await companionOf({ ...(budget.inputs || {}), companion: { ...companionDefaults(coTo, Number(budget.inputs?.startMonth) || 1), code: coTo } }, coSplit, lines, Number(budget.year), String(budget.property_code), rosterLink).catch(() => null)
    : null;
  const companionNoi: LoadedBudget['companionNoi'] = !coSplit ? null
    : typedCo ? { amount: typedCo, from: 'typed', to: coSplit.to }
    : companion ? { amount: companion.build.noiTotal, from: 'built', to: companion.code }
    : await companionT12Noi(coSplit.to);
  return { budget, lines, coa, coaMap, uw, comps, catShapes, payrollWages, leases, companionNoi, companion, companionDraft, linkedTo: linked ? linked.to : null, rollAsOf, rollMarket, sellerUtil, charges, sellerRows, defaultRules, timingDefaults, savePoints, payrollTpl, rosterLink, acquisition, y1Plan, uwBasisLatest, burdenSrc, burdenGlSrc, shapeGlSrc, guidance, guideT12, refKey,
           annual, stmtActual, stmtBudget, template, actualCal, budgetCal, budgetRefCal, fyBudget, lastMonth, t12Missing, t12Dead, t12Live, t12Startup, t12Early, noiTrend, t12End, t12Basis, ref, refLabel, refs, priorT12, calc };
}

/* SAVING A BUDGET'S LINES IN ONE STATEMENT (Troy 2026-11-18: "Changes are getting extremely slow"): the lines used to go
   in one INSERT each — a few hundred round trips to the database per save, about a second on Railway for every edit,
   recalc, contract change and fix. Now one multi-row INSERT per 500 lines. A GL listed twice keeps its last copy, and
   a row a concurrent save already wrote is updated rather than failing (the log showed budget_lines_pkey clashes). */
export async function saveLines(budgetId: number, lines: BudgetLine[], fullBuild = false): Promise<void> {
  const rows = [...new Map(lines.map((l) => [l.gl_code, l])).values()];
  const track = trackingChanges();
  await tx(async (c) => {
    // the change log: what this save moves (only inside a request; one read of the lines it replaces)
    if (track) {
      const old = (await c.query(`select gl_code, months, note, override, driver->>'method' as method from budget_lines where budget_id=$1`, [budgetId])).rows;
      noteLineDiffs(budgetId, diffLines(old, rows));
    }
    await c.query('delete from budget_lines where budget_id=$1', [budgetId]);
    for (let k = 0; k < rows.length; k += 500) {
      const params: any[] = [budgetId];
      const vals = rows.slice(k, k + 500).map((l) => {
        const b = params.length;
        params.push(l.gl_code, JSON.stringify(l.months), JSON.stringify(l.driver), !!l.override, l.note || '', l.round || 0);
        return `($1,$${b + 1},$${b + 2}::jsonb,$${b + 3}::jsonb,$${b + 4},$${b + 5},$${b + 6})`;
      });
      if (!vals.length) continue;
      await c.query(
        `insert into budget_lines(budget_id, gl_code, months, driver, override, note, round) values ${vals.join(',')}
         on conflict (budget_id, gl_code) do update set months=excluded.months, driver=excluded.driver, override=excluded.override, note=excluded.note, round=excluded.round`,
        params
      );
    }
    // a FULL build (generate / regenerate / recalc) stamps the formula version it ran on;
    // single-line edits, restores and rounding leave the stamp alone
    if (fullBuild) await c.query('update budgets set updated_at=now(), calc_version=$2, calc_at=now() where id=$1', [budgetId, ENGINE_VERSION]);
    else await c.query('update budgets set updated_at=now() where id=$1', [budgetId]);
  });
  // a linked companion budget (TPNDC): whatever saved its lines (undo, a save point, a tie, an import, a paste) can move
  // its income, and the parent's fee bills on both, so the parent's fee is re-solved here as after a line edit
  const parent = Number((await query(`select inputs->>'companionOf' as p from budgets where id=$1`, [budgetId])).rows[0]?.p) || 0;
  if (parent) await resolveParentFee(parent).catch((e) => console.warn(`parent fee after saving budget ${budgetId}:`, e?.message || e));
}

/** Run `fn` over `items` with at most `n` at a time, results in order (the Summary loads its budgets this way). */
async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const k = next++; out[k] = await fn(items[k]); }
  }));
  return out;
}

/** Lines as they READ and export: the stored plan with every actualized
    in-window month overlaid. budget_lines always hold the pure plan. */
function effectiveLines(lb: LoadedBudget): BudgetLine[] {
  return applyActuals(lb.lines, lb.coa, lb.budget.inputs?.actuals, Number(lb.budget.year), lb.budget.inputs?.startMonth || 1);
}

/** The UW returns a scorecard needs, from a UW snapshot's data (the book's returns rows; its NOI by year, capital,
    loan and rate for the rebuilt CoC on uploads that predate the returns rows). */
function uwReturnsOf(u: any): any {
  if (!u) return {};
  return { coc: u.returns?.coc, debt: u.returns?.debt, noi: { y1: Number(u.noi) || undefined, y2: Number(u.years?.y2?.noi) || undefined },
    capital: Number(u.capital ?? u.assumptions?.capitalToClose) || undefined, loan: Number(u.loan ?? u.assumptions?.loanAmount) || undefined, rate: Number(u.rate ?? u.assumptions?.interestRate) || undefined };
}
/** A new acquisition's scorecard (Troy 2026-11-12: "an annualized T12 means nothing"): the budget against the UW for
    the calendar year, Year-1 NOI, cash-on-cash weighted between UW Years 1 and 2 by months, and NOI posted since
    closing vs the plan (shared/annual.ts uwCheck). Replaces the T12 guidance for a budget whose year runs off its plan. */
/** The budget's guidance scorecard, as its Guidance panel shows it: a plan-run acquisition's UW scorecard, else the T12
    guidance (shared/annual.ts guidanceCheck). Also read by the summary email (Troy 2026-11-30). */
function budgetGuide(lb: LoadedBudget, lines: BudgetLine[]) {
  if (!lb.annual) return null;
  if (acqPlanOn(lb.budget.inputs, lb.y1Plan)) return uwGuide(lb, lines);
  return guidanceCheck({ lines, coaList: lb.coa, t12: lb.guideT12?.cal ?? lb.actualCal, cyBudget: lb.fyBudget?.rawCal ?? lb.budgetCal, lastMonth: lb.guideT12?.lastMonth ?? (lb.lastMonth || 10),
    startMonth: Number(lb.budget.inputs?.startMonth) || 1, units: Number(lb.budget.inputs?.units) || 0, capital: Number(lb.budget.inputs?.capital) || 0, guidance: lb.guidance, insurancePerUnit: uwInsuranceRate(lb) });
}
function uwGuide(lb: LoadedBudget, lines: BudgetLine[]) {
  const plan = lb.y1Plan!; const year = Number(lb.budget.year);
  const h = acqHistoryOf(plan, lb.actualCal, lb.t12End, lb.acquisition?.start);
  const ap = acqCalendarPlan({ plan, calYear: year, coaList: lb.coa, uw: plan.uw, fit: 0, history: h.history });
  const R = uwReturnsOf(plan.uw);
  const capital = Number(lb.budget.inputs?.capital) || R.capital || 0;
  const k = kpis(new Map(lines.map((l) => [l.gl_code, l.months])), capital);
  return uwCheck({ lines, startMonth: Number(lb.budget.inputs?.startMonth) || 1, target: Object.fromEntries(ap.target), y1Idx: ap.y1Idx, afterIdx: ap.afterIdx,
    y1: y1Check(lines, plan, year, plan.uwNoi, h.actual), capital, cashFlow: k.cashFlow, uw: R,
    toDate: sinceClosing(plan, lb.actualCal, lb.t12End, lb.acquisition?.start || `${plan.year}-${String(plan.startMonth).padStart(2, '0')}`) });
}

/** The site's own insurance $/unit in its UW model (acquisition budgets, and a new acquisition's annual budget through
    its Year-1 plan): the basis when on file, else the UW insurance category over the UW units. Null = no UW. Troy
    2026-11-12: "CWND and RRND have elevated insurance rates in the model, so don't suggest changing things like that",
    then: "For new sites at $285, they go to $275, as they are 'normal' properties. ie they are not in a flood zone" —
    so only an ELEVATED rate counts (`elevatedInsuranceRate`: more than 10% over the guidance rate); else null. */
function uwInsuranceRate(lb: LoadedBudget): number | null {
  const pick = (u: any): number | null => {
    if (!u) return null;
    const b = u.basis?.['6']?.y1;
    if (b && b.kind === 'perUnit' && Number(b.value) > 0) return Number(b.value);
    const n = Number(u.units) || Number(lb.budget.inputs?.units) || 0;
    return n && u.y1?.['6'] ? Math.abs(Number(u.y1['6'])) / n : null;
  };
  let own = lb.annual ? pick(lb.y1Plan?.uw) : pick(lb.uw);
  if (!own) { const lb6 = (lb.uwBasisLatest?.basis as any)?.['6']?.y1; own = lb.y1Plan && lb6 && lb6.kind === 'perUnit' ? Number(lb6.value) : null; }
  return elevatedInsuranceRate(own, lb.guidance);
}

/** UW basis vs actuals (Troy 2026-11-12, the 06.30.2026 UW books: "You should be able to fully tell how these were
    budgeted for and how it was essentially done and adapt it based on where actual expenses have hit"). For a new
    acquisition's annual budget (its year runs off the acquisition plan) and for the acquisition budget itself: how
    the UW built each category (Year 1 / Year 2 basis), and what has posted since closing, annualized, by category.
    The basis comes from the linked UW snapshot, else the property's latest UW upload that carries it (older
    uploads were stored without it). Display only. */
function uwBasisView(lb: LoadedBudget): any {
  const acqAnnual = lb.annual && acqPlanOn(lb.budget.inputs, lb.y1Plan);
  if (!acqAnnual && lb.annual) return null;
  const own = acqAnnual ? lb.y1Plan?.uw : lb.uw;
  const basis = (own as any)?.basis || lb.uwBasisLatest?.basis || null;
  if (!basis) return null;
  const units = Number(lb.budget.inputs?.units) || Number((own as any)?.units) || 0;
  // what has posted since closing, by category, annualized
  let byGl: Record<string, number> | null = null, months = 0, label = '';
  if (acqAnnual) {
    const p = postedSinceClosing(lb.actualCal, lb.t12End, lb.acquisition?.start);
    if (p) { byGl = p.byGl; months = p.months; label = `${p.months} month${p.months === 1 ? '' : 's'} posted since closing (trailing-12 through ${lb.t12End ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][lb.t12End.month - 1]} ${lb.t12End.year}` : 'the last posted month'})`; }
  } else {
    const acts = Object.values((lb.budget.inputs?.actuals || {}) as Record<string, ActualizedMonth>);
    if (acts.length) {
      byGl = {};
      for (const a of acts) for (const [gl, v] of Object.entries(a.glMonths || {})) byGl[gl] = r2((byGl[gl] || 0) + (Number(v) || 0));
      months = acts.length; label = `${acts.length} actualized month${acts.length === 1 ? '' : 's'}: ${acts.map((a) => a.period).join(', ')}`;
    }
  }
  let posted: Record<string, number> | null = null;
  if (byGl && months) {
    posted = {};
    for (const [gl, v] of Object.entries(byGl)) {
      const a = lb.coaMap.get(gl);
      if (!a || a.kind !== 'detail' || !a.pcode || !feedsNoiGl(gl)) continue;
      posted[a.pcode] = r2((posted[a.pcode] || 0) + (v * 12) / months);
    }
  }
  return { basis, units, from: (own as any)?.basis ? 'linked' : (lb.uwBasisLatest?.label || 'latest UW upload'),
    yearSplit: acqAnnual && lb.y1Plan ? { y1: y1MonthsIn(lb.y1Plan, Number(lb.budget.year)).length } : null,
    posted, postedMonths: months, postedLabel: label };
}
const feedsNoiGl = (gl: string): boolean => { const n = parseInt(gl, 10); return Number.isFinite(n) && ((n >= 4994 && n <= 5189) || (n >= 6101 && n <= 7069)); };

/** the months in the Summary's "T4" column: 3 at a new acquisition whose closing month is one of the last four, else 4 */
const t4n_ = (lb: LoadedBudget): number => (lb.refs.find((x) => x.key === 'ann4')?.nMonths === 3 ? 3 : 4);
/* UW IN PLACE OF THE T12 (Troy 2026-12-07: "CWND Summary Tab and email - Both are using T12, neither is using UW
   comparison in place of that"; Riley's Bismarck 4 email: "exactly in line with a blended Y1/Y2 UW (8 months Y1 and 4
   months Y2)"): a new acquisition whose year runs on its acquisition plan carries the UW for the calendar year (the
   `uw` ref), and the Summary page already compares it to that (compareOf). Its Summary panel, email and workbook panel
   then put that UW in the T12's column: header "UW 2027", GR% over UW. Debt (interest, principal) stays the T12's, as
   in the T4 column: the UW plan carries no debt lines. */
const uwCompareRef = (lb: LoadedBudget) => (lb.annual ? lb.refs.find((x) => x.key === 'uw' && (x as any).cat) || null : null);
/** the Summary panel's column headers: typed, else the T12 window's ("Nov. 26 T12"), the UW's ("UW 2027") in its place */
function summaryLabelsOf(lb: LoadedBudget) {
  const typed = lb.budget.inputs?.summaryLabels;
  const l = summaryLabels(lb.t12End?.month, lb.t12End?.year, typed, t4n_(lb));
  const uw = uwCompareRef(lb);
  return uw && !typed?.t12 ? { ...l, t12: uw.label } : l;
}
/** the line under the panel's title: how its first column was built */
function summaryBasisText(lb: LoadedBudget): string {
  const uw = uwCompareRef(lb);
  return uw ? `${uw.label} = ${uw.period} (the acquisition plan, in place of the T12)` : t12BasisText(lb);
}
/** The Summary panel's data for one budget: the T12 column (the UW at a new acquisition), the 4-months-annualized
    column and the budget itself, in the workbook's rows (shared/annual.ts summaryColumn). */
function summaryOf(lb: LoadedBudget, lines: BudgetLine[]) {
  const monthsMap = new Map(lines.map((l) => [l.gl_code, l.months]));
  const totals = rollup(monthsMap);
  const bud = summaryColumn((c) => sum(totals.get(c) || zero12()), (g) => sum(monthsMap.get(g) || zero12()));
  const colOf = (key: string): SummaryCol | null => {
    const r = lb.refs.find((x) => x.key === key);
    return r ? summaryColumn((c) => r.totals[c] || 0, (g) => r.byGl[g] || 0) : null;
  };
  const t12a = colOf('actual');
  const uwR = uwCompareRef(lb), uwc = uwR ? colOf('uw') : null;
  // the first column: the T12, or the UW for the year at a new acquisition, with the T12's debt
  const t12 = uwc ? { ...uwc, interest: t12a?.interest || 0, mtg1: t12a?.mtg1 || 0, mtg2: t12a?.mtg2 || 0,
    cashFlow: r2(uwc.noi - (t12a?.interest || 0) + (t12a?.mtg1 || 0) + (t12a?.mtg2 || 0)) } : t12a;
  let t4 = colOf('ann4');
  const t4n = t4n_(lb);
  // the workbook carries the T12's interest in the T4 column (interest is not annualized off four months)
  if (t4 && t12a) t4 = { ...t4, interest: t12a.interest, cashFlow: r2(t4.noi - t12a.interest + t4.mtg1 + t4.mtg2) };
  // NOI vs the FY budget (the calendar year before this budget's: Troy 2026-11-19), not a budget over the T12 window
  const fyb = lb.fyBudget;
  const fyRc = fyb ? refColumn(fyb.cal) : null;
  const fyNoi = fyRc ? fyRc.totals['7280'] || 0 : 0;
  // the optional columns of the Summary view (Troy 2026-11-20: "add in columns like budget from Current Year, Subtotal
  // maint exp growth, returns, etc. Make them toggles"): the current-year budget as a summary column (the FY budget when
  // on file, else the CY budget reference), and special projects (7500) per column for the return after SP
  const budRef = lb.refs.find((x) => x.key === 'budget') || null;
  const cy = fyRc ? summaryColumn((c) => fyRc.totals[c] || 0, (g) => fyRc.byGl[g] || 0) : colOf('budget');
  const spOf = (rf: { totals: Record<string, number> } | null | undefined) => (rf ? r2(rf.totals['7500'] || 0) : null);
  const sp = { t12: spOf(uwR || lb.refs.find((x) => x.key === 'actual')), t4: spOf(lb.refs.find((x) => x.key === 'ann4')), bud: r2(sum(totals.get('7500') || zero12())), cy: fyRc ? spOf(fyRc) : spOf(budRef) };
  return {
    cy, cyLabel: fyb ? fyb.label : budRef ? budRef.label : null, sp,
    labels: summaryLabelsOf(lb), t4n, refName: uwR ? 'UW' : 'T12',
    capital: Number(lb.budget.inputs?.capital) || 0,
    units: Number(lb.budget.inputs?.units) || 0,
    t12, t4, bud,
    noiTrend: lb.noiTrend,
    priorT12: (lb.priorT12 || []).map((p) => { const st = Number(lb.budget.inputs?.startMonth) || 1; return { label: p.label, noi: rotate12(p.noi, st), income: rotate12(p.income, st), expense: rotate12(p.expense, st) }; }),
    // a part-year CY budget is annualized for the comparison (spec 1.4): NOI × 12 ÷ the months it covers
    cyBudgetNoi: fyb ? r2(fyNoi * (fyb.nMonths && fyb.nMonths < 12 ? 12 / fyb.nMonths : 1)) : null,
    cyBudgetMonths: fyb?.nMonths ?? null,
    cyBudgetLabel: fyb ? fyb.label : null,
    cyBudgetPeriod: fyb ? fyb.period : null,
    cyBudgetIsFy: fyb ? fyb.isFy : null,
    // the workbook Summary's own extras, so the online panel and the email picture draw the same sheet (Troy 2026-11-30:
    // "change the formatting of all of the budget sheets to look like this"): how the T12 was built, a companion's NOI
    // counted in the return, and the draft's return by quarter (the quarter's NOI − interest − principal, × 4 ÷ capital)
    basis: summaryBasisText(lb),
    companion: (() => {
      const amt = Number(lb.companionNoi?.amount) || Number((lb.budget.inputs as any)?.allocOut?.cocNoi) || 0;
      if (!amt) return null;
      const to = String(lb.companionNoi?.to || (lb.budget.inputs as any)?.allocOut?.to || 'companion').toUpperCase();
      return { label: `${to} NOI (counted in Return)${lb.companionNoi?.from === 't12' ? ' - T12' : ''}`, short: to, amount: r2(amt) };
    })(),
    quarters: (() => {
      const cap = Number(lb.budget.inputs?.capital) || 0;
      if (!cap || !lb.annual) return null;
      const co = Number(lb.companionNoi?.amount) || Number((lb.budget.inputs as any)?.allocOut?.cocNoi) || 0;
      const noi = totals.get('7280') || zero12();
      const qs = (q: number, f: (i: number) => number) => f(q * 3) + f(q * 3 + 1) + f(q * 3 + 2);
      const glSum = (lo: number, hi: number) => (i: number) => { let a = 0; for (const [g, m] of monthsMap) { const n = parseInt(g, 10); if (n >= lo && n <= hi) a += m[i] || 0; } return a; };
      const prin = (i: number) => (monthsMap.get('3080')?.[i] || 0) + (monthsMap.get('3090')?.[i] || 0) + (monthsMap.get('3091')?.[i] || 0);
      // a built companion's NOI by its own quarters (TPNDC's rent steps in August), else a quarter of the year's
      const coM = lb.companionNoi?.from === 'built' && lb.companion ? lb.companion.build.noi : null;
      return [0, 1, 2, 3].map((q) => ((qs(q, (i) => noi[i] || 0) - qs(q, glSum(7300, 7314)) - Math.abs(qs(q, prin))) + (coM ? qs(q, (i) => coM[i] || 0) : co / 4)) * 4 / cap);
    })(),
  };
}

/** The Summary tab's row for one budget (Troy 2026-11-12: "all of the items we look at in the property level
    'compare to' section"): the compare card's subtotals with the same math (computeTieout), always against the
    trailing-12 for an annual budget — the guidance is growth over the T12, whatever the card is set to — and
    against the UW Year 1 for an acquisition. Plus the dashboard row's KPIs and guidance scorecard. */
function compareOf(lb: LoadedBudget, lines: BudgetLine[]) {
  const units = Number(lb.budget.inputs?.units) || 0;
  const t12 = lb.refs.find((x) => x.key === 'actual');
  // a new acquisition whose year runs off its acquisition plan compares to UW for the calendar year, like an
  // acquisition budget (Troy 2026-11-12: "making sure targets align to UW") — its T12 is mostly the seller's months
  const uwRef = lb.annual ? lb.refs.find((x) => x.key === 'uw') : null;
  const uwOn = !!(uwRef && uwRef.cat);
  const ref = uwOn ? ({ ...uwRef!.cat!, units, assumptions: {} } as unknown as UwSnapshotData)
    : lb.annual ? (lb.actualCal ? refFromCalendar(lb.coa, lb.actualCal, units, t12?.label || 'T12 actuals') : null) : lb.uw;
  const t = computeTieout(lines, lb.coaMap, ref);
  const cat: Record<string, { ref: number; bud: number }> = {};
  for (const r of t.rows) cat[r.pcode] = { ref: r.uw, bud: r.budget };
  cat.egi = { ref: t.egi.uw, bud: t.egi.budget };
  cat.toe = { ref: t.toe.uw, bud: t.toe.budget };
  cat.noi = { ref: t.noi.uw, bud: t.noi.budget };
  // NOI x-Fix (Troy 2026-12-02: tie to the property summary's box "NOI Growth Excluding RE Tax & MGMT FEE (T12)" and the
  // email; "no longer includes insurance"): the reference NOI, and the budget's NOI with the CHANGE in RE tax and the fee
  // taken out (NOI_XFIX_GLS) — growth over the reference's own NOI. A reference without GL detail (an acquisition
  // budget's UW) holds the fee / tax categories instead.
  {
    const refGl = uwOn ? uwRef!.byGl : lb.annual ? t12?.byGl : null;
    const budGl = (g: string) => sum(lines.find((l) => l.gl_code === g)?.months || zero12());
    const dFixed = refGl ? NOI_XFIX_GLS.reduce((a, g) => a + budGl(g) - (Number(refGl[g]) || 0), 0)
      : ['7', '8'].reduce((a, p) => a + (cat[p] ? cat[p].bud - cat[p].ref : 0), 0);
    cat.noix = { ref: cat.noi.ref, bud: cat.noi.bud + dFixed };
    /* VACANCY ON ITS OWN (Riley 2026-12-04: "make sure the heat map ties out with the budget worksheet ... ECND vacancy
       below is 3.86% but the worksheet is 3.98%"; Troy: "breakout vacancy into its own column"). Category 3 is vacancy
       AND delinquency, prior-period collections and other loss; the worksheet's vacancy % is 5031 alone over GPR + HAP
       (category 1). `vac` = 5031, `dq` = the rest of category 3, each on both sides. A reference without GL detail (an
       acquisition budget's UW) cannot be split: `vac` then carries the whole category, marked `whole`. */
    const c3 = cat['3'];
    if (c3) {
      if (refGl) {
        const vac = { ref: Number(refGl['5031']) || 0, bud: budGl('5031') };
        cat.vac = vac;
        cat.dq = { ref: c3.ref - vac.ref, bud: c3.bud - vac.bud };
      } else cat.vac = { ...c3, whole: true } as any;
    }
  }
  /* RENT FIRST TO LAST MONTH (Riley 2026-12-04: "rent growth expectations per unit from January to December (I.e we need
     to raise rents by $30/unit at X site)"): the in-place rent the budget carries in its first and its last month, net
     GPR (GPR + HAP, category 1, after loss to lease): `ref` = the first month, `bud` = the last. The Summary reads
     (last − first) ÷ units, the $ / unit / month the rents rise over the year. `rentMkt`: the same on market GPR alone. */
  {
    const ng = new Array(12).fill(0), mk = new Array(12).fill(0);
    for (const l of lines) {
      const pc = lb.coaMap.get(l.gl_code)?.pcode;
      if (pc !== '1' && pc !== 'loss') continue;
      for (let i = 0; i < 12; i++) { const v = Number(l.months[i]) || 0; ng[i] += v; if (pc === '1') mk[i] += v; }
    }
    if (ng[0] || ng[11]) { cat.rent = { ref: r2(ng[0]), bud: r2(ng[11]) }; cat.rentMkt = { ref: r2(mk[0]), bud: r2(mk[11]) }; }
  }
  const k = kpis(new Map(lines.map((l) => [l.gl_code, l.months])), Number(lb.budget.inputs?.capital) || 0, lb.companionNoi?.amount || 0);
  const gr = uwOn && lb.y1Plan ? uwGuide(lb, lines) : lb.annual && lb.actualCal ? guidanceCheck({ lines, coaList: lb.coa, t12: lb.guideT12?.cal ?? lb.actualCal, cyBudget: lb.fyBudget?.rawCal ?? lb.budgetCal, lastMonth: lb.guideT12?.lastMonth ?? (lb.lastMonth || 10),
    startMonth: Number(lb.budget.inputs?.startMonth) || 1, units, capital: Number(lb.budget.inputs?.capital) || 0, guidance: lb.guidance, insurancePerUnit: uwInsuranceRate(lb) }) : null;
  const ovF = lb.lines.filter((l: any) => l.override && l.driver?.method && !['manual', 'setTotal', 'zero'].includes(l.driver.method)).length;
  return {
    hasRef: !!ref,
    refKind: lb.annual && !uwOn ? 'T12' : 'UW',
    refLabel: uwOn ? `${uwRef!.label} (${uwRef!.period})` : lb.annual ? (t12 ? `${t12.label}${t12.period ? ` ${t12.period}` : ''}` : 'no T12 on file') : (lb.uw ? 'UW Year 1' : 'no UW linked'),
    cat,
    // insurance guidance is a $/unit rate on 6108 over the T12 category (other insurance lines held)
    ins6108: lb.annual && t12 ? Number(t12.byGl['6108'] || 0) : 0,
    uwInsurance: uwInsuranceRate(lb),
    income: k.income, expense: k.expense, noi: k.noi, coc: k.coc, capital: Number(lb.budget.inputs?.capital) || 0,
    // special projects (7321-7499): the budget's total, and what the T12 posted (Troy 2026-11-18: SP on the Summary)
    sp: k.sp, spRef: lb.annual && t12 ? Object.entries(t12.byGl || {}).reduce((a, [gl, v]) => (+gl > 7320 && +gl < 7500 ? a + (Number(v) || 0) : a), 0) : null,
    startMonth: Number(lb.budget.inputs?.startMonth) || 1,
    overrides: lb.lines.filter((l) => l.override).length, overridesFormula: ovF,
    savePoints: (lb.savePoints || []).length,
    ltlMode: lb.budget.inputs?.ltl?.mode === 'ramp' ? 'ramp' : 'leases',
    guide: gr ? { growth: gr.growth, flags: gr.flags, bad: gr.bad, miss: gr.items.filter((i) => i.status === 'check' || i.status === 'bad').map((i) => i.label), ...(gr.kind ? { kind: gr.kind, coc: gr.coc } : {}) } : null,
  };
}

/** IMPORTED LINES READ AS A FORMULA (Troy 2026-12-04: "When I take an import line, It should get rid of all chips that are
    no longer applicable ... discern the closest formula and notate that as the chip"): per imported line that the import
    has taken over, the shape its open months read as (importShapeOf: flat, the formula it replaced, the T12's months, or
    1-2-1 weighted), or 'own' when every open month came from the import (or was typed since) and nothing fits. A partial import whose months
    fit nothing is not listed: the formula still made the rest of the line, so its chips stay. Read live from the months,
    so a month typed later re-reads it. */
function importShapesOf(lb: LoadedBudget, lines: BudgetLine[], actualMonths: { index: number }[]): Record<string, string> {
  const closed = new Set(actualMonths.filter((a) => a.index >= 0).map((a) => a.index));
  const start = lb.budget.inputs?.startMonth || 1;
  const out: Record<string, string> = {};
  for (const l of lines) {
    const im = (l.driver as any)?.imported;
    if (!l.override || !im || !Array.isArray(im.months) || !im.months.length) continue;
    const cal = lb.actualCal?.[l.gl_code];
    const shape = importShapeOf(l.months, closed, { formula: Array.isArray(im.formula) ? im.formula : null, t12: cal ? rotate12(cal, start) : null });
    if (shape) { out[l.gl_code] = shape; continue; }
    // no open month left from the formula: each one imported or typed since (`hard`; unrecorded = every month)
    const open = Array.from({ length: 12 }, (_, i) => i).filter((i) => !closed.has(i));
    const hard = (l.driver as any).hard;
    if (open.length && open.every((i) => im.months.includes(i) || !Array.isArray(hard) || hard.includes(i))) out[l.gl_code] = 'own';
  }
  return out;
}
/** The T12 each GL's line is built on (t12EndOf over the budget's lines). */
function t12PicksOf(lb: LoadedBudget): { s: { calc: string | null; thr: Record<string, string> }; used: string | null } {
  return { s: { calc: lb.budget.inputs?.t12CalcThrough || null, thr: lb.budget.inputs?.t12GlThrough || {} }, used: lb.t12Basis?.used || null };
}
/** the GLs whose line is on the older T12 still in play (calc.prior), for the grid's chips, toggles and row menu */
function priorGlsOf(lb: LoadedBudget): string[] {
  const p = lb.calc?.prior, { s, used } = t12PicksOf(lb);
  if (!p || !used) return [];
  return lb.lines.map((l) => l.gl_code).filter((gl) => t12EndOf(gl, s, used) <= p.through);
}
/** each GL's trailing-12 on the window its line is built on (the base, or its own end): the T12 review's "before" */
function linesCalOf(lb: LoadedBudget): Record<string, Months> {
  const c = lb.calc;
  if (!c) return lb.actualCal || {};
  const out: Record<string, Months> = { ...c.actualCal };
  for (const w of c.worlds) for (const gl of w.gls) out[gl] = w.actualCal[gl] || zero12();
  return out;
}
/** RE-STORE THE PER-GL T12 PICKS ON ANOTHER BASE, NO RECALC (Troy 2026-12-04: "it should not be forcing a recalc when
    changed"; "default should be Nov T12 ... October will be one offs"): every GL keeps the end its line is on now
    (rebaseT12), so nothing moves now or at the next rebuild. `base` null = the T12 shown. Lines are not touched. */
function rebasedInputs(lb: LoadedBudget, merged: BudgetInputs, base: string | null): BudgetInputs {
  const { s, used } = t12PicksOf(lb);
  if (!lb.annual || !used) return merged;
  const newUsed = (merged as any).t12Through || lb.t12Basis?.latest || used;
  const r = rebaseT12(lb.lines.map((l) => l.gl_code), s, used, newUsed, base);
  const out: any = { ...merged };
  if (r.t12CalcThrough) out.t12CalcThrough = r.t12CalcThrough; else delete out.t12CalcThrough;
  if (r.t12GlThrough) out.t12GlThrough = r.t12GlThrough; else delete out.t12GlThrough;
  return out;
}
function budgetView(lb: LoadedBudget) {
  const lines = effectiveLines(lb);
  const monthsMap = new Map(lines.map((l) => [l.gl_code, l.months]));
  const start = lb.budget.inputs?.startMonth || 1;
  const actualMonths = Object.entries((lb.budget.inputs?.actuals || {}) as Record<string, ActualizedMonth>).map(([key, a]) => {
    const { calYear, calMonth } = parseActualKey(key);
    return { key, index: ownershipIndexOf(Number(lb.budget.year), start, calYear, calMonth), ...a };
  });
  return {
    savePoints: lb.savePoints || [],
    budget: lb.budget,
    // the Summary panel (budget comps layout): T12 / T4 annualized / this budget
    summary: summaryOf(lb, lines),
    // an imported draft waiting for its GL-by-GL review (Troy 2026-11-19)
    importReview: importReviewView(lb, lines),
    // the lines a newer T12 changes, held for a GL-by-GL decision (Troy 2026-12-02)
    t12Review: lb.annual ? t12ReviewView(lb) : null,
    // the formula version in force now; budget.calc_version is the one this budget was last built on
    engineVersion: ENGINE_VERSION,
    importShapes: importShapesOf(lb, lines, actualMonths),
    lines,
    planLines: lb.lines,
    actualMonths,
    tieout: computeTieout(lines, lb.coaMap, refOf(lb)),
    monthLabels: monthLabels(lb.budget.year, start),
    kpis: kpis(monthsMap, Number(lb.budget.inputs?.capital) || 0, lb.companionNoi?.amount || 0),
    // the companion NOI cash on cash counts (TPNDC on TPND): typed on the split, else the companion's own T12 statement
    companionNoi: lb.companionNoi,
    // the capital the returns row under NOI divides by: the budget's own, else (a new acquisition) the UW capital to close
    returnsCapital: Number(lb.budget.inputs?.capital) > 0 ? { capital: Number(lb.budget.inputs.capital), from: 'budget' }
      : lb.y1Plan?.uw?.capital ? { capital: Number(lb.y1Plan.uw.capital), from: 'uw' }
      : (lb.uw as any)?.assumptions?.capitalToClose ? { capital: Number((lb.uw as any).assumptions.capitalToClose), from: 'uw' } : null,
    // annual: the reference's own months (T12 actuals or CY budget) for the trend chart
    refMonthly: (() => {
      if (!lb.annual) return null;
      const cal = lb.budget.inputs?.refSource === 'budget' ? lb.budgetCal : lb.actualCal;
      if (!cal) return null;
      const k = kpis(new Map(Object.entries(cal).map(([gl, m]) => [gl, rotate12(m, start)])), 0);
      return { label: lb.budget.inputs?.refSource === 'budget' ? 'CY budget' : 'T12', ...k.monthly };
    })(),
    categoryTotals: categoryTotals(lines, lb.coaMap),
    // annual: the property's own history by GL — the trailing-12 actuals and the CY budget,
    // laid on the budget's month order — for the per-GL history rows (Troy 2026-11-04)
    hist: lb.annual ? {
      t12: lb.actualCal ? { label: lb.refs.find((r) => r.key === 'actual')?.label || 'T12 actuals', period: lb.refs.find((r) => r.key === 'actual')?.period || '', cal: Object.fromEntries(Object.entries(lb.actualCal).map(([g, m]) => [g, rotate12(m, start)])) } : null,
      budget: lb.budgetCal ? { label: lb.refs.find((r) => r.key === 'budget')?.label || 'CY budget', period: lb.refs.find((r) => r.key === 'budget')?.period || '', cal: Object.fromEntries(Object.entries(lb.budgetRefCal || lb.budgetCal).map(([g, m]) => [g, rotate12(m, start)])) } : null,
      // Seth's Payroll Budget Workbook sheet for this property/year: the payroll tie-out reference (Troy 2026-11-09)
      // a new acquisition: the seller T12 by UW category (Troy 2026-11-12: "I need to be able to see seller trends for
      // entire subcategories") — the seller's chart maps to ours by category only, so these sit under the subtotals
      seller: lb.y1Plan?.seller ? { label: 'Seller T12', period: lb.y1Plan.sellerPeriod || '', byPcode: Object.fromEntries(Object.entries(lb.y1Plan.seller).map(([p, m]) => [p, rotate12(m, start)])) } : null,
      payroll: lb.payrollTpl ? { label: lb.payrollTpl.label, period: lb.payrollTpl.period, total: lb.payrollTpl.total, cal: Object.fromEntries(Object.entries(lb.payrollTpl.cal).map(([g, m]) => [g, rotate12(m, start)])) } : null,
    } : null,
    // the tie-out reference: UW book (acquisition) or trailing-12 / CY budget / targets (annual)
    uw: refOf(lb),
    refLabel: lb.annual ? lb.refLabel : 'UW Y1',
    // the reference in force: 'actual' (T12), 'budget' (CY budget), 'target', or 'uw' (UW for the calendar year)
    refKey: lb.annual ? lb.refKey : 'uw',
    // new acquisitions: how the UW built each category, and the run-rate posted since closing (compare card)
    uwBasis: uwBasisView(lb),
    annual: lb.annual,
    refs: lb.annual ? lb.refs : [],
    template: lb.template ? {
      units: lb.template.units, capital: lb.template.capital, budgetYear: lb.template.budgetYear, lastActual: lb.template.lastActual,
      leaseExpirations: lb.template.leaseExpirations, leaseGoals: lb.template.leaseGoals, renewalPct: lb.template.renewalPct,
      mgmtFee: lb.template.mgmtFee, debt: lb.template.debt, mortgage: lb.template.mortgage, distHist: lb.template.distHist,
      suggestions: lb.template.suggestions, suggestionNotes: lb.template.suggestionNotes, utilForecast: lb.template.utilForecast,
      softwareFixedMo: lb.template.softwareFixedMo, moveOuts: lb.template.moveOuts || null,
    } : null,
    lastMonth: lb.annual ? lb.lastMonth : null,
    flatFeeSite: lb.annual ? FLAT_FEE_PROPERTIES.has(String(lb.budget.property_code || '').toLowerCase()) : false,
    // the recurring-journal split in force (site default TPND -> TPNDC, or the budget's own)
    allocOut: lb.annual ? allocOutFor(lb.budget.inputs, lb.budget.property_code) : null,
    // the exec team's 2027 guidance as a scorecard: growth vs the October T12, NOI vs the current budget,
    // March vs October rental income, insurance / taxes / payroll / SP (shared/annual.ts guidanceCheck)
    // a new acquisition's year runs off its plan: the UW scorecard, not the T12 guidance (Troy 2026-11-12)
    guide: budgetGuide(lb, lines),
    guidance: lb.guidance,
    // the site's own UW insurance $/unit (the insurance target when above the guidance rate)
    uwInsurance: uwInsuranceRate(lb),
    allocOutSite: lb.annual ? ALLOC_OUT_DEFAULTS[String(lb.budget.property_code || '').toLowerCase()] || null : null,
    // the companion book built on this budget (TPNDC on TPND): its lines, checks and billing block; else what setting one
    // up would start from (only where a journal split is in force)
    companionBook: companionView(lb),
    // the companion's own budget (Build TPNDC), and on that budget its parent with each line's formula in words
    companionBudgetId: lb.companion?.budgetId ?? null,
    linkedTo: lb.linkedTo || null,
    companionSetup: lb.annual && !lb.companion && allocOutFor(lb.budget.inputs, lb.budget.property_code)
      ? { defaults: companionDefaults(String(allocOutFor(lb.budget.inputs, lb.budget.property_code)!.to).toLowerCase(), Number(lb.budget.inputs?.startMonth) || 1), typedNoi: companionNoiOf(lb.budget.inputs) || null } : null,
    t12Missing: lb.annual ? lb.t12Missing : [],
    t12Dead: lb.annual ? lb.t12Dead : [],
    // new acquisition: start-up month(s) left out of the history, and months 2-3 of operations still in it
    t12Startup: lb.annual ? lb.t12Startup : [],
    t12Basis: lb.annual && lb.t12Basis ? { ...lb.t12Basis, onPrior: priorGlsOf(lb) } : null,
    t12Early: lb.annual ? lb.t12Early : [],
    t12Live: lb.annual ? lb.t12Live : 12,
    compWeights: lb.comps?.byGl || null,
    compUnits: lb.comps?.units || null,
    compShapes: lb.comps?.glShapes || null,
    payrollWages: lb.payrollWages,
    // which property the payroll ratios are borrowed from, and whether it has statements on file
    burdenSrc: lb.burdenSrc ? { code: lb.burdenSrc.code, period: lb.burdenSrc.period, found: lb.burdenSrc.found } : null,
    // per payroll line: the donor properties its % of wages is pooled from (and any picked with no statements on file)
    burdenGlSrc: Object.fromEntries(Object.entries(lb.burdenGlSrc || {}).map(([gl, d]) => [gl, { code: d.code, codes: d.codes, missing: d.missing }])),
    shapeGlSrc: Object.fromEntries(Object.entries(lb.shapeGlSrc || {}).map(([gl, d]) => [gl, { code: d.code, codes: d.codes, missing: d.missing, months: d.months }])),
    // ownership start + first-year management fee % on file (annual) — the Assumptions defaults
    acquisition: lb.acquisition,
    // Year-1 plan in this budget: which months it supplies and how Year 1 stands against the UW NOI
    y1Plan: lb.annual && lb.y1Plan ? { budgetId: lb.y1Plan.budgetId, year: lb.y1Plan.year, startMonth: lb.y1Plan.startMonth, on: acqPlanOn(lb.budget.inputs, lb.y1Plan),
      // the whole-year plan (Troy 2026-11-12): which months are carried on the UW trend, the trend by category,
      // how many posted months since closing reshape the rows, and the fit %
      acq: (() => {
        if (!acqPlanOn(lb.budget.inputs, lb.y1Plan)) return null;
        const h = acqHistoryOf(lb.y1Plan, lb.actualCal, lb.t12End, lb.acquisition?.start);
        const ap = acqCalendarPlan({ plan: lb.y1Plan!, calYear: Number(lb.budget.year), coaList: lb.coa, uw: lb.y1Plan!.uw, fit: 0, history: h.history });
        const posted = h.posted;
        return { afterIdx: ap.afterIdx, y1Idx: ap.y1Idx, trend: ap.trend, trendFrom: ap.trendFrom, shaped: ap.shaped, pace: ap.pace, liveMonths: h.history.ownedIdx?.length || 0, hasSeller: !!lb.y1Plan!.seller, postedMonths: posted?.months || 0, fit: lb.budget.inputs?.acqFit ?? ACQ_FIT_DEFAULT, start: lb.acquisition?.start || null };
      })(),
      ...y1Check(lb.lines, lb.y1Plan, Number(lb.budget.year), lb.y1Plan.uwNoi, acqHistoryOf(lb.y1Plan, lb.actualCal, lb.t12End, lb.acquisition?.start).actual) } : null,
    // where the wages come from: the Pay-rates link (cycle, draft / finalized by region) or null
    rosterLink: lb.rosterLink ? { label: lb.rosterLink.label, effective: lb.rosterLink.effective, draft: lb.rosterLink.draft, regions: lb.rosterLink.regions, wages: lb.rosterLink.wages } : null,
    leaseCount: lb.leases?.length || 0,
    rollAsOf: lb.rollAsOf,
    rollMarket: lb.rollMarket,
    hasSellerUtil: !!(lb.sellerUtil && lb.sellerUtil.length),
    charges: lb.charges,
    sellerT12: lb.sellerRows,
    // does this budget take the shared Default formulas (it is not on a named saved set)?
    followsDefaults: lb.annual ? followsDefaults(lb.budget.inputs) : false,
  };
}

/** Model wages + per-budget adjustments (inputs.wages) → effective wage map.
    An adjusted GL replaces the model's number; anything else keeps the model.
    Adjustments alone work too — wages are settable with no model linked. */
function effectiveWages(model: Record<string, number> | null, adj?: Record<string, number> | null): Record<string, number> | null {
  const merged: Record<string, number> = { ...(model || {}) };
  for (const [gl, v] of Object.entries(adj || {})) {
    if (v == null) continue;
    merged[gl] = r2(Number(v) || 0);
  }
  return Object.keys(merged).length ? merged : null;
}

/** Dependent-line passes — everything computed FROM other budget lines, so it
    must re-run whenever any line changes (regenerate, recalc, AND single-line
    edits): 1) LIVE linked lines (GL = source × weight); 2) utility recovery —
    each reim recovers its APPLICABLE utility's prior-month budgeted expense
    via ordered EXCLUSIVE claims (valet→trash→sewer→water→gas→electric; each
    expense GL claimed once, no double-recovery), and the generic UTILITIES
    REIM takes ALL unclaimed cat-12 remainder (Troy: no exclusions — zero or
    deactivate a line to keep it out). Month 0 keeps the generated value (it
    recovers the pre-start seller month). */
function applyDependentPasses(lb: LoadedBudget, input: BudgetLine[], inputs?: BudgetInputs): BudgetLine[] {
  // the delinquency chain first (PPC on DQ, recovery on the 60-day uncollected, collection fee on recovery), so the
  // fee and every pass below read it (Troy 2026-11-12)
  input = dqChain(input);
  let lines = input.map((l) => {
    const d = l.driver as any;
    if (l.override && d?.method === 'linkLine' && d.src) {
      const src = input.find((x) => x.gl_code === d.src);
      if (src) return { ...l, months: src.months.map((v) => r2(v * (Number(d.weight) || 1))) as Months };
    }
    return l;
  });
  // burden (benefits/bonuses = Minot ratio × wages) follows the ACTUAL wage
  // lines as they stand — overrides, March raises, single-cell edits included
  const wagesNow = r2(WAGE_GLS.reduce((a, g) => {
    const l = lines.find((x) => x.gl_code === g);
    return a + (l ? sum(l.months) : 0);
  }, 0));
  if (wagesNow) {
    for (const l of lines) {
      const d = l.driver as any;
      if (l.override || d?.method !== 'burdenRatio' || !d.ratio) continue;
      const target = r2(Number(d.ratio) * wagesNow);
      const cur = sum(l.months);
      if (r2(cur) === target) continue;
      if (cur) l.months = l.months.map((v) => r2((v * target) / cur)) as Months;
      else l.months = Array(12).fill(r2(target / 12)) as Months;
      const drift = r2(target - sum(l.months));
      if (drift) {
        const bi = l.months.reduce((mi, v, i) => (Math.abs(v) > Math.abs(l.months[mi]) ? i : mi), 0);
        l.months[bi] = r2(l.months[bi] + drift);
      }
    }
  }
  const nameOf = (gl: string) => (lb.coaMap.get(gl)?.name || '').toLowerCase();
  // recovery candidates = EVERY active cat-4 REIM GL in the chart (not just
  // the ones the seller's income mix happened to populate) — SEWER REIM must
  // auto-claim sewer even when the old owner billed W/S together. pct comes
  // from any generated recovery line, else the budget's recovery setting.
  // 'baseline' (annual default: own history × growth) has no recovery pass
  const sellerMode = inputs?.utilities?.source !== 'uw' && inputs?.utilities?.source !== 'baseline';
  const genRec = lines.find((l) => !l.override && (l.driver as any)?.method === 'recovery');
  const pctRaw = genRec ? Number((genRec.driver as any).pct) : inputs?.utilities?.recoveryPct;
  const recLines = sellerMode && pctRaw != null && Number.isFinite(Number(pctRaw))
    ? lines.filter((l) => {
        if (l.override) return false;
        const a = lb.coaMap.get(l.gl_code);
        const n = nameOf(l.gl_code);
        // STREET REIM is not a utility recovery — never a candidate (Troy)
        return !!a && a.kind === 'detail' && a.pcode === '4' && a.active !== false && /reim/.test(n) && !/street/.test(n);
      })
    : [];
  if (recLines.length) {
    const pct = Number(pctRaw) || 0;
    const cat12Lines = lines.filter((l) => {
      const a = lb.coaMap.get(l.gl_code);
      return a && a.kind === 'detail' && a.pcode === '12' && a.active !== false;
    });
    // ordered + exclusive: sewer→SEWER REIM (always a candidate now);
    // valet→trash falls through the same way. Order prevents double-recovery.
    const CLAIMS: [RegExp, RegExp][] = [
      [/valet/, /valet/],
      [/trash/, /trash|garbage|refuse/],
      [/sewer|storm/, /sewer|storm/],
      [/water/, /water|sewer|storm/],
      // GAS REIM claims gas + COMMON-AREA electric (Troy: they bill together);
      // corp/vacant/commercial electric stays out
      [/gas/, /\bgas\b|\bgas[- ]|elec.*common\b/],
      [/\belec/, /elec/],   // a true ELECTRIC-named reim would claim what's left
    ];
    const claimed = new Set<string>();
    const assigned = new Set<string>();
    const baseFor = new Map<string, Months>();
    const srcDesc = new Map<string, string>();
    // per-budget CUSTOM mappings (inputs.recMap) claim first — explicit wins
    for (const [reimGl, srcGls] of Object.entries(inputs?.recMap || {})) {
      const rl = recLines.find((x) => x.gl_code === reimGl);
      if (!rl) continue;
      assigned.add(reimGl);
      const srcs = cat12Lines.filter((e) => (srcGls || []).includes(e.gl_code));
      if (!srcs.length) { srcDesc.set(reimGl, 'custom: nothing — zeroed'); continue; }
      const base = zero12();
      for (const s of srcs) { claimed.add(s.gl_code); s.months.forEach((v, i) => { base[i] = r2(base[i] + v); }); }
      baseFor.set(reimGl, base);
      srcDesc.set(reimGl, srcs.map((s) => s.gl_code).join('+') + ' (custom)');
    }
    for (const [rre, ere] of CLAIMS) {
      for (const rl of recLines) {
        if (assigned.has(rl.gl_code) || !rre.test(nameOf(rl.gl_code))) continue;
        const srcs = cat12Lines.filter((e) => !claimed.has(e.gl_code) && ere.test(nameOf(e.gl_code)));
        if (!srcs.length) continue;
        const base = zero12();
        for (const s of srcs) { claimed.add(s.gl_code); s.months.forEach((v, i) => { base[i] = r2(base[i] + v); }); }
        baseFor.set(rl.gl_code, base);
        srcDesc.set(rl.gl_code, srcs.map((s) => s.gl_code).join('+'));
        assigned.add(rl.gl_code);
      }
    }
    // Unmatched reims (incl. the generic UTILITIES REIM) do NOT sweep the
    // unclaimed remainder — Troy: no grabbing by default. They ZERO out;
    // assign one explicitly via '= line × weight' or a manual entry.
    // Month 0 recovers the pre-close month, which isn't budgeted — use the
    // claimed categories' OWN month-0 billing as its proxy (the old behavior
    // recovered a share of the seller's TOTAL billing there, which jacked up
    // month 1 once the rest of the row went per-category).
    for (const rl of recLines) {
      const base = baseFor.get(rl.gl_code);
      const wasRec = (rl.driver as any)?.method === 'recovery' || !!(rl.driver as any)?.src;
      if (!base) {
        // unmatched: zero a line the pass has ever driven; leave a never-used
        // reim GL completely untouched (no phantom REC chips on dead rows)
        if (wasRec || rl.months.some((v) => v)) {
          rl.months = zero12();
          rl.driver = { method: 'recovery', pct, src: 'no matched utility — zeroed (map it via “Edit what this reim recovers”)' } as any;
        }
        continue;
      }
      const m = zero12();
      m[0] = r2(pct * base[0]);
      for (let i = 1; i < 12; i++) m[i] = r2(pct * base[i - 1]);
      rl.months = m;
      // ALWAYS a proper recovery driver — chart-level reims the seller never
      // used were keeping their seeded 'manual' driver and showed NO formula
      rl.driver = { method: 'recovery', pct, src: srcDesc.get(rl.gl_code) || '' } as any;
    }
  }
  return lines;
}

/** Full generation pipeline: ownership-year plan (UW Year 1) → income tie
    (LTL) → NOI tie (flex). The whole 12-month window ties to UW Y1 in full. */
/** The budget as the engine sees it: the lines' own T12 basis (LoadedBudget.calc) in place of the one shown. */
export function engineView(lb: LoadedBudget, w?: NonNullable<LoadedBudget['calc']>['worlds'][number]): LoadedBudget {
  const c = w || lb.calc;
  if (!c) return lb;
  return { ...lb, actualCal: c.actualCal, lastMonth: c.lastMonth, t12End: c.t12End, t12Dead: c.t12Dead, t12Startup: c.t12Startup, budgetCal: c.budgetCal,
    y1Plan: lb.y1Plan ? { ...lb.y1Plan, t12Filled: c.t12Filled || undefined } : lb.y1Plan };
}
export function buildLines(lb: LoadedBudget, inputs: BudgetInputs, existing?: BudgetLine[]): { lines: BudgetLine[] } {
  // a linked companion budget (TPNDC): its lines are the parent's companion build (loadBudget), typed lines its own
  if ((lb.budget.inputs as any)?.companionOf) return { lines: existing || lb.lines };
  const worlds = lb.calc?.worlds || [];
  const lbLoaded = lb;
  lb = engineView(lb);
  /* NO SMOOTHING ON A CONTRACT LINE (Troy 2026-11-19): a GL that carries a contract is the contract's months. Smoothing
     laid on it earlier (an override with nothing typed) is released, so the line rebuilds from its contracts and follows
     every change to them; months typed by hand stay. */
  const conGls = new Set(((inputs.contracts || []) as any[]).filter((c) => c && c.gl).map((c) => String(c.gl)));
  if (existing && conGls.size) {
    existing = existing.map((l) => {
      const d: any = l.driver || {};
      const smoothed = !!d.smooth || d.method === 'smooth';
      const typed = Array.isArray(d.hard) && d.hard.length > 0;
      if (!conGls.has(l.gl_code) || !l.override || !smoothed || typed) return l;
      const { smooth: _s, ...rest } = d;
      return { ...l, override: false, driver: (d.method === 'smooth' ? { method: 'manual' } : rest) as any };
    });
  }
  // Wages: the live Pay-rates roster when the budget follows it (the annual default) — it
  // replaces the payroll model, and supersedes a snapshot an earlier Apply left in
  // inputs.wages (wagesFromRoster); a wage typed on the budget itself still wins.
  const live = lb.annual && inputs.wageSource !== 'manual' ? lb.rosterLink : null;
  const wages = live
    ? effectiveWages(live.wages, inputs.wagesFromRoster === true ? null : inputs.wages)
    : effectiveWages(lb.payrollWages, inputs.wages);
  let lines: BudgetLine[];
  if (lb.annual) {
    // ANNUAL: the property's own statements + the Yardi template rules (shared/annual.ts)
    const srcOf = (lb: LoadedBudget): AnnualSources => ({ actual: lb.actualCal, budget: lb.budgetCal, lastMonth: lb.lastMonth, template: lb.template, rules: effectiveRules(inputs, loadAnnualRules() as any, lb.defaultRules) as any, comps: lb.comps, payrollWages: wages, wagesLive: live ? { label: live.label, effective: live.effective, draft: live.draft, monthly: live.monthly as Record<string, Months> } : null, leases: lb.leases, rollAsOf: lb.rollAsOf, charges: lb.charges, propertyCode: lb.budget.property_code, staffHeads: lb.rosterLink?.heads ?? null, acquisition: lb.acquisition,
      burdenSrc: lb.burdenSrc && lb.burdenSrc.found && String(inputs.burdenFrom || '').toLowerCase() === lb.burdenSrc.code ? { code: lb.burdenSrc.code, actual: lb.burdenSrc.actual, budget: lb.burdenSrc.budget } : null,
      // the borrowed curve is laid on once, at the end of buildLines (applyShapeFrom), on the final months
      shapeGl: {},
      timingDefaults: lb.timingDefaults || null,
      burdenGl: Object.fromEntries(Object.entries(lb.burdenGlSrc || {}).filter(([gl, d]) => d.actual && (inputs.burdenFromGl || {})[gl]?.length).map(([gl, d]) => [gl, { code: d.code, actual: d.actual, budget: d.budget }])) });
    const run = (src: AnnualSources) => (existing ? regenerateAnnual(existing, lb.coa, inputs, src) : generateAnnualLines(lb.coa, inputs, src));
    lines = run(srcOf(lb));
    // GLs accepted onto a later T12 (the T12 review): their lines from an engine run on that window, the rest as built
    for (const w of worlds) {
      const wl = new Map(run(srcOf(engineView(lbLoaded, w))).map((l) => [l.gl_code, l]));
      const take = new Set(w.gls);
      lines = lines.map((l) => (take.has(l.gl_code) && wl.has(l.gl_code) ? wl.get(l.gl_code)! : l));
      for (const gl of take) if (!lines.some((l) => l.gl_code === gl) && wl.has(gl)) lines.push(wl.get(gl)!);
    }
  } else {
    lines = existing
      ? regenerate(existing, lb.coa, inputs, lb.uw, lb.comps, lb.catShapes, wages, lb.leases, lb.sellerUtil, lb.charges, lb.rollAsOf)
      : generateLines(lb.coa, inputs, lb.uw, lb.comps, lb.catShapes, wages, lb.leases, lb.sellerUtil, lb.charges, lb.rollAsOf);
  }
  // YEAR-1 PLAN: the months still inside ownership Year 1 take the acquisition budget's amounts on every
  // line that feeds NOI. Once before the dependent passes (so fees / recoveries in the months after read
  // the right bases) and once after everything else (so those months end exactly on the plan).
  const y1 = lb.annual && acqPlanOn(inputs, lb.y1Plan) ? lb.y1Plan : null;
  // THE WHOLE YEAR FROM THE ACQUISITION PLAN (Troy 2026-11-12): every month of every NOI line, not only the Year-1
  // months — Year-1 months from the plan, later months on the UW Year-2 trend, rows fitted to what has posted
  // since closing within each category (acqCalendarPlan). Locked lines are never moved.
  let acq: AcqPlan | null = null;
  let acqLive: number[] = [];
  if (y1) {
    const h = acqHistoryOf(y1, lb.actualCal, lb.t12End, lb.acquisition?.start);
    acqLive = h.history.ownedIdx || [];
    const posted = h.posted;
    const exp = (inputs.expirations && inputs.expirations.some((v) => v)) ? inputs.expirations
      : lb.leases?.length ? expirationsFromLeases(lb.leases, Number(inputs.year), { asOf: lb.rollAsOf, startMonth: 1 })
      : lb.template?.leaseExpirations?.some((v: number) => v) ? lb.template.leaseExpirations : null;
    acq = acqCalendarPlan({ plan: y1, calYear: Number(inputs.year), coaList: lb.coa, uw: y1.uw, posted: posted?.byGl || null,
      fit: inputs.acqFit ?? ACQ_FIT_DEFAULT, turns: exp ? lagMonths(exp as Months, 1) : null, turnGls: TURN_EXPENSE_GLS, history: h.history });
  }
  const ALL12 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  /* GPR MAKES SENSE (Troy 2026-11-12: "I know there is a blending of the old UW and the new one for CWND and those
     properties, but items like GPR still need to make sense. A feb increase should flow through"): with a rent roll
     linked, GPR (4994 and the HAP lines, category 1) and loss to lease (5003, per lease) are the rent roll × the
     budget's monthly steps — the plan never lays over them. Their gap to UW shows against the UW target. */
  const rollGls = new Set<string>(acq && Number(inputs.gpr?.baseMonthly) > 0
    ? lb.coa.filter((c) => c.kind === 'detail' && (c.pcode === '1' || c.pcode === 'loss')).map((c) => c.code) : []);
  /* A LINE PICKED ON THE ROW KEEPS ITS FORMULA (Troy 2026-11-12: "The UW chip applied seems to overwrite everything
     else. For example, if I use a Minot % of Wages, it does not show that line as changed"): the plan never lays over a
     line whose formula was chosen for it — a row shape, a typed increase %, a % of wages borrowed from other
     properties (per line, or the budget-wide pick for the non-wage payroll lines). Its gap to UW shows on the
     compare card. */
  const picked = (ls: BudgetLine[]): Set<string> => {
    const out = new Set<string>(rollGls);
    // lines taken off the plan by hand (Troy 2026-11-13: "Adjusting CWND formulas is basically impossible"): a % or a
    // formula picked on the row / section, or "Use this line's own formula" in the row menu (inputs.offPlan)
    for (const gl of (inputs as any).offPlan || []) out.add(String(gl));
    // an increase % (row or section) is NOT a pick here: a formula set copies one onto every line (CWND took BCND's
    // 28 — taxes went to the seller T12 × 3%; Troy 2026-11-13). The plan sets the level; the % has nothing to grow.
    // RE taxes are their own: the current accrual × (1 + %) (taxAccrual), never the plan
    for (const l of ls) if (FIXED_ANNUAL_GLS.has(l.gl_code) && ((l.driver as any)?.accrual || (l.driver as any)?.reTax)) out.add(l.gl_code);
    /* the management fee is never laid over (change spec 2026-11-13 §3.2): the plan grew it on the UW Year-2 trend for the
       fee (+38%, the UW's 3% → 4% step), so Sep–Dec 2027 billed ~3.94% of prior-month income under a "3%" label. The fee
       is its own formula: the first-year rate for the 12 months from closing, then the regular rate, on prior-month income. */
    for (const l of ls) if (l.gl_code === '6112' && (l.driver as any)?.method === 'mgmtPct' && !l.override) out.add(l.gl_code);
    // corporate guidance (accounting, IT, legal, marketing allocations, third-party billing, donations, software, and
    // insurance at a normal site) is never laid over (Troy 2026-11-18); an elevated UW insurance rate stays on the plan
    const elevatedInsurance = uwInsuranceRate(lb) != null;
    for (const l of ls) if (corpGuidanceLine(l, { elevatedInsurance })) out.add(l.gl_code);
    for (const [gl, v] of Object.entries(inputs.burdenFromGl || {})) if ((v || []).length) out.add(gl);
    // per-move-in income (application fees, deposit forfeitures, admin fees) follows turnover from the T12 (Troy
    // 2026-11-19): the plan's level would freeze it and leave the $/move-in box doing nothing. Its gap to UW shows.
    for (const l of ls) if ((l.driver as any)?.method === 'perTurn' && !l.override) out.add(l.gl_code);
    const own = String(lb.budget.property_code || '').toLowerCase();
    const borrowAll = !!inputs.burdenFrom && String(inputs.burdenFrom).toLowerCase() !== own;
    for (const l of ls) { const d = l.driver as any; if (d?.method === 'burdenRatio' && (d.from || borrowAll)) out.add(l.gl_code); }
    return out;
  };
  const overlay = (ls: BudgetLine[]): BudgetLine[] => {
    if (!acq) return ls;
    const a = acq;
    const laid = applyPlanSlice(ls, lb.coa, a.cal, ALL12, (gl) => {
      const p = lb.coaMap.get(gl)?.pcode || '';
      return { trend: a.trend[p] ?? 0, fit: a.fitted.includes(p) ? (inputs.acqFit ?? ACQ_FIT_DEFAULT) : 0, turns: a.turnGls.includes(gl), after: a.afterIdx, hist: a.shaped[p] || null, pace: a.pace[p] ?? null };
    }, picked(ls));
    /* A CATEGORY TIED TO UW (Troy 2026-11-13: "or tie any categories to UW"): "tie" on the compare card scales the
       category's PLAN lines by one factor (inputs.acqTie[pcode]) so the category lands on its target. Lines off the
       plan, contracts and locked lines keep their own numbers; only lines the plan laid over in this pass move. */
    return scalePlanLines(ls, laid, (gl) => String(lb.coaMap.get(gl)?.pcode || ''), (inputs as any).acqTie);
  };
  // a new acquisition's delinquency chain from what has posted (acqDelinquency), after each overlay (Troy 2026-11-13)
  const planRecovery = y1 ? y1.lines.filter((l) => l.gl_code === '5110').reduce((a, l) => a + sum(l.months), 0) : 0;
  const acqDq = (ls: BudgetLine[]): BudgetLine[] => (acq ? acqDelinquency(ls, lb.coa, lb.actualCal, acqLive, planRecovery, {
    dqPct: (inputs.pctGpr as any)?.['5035'] ?? null, collectPct: inputs.collectPct ?? null, recoveryPct: (inputs as any).recoveryPct ?? null, feePct: (inputs as any).collectionFeePct ?? null,
    uwBundle: acq && y1 ? uwDqBundle(y1.uw as any, acq.y1Idx.length) : null,
    planCollect: y1 ? (() => { const s = (gl: string) => y1.lines.filter((l) => l.gl_code === gl).reduce((a, l) => a + sum(l.months), 0); const dq = Math.abs(s('5035')), c = s('5036'); return dq > 0 && c > 0 ? c / dq : null; })() : null,
  }) : ls);
  // a vacancy % typed for a month wins over every formula (Troy 2026-11-16)
  const vacOv = (ls: BudgetLine[]): BudgetLine[] => vacancyMonthOverride(ls, (gl) => String(lb.coaMap.get(gl)?.pcode || ''), (inputs as any).vacancyMonthPct);
  if (lb.annual) lines = clearY1Plan(lines);
  lines = acqDq(vacOv(overlay(lines)));
  lines = applyDependentPasses(lb, lines, inputs);
  const ref = refOf(lb);
  if (ref) {
    // annual budgets never tie unless asked (defaults false in defaultAnnualInputs)
    if (inputs.tieIncome !== false && !(lb.annual && inputs.tieIncome !== true)) lines = tieIncomeToUw(lines, lb.coaMap, ref.egi, inputs.tieIncomeGl || '5003');
    if (inputs.tieNoi !== false && !(lb.annual && inputs.tieNoi !== true)) lines = tieNoiToUw(lines, lb.coaMap, ref.noi, inputs.noiFlexPcodes || DEFAULT_NOI_FLEX, inputs.noiFlexFormulas === true);
  }
  // standing per-line MROUND re-applies as the final step (not a lock)
  lines = applyRounding(lines);
  lines = acqDq(vacOv(overlay(lines)));
  /* FIT TO T12 ON THE PLAN (Troy 2026-11-12: "Need to still be able to fit to curve, smooth, etc"): a line the plan
     laid over and given a fit % (FIT chip / row menu / section box) leans its months toward its own trailing-12 months —
     the seller's actuals before closing, posted after — with the plan's year total kept. */
  if (acq) {
    const glFit = ((inputs.baseline || {}) as any).glFit || {};
    lines = lines.map((l) => {
      // the row's fit, else a formula set's rule fit — the engine's own order (fitOf); a set saved from a plan-run
      // budget carries its plan-line fits on the rules (Troy 2026-11-13: sets from CWND copied almost nothing)
      const f = Math.min(1, Math.max(0, Number(glFit[l.gl_code] ?? (inputs.rules as any)?.[l.gl_code]?.fit) || 0));
      const d = l.driver as any;
      if (!f || l.override || !d?.acq || !lb.actualCal?.[l.gl_code]) return l;
      const out = fitToT12(l.months, rotate12(lb.actualCal[l.gl_code], Number(inputs.startMonth) || 1), f, l.round || 0);
      return out ? { ...l, months: out, driver: { ...d, fitT12: Math.round(f * 1000) / 1000 } as any } : l;
    });
  }
  // another property's curve again, after every pass that rebuilds months (Troy 2026-11-17: "Half the formulas break it")
  if (lb.annual) {
    const sg = Object.fromEntries(Object.entries(lb.shapeGlSrc || {}).filter(([gl, d]) => d.codes.length && ((inputs as any).shapeFromGl || {})[gl]?.length).map(([gl, d]) => [gl, { code: d.code, months: d.months }]));
    // the months the property really has: the T12's months that are not fills from before it was owned (dead / start-up)
    const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fillCal = new Set([...(lb.t12Dead || []), ...(lb.t12Startup || [])].map((n) => MON3.indexOf(String(n).slice(0, 3))).filter((i) => i >= 0));
    const sm = Number(inputs.startMonth) || 1;
    const liveIdx = fillCal.size ? Array.from({ length: 12 }, (_, i) => i).filter((i) => !fillCal.has((sm - 1 + i) % 12)) : null;
    lines = applyShapeFrom(lines, sg, sm, { liveIdx });
  }
  lines = vacOv(lines);   // the fit above leans months; a typed month stays typed
  // the acquisition plan is laid over every month above: re-tie the delinquency chain to the 5035 it left
  if (acq) lines = dqChain(lines);
  // no $0 month on a recurring line of a new acquisition (audit rule 7), then utility recovery by group (audit rule 1)
  if (lb.annual && lb.y1Plan?.t12Filled?.length) {
    lines = fillDeadMonths(lines, { posted: lb.actualCal, liveIdx: acqLive.length ? acqLive : acqHistoryOf(lb.y1Plan, lb.actualCal, lb.t12End, lb.acquisition?.start).history.ownedIdx || [],
      filledIdx: lb.y1Plan.t12Filled, pcodeOf: (gl) => String(lb.coaMap.get(gl)?.pcode || ''), curveOf: (gl) => (lb.coaMap.get(gl) as any)?.curve || null });
  }
  if (lb.annual) lines = capUtilityRecovery(lines, { flatFee: flatFeeBilling(inputs as any, lb.budget.property_code), split: allocOutFor(inputs, lb.budget.property_code), targets: (inputs as any).utilRecovery || null }).lines;
  // the fee on the final income (Troy 2026-11-16: "Management fee needs to be adjusted to prior month income"): the plan,
  // the DQ chain and the ties above all move income after the generator built the fee
  if (lb.annual) {
    const fb = feeBasisOf(lb, inputs, lines);
    if (fb) lines = mgmtFeeOnIncome(lines, fb.rates, fb.before);
  }
  // taxes never go down: at least the trailing-12 x 1.03 on every tax line (Troy 2026-11-13), the last step
  // a tax GL accepted onto a later T12 (the T12 review) floors on that T12, as the review showed it
  if (lb.annual) {
    const floorCal = worlds.length ? { ...lb.actualCal, ...Object.fromEntries(worlds.flatMap((w) => w.gls.map((g) => [g, w.actualCal[g] || zero12()]))) } : lb.actualCal;
    lines = taxFloor(lines, floorCal);
  }
  // THE COMPANION'S INCOME IN THE FEE BASIS (TPNDC on TPND): solved to its fixed point on the final lines — TPNDC's
  // income carries CAM, CAM carries TPNDC's share of this fee (shared/companion.ts solveCompanionFee)
  if (lb.annual) lines = solveFeeWithCompanion(lb, inputs, lines).lines;
  // HAP stays on its own lines (4995 / 4996): Troy 2026-11-12 asked for the separate HAP line back after the fold
  // ("Add HAP rent back in too" → "Separate 4996 line again"); foldHapLines is no longer applied
  return { lines };
}

/** The management fee's monthly rates and the first month's prior income (the CY budget's month before the year),
    as the final fee step uses them; null when the budget has no fee %. */
function feeBasisOf(lb: LoadedBudget, inputs: BudgetInputs, lines: BudgetLine[]): { rates: number[]; before: number | null } | null {
  const startMonth = Number(inputs.startMonth) || 1;
  const feePct = inputs.mgmtPct || defaultMgmtPct(lb.template as any, allocOutFor(inputs, lb.budget.property_code)) || 0;
  if (!feePct) return null;
  const fy = { pct: inputs.mgmtFirstYear?.pct !== undefined ? inputs.mgmtFirstYear.pct : lb.acquisition?.firstYearPct, start: inputs.mgmtFirstYear?.start || lb.acquisition?.start };
  // the rates the engine set month by month (quarterly returns, the first year) stand; else the fee % (+ first year)
  const dr = (lines.find((l) => l.gl_code === '6112')?.driver || {}) as any;
  const rates = Array.isArray(dr.rates) && dr.rates.length === 12 ? dr.rates.map((v: any) => Number(v) || 0) : mgmtFeeRates(Number(inputs.year), startMonth, feePct, fy).rates;
  const budInc = lb.budgetCal && Object.keys(lb.budgetCal).length ? rollup(new Map(Object.entries(lb.budgetCal) as [string, Months][])).get('5500') : null;
  const prevCal = (startMonth + 10) % 12;
  return { rates, before: budInc && budInc[prevCal] ? budInc[prevCal] : null };
}
/** The parent's fee on its own income + the companion's, at the fixed point (only a % of income fee that is not typed). */
function solveFeeWithCompanion(lb: LoadedBudget, inputs: BudgetInputs, lines: BudgetLine[]): { lines: BudgetLine[]; iterations: number; solved: boolean } {
  // the built book's settings, else the TPNDC tab's draft (not built: its income still belongs in the fee basis)
  const draft = !(inputs as any).companion && lb.companionDraft ? lb.companionDraft : null;
  const cfg = ((inputs as any).companion || draft?.cfg) as CompanionInputs | undefined;
  const co = draft || lb.companion;
  const split = allocOutFor(inputs, lb.budget.property_code);
  const fb = cfg && split && split.gls.includes('6112') ? feeBasisOf(lb, inputs, lines) : null;
  if (!cfg || !split || !fb) return { lines, iterations: 0, solved: false };
  const wages = co?.wages ?? null;
  const t12 = co?.hist?.t12Stmt;
  const ownT12 = t12 ? { cal: t12.cal, years: t12.years, period: t12.period } : null;
  const r = solveCompanionFee(lines, (ls) => buildCompanion({ tpnd: ls, split, cfg, startMonth: Number(inputs.startMonth) || 1, wages, ownT12, parentWages: co?.parentWages ?? null, typed: co?.typed ?? null }), (ls) => mgmtFeeOnIncome(ls, fb.rates, fb.before));
  if (draft) r.lines = r.lines.map((l) => (l.gl_code === '6112' && (l.driver as any)?.feeExtra ? { ...l, driver: { ...(l.driver as any), feeExtraDraft: true } as any } : l));
  return r;
}

/** The property's trailing-12 window across all of its actual statements, the linked one first. */
/** Annual row-tool sources: one row per GL of the property's own trailing-12. Months are the composed T12
    (calendar Jan-Dec) where it has the GL, else the linked statement's own row. */
export function ownT12Rows(stmt: StmtData | null, cal: Record<string, Months> | null, acct: (gl: string) => { name?: string; pcode?: string | null } | null) {
  const out: any[] = [], seen = new Set<string>();
  const mk = (gl: string, nm: string, months: number[], monthCal: number[], total: number) => ({ gl, name: `${gl} ${(nm || acct(gl)?.name || '').trim()}`, months, monthCal, pcode: acct(gl)?.pcode || null, total });
  const calRow = (gl: string, nm: string) => mk(gl, nm, cal![gl].map((v) => v || 0), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], Math.round(cal![gl].reduce((a, v) => a + (v || 0), 0) * 100) / 100);
  for (const r of (stmt?.rows || []) as any[]) {
    const gl = String(r.gl); if (seen.has(gl)) continue; seen.add(gl);
    out.push(cal && cal[gl] ? calRow(gl, r.name || '') : mk(gl, r.name || '', r.months, stmt!.monthCal || [], r.total || 0));
  }
  for (const gl of Object.keys(cal || {})) if (!seen.has(gl)) { seen.add(gl); out.push(calRow(gl, '')); }
  return out;
}

/** The companion book on a parent's lines (inputs.companion; null when not set up). The Payroll tab's wages for the
    companion property come with it (people ticked to TPNDC); payroll data stays server-side apart from the built lines. */
type CompanionTyped = Record<string, { months: number[]; note?: string | null }>;
/** The companion's own budget, linked to parent budget `parentId` (inputs.companionOf), and the lines typed on it. */
async function companionBudgetOf(parentId: number | null | undefined): Promise<{ id: number; typed: CompanionTyped } | null> {
  if (!parentId) return null;
  const b = (await query(`select id from budgets where inputs->>'companionOf' = $1 order by id limit 1`, [String(parentId)]).catch(() => ({ rows: [] }))).rows[0];
  if (!b) return null;
  const rows = (await query('select gl_code, months, note from budget_lines where budget_id=$1 and override', [b.id])).rows as any[];
  return { id: Number(b.id), typed: Object.fromEntries(rows.map((r) => [String(r.gl_code), { months: r.months, note: r.note ?? null }])) };
}
async function companionOf(inputs: any, split: AllocOutT, lines: BudgetLine[], year: number, parentCode: string, parentLink?: RosterLink | null, parentId?: number | null): Promise<LoadedBudget['companion']> {
  const cfg = inputs?.companion as CompanionInputs | undefined;
  if (!cfg || !split) return null;
  const own = await companionBudgetOf(parentId);
  const code = String(cfg.code || split.to).toLowerCase();
  const wl = cfg.payroll?.mode === 'none' ? null : await rosterWagesFor(code, year).catch(() => null);
  const wages = wl?.monthly || null;
  // the parent's Payroll-tab wages: TPNDC's wages carry TPND's budget ÷ these (Troy 2026-12-08)
  const pl = !wages ? null : parentLink !== undefined ? parentLink : await rosterWagesFor(String(parentCode).toLowerCase(), year).catch(() => null);
  const parentWages = pl?.monthly || null;
  // its own statements: the T12 builds the GLs in cfg.ownHistory (Troy 2026-12-07) and feeds the history comparison
  const hist = await companionHistOf(code);
  const ownT12 = hist.t12Stmt ? { cal: hist.t12Stmt.cal, years: hist.t12Stmt.years, period: hist.t12Stmt.period } : null;
  const typed = own?.typed || null;
  const build = buildCompanion({ tpnd: lines, split, cfg, startMonth: Number(inputs?.startMonth) || 1, wages, ownT12, parentWages, typed });
  return { cfg, build, wages, code, hist, parentWages, budgetId: own?.id ?? null, typed };
}
type AllocOutT = NonNullable<ReturnType<typeof allocOutFor>>;

/** A linked companion budget's lines: the parent's companion build as it stands (typed lines included, they come from
    this budget's own rows), with the notes typed on this budget. A GL the build has that this budget has no row for gets
    one (so a line can be typed over). The parent gone, or its book removed: the lines as last saved (`removed`). */
async function linkedCompanionLines(budget: any, stored: BudgetLine[]): Promise<{ lines: BudgetLine[]; removed: boolean; to: NonNullable<LoadedBudget['linkedTo']> }> {
  const pid = Number(budget.inputs.companionOf);
  const parent = await loadBudget(pid).catch(() => null);
  const code = String(parent?.budget.property_code || '').toLowerCase();
  if (!parent || !parent.companion || parent.companion.budgetId !== Number(budget.id)) {
    return { lines: stored, removed: true, to: { id: pid, code, year: Number(parent?.budget.year) || Number(budget.year), labels: {}, removed: true } };
  }
  const b = parent.companion.build;
  const notes = new Map(stored.map((l) => [l.gl_code, l.note]));
  const lines = b.lines.map((l) => ({ ...l, months: [...l.months] as Months, note: l.override ? l.note : (notes.get(l.gl_code) ?? l.note ?? null) }));
  // the stored rows are a cache, but a typed line updates its row: every row must exist (one statement for the missing;
  // a GL the build has no line for gets its row when first typed, as on any budget: PUT /budgets/:id/lines/:gl)
  const have = new Set(stored.map((l) => l.gl_code));
  const missing = lines.filter((l) => !have.has(l.gl_code));
  if (missing.length) {
    const params: any[] = [budget.id];
    const vals = missing.map((l) => { const k = params.length; params.push(l.gl_code, JSON.stringify(l.months), JSON.stringify(l.driver), l.note || ''); return `($1,$${k + 1},$${k + 2}::jsonb,$${k + 3}::jsonb,false,$${k + 4},0)`; });
    await query(`insert into budget_lines(budget_id, gl_code, months, driver, override, note, round) values ${vals.join(',')} on conflict do nothing`, params)
      .catch((e) => console.warn('[linked budget] rows', (e as Error).message));
  }
  // its lines are the parent's build on today's formulas every read: never "on older formulas" (no banner, no Summary ⚠)
  if (budget.calc_version !== ENGINE_VERSION) {
    await query('update budgets set calc_version=$2, calc_at=now() where id=$1', [budget.id, ENGINE_VERSION]).catch(() => null);
    budget.calc_version = ENGINE_VERSION;
  }
  const ml = monthLabels(Number(budget.year), Number(budget.inputs?.startMonth) || 1);
  const labels = Object.fromEntries(lines.map((l) => [l.gl_code, companionDriverLabel(l, b, (i) => ml[i] || '')]));
  return { lines, removed: false, to: { id: pid, code, year: Number(parent.budget.year), labels } };
}
/** Build TPNDC (Troy 2026-12-08): the companion's own budget, linked to the parent, made once. Its T12 is the
    companion's newest actual statement, so the grid compares to it like any other budget. Returns its id. */
async function ensureCompanionBudget(lb: LoadedBudget, code: string, user: string): Promise<number> {
  const have = await companionBudgetOf(Number(lb.budget.id));
  if (have) return have.id;
  const stmt = (await query(`select id from stmt_snapshots where property_code=$1 and kind='actual' order by created_at desc limit 1`, [code])).rows[0];
  const parentCode = String(lb.budget.property_code).toUpperCase();
  const inputs = { companionOf: Number(lb.budget.id), startMonth: Number(lb.budget.inputs?.startMonth) || 1, units: 0, capital: 0 };
  const id = (await query(
    `insert into budgets(property_code, year, label, budget_type, inputs, created_by, py_stmt_id) values($1,$2,$3,'annual',$4,$5,$6) returning id`,
    [code, lb.budget.year, `${code.toUpperCase()} ${lb.budget.year} Annual Budget (linked to ${parentCode})`, JSON.stringify(inputs), user, stmt?.id ?? null]
  )).rows[0].id;
  logChange(user, 'create budget', { id, propertyCode: code, year: lb.budget.year, linkedTo: lb.budget.id });
  await loadBudget(id);   // writes its rows (linkedCompanionLines)
  return Number(id);
}
/** The parent's fee re-solved on its companion as it now stands (a line typed on the companion's budget moves the
    companion's income, and the parent's fee bills on both). Only 6112 moves, and only a % of income fee not typed. */
async function resolveParentFee(parentId: number): Promise<void> {
  const cur = await loadBudget(parentId);
  // the book removed on the parent: nothing of the linked budget is in its fee any more
  if (!cur || !cur.annual || !cur.companion) return;
  const f0 = cur.lines.find((l) => l.gl_code === '6112');
  const f1 = solveFeeWithCompanion(cur, cur.budget.inputs, cur.lines).lines.find((l) => l.gl_code === '6112');
  if (f0 && f1 && f1 !== f0 && (JSON.stringify(f1.months) !== JSON.stringify(f0.months) || JSON.stringify(f1.driver) !== JSON.stringify(f0.driver))) {
    await query('update budget_lines set months=$3, driver=$4 where budget_id=$1 and gl_code=$2', [parentId, '6112', JSON.stringify(f1.months), JSON.stringify(f1.driver)]);
    if (JSON.stringify(f1.months) !== JSON.stringify(f0.months)) noteLineDiffs(parentId, diffLines([f0], [f1]));
  }
}

/** The companion property's statements on file: its newest T12 and newest budget as SP totals by GL (the SP review's
    history columns), the newest T12 as calendar months by GL, and the budget statement that holds the December after
    the T12's (the history comparison's "Dec budget" choice; Troy 2026-12-07). */
type CompanionHist = { t12: SpHistory | null; budget: SpHistory | null; t12Stmt: HistStmt | null; budStmt: HistStmt | null };
async function companionHistOf(code: string): Promise<CompanionHist> {
  const out: CompanionHist = { t12: null, budget: null, t12Stmt: null, budStmt: null };
  try {
    const C = String(code).toUpperCase();
    const rows = (await query(`select kind, period, data from stmt_snapshots where property_code=$1 and kind in ('actual','budget') order by created_at desc`, [String(code).toLowerCase()])).rows as { kind: string; period: string | null; data: StmtData }[];
    const spBy = (d: StmtData) => {
      const by: Record<string, number> = {};
      for (const [gl, m] of Object.entries(stmtCalendar(d))) if (+gl >= 7321 && +gl <= 7499) by[gl] = r2(sum(m));
      return by;
    };
    const a = rows.find((r) => r.kind === 'actual' && r.data), bud = rows.filter((r) => r.kind === 'budget' && r.data);
    if (a) { out.t12 = { label: `${C} T12`, period: a.period || '', by: spBy(a.data) }; out.t12Stmt = histStmtOf(`${C} T12`, a.period || '', a.data as any); }
    if (bud[0]) out.budget = { label: `${C} budget`, period: bud[0].period || '', by: spBy(bud[0].data) };
    const decYear = out.t12Stmt?.years[11];
    for (const r of bud) {
      const hs = histStmtOf(`${C} budget`, r.period || '', r.data as any);
      if (decYear == null || hs.years[11] === decYear + 1) { out.budStmt = hs; break; }
    }
  } catch { /* none on file */ }
  return out;
}

/** A companion property's NOI for cash on cash: its newest actual statement on file (the trailing-12 the Data page took
    in for it — TPNDC), NOI = total income less operating expense. Null when it has none. */
async function companionT12Noi(code: string | null | undefined): Promise<{ amount: number; from: 't12'; to: string; period?: string } | null> {
  if (!code) return null;
  try {
    const r = (await query(`select period, data from stmt_snapshots where property_code=$1 and kind='actual' order by created_at desc limit 1`, [String(code).toLowerCase()])).rows[0];
    if (!r?.data) return null;
    const cal = stmtCalendar(r.data as StmtData);
    const noiM = rollup(new Map(Object.entries(cal) as [string, Months][])).get('7280');
    const noi = noiM ? r2(sum(noiM)) : 0;
    return noi ? { amount: noi, from: 't12', to: String(code).toLowerCase(), period: r.period || '' } : null;
  } catch { return null; }
}

/** THE MONTH-ACTUALS REVIEW (Troy 2026-12-02): per property in the file — the month's income / expense / NOI, the same
    month a year earlier that it pushes out of the T12, the T12 before → after, and per annual budget a DRY RUN (nothing
    saved): the lines the new T12 would put up for review on the budget (t12ReviewRows), the ones that follow them, the
    protected ones kept, and NOI now → with every line accepted. The default action: Apply when a budget would be
    reviewed (a later year, not Submitted / Approved, no gap in the new T12), Import (no recalculation) when the property
    has no such budget, No import when the tool does not know it. */
async function monthActualsPreview(p: ComparisonActualsParsed, only?: string[] | null) {
  const coa = await loadCoa();
  const detail = new Set(coa.filter((a) => a.kind === 'detail').map((a) => a.code));
  const key = p.calYear * 12 + p.calMonth - 1;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const props = new Map((await query('select code, name from properties')).rows.map((r: any) => [r.code, r.name]));
  const rowOf = (gl: string, code: string) => r2(Number(p.rows.find((r) => r.gl === gl)?.actual?.[code]) || 0);
  const t12Of = (lb: LoadedBudget | null) => { const r = lb?.refs.find((x) => x.key === 'actual'); return r ? { period: r.period, income: r2(r.totals['5500'] || 0), expense: r2(r.totals['7279'] || 0), noi: r2(r.totals['7280'] || 0) } : null; };
  const kOf = (lb: LoadedBudget, lines: BudgetLine[]) => { const k = kpis(new Map(lines.map((l) => [l.gl_code, l.months])), Number(lb.budget.inputs?.capital) || 0); return { income: r2(k.income), expense: r2(k.expense), noi: r2(k.noi) }; };
  const out: any[] = [];
  for (const code0 of p.properties) {
    const code = code0.toLowerCase();
    if (only && !only.includes(code)) continue;
    const { stmt: mst, kept, outside } = monthStatement(p.rows, code, p.calYear, p.calMonth, detail);
    const row: any = { code, name: props.get(code) || null, known: props.has(code), rows: kept, outside,
      month: { income: rowOf('5500', code), expense: rowOf('7279', code), noi: rowOf('7280', code), gpr: rowOf('4994', code) },
      yearAgo: null as any, t12: null as any, budgets: [] as any[], onFile: null as string | null, action: 'skip' };
    if (row.known && kept) {
      const st = (await query(`select id, period, label, data from stmt_snapshots where property_code=$1 and kind='actual' order by created_at desc`, [code])).rows as any[];
      const hit = st.find((s) => (s.data?.monthCal || []).some((m: number, i: number) => (s.data.monthYear?.[i] || 0) * 12 + m - 1 === key && (s.data.rows || []).some((r: any) => Number(r.months?.[i]) || 0)));
      row.onFile = hit ? (hit.data?.source === 'month' ? 'dropped in before — replaced' : `in ${hit.period || hit.label} — this file wins the month`) : null;
      const bs = (await query(`select id from budgets where property_code=$1 and (budget_type='annual' or inputs->>'mode'='annual') order by year desc, id`, [code])).rows as any[];
      for (const { id } of bs) {
        const lb0 = await loadBudget(id);
        if (!lb0) continue;
        const b = lb0.budget;
        const linked = !!lb0.stmtActual;
        // the budget with the month in, shown and built on the latest T12 (every line accepted)
        const lb1 = linked ? await loadBudget(id, { extraActual: mst, latest: true }) : null;
        const t0 = t12Of(lb0), t1 = t12Of(lb1);
        // the property's T12 and the month a year earlier, from the first budget that has one
        if (!row.t12 && t0 && t1) {
          row.t12 = { before: t0, after: t1 };
          const e = lb0.t12End;
          if (e && lb0.actualCal && (e.year * 12 + e.month - 1) - 11 === key - 12) {
            const ru = rollup(new Map(Object.entries(lb0.actualCal)));
            const m = (gl: string) => r2((ru.get(gl) || zero12())[p.calMonth - 1] || 0);
            row.yearAgo = { label: `${MON[p.calMonth - 1]} ${p.calYear - 1}`, income: m('5500'), expense: m('7279'), noi: m('7280') };
          }
        }
        const gaps = lb1 ? lb1.t12Missing || [] : [];
        const now = kOf(lb0, lb0.lines);
        const B = lb1 ? buildLines(lb1, lb1.budget.inputs, lb1.lines).lines : null;
        const rv = B ? t12ReviewRows(lb0.lines, buildLines(lb0, lb0.budget.inputs, lb0.lines).lines, B, linesCalOf(lb0), lb1!.actualCal) : null;
        const own = rv ? rv.rows.filter((r) => !r.follows).length : 0;
        row.budgets.push({ id, year: b.year, label: b.label, status: b.status || 'draft', linked, gaps,
          shownNow: lb0.t12Basis?.used || null, linesOn: lb0.calc?.prior?.through || lb0.t12Basis?.used || null, t12After: lb1?.t12Basis?.used || null,
          waiting: ((b.inputs?.t12Review?.rows || []) as any[]).filter((r) => !r.follows).length,
          now, after: lb1 && B ? kOf(lb1, B) : null, lines: own, follows: rv ? rv.rows.length - own : 0, kept: rv ? rv.kept : [],
          pick: linked && !gaps.length && own > 0 && Number(b.year) > p.calYear && !['submitted', 'approved', 'posted'].includes(b.status) });
      }
      row.action = row.budgets.some((b: any) => b.pick) ? 'apply' : 'import';
    }
    out.push(row);
  }
  return { label: p.label, period: p.period, book: p.book, calYear: p.calYear, calMonth: p.calMonth, properties: out };
}

/* THE T12 REVIEW ON A BUDGET (Troy 2026-12-02: "review similar to the import function … flags each line in the budget
   that changes for review and apply"). Held in inputs.t12Review while the budget's lines are built on an earlier T12
   than the one it shows (Import, no recalculation; Apply from a month drop holds it straight away). The rows:
   t12ReviewRows between the lines as they are built now and as they would be on the T12 shown. Per GL: Accept = the
   GL's line is built on the T12 shown from now on (inputs.t12GlThrough — still its own formula, not a typed number);
   Flag = held to decide later; Deny = the line stays on the T12 it has. Rows that `follow` (fees, % lines, chains) take
   no decision: they move with what is accepted. Rebuilding the review (Refresh) keeps flags and denials.
   SMALL LINES MOVE BY THEMSELVES (Troy 2026-12-02: "the items under $1K skipped on review should just be moved to New
   T12 by default"): a line whose year changes by $1,000 or less and whose own T12 moved goes onto the T12 shown straight
   away (inputs.t12GlThrough, a save point first), unless it was put on the prior T12 by hand (denied in the review, or
   the row menu / section: inputs.t12GlPrior). Listed under the review as moved; each can go back from its row menu. */
export async function t12ReviewBuild(id: number, label: string | null, user: string) {
  let lb = await loadBudget(id);
  if (!lb) return null;
  const prev = lb.budget.inputs?.t12Review;
  let inputs: any = { ...lb.budget.inputs };
  if (!lb.calc?.prior) {   // the lines are on the T12 shown: nothing to review
    if (prev) { delete inputs.t12Review; await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]); }
    return null;
  }
  const keepPrior = new Set<string>([...(prev?.denied || []), ...(inputs.t12GlPrior || [])].map(String));
  const reviewRows = async (b: LoadedBudget) => {
    const all = (await loadBudget(id, { calcShown: true }))!;
    return t12ReviewRows(b.lines, buildLines(b, b.budget.inputs, b.lines).lines, buildLines(all, all.budget.inputs, all.lines).lines, linesCalOf(b), b.actualCal);
  };
  let r = await reviewRows(lb);
  const onPrior = new Set(priorGlsOf(lb));
  const moveSmall = lb.t12Basis?.used ? r.small.filter((x) => !x.follows && !keepPrior.has(x.gl) && onPrior.has(x.gl)) : [];
  let smallMoved: { gl: string; change: number }[] = [];
  if (moveSmall.length) {
    await captureSnapshot(lb, `Before T12 small lines (${String(label || prev?.label || '').slice(0, 30)})`, user);
    inputs.t12GlThrough = { ...(inputs.t12GlThrough || {}), ...Object.fromEntries(moveSmall.map((x) => [x.gl, lb!.t12Basis!.used])) };
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
    const lb2 = (await loadBudget(id))!;
    await saveLines(id, buildLines(lb2, lb2.budget.inputs, lb2.lines).lines, true);
    smallMoved = moveSmall.map((x) => ({ gl: x.gl, change: x.change }));
    logChange(user, 'T12 small lines to the new T12', { to: lb.t12Basis?.used, gls: smallMoved.map((x) => x.gl) }, id);
    lb = (await loadBudget(id))!;
    inputs = { ...lb.budget.inputs };
    if (!lb.calc?.prior) {   // every line is on the T12 shown now
      if (inputs.t12Review) { delete inputs.t12Review; await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]); }
      return { rows: [], kept: [], small: [], smallMoved };
    }
    r = await reviewRows(lb);
  }
  const denied = new Set<string>((prev?.denied || []).map(String));
  const flagged = new Set<string>(((prev?.rows || []) as any[]).filter((x) => x.status === 'flagged').map((x) => String(x.gl)));
  let rows = r.rows.filter((x) => !denied.has(x.gl)).map((x) => ({ ...x, status: flagged.has(x.gl) ? 'flagged' : 'pending' }));
  if (!rows.some((x) => !x.follows)) rows = [];
  const ref = lb.refs.find((x) => x.key === 'actual');
  const review = { label: label || prev?.label || `T12 to ${lb.t12Basis?.used || ''}`, from: lb.calc.prior!.through, fromPeriod: lb.calc.prior!.period,
    to: lb.t12Basis?.used || null, toPeriod: ref?.period || '', at: new Date().toISOString(), by: user, rows, kept: r.kept, small: r.small,
    smallMoved: [...((prev?.smallMoved || []) as any[]).filter((x) => !smallMoved.some((y) => y.gl === x.gl) && (inputs.t12GlThrough || {})[x.gl]), ...smallMoved],
    min: T12_REVIEW_MIN, denied: [...denied] };
  if (rows.length) inputs.t12Review = review; else delete inputs.t12Review;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  logChange(user, 'T12 review held', { label: review.label, from: review.from, to: review.to, lines: rows.filter((x) => !x.follows).length, follows: rows.filter((x) => x.follows).length, kept: r.kept.length, smallMoved: smallMoved.length }, id);
  return review;
}
function t12ReviewView(lb: LoadedBudget) {
  const rv = lb.budget.inputs?.t12Review;
  if (!rv || !(rv.rows || []).length) return null;
  const start = Number(lb.budget.inputs?.startMonth) || 1;
  const rows = (rv.rows as any[]).map((r) => { const a = lb.coaMap.get(r.gl); return { ...r, name: a?.name || '', section: a?.section || '', order: a?.display_order ?? 0 }; })
    .sort((x, y) => (x.order || 0) - (y.order || 0));
  const kept = ((rv.kept || []) as any[]).map((k) => ({ ...k, name: lb.coaMap.get(k.gl)?.name || '' }));
  return { ...rv, rows, kept, start, months: monthLabels(lb.budget.year, start), closed: [...closedMonthIdx(lb)].sort((a, b) => a - b) };
}
// hold (or rebuild) the T12 review for the T12 the budget shows
router.post('/budgets/:id/t12-review/build', h(async (req, res) => {
  const id = Number(req.params.id);
  if (!(await loadBudget(id))) return res.status(404).json({ error: 'Not found' });
  const t = await t12ReviewBuild(id, null, req.session.username || '');
  const lbV = (await loadBudget(id))!;
  const view: any = budgetView(lbV);
  view.t12ReviewResult = { built: true, lines: t ? t.rows.filter((r: any) => !r.follows).length : 0,
    smallMoved: ((t as any)?.smallMoved || []).map((x: any) => ({ ...x, name: lbV.coaMap.get(x.gl)?.name || '' })) };
  res.json(view);
}));
// the decisions. body { decisions: { [gl]: 'accept' | 'flag' | 'deny' } }
router.post('/budgets/:id/t12-review', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const rv = lb.budget.inputs?.t12Review;
  if (!rv) return res.status(400).json({ error: 'No T12 review waiting on this budget' });
  const dec: Record<string, string> = req.body?.decisions || {};
  const user = req.session.username || '';
  const own = (rv.rows as any[]).filter((r) => !r.follows);
  const acc = own.filter((r) => dec[r.gl] === 'accept').map((r) => String(r.gl));
  const den = own.filter((r) => dec[r.gl] === 'deny').map((r) => String(r.gl));
  if (acc.length) await captureSnapshot(lb, `Before T12 review (${String(rv.label || '').slice(0, 30)})`, user);
  const inputs: any = { ...lb.budget.inputs };
  if (acc.length && rv.to) inputs.t12GlThrough = { ...(inputs.t12GlThrough || {}), ...Object.fromEntries(acc.map((g) => [g, rv.to])) };
  // a line denied here stays on the prior T12 for good: remembered past the review (the small-line default leaves it)
  { const pr = new Set<string>((inputs.t12GlPrior || []).map(String)); for (const g of den) pr.add(g); for (const g of acc) pr.delete(g); if (pr.size) inputs.t12GlPrior = [...pr]; else delete inputs.t12GlPrior; }
  const rest = (rv.rows as any[]).filter((r) => r.follows || (!acc.includes(r.gl) && !den.includes(r.gl)))
    .map((r) => (dec[r.gl] === 'flag' ? { ...r, status: 'flagged' } : r));
  if (rest.some((r) => !r.follows)) inputs.t12Review = { ...rv, rows: rest, denied: [...new Set([...(rv.denied || []), ...den])] };
  else delete inputs.t12Review;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  // lines that moved without being accepted: formulas figured from the accepted lines (a fee, a % line, a chain) — said
  let alsoMoved: string[] = [];
  if (acc.length) {
    const lb2 = (await loadBudget(id))!;
    const built = buildLines(lb2, lb2.budget.inputs, lb2.lines).lines;
    const was = new Map(lb.lines.map((l) => [l.gl_code, l.months.map((v) => Number(v) || 0)]));
    alsoMoved = built.filter((l) => !acc.includes(l.gl_code) && l.months.some((v, i) => Math.abs((Number(v) || 0) - ((was.get(l.gl_code) || [])[i] || 0)) >= 0.5)).map((l) => l.gl_code);
    await saveLines(id, built, true);
  }
  const flagged = rest.filter((r) => !r.follows && r.status === 'flagged').length;
  logChange(user, 'T12 review decisions', { label: rv.label, to: rv.to, accepted: acc, denied: den, flagged, alsoMoved }, id);
  const view: any = budgetView((await loadBudget(id))!);
  view.t12ReviewResult = { decided: true, accepted: acc.length, denied: den.length, flagged, pending: rest.filter((r) => !r.follows && r.status !== 'flagged').length,
    alsoMoved: alsoMoved.map((gl) => ({ gl, name: lb.coaMap.get(gl)?.name || '' })) };
  res.json(view);
}));
/* ONE GL'S T12 BASIS (Troy 2026-12-02: "I want it on each GL for selection"): while the lines are built on an earlier T12
   than the one shown, each GL picks its own — 'new' = built on the T12 shown (inputs.t12GlThrough, as Accept in the T12
   review), 'prior' = built on the lines' T12 (as Deny: the review leaves it out). Either way back and forth, from the
   line's row menu. Only the GL picked (and what is figured from it, e.g. the fee — reported) moves. body { gl, basis }.
   A WHOLE SECTION AT ONCE (Troy 2026-12-02: "I need to be able to quickly apply New T12 to entire sections"): body
   { gls: [...], basis, section } from the section header; a save point first. A GL put on the prior T12 is remembered
   (inputs.t12GlPrior) so the review's small-line default leaves it there. */
export async function setT12Basis(id: number, glsIn: string[], basis: string, section: string | null, user: string):
  Promise<{ error: string; status: number } | { gls: string[]; changed: string[]; alsoMoved: string[]; lb: LoadedBudget }> {
  const lb = await loadBudget(id);
  if (!lb) return { error: 'Not found', status: 404 };
  const gls: string[] = [...new Set(glsIn.map((g) => String(g || '')).filter(Boolean))];
  if (!lb.calc?.prior) return { error: 'Every line is already built on the T12 shown', status: 400 };
  if (!gls.length) return { error: 'gl or gls required', status: 400 };
  const bad = gls.find((g) => !lb.coaMap.get(g));
  if (bad) return { error: `Unknown GL ${bad}`, status: 400 };
  if (basis !== 'new' && basis !== 'prior') return { error: 'basis must be new or prior', status: 400 };
  const shown = lb.t12Basis?.used || null;
  if (basis === 'new' && !shown) return { error: 'No T12 shown', status: 400 };
  if (gls.length > 1) await captureSnapshot(lb, `Before ${section ? `${section.replace(/_/g, ' ')} ` : ''}on the ${basis} T12`, user);
  const inputs: any = { ...lb.budget.inputs };
  const thr: Record<string, string> = { ...(inputs.t12GlThrough || {}) };
  const prior = new Set<string>((inputs.t12GlPrior || []).map(String));
  // prior = the older T12 in play (a one-off on a base that is the T12 shown, or the base itself)
  const priorEnd = lb.calc.prior.through, baseEnd = lb.calc.through;
  for (const g of gls) {
    if (basis === 'new') { if (baseEnd === shown) delete thr[g]; else thr[g] = shown!; prior.delete(g); }
    else { if (baseEnd === priorEnd) delete thr[g]; else thr[g] = priorEnd; prior.add(g); }
  }
  if (Object.keys(thr).length) inputs.t12GlThrough = thr; else delete inputs.t12GlThrough;
  if (prior.size) inputs.t12GlPrior = [...prior]; else delete inputs.t12GlPrior;
  const rv = inputs.t12Review;
  if (rv) {
    const denied = new Set<string>((rv.denied || []).map(String));
    for (const g of gls) { if (basis === 'prior') denied.add(g); else denied.delete(g); }
    const rows = ((rv.rows || []) as any[]).filter((r) => r.follows || !gls.includes(String(r.gl)));
    const smallMoved = ((rv.smallMoved || []) as any[]).filter((x) => basis === 'new' || !gls.includes(String(x.gl)));
    if (rows.some((r) => !r.follows)) inputs.t12Review = { ...rv, rows, denied: [...denied], smallMoved }; else delete inputs.t12Review;
  }
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  const lb2 = (await loadBudget(id))!;
  const built = buildLines(lb2, lb2.budget.inputs, lb2.lines).lines;
  const was = new Map(lb.lines.map((l) => [l.gl_code, l.months.map((v) => Number(v) || 0)]));
  const moved = (l: BudgetLine) => l.months.some((v, i) => Math.abs((Number(v) || 0) - ((was.get(l.gl_code) || [])[i] || 0)) >= 0.5);
  const alsoMoved = built.filter((l) => !gls.includes(l.gl_code) && moved(l)).map((l) => l.gl_code);
  const changed = built.filter((l) => gls.includes(l.gl_code) && moved(l)).map((l) => l.gl_code);
  await saveLines(id, built, true);
  logChange(user, gls.length > 1 ? `T12 basis for ${section ? section.replace(/_/g, ' ') : `${gls.length} GLs`}` : `T12 basis for ${gls[0]}`, { gl: gls.length === 1 ? gls[0] : undefined, gls: gls.length > 1 ? gls : undefined, basis, to: basis === 'new' ? shown : lb.calc.prior.through, alsoMoved }, id);
  return { gls, changed, alsoMoved, lb };
}
router.post('/budgets/:id/t12-gl', h(async (req, res) => {
  const id = Number(req.params.id);
  const r = await setT12Basis(id, Array.isArray(req.body?.gls) ? req.body.gls : [req.body?.gl], req.body?.basis,
    req.body?.section ? String(req.body.section) : null, req.session.username || '');
  if ('error' in r) return res.status(r.status).json({ error: r.error });
  const view: any = budgetView((await loadBudget(id))!);
  view.t12GlResult = { gl: r.gls[0], gls: r.gls, basis: req.body?.basis, changed: r.changed.length, alsoMoved: r.alsoMoved.map((g) => ({ gl: g, name: r.lb.coaMap.get(g)?.name || '' })) };
  res.json(view);
}));
/* EVERY LINE ON THE NEW T12 (Troy 2026-12-03: "setting all to New T12 should SET ALL to new T12, not just flagged items"):
   the review's All on new T12 puts the whole budget on the T12 shown — the listed lines, the small ones left on the prior
   T12, everything held back — as the T12 end picker does (t12CalcThrough, t12GlThrough, t12GlPrior and the review let
   go), a save point first. Hard codes, flat fees and corporate rates keep their numbers as in any rebuild. */
export async function t12AllNew(id: number, user: string): Promise<{ error: string; status: number } | { to: string | null; moved: string[] }> {
  const lb = await loadBudget(id);
  if (!lb) return { error: 'Not found', status: 404 };
  if (!lb.calc?.prior) return { error: 'Every line is already built on the T12 shown', status: 400 };
  await captureSnapshot(lb, `Before every line on the T12 to ${lb.t12Basis?.used || ''}`, user);
  const inputs: any = { ...lb.budget.inputs };
  for (const k of ['t12CalcThrough', 't12GlThrough', 't12GlPrior', 't12Review']) delete inputs[k];
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  const lb2 = (await loadBudget(id))!;
  const built = buildLines(lb2, lb2.budget.inputs, lb2.lines).lines;
  const was = new Map(lb.lines.map((l) => [l.gl_code, l.months.map((v) => Number(v) || 0)]));
  const moved = built.filter((l) => l.months.some((v, i) => Math.abs((Number(v) || 0) - ((was.get(l.gl_code) || [])[i] || 0)) >= 0.5)).map((l) => l.gl_code);
  await saveLines(id, built, true);
  logChange(user, 'T12 review: every line on the new T12', { from: lb.calc.prior.through, to: lb.t12Basis?.used, moved }, id);
  return { to: lb.t12Basis?.used || null, moved };
}
router.post('/budgets/:id/t12-review/all-new', h(async (req, res) => {
  const id = Number(req.params.id);
  const r = await t12AllNew(id, req.session.username || '');
  if ('error' in r) return res.status(r.status).json({ error: r.error });
  const view: any = budgetView((await loadBudget(id))!);
  view.t12AllResult = { to: r.to, moved: r.moved.length };
  res.json(view);
}));
// put the review away: the lines stay on the T12 they have (rebuild it from the T12 line in Data sources)
router.delete('/budgets/:id/t12-review', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const inputs: any = { ...lb.budget.inputs };
  delete inputs.t12Review;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  logChange(req.session.username || '', 'T12 review put away', {}, id);
  res.json(budgetView((await loadBudget(id))!));
}));

/* STORED MONTH-ACTUALS REVIEWS (uploads kind month_actuals_review: { period, comparison, review, actions, ticks, computedAt }).
   Kept until carried out (held properties stay) or discarded; the choices are saved as they change. An older Hold
   (kind month_actuals_hold, before reviews were kept) is turned into a review the first time it is opened. */
const monthPeriod = (p: { calYear: number; calMonth: number }) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.calMonth - 1]} ${p.calYear}`;
function reviewDefaults(review: any): { actions: Record<string, string>; ticks: number[] } {
  return {
    actions: Object.fromEntries((review.properties || []).map((x: any) => [x.code, x.action || 'skip'])),
    ticks: (review.properties || []).flatMap((x: any) => (x.budgets || []).filter((b: any) => b.pick).map((b: any) => b.id)),
  };
}
async function reviewResponse(id: number) {
  const r = (await query(`select id, kind, filename, uploaded_at, uploaded_by, payload from uploads where id=$1 and kind in ('month_actuals_review','month_actuals_hold')`, [id])).rows[0];
  if (!r) return null;
  let pl = r.payload;
  if (r.kind === 'month_actuals_hold') {
    const review = await monthActualsPreview(pl.comparison, pl.codes || []);
    pl = { period: pl.period || monthPeriod(pl.comparison), comparison: pl.comparison, review, actions: Object.fromEntries((pl.codes || []).map((c: string) => [c, 'hold'])), ticks: reviewDefaults(review).ticks, computedAt: new Date().toISOString() };
    await query(`update uploads set kind='month_actuals_review', payload=$2 where id=$1`, [id, JSON.stringify(pl)]);
  }
  return { kind: 'month_actuals', reviewId: r.id, filename: r.filename, by: r.uploaded_by, at: r.uploaded_at, month: pl.review, actions: pl.actions || {}, ticks: pl.ticks || [], computedAt: pl.computedAt || r.uploaded_at };
}
router.get('/month-actuals/reviews', h(async (_req, res) => {
  const rows = (await query(`select id, kind, filename, uploaded_at, uploaded_by, payload->>'period' as period, payload->>'computedAt' as computed,
      coalesce(payload->'actions', '{}'::jsonb) as actions, coalesce(payload->'codes', '[]'::jsonb) as codes
    from uploads where kind in ('month_actuals_review','month_actuals_hold') order by uploaded_at desc`)).rows;
  res.json({ reviews: rows.map((r: any) => {
    const acts: Record<string, string> = r.kind === 'month_actuals_hold' ? Object.fromEntries((r.codes || []).map((c: string) => [c, 'hold'])) : r.actions || {};
    const codes = Object.keys(acts);
    return { id: r.id, filename: r.filename, period: r.period, at: r.uploaded_at, by: r.uploaded_by, computedAt: r.computed || r.uploaded_at,
      properties: codes.length, held: codes.filter((c) => acts[c] === 'hold') };
  }) });
}));
router.get('/month-actuals/reviews/:id', h(async (req, res) => {
  const out = await reviewResponse(Number(req.params.id));
  if (!out) return res.status(404).json({ error: 'That review is gone (carried out or discarded) — drop the file again' });
  res.json(out);
}));
// the choices, saved as they change
router.put('/month-actuals/reviews/:id', h(async (req, res) => {
  const ok = new Set(['apply', 'import', 'hold', 'skip']);
  const actions = Object.fromEntries(Object.entries((req.body?.actions || {}) as Record<string, string>).filter(([, v]) => ok.has(String(v))).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  const ticks = ((req.body?.ticks || []) as any[]).map(Number).filter(Boolean);
  const r = await query(`update uploads set payload = payload || $2::jsonb where id=$1 and kind='month_actuals_review' returning id`, [Number(req.params.id), JSON.stringify({ actions, ticks })]);
  if (!r.rowCount) return res.status(404).json({ error: 'That review is gone' });
  res.json({ ok: true });
}));
// recompute against the budgets as they are now (they may have changed since the drop); the choices are kept
router.post('/month-actuals/reviews/:id/refresh', h(async (req, res) => {
  const r = (await query(`select id, payload from uploads where id=$1 and kind='month_actuals_review'`, [Number(req.params.id)])).rows[0];
  if (!r) return res.status(404).json({ error: 'That review is gone' });
  const codes = (r.payload.review?.properties || []).map((x: any) => x.code);
  const review = await monthActualsPreview(r.payload.comparison, codes);
  const ids = new Set(review.properties.flatMap((x: any) => (x.budgets || []).map((b: any) => b.id)));
  const ticks = (r.payload.ticks || []).filter((b: number) => ids.has(b));
  await query('update uploads set payload=$2 where id=$1', [r.id, JSON.stringify({ ...r.payload, review, ticks, computedAt: new Date().toISOString() })]);
  res.json(await reviewResponse(r.id));
}));
router.delete('/month-actuals/reviews/:id', h(async (req, res) => {
  await query(`delete from uploads where id=$1 and kind in ('month_actuals_review','month_actuals_hold')`, [Number(req.params.id)]);
  logChange(req.session.username || '', 'discard month actuals review', { id: Number(req.params.id) });
  res.json({ ok: true });
}));

interface T12Basis { through: string | null; used: string | null; latest: string; ends: { ym: string; period: string; latest: boolean; missing: number }[];
  /** the lines' own basis when behind `used` (Import, no recalculation), the GLs moved past it, its window */
  calc?: string | null; calcGls?: number; calcPeriod?: string;
  /** the base T12 the lines are built on when behind `used` (Values on); GLs off it are one-offs */
  base?: string;
  /** the GLs whose line is on the older T12 (`calc`): budgetView */
  onPrior?: string[];
  /** each GL's trailing-12 on the prior window (`calc`), whichever T12 its line is on: the grid's second growth column,
      a reference point beside the T12 shown (Troy 2026-12-02: "The basis is now Nov T12 in the comparison, so it is the
      one that matters. Oct T12 is a reference point"), and the PRIOR T12 chip */
  priorByGl?: Record<string, number>;
  /** the CY budget compared against: the year the T12 ends in (found = a statement for it is on file) */
  budgetFy?: { year: number; found: boolean; label: string } }
/* The trailing-12 composed over every actual statement on file for the property. Precedence where two cover a month:
   a month dropped in from a one-month Property Comparison (data.source 'month', newest first — the published month
   REPLACES what any statement had for it, Troy 2026-12-02), then the budget's linked statement, then the others newest first. */
async function composeT12(propertyCode: string, preferredId: number | null, preferred: StmtData, excludeStartup?: number, back = 0, through: number | null = null, extra: StmtData | null = null) {
  const others = (await query(`select id, data from stmt_snapshots where property_code=$1 and kind='actual' and id <> coalesce($2, -1) order by created_at desc`, [propertyCode, preferredId])).rows;
  const isMonth = (d: any) => d?.source === 'month';
  const list = [...(extra ? [extra] : []), ...others.filter((r: any) => isMonth(r.data)).map((r: any) => r.data as StmtData), preferred, ...others.filter((r: any) => !isMonth(r.data)).map((r: any) => r.data as StmtData)];
  return trailing12(list, { ...(excludeStartup != null ? { excludeStartup: Number(excludeStartup) } : {}), back, through });
}

/** The actuals + budget statements parsed out of a Yardi template's PriorFinancials (same upload). */
async function stmtsForTemplate(templateId: number): Promise<{ pyStmtId: number | null; cyBudgetStmtId: number | null }> {
  const t = (await query('select upload_id, property_code from template_snapshots where id=$1', [templateId])).rows[0];
  if (!t) return { pyStmtId: null, cyBudgetStmtId: null };
  const rows = (await query('select id, kind from stmt_snapshots where upload_id=$1 and property_code=$2 order by id', [t.upload_id, t.property_code])).rows;
  return { pyStmtId: rows.find((r) => r.kind === 'actual')?.id ?? null, cyBudgetStmtId: rows.find((r) => r.kind === 'budget')?.id ?? null };
}

router.post('/budgets', h(async (req, res) => {
  let { propertyCode, year, label, uwSnapshotId, compSetId, rentSnapshotId, t12SnapshotId, payrollModelId, budgetType, pyStmtId, cyBudgetStmtId, templateId, formulaSet } = req.body || {};
  if (!propertyCode || !year) return res.status(400).json({ error: 'propertyCode and year are required' });
  // the Yardi template carries its own trailing-12 + current-year budget — fill
  // those in from the template unless the caller pointed at other statements
  if (budgetType === 'annual' && templateId && (!pyStmtId || !cyBudgetStmtId)) {
    const sib = await stmtsForTemplate(Number(templateId));
    pyStmtId = pyStmtId || sib.pyStmtId; cyBudgetStmtId = cyBudgetStmtId || sib.cyBudgetStmtId;
  }
  const prop = (await query('select * from properties where code=$1', [propertyCode])).rows[0];
  if (!prop) return res.status(400).json({ error: `Unknown property ${propertyCode}` });
  const annual = budgetType === 'annual';

  let uw: UwSnapshotData | null = null;
  if (!annual && uwSnapshotId) uw = ((await query('select data from uw_snapshots where id=$1', [uwSnapshotId])).rows[0]?.data as UwSnapshotData) || null;
  let rent: { marketMonthly: number; inPlaceMonthly: number; gapMonthly?: number } | null = null;
  if (rentSnapshotId) {
    const r = (await query('select data from rent_snapshots where id=$1', [rentSnapshotId])).rows[0];
    if (r) {
      rent = { marketMonthly: Number(r.data.marketMonthly) || 0, inPlaceMonthly: Number(r.data.inPlaceMonthly) || 0 };
      // unit-level roll: the loss to lease is the occupied units' market − rent
      const ls: any[] = Array.isArray(r.data.leases) ? r.data.leases : [];
      if (ls.length) rent.gapMonthly = r2(ls.reduce((a, l) => a + (Number(l.m) || 0) - (Number(l.r) || 0), 0));
    }
  }

  let inputs: BudgetInputs;
  if (annual) {
    // defaults from the property's own trailing-12 + the Yardi template (when linked)
    const coa = await loadCoa();
    const sa = pyStmtId ? (await query('select data from stmt_snapshots where id=$1', [pyStmtId])).rows[0]?.data as StmtData | undefined : undefined;
    const tpl = templateId ? (await query('select data from template_snapshots where id=$1', [templateId])).rows[0]?.data as TemplateData | undefined : undefined;
    const t12 = sa ? await composeT12(propertyCode, Number(pyStmtId), sa) : null;
    inputs = defaultAnnualInputs(Number(year), Number(prop.units) || tpl?.units || 0, t12?.cal || null, rent, coa, tpl || null, t12 ? t12.lastMonth : tpl?.lastActual?.month, allocOutFor(undefined, propertyCode));
    // the formula set the user PICKED for this budget (never a silent default)
    if (formulaSet != null && formulaSet !== '') inputs = await withFormulaSet(inputs, formulaSet);
  } else inputs = uw
    ? { ...defaultInputs(Number(year), uw, rent), units: uw.units || prop.units }
    : {
        year: Number(year), units: prop.units, capital: 0, loan: 0, rate: 0.06, startMonth: 1,
        gpr: { baseMonthly: rent ? rent.marketMonthly : 0, growthPct: zero12() },
        ltl: { startMonthly: rent ? -Math.max(0, r2(rent.marketMonthly - rent.inPlaceMonthly)) : 0, targetPct: 0.02, rampMonths: 12 },
        vacancyPct: Array(12).fill(0.05) as Months,
        concessionPct: 0.005, rentalLossPct: 0.07, mgmtPct: 0.04, uwAbs: {},
      };

  const id = (await query(
    `insert into budgets(property_code, year, label, budget_type, inputs, uw_snapshot_id, comp_set_id, rent_snapshot_id, t12_snapshot_id, payroll_model_id, created_by,
                         py_stmt_id, cy_budget_stmt_id, template_id)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [propertyCode, year, label || `${propertyCode} ${year} ${annual ? 'Annual ' : ''}Budget`, annual ? 'annual' : 'new_acq', JSON.stringify(inputs),
     annual ? null : (uwSnapshotId || null), compSetId || null, rentSnapshotId || null, annual ? null : (t12SnapshotId || null), payrollModelId || null, req.session.username || '',
     annual ? (pyStmtId || null) : null, annual ? (cyBudgetStmtId || null) : null, annual ? (templateId || null) : null]
  )).rows[0].id;

  const lb = await loadBudget(id);
  const built = buildLines(lb!, inputs);
  await saveLines(id, built.lines, true);
  logChange(req.session.username || '', 'create budget', { id, propertyCode, year });
  // the saved review workbook goes straight in for this site (Troy 2026-11-13)
  if (annual) { try { await autoApplyReview(id, req.session.username || ''); } catch (e) { console.error('review auto-apply', e); } }
  res.json(budgetView((await loadBudget(id))!));
}));

router.get('/budgets/:id', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  res.json(budgetView(lb));
}));

router.put('/budgets/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  let { inputs, label, status: st, rentSnapshotId, uwSnapshotId, compSetId, t12SnapshotId, payrollModelId, pyStmtId, cyBudgetStmtId, templateId } = req.body || {};
  // re-pointing at a template also re-points at the statements it carries (unless given explicitly)
  if (templateId && (pyStmtId === undefined || cyBudgetStmtId === undefined)) {
    const sib = await stmtsForTemplate(Number(templateId));
    if (pyStmtId === undefined && sib.pyStmtId) pyStmtId = sib.pyStmtId;
    if (cyBudgetStmtId === undefined && sib.cyBudgetStmtId) cyBudgetStmtId = sib.cyBudgetStmtId;
  }
  // a budget's workflow status (Troy 2026-12-01: a status indicator on the Summary)
  if (st != null && !BUDGET_STATUSES.includes(st)) return res.status(400).json({ error: `Unknown status "${st}"` });
  if (st != null && st !== lb.budget.status) logChange(req.session.username || '', 'budget status', { from: lb.budget.status, to: st }, id);
  if (label != null || st != null) {
    await query('update budgets set label=coalesce($2,label), status=coalesce($3,status), updated_at=now() where id=$1', [id, label ?? null, st ?? null]);
  }
  if (pyStmtId !== undefined || cyBudgetStmtId !== undefined || templateId !== undefined) {
    await query(
      `update budgets set
         py_stmt_id        = case when $2::boolean then $3::int else py_stmt_id end,
         cy_budget_stmt_id = case when $4::boolean then $5::int else cy_budget_stmt_id end,
         template_id       = case when $6::boolean then $7::int else template_id end,
         updated_at = now()
       where id=$1`,
      [id, pyStmtId !== undefined, pyStmtId ?? null, cyBudgetStmtId !== undefined, cyBudgetStmtId ?? null, templateId !== undefined, templateId ?? null]
    );
    logChange(req.session.username || '', 'relink annual data', { id });
  }
  // relink data snapshots (then regenerate below — pass inputs:{} to just relink+regen)
  if (rentSnapshotId !== undefined || uwSnapshotId !== undefined || compSetId !== undefined || t12SnapshotId !== undefined || payrollModelId !== undefined) {
    await query(
      `update budgets set
         rent_snapshot_id = case when $2::boolean then $3::int else rent_snapshot_id end,
         uw_snapshot_id   = case when $4::boolean then $5::int else uw_snapshot_id end,
         comp_set_id      = case when $6::boolean then $7::int else comp_set_id end,
         t12_snapshot_id  = case when $8::boolean then $9::int else t12_snapshot_id end,
         payroll_model_id = case when $10::boolean then $11::int else payroll_model_id end,
         updated_at = now()
       where id=$1`,
      [id, rentSnapshotId !== undefined, rentSnapshotId ?? null, uwSnapshotId !== undefined, uwSnapshotId ?? null,
       compSetId !== undefined, compSetId ?? null, t12SnapshotId !== undefined, t12SnapshotId ?? null,
       payrollModelId !== undefined, payrollModelId ?? null]
    );
    logChange(req.session.username || '', 'relink budget snapshots', { id });
  }
  if (inputs && Array.isArray((inputs as any).contracts)) {
    // the per-budget Contracts dialog saves the property's list for this year into the register (Troy 2026-11-17)
    const b0 = (await query('select property_code, year from budgets where id=$1', [id])).rows[0];
    if (b0) await syncContractList(String(b0.property_code), Number(b0.year), (inputs as any).contracts, req.session.username || '', 'ui');
    delete (inputs as any).contracts;
    await recalcContractBudgets([{ property: String(b0?.property_code || ''), year: Number(b0?.year) }], id);
  }
  if (inputs) {
    const lb1 = (await loadBudget(id))!;   // reload — snapshots may have been relinked above
    const merged: BudgetInputs = { ...lb1.budget.inputs, ...inputs };
    /* A FORMULA PICKED ON A ROW TAKES THAT LINE OFF THE PLAN (Troy 2026-11-13: "Adjusting CWND formulas is basically
       impossible"). On a budget run off the acquisition plan, every GL whose row shape or row % changed, and every line
       under a section whose % changed, joins inputs.offPlan, so the edit shows; clearing the row choice puts it back.
       A formula SET is applied elsewhere and never lands here, so its copied %s do not pull lines off the plan. */
    if (acqPlanOn(lb1.budget.inputs, lb1.y1Plan) && inputs.baseline && !Array.isArray((inputs as any).offPlan)) {
      const ob: any = lb1.budget.inputs?.baseline || {}, nb: any = merged.baseline || {};
      const off = new Set<string>(((lb1.budget.inputs as any)?.offPlan || []).map(String));
      const changed = (k: string) => { const a = ob[k] || {}, z = nb[k] || {}; return [...new Set([...Object.keys(a), ...Object.keys(z)])].filter((gl) => JSON.stringify(a[gl]) !== JSON.stringify(z[gl])); };
      for (const gl of [...changed('glShape'), ...changed('glGrowth')]) {
        if ((nb.glShape || {})[gl] != null || (nb.glGrowth || {})[gl] != null) off.add(gl);
        else off.delete(gl);
      }
      for (const sec of changed('secGrowth')) {
        const gls = lb1.coa.filter((c) => c.kind === 'detail' && String(c.section) === sec).map((c) => c.code);
        const setNow = (nb.secGrowth || {})[sec] != null;
        for (const gl of gls) {
          const ln = lb1.lines.find((l) => l.gl_code === gl);
          if (!ln || ln.override || (ln.driver as any)?.method === 'contract') continue;
          if (setNow) off.add(gl); else if ((nb.glShape || {})[gl] == null && (nb.glGrowth || {})[gl] == null) off.delete(gl);
        }
      }
      (merged as any).offPlan = [...off].sort();
    }
    // SMALL T12 LINES (Troy 2026-11-23): a line newly picked to zero or move is released from any hand-typed value, so
    // the pick shows (the dialog says so before it is ticked). Lines already picked, and every other line, are left alone.
    if (inputs.smallT12 !== undefined) {
      const was = (lb1.budget.inputs as any)?.smallT12 || {};
      const fresh = Object.keys(merged.smallT12 || {}).filter((gl) => !was[gl]);
      if (fresh.length) {
        await query(`update budget_lines set override=false, driver='{"method":"manual"}'::jsonb where budget_id=$1 and gl_code = any($2::text[]) and override`, [id, fresh]);
      }
    }
    /* THE T12 PICKS ALONE NEVER RECALCULATE (Troy 2026-12-04: "all labels default to Nov T12, and it should not be forcing a
       recalc when changed"): Values on / Compared to re-store each GL's T12 on the new base (rebasedInputs) and save; the
       lines stay exactly as they are. Only the whole-basis picker (recalc: true) rebuilds. */
    const T12_KEYS = ['t12Through', 't12CalcThrough', 't12GlThrough', 't12GlPrior', 't12Review'];
    if (req.body?.recalc !== true && lb1.annual && Object.keys(inputs).length && Object.keys(inputs).every((k) => T12_KEYS.includes(k))) {
      const base = 't12CalcThrough' in inputs ? ((inputs as any).t12CalcThrough || null) : (lb1.budget.inputs?.t12CalcThrough || null);
      const keep: any = { ...merged };
      // the picks are worked out here, never wiped by the request
      keep.t12GlThrough = lb1.budget.inputs?.t12GlThrough; keep.t12GlPrior = lb1.budget.inputs?.t12GlPrior; keep.t12Review = lb1.budget.inputs?.t12Review;
      const next = rebasedInputs(lb1, keep, base);
      for (const k of ['t12GlPrior', 't12Review']) if (next[k as keyof BudgetInputs] == null) delete (next as any)[k];
      await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(next)]);
      logChange(req.session.username || '', 'T12 basis (no recalculation)', { id, values: next.t12CalcThrough || 'shown', compared: (next as any).t12Through || 'latest', oneOffs: Object.keys(next.t12GlThrough || {}).length });
      return res.json(budgetView((await loadBudget(id))!));
    }
    // save the inputs FIRST and load again: some inputs change what is loaded (the start-up
    // months left out of the trailing-12), so the build must see the data as those inputs give it
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(merged)]);
    const lb2 = (await loadBudget(id))!;
    const built = buildLines(lb2, merged, lb2.lines);
    await saveLines(id, built.lines, true);
    logChange(req.session.username || '', 'update budget inputs', { id });
  }
  res.json(budgetView((await loadBudget(id))!));
}));

/* LINE NOTES FROM A PASTED BREAKDOWN BY GL (Troy 2026-12-04: "make sure you have a solid way to inject those notes in
   for when I send the breakdown by GL"; "Notes only: never change amounts, including lines edited on the page. If the
   line amount != the sum of its items, add 'Line $X vs items $Y' to the note. Preview before applying.").
   `text` is read by parseNoteBreakdown (shared/domain.ts). Without `apply` it is a preview: each GL's account, the line's
   year as shown, the items' amount, the note now and the note it would take, grouped by property (a row with a property
   code goes to that property's budget of this year and type). With `apply: true` only the ticked rows (`picks`,
   "budgetId:gl") are written, and only budget_lines.note: no month, formula or lock moves; each budget written gets a
   save point first. */
/* one paste or file of notes: read it, find each property's budget (`anchor`'s own rows and rows with no property go to
   the anchor; another property's rows to its budget of `year` and `type`, the latest edited), and either describe what
   each row would do or write the picked rows' notes. Shared by a budget's ⤓ Paste and the Data page's drop. */
async function lineNotesRun(req: Request, text: string, anchor: LoadedBudget | null, year: number, type: string):
  Promise<{ status: number; body: any; written?: { property: string; budgetId: number; n: number }[] }> {
  if (text.length > 500000) return { status: 400, body: { error: 'That paste is too long' } };
  const names: Record<string, string> = {};
  if (anchor) for (const [code, a] of anchor.coaMap) names[code] = a.name;
  else for (const r of (await query('select code, name from gl_accounts')).rows) names[r.code] = r.name;
  const { rows, skipped } = parseNoteBreakdown(text, names);
  const here = anchor ? String(anchor.budget.property_code).toLowerCase() : '';
  const props = [...new Set(rows.map((r) => r.property || here))];
  const others = props.filter((p) => p && p !== here);
  const budgetOf = new Map<string, number>(anchor ? [[here, anchor.budget.id]] : []);
  if (others.length) {
    const found = (await query('select id, property_code from budgets where lower(property_code) = any($1) and year=$2 and budget_type=$3 order by updated_at desc',
      [others, year, type])).rows;
    for (const f of found) { const k = String(f.property_code).toLowerCase(); if (!budgetOf.has(k)) budgetOf.set(k, Number(f.id)); }
  }
  const loaded = new Map<number, LoadedBudget>(anchor ? [[anchor.budget.id, anchor]] : []);
  for (const bid of new Set(budgetOf.values())) if (!loaded.has(bid)) { const x = await loadBudget(bid); if (x) loaded.set(bid, x); }
  const groups = props.map((p) => {
    const bid = budgetOf.get(p);
    const b = bid != null ? loaded.get(bid) : undefined;
    const prow = rows.filter((r) => (r.property || here) === p);
    if (!b) return { property: p, budgetId: null as number | null, here: false, label: '', rows: prow.map((r) => ({ ...r, account: names[r.gl] || '',
      error: p ? `No ${year} ${type === 'annual' ? 'annual ' : ''}budget for ${p.toUpperCase()}` : 'No property column: drop it on a budget\'s Note column instead' })) as any[] };
    const shown = new Map(effectiveLines(b).map((l) => [l.gl_code, l]));
    const own = new Map(b.lines.map((l) => [l.gl_code, l]));
    return { property: p, budgetId: b.budget.id as number | null, here: !!anchor && b.budget.id === anchor.budget.id, label: b.budget.label || '', rows: prow.map((r) => {
      const ac = b.coaMap.get(r.gl), ln = own.get(r.gl);
      if (!ac || !ln) return { ...r, account: ac ? ac.name : '', error: ac ? 'This budget has no line for the GL' : 'Not a GL in the chart of accounts' };
      const total = r2(sum((shown.get(r.gl) || ln).months));
      const next = noteWithCheck(r.note, total, r.amount).slice(0, 2000);
      // replaces: the line already has a different note (not just a refreshed "Line $X vs items $Y"): Troy reviews those
      const replaces = !!(ln.note || '').trim() && stripNoteCheck(ln.note).trim() !== stripNoteCheck(next).trim();
      return { ...r, account: ac.name, total, was: ln.note || '', next, same: next === (ln.note || ''), replaces,
        ...(replaces ? { combined: combineNotes(ln.note || '', next).slice(0, 2000) } : {}) };
    }) as any[] };
  }).sort((x, y) => (x.here === y.here ? x.property.localeCompare(y.property) : x.here ? -1 : 1));
  if (req.body?.apply !== true) return { status: 200, body: { groups, skipped, year } };
  // `picks`: "budgetId:gl" for each row to write; `combine`: those (of the replacing rows) that keep both notes
  const pick = new Set((Array.isArray(req.body?.picks) ? req.body.picks : []).map(String));
  const both = new Set((Array.isArray(req.body?.combine) ? req.body.combine : []).map(String));
  const plan = groups.filter((g) => g.budgetId != null)
    .map((g) => ({ g, go: g.rows.filter((r: any) => !r.error && !r.same && pick.has(`${g.budgetId}:${r.gl}`))
      .map((r: any) => ({ gl: r.gl as string, next: (r.combined && both.has(`${g.budgetId}:${r.gl}`) ? r.combined : r.next) as string })) }))
    .filter((x) => x.go.length);
  if (!plan.length) return { status: 400, body: { error: 'No note to write: nothing picked changes a note' } };
  const user = req.session.username || '';
  for (const { g, go } of plan) {
    const b = loaded.get(g.budgetId!)!;
    await captureSnapshot(b, 'Before pasting line notes', user);    // notes only, but every budget it touches can go back
    const nextOf = new Map(go.map((r) => [r.gl, r.next]));
    const before = b.lines.map((l) => ({ gl_code: l.gl_code, months: l.months, note: l.note, override: l.override, method: (l.driver as any)?.method || '' }));
    await tx(async (c) => {
      for (const r of go) await c.query('update budget_lines set note=$3 where budget_id=$1 and gl_code=$2', [g.budgetId, r.gl, r.next]);
    });
    noteLineDiffs(g.budgetId!, diffLines(before, b.lines.map((l) => ({ ...l, note: nextOf.has(l.gl_code) ? nextOf.get(l.gl_code)! : l.note }))));
  }
  const written = plan.map((x) => ({ property: x.g.property, budgetId: x.g.budgetId!, n: x.go.length }));
  logChange(user, 'paste line notes', { id: anchor ? anchor.budget.id : null, year, written }, written.map((w) => w.budgetId));
  return { status: 200, body: null, written };
}
router.post('/budgets/:id/notes', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const r = await lineNotesRun(req, String(req.body?.text || ''), lb, Number(lb.budget.year), lb.budget.budget_type);
  if (!r.written) return res.status(r.status).json(r.body);
  res.json({ ...budgetView((await loadBudget(id))!), notesWritten: r.written });
}));
/* the same from the Data page (Troy 2026-12-04: "make sure this sheet can just be dropped into one place as a CSV"): no
   budget open, so every row needs its property; they go to that property's annual budget of `year` (the file name's
   year, else the latest year with annual budgets). */
router.post('/notes', h(async (req, res) => {
  let year = Number(req.body?.year) || 0;
  if (!year) year = Number((await query(`select max(year) as y from budgets where budget_type='annual'`)).rows[0]?.y) || new Date().getFullYear();
  const r = await lineNotesRun(req, String(req.body?.text || ''), null, year, 'annual');
  if (!r.written) return res.status(r.status).json(r.body);
  res.json({ notesWritten: r.written, year });
}));

router.put('/budgets/:id/lines/:gl', h(async (req, res) => {
  const id = Number(req.params.id);
  const gl = String(req.params.gl);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const { months, note, override, driver, importFill, importScale } = req.body || {};
  let existing = lb.lines.find((l) => l.gl_code === gl);
  /* A ROW THE GRID SHOWS WITHOUT A LINE (Troy 2026-12-08: "Still not flowing through into SP totals or saving ... I need
     to be able to just type it into the grid"): the grid draws every special-projects GL (and any GL with history) even
     when the budget has no line for it, so a typed amount there was refused. A detail GL of the chart gets its line on
     the first save, empty, and the edit lands on it like any other. */
  if (!existing && (Array.isArray(months) || typeof note === 'string') && (lb.coa || []).some((a: any) => a.code === gl && a.kind === 'detail')) {
    existing = { gl_code: gl, months: zero12(), driver: { method: 'manual' } as any, override: false, note: '', round: 0 } as BudgetLine;
    await query(`insert into budget_lines(budget_id, gl_code, months, driver, override, note, round) values($1,$2,$3,$4,false,'',0) on conflict do nothing`,
      [id, gl, JSON.stringify(existing.months), JSON.stringify(existing.driver)]);
    lb.lines.push(existing);
  }
  if (!existing) return res.status(404).json({ error: `No line for GL ${gl}` });
  // the change log: the lines as they were (this route writes lines one by one, not through saveLines)
  const orig = trackingChanges() ? lb.lines.map((l) => ({ gl_code: l.gl_code, months: [...l.months], note: l.note, override: l.override, method: (l.driver as any)?.method || '' })) : null;
  const incomeOf = (ls: BudgetLine[]): Months => rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get('5500') || zero12();
  const income0 = incomeOf(lb.lines);
  if (months) {
    if (!Array.isArray(months) || months.length !== 12) return res.status(400).json({ error: 'months must be an array of 12 numbers' });
    const next = months.map((v: any) => r2(Number(v) || 0)) as Months;
    // The client edits the EFFECTIVE line (plan + actualized overlay). Work out
    // which months really changed against what it was shown.
    const acts: Record<string, ActualizedMonth> = lb.budget.inputs?.actuals || {};
    const actIdx = new Map<number, string>();
    for (const key of Object.keys(acts)) {
      const { calYear, calMonth } = parseActualKey(key);
      const ai = ownershipIndexOf(Number(lb.budget.year), lb.budget.inputs?.startMonth || 1, calYear, calMonth);
      if (ai >= 0) actIdx.set(ai, key);
    }
    const shown = effectiveLines(lb).find((l) => l.gl_code === gl)?.months || existing.months;
    const changed = next.map((v, i) => (Math.abs(v - (shown[i] || 0)) >= 0.005 ? i : -1)).filter((i) => i >= 0);
    if (changed.length && changed.every((i) => actIdx.has(i))) {
      // edit inside a locked month = correcting the POSTED figure. Store it on
      // the actualized month; the plan line keeps its formula, no override.
      for (const i of changed) {
        const a = acts[actIdx.get(i)!];
        if (next[i]) a.glMonths[gl] = next[i]; else delete a.glMonths[gl];
      }
      const inputs2 = { ...lb.budget.inputs, actuals: acts };
      await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs2)]);
      if (typeof note === 'string') {
        existing.note = note;
        await query('update budget_lines set note=$3 where budget_id=$1 and gl_code=$2', [id, gl, existing.note]);
      }
      logChange(req.session.username || '', 'edit actualized month', { id, gl, months: changed });
      return res.json(budgetView((await loadBudget(id))!));
    }
    // plan edit: a locked month's shown value must not leak into the plan
    // unless the tool deliberately rewrote every month (flat fill etc.)
    const touchesActual = changed.some((i) => actIdx.has(i));
    existing.months = next.map((v, i) => (actIdx.has(i) && !touchesActual ? existing.months[i] : v)) as Months;
    if (existing.round && existing.round > 0) {
      existing.months = existing.months.map((v) => r2(Math.round(v / existing.round!) * existing.round!));
    }
    const wasOverride = existing.override;
    existing.override = true;
    // hand-editing cells on a formula line REVISES the formula, it doesn't
    // erase it — keep the driver identity and flag the revision. Only lines
    // with no formula history become plain manual.
    const prev = existing.driver || ({} as any);
    existing.driver = prev.method && prev.method !== 'manual' ? { ...prev, revised: true } : { method: 'manual' };
    // WHICH cells were typed (the grid and the workbook highlight exactly these). A line that was already
    // fixed by hand with no record stays "unknown" (= every month) rather than pretending only this cell was.
    // A smoothed line is still formula-driven (the formula's months, smoothed): none of its cells are typed until one is.
    const smoothed = !!(prev as any).smooth || (prev as any).method === 'smooth';
    if (!wasOverride || Array.isArray(prev.hard) || smoothed) (existing.driver as any).hard = [...new Set<number>([...(wasOverride && Array.isArray(prev.hard) ? prev.hard : []), ...changed])].sort((a, b) => a - b);
    // a month typed over by hand is no longer the import's number; the IMPORT → ALL MO chip (importFill: the last imported
    // month repeated across the GL, Troy 2026-12-03) is still the import's number, so its months join the import's. So is
    // a new year total on an imported line (importScale, Troy 2026-12-04: "if I adjust the total from an import line, I dont
    // want it to show that it is hard coded"): the months move in the import's shape and stay import cells
    const imp = (existing.driver as any).imported;
    if ((importFill === true || importScale === true) && imp && Array.isArray(imp.months)) {
      (existing.driver as any).imported = { ...imp, months: [...new Set<number>([...imp.months, ...changed.filter((i) => !actIdx.has(i))])].sort((a, b) => a - b) };
    } else if (imp && Array.isArray(imp.months)) {
      const left = imp.months.filter((i: number) => !changed.includes(i));
      if (left.length) (existing.driver as any).imported = { ...imp, months: left }; else delete (existing.driver as any).imported;
    }
  }
  if (typeof override === 'boolean') existing.override = override;
  if (override === false && existing.driver && (existing.driver as any).imported) { const { imported: _i, ...d1 } = existing.driver as any; existing.driver = d1; }
  /* RESET TO ENGINE FORMULA (Troy 2026-11-30: "Cant reset the formula for Management fee if changed"): back to the
     engine's own formula means the formula picked on this row goes too — its shape (T12 / 12, same month...), its fit to
     T12 and a curve borrowed from another GL — not only the hand-typed flag. A row shape kept the fee on that shape
     instead of % of income. The row's typed increase % and rounding are separate knobs and stay. */
  if (req.body?.reset === true) {
    existing.override = false;
    const { revised: _r, hard: _h, ...d0 } = (existing.driver || {}) as any;
    existing.driver = d0;
    const cr = clearRowFormula(lb.budget.inputs || {}, gl);
    if (cr.changed) { await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(cr.inputs)]); lb.budget.inputs = cr.inputs; }
  }
  if (typeof note === 'string') existing.note = note;
  if (driver) existing.driver = driver;
  await query(
    'update budget_lines set months=$3, driver=$4, override=$5, note=$6, round=$7 where budget_id=$1 and gl_code=$2',
    [id, gl, JSON.stringify(existing.months), JSON.stringify(existing.driver), existing.override, existing.note, existing.round || 0]
  );
  // dependent lines (linked lines, utility recovery) re-follow the edit
  // IMMEDIATELY — dropping sewer from 40,000 to 100 must drop SEWER REIM now,
  // not at the next recalc
  const before = new Map(
    lb.lines
      .filter((l) => { const m2 = (l.driver as any)?.method; return m2 === 'recovery' || m2 === 'linkLine' || m2 === 'burdenRatio' || m2 === 'collections' || m2 === 'badDebtRecovery' || m2 === 'collectionFee'; })
      .map((l) => [l.gl_code, JSON.stringify(l.months) + '|' + JSON.stringify(l.driver)])
  );
  let passed: BudgetLine[] = lb.lines;
  if (before.size) {
    passed = applyDependentPasses(lb, lb.lines, lb.budget.inputs);
    for (const l of passed) {
      const b4 = before.get(l.gl_code);
      if (b4 === undefined) continue;
      if (l.round && l.round > 0) l.months = l.months.map((v) => r2(Math.round(v / l.round!) * l.round!)) as Months;
      if (JSON.stringify(l.months) + '|' + JSON.stringify(l.driver) === b4) continue;
      await query(
        'update budget_lines set months=$3, driver=$4 where budget_id=$1 and gl_code=$2',
        [id, l.gl_code, JSON.stringify(l.months), JSON.stringify(l.driver)]
      );
    }
  }
  // a live % of income management fee follows the edited income now, not at the next recalc
  // (Troy 2026-11-12: NOI on the KPIs and the Compare card lagged an income edit)
  const fee = passed.find((l) => l.gl_code === '6112');
  const feeD = fee?.driver as any;
  if (fee && fee !== existing && !fee.override && feeD?.method === 'mgmtPct') {
    const income1 = incomeOf(passed);   // recovery (REIM) lines are income too
    if (income1.some((v, i) => Math.abs(v - income0[i]) >= 0.005)) {
      const month0Fixed = !!(lb.annual && lb.budgetCal && Object.keys(lb.budgetCal).length);
      // a companion's income in the basis (TPNDC on TPND's fee) does not move with this edit
      const ex: number[] | null = Array.isArray(feeD.feeExtra) && feeD.feeExtra.length === 12 ? feeD.feeExtra.map((v: any) => Number(v) || 0) : null;
      const withEx = (m: Months): Months => (ex ? m.map((v, i) => v + ex[i]) as Months : m);
      const nf = refollowMgmtFee(fee.months, withEx(income0), withEx(income1), { priorMonth: !!feeD.priorMonth, month0Fixed });
      if (nf.some((v, i) => v !== fee.months[i])) {
        fee.months = nf;
        await query('update budget_lines set months=$3 where budget_id=$1 and gl_code=$2', [id, '6112', JSON.stringify(fee.months)]);
      }
    }
  }
  // a companion book (TPNDC on TPND): the edit can move the companion's income (a split line moves its CAM), and the fee
  // bills on both — re-solved on the saved lines now, as the fee follows an income edit above (only 6112 moves)
  if (lb.annual && ((lb.budget.inputs as any)?.companion || lb.companionDraft) && gl !== '6112') {
    const cur = (await loadBudget(id))!;
    const f0 = cur.lines.find((l) => l.gl_code === '6112');
    const f1 = solveFeeWithCompanion(cur, cur.budget.inputs, cur.lines).lines.find((l) => l.gl_code === '6112');
    if (f0 && f1 && f1 !== f0) {
      await query('update budget_lines set months=$3, driver=$4 where budget_id=$1 and gl_code=$2', [id, '6112', JSON.stringify(f1.months), JSON.stringify(f1.driver)]);
      if (JSON.stringify(f1.months) !== JSON.stringify(f0.months)) noteLineDiffs(id, diffLines([f0], [f1]));
    }
  }
  // a line on a linked companion budget (TPNDC): the parent's fee bills on its income
  if (lb.linkedTo && !lb.linkedTo.removed) await resolveParentFee(lb.linkedTo.id);
  await query('update budgets set updated_at=now() where id=$1', [id]);
  if (orig) { const fin = new Map(lb.lines.map((l) => [l.gl_code, l])); for (const l of passed) fin.set(l.gl_code, l); noteLineDiffs(id, diffLines(orig, [...fin.values()])); }
  logChange(req.session.username || '', 'edit line', { id, gl, annual: sum(existing.months) });
  res.json(budgetView((await loadBudget(id))!));
}));

/* ---------------- save points (persisted iterations) ---------------- */

function snapshotSummary(lb: LoadedBudget): Record<string, number> {
  const monthsMap = new Map(lb.lines.map((l) => [l.gl_code, l.months]));
  const k = kpis(monthsMap, Number(lb.budget.inputs?.capital) || 0);
  return { income: k.income, expense: k.expense, noi: k.noi, cashFlow: k.cashFlow,
           overrides: lb.lines.filter((l) => l.override).length };
}

async function captureSnapshot(lb: LoadedBudget, name: string, user: string): Promise<number> {
  const row = (await query(
    'insert into budget_snapshots(budget_id, name, created_by, inputs, lines, summary) values($1,$2,$3,$4,$5,$6) returning id',
    [lb.budget.id, name, user, JSON.stringify(lb.budget.inputs), JSON.stringify(lb.lines), JSON.stringify(snapshotSummary(lb))]
  )).rows[0];
  return row.id;
}

router.post('/budgets/:id/snapshots', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const name = String(req.body?.name || '').trim() || `Save point ${new Date().toLocaleString()}`;
  const sid = await captureSnapshot(lb, name, req.session.username || '');
  logChange(req.session.username || '', 'save point', { id: lb.budget.id, sid, name });
  res.json(budgetView((await loadBudget(lb.budget.id))!));
}));

router.post('/budgets/:id/snapshots/:sid/restore', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const snap = (await query('select * from budget_snapshots where id=$1 and budget_id=$2', [Number(req.params.sid), id])).rows[0];
  if (!snap) return res.status(404).json({ error: 'Save point not found' });
  // safety: capture the CURRENT state before rolling back
  await captureSnapshot(lb, `before restoring “${snap.name}”`, req.session.username || '');
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(snap.inputs)]);
  await saveLines(id, snap.lines as BudgetLine[]);
  logChange(req.session.username || '', 'restore save point', { id, sid: snap.id, name: snap.name });
  res.json(budgetView((await loadBudget(id))!));
}));

router.delete('/budgets/:id/snapshots/:sid', h(async (req, res) => {
  await query('delete from budget_snapshots where id=$1 and budget_id=$2', [Number(req.params.sid), Number(req.params.id)]);
  res.json(budgetView((await loadBudget(Number(req.params.id)))!));
}));

/* Undo support: restore a client-held snapshot of lines (+ inputs) verbatim —
   no regeneration, no ties; the snapshot is exactly what the user saw. */
router.post('/budgets/:id/restore', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const { lines, inputs } = req.body || {};
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'lines snapshot required' });
  const valid = new Set(lb.coa.map((a) => a.code));
  const restored: BudgetLine[] = [];
  for (const l of lines) {
    if (!l || !valid.has(String(l.gl_code)) || !Array.isArray(l.months) || l.months.length !== 12) continue;
    restored.push({
      gl_code: String(l.gl_code),
      months: l.months.map((v: any) => r2(Number(v) || 0)),
      driver: l.driver && typeof l.driver === 'object' ? l.driver : { method: 'manual' },
      override: !!l.override,
      note: typeof l.note === 'string' ? l.note : '',
      round: Number(l.round) || 0,
    });
  }
  if (!restored.length) return res.status(400).json({ error: 'no valid lines in snapshot' });
  if (inputs && typeof inputs === 'object') {
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  }
  await saveLines(id, restored);
  // the restored lines were built on whatever formula version the snapshot carried (unknown for
  // older snapshots) — never leave the stamp of the calculation that was just undone
  await query('update budgets set calc_version=$2 where id=$1', [id, typeof req.body?.calcVersion === 'string' ? req.body.calcVersion : null]);
  logChange(req.session.username || '', 'undo (restore snapshot)', { id, lines: restored.length });
  res.json(budgetView((await loadBudget(id))!));
}));

/* Recalculate many budgets at once (dashboard): how a changed default or formula reaches every
   budget. { ids, dryRun } - each budget gets a save point first; hand-typed lines stay. Returns
   NOI before / after and the lines that moved, per budget. */
/** An annual budget's per-GL reference months on its own month order — the trailing-12 actuals and the CY budget, as
    the grid's dropdown under a GL shows them (budgetView `hist`) — only for `gls`. Null for an acquisition. */
function histRefs(lb: LoadedBudget, gls: string[]) {
  if (!lb.annual) return null;
  const start = lb.budget.inputs?.startMonth || 1;
  const pick = (cal: Record<string, number[]> | null | undefined) => Object.fromEntries(gls.filter((g) => cal?.[g]).map((g) => [g, rotate12(cal![g], start)]));
  const ref = (key: string, dflt: string) => ({ label: lb.refs.find((r) => r.key === key)?.label || dflt, period: lb.refs.find((r) => r.key === key)?.period || '' });
  return {
    t12: lb.actualCal ? { ...ref('actual', 'T12 actuals'), cal: pick(lb.actualCal) } : null,
    budget: lb.budgetCal ? { ...ref('budget', 'CY budget'), cal: pick(lb.budgetRefCal || lb.budgetCal) } : null,
  };
}
router.post('/budgets-recalc', h(async (req, res) => {
  const ids: number[] = [...new Set<number>((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isFinite(n)))];
  const dryRun = req.body?.dryRun === true;
  if (!ids.length) return res.status(400).json({ error: 'Pick at least one budget' });
  const out: any[] = [];
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const built = buildLines(lb, lb.budget.inputs, lb.lines);
    // every line that moves (the preview lists them all; Troy 2026-11-30), not only the three biggest
    const rv = recalcReview(lb.lines, built.lines);
    // each moving line's reference rows (the budget grid's per-GL dropdown: prior T12, CY budget), for its months view
    const refs = dryRun ? histRefs(lb, rv.rows.map((x) => x.gl)) : null;
    // a line only re-rounded (old MROUND → $10) is counted apart, not as a line that moves
    const real = rv.rows.filter((x) => !x.rounding);
    const top = real.slice(0, 3).map((x) => ({ gl: x.gl, d: r2(sum(x.after) - sum(x.before)) }));
    out.push({ id, code: String(lb.budget.property_code).toUpperCase(), year: Number(lb.budget.year), type: lb.annual ? 'annual' : 'acquisition', lines: real.length, rounding: rv.rows.length - real.length, noiBefore: rv.noi.before, noiAfter: rv.noi.after, top,
               stale: lb.budget.calc_version !== ENGINE_VERSION,
               ...(dryRun ? { rows: rv.rows, refs, income: rv.income, expense: rv.expense, monthLabels: monthLabels(Number(lb.budget.year), Number(lb.budget.inputs?.startMonth) || 1) } : {}) });
    if (!dryRun && rv.rows.length) {
      await captureSnapshot(lb, 'Before recalculating all', req.session.username || '');
      await saveLines(id, built.lines, true);
    } else if (!dryRun) await saveLines(id, built.lines, true);   // nothing moved: still stamp the formula version
  }
  if (!dryRun) logChange(req.session.username || '', 'recalculate many', { ids });
  res.json({ ok: true, dryRun, budgets: out });
}));

/* ---------------- the contracts register (Troy 2026-11-17: "I need a significantly better way to alter contract expenses
   per year that you can push data directly into, as can I without doing a whole upload and overwrite") ----------------
   One row at a time: GET /contracts?year= lists the year (every property, with each row's year total and months);
   POST /contracts adds one; PUT /contracts/:id changes one; DELETE /contracts/:id removes one; POST /contracts/bulk
   adds / changes several (by id). Each change recalculates the budgets of that property and year (and of the old ones
   when a row moves), so the grid shows it at once. The repo file data/contracts/<region>/<year>.csv loads on deploy. */
export async function recalcContractBudgets(pairs: { property: string; year: number }[], skipId?: number): Promise<number[]> {
  const done: number[] = [];
  const seen = new Set<string>();
  for (const p of pairs) {
    const k = `${String(p.property).toLowerCase()}:${p.year}`;
    if (!p.property || !p.year || seen.has(k)) continue;
    seen.add(k);
    const ids = (await query('select id from budgets where lower(property_code)=lower($1) and year=$2', [p.property, p.year])).rows.map((r: any) => Number(r.id));
    for (const bid of ids) {
      if (bid === skipId) continue;
      const lb = await loadBudget(bid);
      if (!lb) continue;
      await saveLines(bid, buildLines(lb, lb.budget.inputs, lb.lines).lines, true);
      await query('update budgets set updated_at=now() where id=$1', [bid]);
      done.push(bid);
    }
  }
  return done;
}
async function contractsPayload(year: number) {
  const rows = await contractsForYear(year);
  const props = (await query('select code, name, units, market from properties order by code')).rows as any[];
  const unitsOf = new Map(props.map((p) => [String(p.code).toLowerCase(), Number(p.units) || 0]));
  const coa = await loadCoa();
  const nameOf = new Map(coa.map((a: any) => [a.code, a.name]));
  const budgeted = (await query('select distinct lower(property_code) as c from budgets where year=$1', [year])).rows.map((r: any) => r.c);
  return {
    year, years: [...new Set([year, ...(await contractYears())])].sort((a, b) => b - a),
    properties: props.map((p) => ({ code: String(p.code).toLowerCase(), name: p.name, units: Number(p.units) || 0, market: p.market || '', budgeted: budgeted.includes(String(p.code).toLowerCase()) })),
    rows: rows.map((r) => {
      const m = contractMonthsOf({ ...r.data }, unitsOf.get(String(r.property_code).toLowerCase()) || 0, 1);
      return { id: r.id, property: String(r.property_code).toLowerCase(), year: r.year, gl: r.gl, glName: nameOf.get(r.gl) || '', contract: r.data, origin: r.origin, uiEdited: r.ui_edited, updatedBy: r.updated_by, updatedAt: r.updated_at, months: m, annual: r2(sum(m)) };
    }),
  };
}
router.get('/contracts', h(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear() + 1;
  res.json(await contractsPayload(year));
}));
// everything on the Contracts page for the year, as Excel (Troy 2026-12-10: "Add in an export button for everything in the
// contracts section"): src/contracts-xlsx.ts. Read-only, so no save point.
router.get('/contracts/export.xlsx', h(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear() + 1;
  const d = await contractsPayload(year);
  const region = REGIONS[currentRegion()];
  const buf = await buildContractsWorkbook({ year, regionLabel: region.label, exportedBy: req.session.username || '', properties: d.properties, rows: d.rows as any });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Contracts ${year} ${region.short} ${mmddyyyy()}.xlsx"`);
  res.send(buf);
}));
router.post('/contracts', h(async (req, res) => {
  const user = req.session.username || '';
  const row = await saveContract({ property: req.body?.property, year: Number(req.body?.year), contract: req.body?.contract || req.body }, user);
  const ids = await recalcContractBudgets([{ property: row.property_code, year: row.year }]);
  logChange(user, 'contract added', { id: row.id, property: row.property_code, year: row.year, gl: row.gl, vendor: row.vendor, budgets: ids });
  res.json({ ...(await contractsPayload(row.year)), saved: row.id, recalculated: ids });
}));
router.put('/contracts/:id', h(async (req, res) => {
  const user = req.session.username || '';
  const before = await getContract(String(req.params.id));
  if (!before) return res.status(404).json({ error: 'That contract no longer exists' });
  const row = await saveContract({ id: before.id, property: req.body?.property || before.property_code, year: Number(req.body?.year) || before.year, contract: { ...before.data, ...(req.body?.contract || {}) } }, user);
  const ids = await recalcContractBudgets([{ property: before.property_code, year: before.year }, { property: row.property_code, year: row.year }]);
  logChange(user, 'contract changed', { id: row.id, property: row.property_code, year: row.year, gl: row.gl, vendor: row.vendor, budgets: ids });
  res.json({ ...(await contractsPayload(row.year)), saved: row.id, recalculated: ids });
}));
router.delete('/contracts/:id', h(async (req, res) => {
  const user = req.session.username || '';
  const row = await deleteContract(String(req.params.id));
  if (!row) return res.status(404).json({ error: 'That contract no longer exists' });
  const ids = await recalcContractBudgets([{ property: row.property_code, year: row.year }]);
  logChange(user, 'contract removed', { id: row.id, property: row.property_code, year: row.year, gl: row.gl, vendor: row.vendor, budgets: ids });
  res.json({ ...(await contractsPayload(row.year)), recalculated: ids });
}));
router.post('/contracts/bulk', h(async (req, res) => {
  const user = req.session.username || '';
  const list: any[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!list.length) return res.status(400).json({ error: 'rows: [] is empty' });
  const pairs: { property: string; year: number }[] = [];
  const saved: string[] = [];
  for (const r of list) {
    const before = r.id ? await getContract(String(r.id)) : null;
    const row = await saveContract({ id: before ? before.id : null, property: r.property || before?.property_code, year: Number(r.year) || before?.year || 0, contract: { ...(before?.data || {}), ...(r.contract || r) } }, user);
    if (before) pairs.push({ property: before.property_code, year: before.year });
    pairs.push({ property: row.property_code, year: row.year });
    saved.push(row.id);
  }
  const ids = await recalcContractBudgets(pairs);
  logChange(user, 'contracts saved (bulk)', { rows: saved.length, budgets: ids });
  res.json({ ok: true, saved, recalculated: ids });
}));

/* { dryRun: true } = the Recalc review (Troy 2026-11-30: "a good way to review what all changes are being made before a
   recalc"): every line the recalculation would move (months before / after, its formula before / after), income /
   expense / NOI before / after, and the formula updates since this budget was last built. Nothing is saved. */
router.post('/budgets/:id/recalc', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const built = buildLines(lb, lb.budget.inputs, lb.lines);
  if (req.body?.dryRun === true) {
    const rv = recalcReview(lb.lines, built.lines);
    const bDrv = new Map(lb.lines.map((l) => [l.gl_code, l.driver]));
    const aDrv = new Map(built.lines.map((l) => [l.gl_code, l.driver]));
    return res.json({
      dryRun: true, ...rv,
      rows: rv.rows.map((x) => ({ ...x, driverBefore: bDrv.get(x.gl) || null, driverAfter: aDrv.get(x.gl) || null })),
      calcVersion: lb.budget.calc_version || null, calcAt: lb.budget.calc_at || null, engineVersion: ENGINE_VERSION,
      changes: changesSince(lb.budget.calc_version),
    });
  }
  await saveLines(id, built.lines, true);
  res.json(budgetView((await loadBudget(id))!));
}));

/* ---------------- default formulas (Troy 2026-11-11) ----------------
   One shared table: the formula (and the seasonal curve) each history-based GL uses when a budget is not
   on a named saved formula set. Editing it changes nothing by itself: the screen then offers the
   Recalculate preview for the budgets that follow it. */
async function loadDefaultRules(): Promise<Record<string, AnnualRule>> {
  try { return ((await query('select default_rules from app_meta where id=1')).rows[0]?.default_rules as any) || {}; } catch { return {}; }
}
// a budget's workflow status; keep in step with BUDGET_STATUSES in public/app.js
const BUDGET_STATUSES = ['pending_revisions', 'draft', 'in_review', 'rc_review', 'submitted', 'approved', 'posted'];   // in_review shows as "TS Review"; posted = in Yardi (Troy 2026-12-08)
const DEFAULT_SHAPES = new Set(['actual', 'wavg', 'flat', 'curve', 'avgnz', 'last', 'turns']);
async function defaultFormulasView() {
  const coa = await loadCoa();
  const rules = await loadDefaultRules();
  const grks = loadAnnualRules() as Record<string, AnnualRule>;
  const skip = new Set(['special_projects', 'principal', 'below_noi']);
  const hdr = new Map(coa.filter((a) => a.kind === 'header').map((a) => [a.section, a.name]));
  const rows = coa
    .filter((a) => a.kind === 'detail' && a.active !== false && Number(a.code) >= 5100 && !skip.has(a.section) && a.pcode !== '10' && !isEngineRule(grks[a.code]) && !CORP_RATES[a.code])
    .map((a) => ({ gl: a.code, name: a.name, section: a.section, sectionName: hdr.get(a.section) || String(a.section || '').replace(/_/g, ' '), curve: a.curve || 'flat', builtin: builtinShape(a.code), grks: ruleShapeOf(grks[a.code]) || null, shape: ruleShapeOf(rules[a.code]) || null }));
  const bud = (await query(`select id, property_code, year, inputs->'rulesFrom' as rf from budgets where budget_type='annual' or inputs->>'mode'='annual' order by year desc, property_code`)).rows as any[];
  const follow = bud.filter((b) => followsDefaults({ rulesFrom: b.rf || undefined } as any)).map((b) => ({ id: b.id, code: b.property_code, year: b.year }));
  const named = bud.filter((b) => !followsDefaults({ rulesFrom: b.rf || undefined } as any)).map((b) => ({ id: b.id, code: b.property_code, year: b.year, set: b.rf?.name || '' }));
  return { rows, follow, named, curves: Object.keys(CURVES) };
}
router.get('/default-formulas', h(async (_req, res) => { res.json(await defaultFormulasView()); }));
router.put('/default-formulas', requireAdmin, h(async (req, res) => {
  const shapes = (req.body?.shapes || {}) as Record<string, string>;
  const curves = (req.body?.curves || {}) as Record<string, string>;
  const rules = { ...(await loadDefaultRules()) };
  const allowed = new Set((await defaultFormulasView()).rows.map((r) => r.gl));
  let n = 0;
  for (const [gl, sh] of Object.entries(shapes)) {
    if (!allowed.has(gl)) continue;
    if (!sh) { if (rules[gl]) { delete rules[gl]; n++; } continue; }
    if (!DEFAULT_SHAPES.has(sh)) return res.status(400).json({ error: `Unknown formula "${sh}"` });
    rules[gl] = shapeRule(sh as any); n++;
  }
  await query('update app_meta set default_rules=$1 where id=1', [JSON.stringify(rules)]);
  let c = 0;
  for (const [gl, cv] of Object.entries(curves)) {
    if (!allowed.has(gl) || !CURVES[cv]) continue;
    await query('update gl_accounts set curve=$2 where code=$1', [gl, cv]); c++;
  }
  logChange(req.session.username || '', 'default formulas', { formulas: n, curves: c });
  res.json({ ok: true, formulas: n, curvesChanged: c, ...(await defaultFormulasView()) });
}));

/* ---------------- saved formula sets ----------------
   A named recipe saved from a budget (formulaSetFromBudget) and given to another one. */
async function loadFormulaSet(pick: any): Promise<{ set: FormulaSet; from: { id: number | string | null; name: string } }> {
  if (pick === 'template') return { set: { rules: {}, settings: {} }, from: { id: null, name: 'Template defaults (no saved set)' } };
  if (pick === 'grks') return { set: { rules: loadAnnualRules() as any, settings: {} }, from: { id: 'grks', name: 'GRKS 2026 draft (the old default)' } };
  const row = (await query('select id, name, data from formula_sets where id=$1', [Number(pick)])).rows[0];
  if (!row) throw new Error('That formula set no longer exists');
  return { set: row.data as FormulaSet, from: { id: row.id, name: row.name } };
}
async function withFormulaSet(inputs: BudgetInputs, pick: any, opts: { assume?: boolean } = {}): Promise<BudgetInputs> {
  const { set, from } = await loadFormulaSet(pick);
  return applyFormulaSet(inputs, set, from, opts);
}
/** What the browser replays after a set is given to a budget: the row-tool lines, links, smoothing and the compare-card
    ties (they need the receiving budget's own data), and a count of what the set carries. */
function setReplay(set: FormulaSet) {
  const a = set.assume || {};
  return {
    lines: set.lines || {}, ties: set.ties || [],
    carried: { rules: Object.keys(set.rules || {}).length, fits: Object.keys(set.fit || {}).length, curves: Object.keys(set.shapeFromGl || {}).length,
      assume: Object.keys(a).filter((k) => (a as any)[k] != null) },
  };
}
router.get('/formula-sets/:id', h(async (req, res) => {
  const { set, from } = await loadFormulaSet(String(req.params.id) === 'template' || String(req.params.id) === 'grks' ? req.params.id : Number(req.params.id));
  res.json({ ...from, replay: setReplay(set) });
}));
router.get('/formula-sets', h(async (_req, res) => {
  res.json((await query(`select id, name, created_by, created_at, source, (select count(*)::int from jsonb_object_keys(coalesce(data->'rules','{}'::jsonb))) as rules from formula_sets order by created_at desc`)).rows);
}));
router.post('/formula-sets', h(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const lb = await loadBudget(Number(req.body?.budgetId));
  if (!name) return res.status(400).json({ error: 'Give the formula set a name' });
  if (!lb || !lb.annual) return res.status(400).json({ error: 'Formula sets are saved from an annual budget' });
  const set = formulaSetFromBudget(lb.lines, lb.budget.inputs || {});
  const source = `${lb.budget.property_code} ${lb.budget.year}`;
  const exists = (await query('select id from formula_sets where lower(name)=lower($1)', [name])).rows[0];
  if (exists && !req.body?.overwrite) return res.status(409).json({ error: `A formula set named "${name}" already exists`, exists: true });
  const row = exists
    ? (await query('update formula_sets set data=$2, source=$3, created_by=$4, created_at=now() where id=$1 returning id, name', [exists.id, JSON.stringify(set), source, req.session.username || ''])).rows[0]
    : (await query('insert into formula_sets(name, data, source, created_by) values($1,$2,$3,$4) returning id, name', [name, JSON.stringify(set), source, req.session.username || ''])).rows[0];
  logChange(req.session.username || '', 'save formula set', { id: row.id, name, from: source, rules: Object.keys(set.rules).length });
  res.json({ ok: true, id: row.id, name: row.name, rules: Object.keys(set.rules).length });
}));
router.delete('/formula-sets/:id', requireAdmin, h(async (req, res) => {
  await query('delete from formula_sets where id=$1', [Number(req.params.id)]);
  logChange(req.session.username || '', 'delete formula set', { id: Number(req.params.id) });
  res.json({ ok: true });
}));
/* Give an existing budget a saved formula set and regenerate. Overrides, dollars, GPR, the
   vacancy average and expirations stay; the budget's own per-GL shape / factor choices are
   replaced by the set's. */
router.post('/budgets/:id/formula-set', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.annual) return res.status(400).json({ error: 'Formula sets apply to annual budgets' });
  const { set, from } = await loadFormulaSet(req.body?.formulaSet);
  const inputs = applyFormulaSet(lb.budget.inputs || {}, set, from, { assume: req.body?.assume !== false });
  // a line on THIS budget that a row tool built, a link, a zero-out or a smoothed formula line is released on every GL
  // the set covers, so the set's formula governs (Troy 2026-11-18); lines typed by hand stay as they are
  const covered = formulaSetGls(set);
  const released: string[] = [];
  const lines0 = lb.lines.map((l) => {
    if (!covered.has(l.gl_code) || !formulaOverride(l)) return l;
    released.push(l.gl_code);
    const { smooth: _s, ...d } = (l.driver || {}) as any;
    return { ...l, override: false, driver: d };
  });
  const built = buildLines({ ...lb, lines: lines0, budget: { ...lb.budget, inputs } }, inputs, lines0);
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  await saveLines(id, built.lines, true);
  logChange(req.session.username || '', 'apply formula set', { id, set: inputs.rulesFrom, released, assume: req.body?.assume !== false });
  res.json({ ...budgetView((await loadBudget(id))!), setReplay: { ...setReplay(set), released, assume: req.body?.assume !== false } });
}));

/* Give the formulas of whole sections of THIS budget to other budgets and saved formula sets.
   { sections, budgetIds, setIds, pct, dryRun } - dryRun returns what would change without saving.
   Each budget gets a save point first; hand-typed lines on the target are never touched. */
router.post('/budgets/:id/copy-formulas', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.annual) return res.status(400).json({ error: 'Formulas are copied from an annual budget' });
  const sections: string[] = (Array.isArray(req.body?.sections) ? req.body.sections : []).map(String);
  const budgetIds: number[] = [...new Set<number>((Array.isArray(req.body?.budgetIds) ? req.body.budgetIds : []).map(Number).filter((n: number) => Number.isFinite(n) && n !== id))];
  const setIds: number[] = [...new Set<number>((Array.isArray(req.body?.setIds) ? req.body.setIds : []).map(Number).filter((n: number) => Number.isFinite(n)))];
  const pct = req.body?.pct === true, dryRun = req.body?.dryRun === true;
  if (!sections.length) return res.status(400).json({ error: 'Pick at least one section' });
  if (!budgetIds.length && !setIds.length) return res.status(400).json({ error: 'Pick at least one budget or saved formula set' });
  const set = formulaSetFromBudget(lb.lines, lb.budget.inputs || {});
  const srcF = sectionFormulaSource(set.rules, lb.coa, sections);
  const gls = srcF.gls;
  const srcFit = Object.fromEntries(Object.entries(set.fit || {}).filter(([gl]) => sections.includes(lb.coaMap.get(gl)?.section || '')));
  if (!gls.length && !Object.keys(srcFit).length) return res.status(400).json({ error: 'No formula-driven lines in those sections on this budget' });
  const srcSec = (lb.budget.inputs?.baseline as any)?.secGrowth || null;
  const from = `${String(lb.budget.property_code).toUpperCase()} ${lb.budget.year}`;
  /* the source's off-plan picks in those sections travel too (Troy 2026-11-13), only from a budget run off the
     acquisition plan: in the copied sections the receiving list becomes the source's; other sections keep their own */
  const srcPlan = acqPlanOn(lb.budget.inputs, lb.y1Plan);
  const secGls = new Set(lb.coa.filter((c) => c.kind === 'detail' && sections.includes(String(c.section || ''))).map((c) => c.code));
  const srcOff = ((lb.budget.inputs as any)?.offPlan || []).map(String).filter((gl: string) => secGls.has(gl));
  const withOff = (cur: string[] | undefined): string[] => [...new Set([...(cur || []).map(String).filter((gl) => !secGls.has(gl)), ...srcOff])].sort();
  const noiOf = (lines: BudgetLine[]) => r2(sum(rollup(new Map(lines.map((l) => [l.gl_code, l.months]))).get('7280') || zero12()));
  const user = req.session.username || '';
  const budgets: any[] = [];
  for (const bid of budgetIds) {
    const t = await loadBudget(bid);
    if (!t) continue;
    const row: any = { id: bid, code: String(t.budget.property_code).toUpperCase(), year: Number(t.budget.year), label: t.budget.label || '' };
    if (!t.annual) { budgets.push({ ...row, skipped: 'not an annual budget' }); continue; }
    const { inputs, changed } = copyFormulas(t.budget.inputs || {}, { rules: srcF.rules, secGrowth: srcSec }, gls, sections, { pct, fallbackRules: loadAnnualRules() as any, fill: srcF.fill, fit: srcFit });
    // the source's curve picks in the copied sections travel too (Troy 2026-11-17)
    {
      const srcSh: Record<string, string[]> = (lb.budget.inputs as any)?.shapeFromGl || {};
      const tgtSh: Record<string, string[]> = { ...((t.budget.inputs as any)?.shapeFromGl || {}) };
      let moved = false;
      for (const gl of secGls) {
        const want = srcSh[gl] && srcSh[gl].length ? srcSh[gl] : null;
        if (JSON.stringify(want) === JSON.stringify(tgtSh[gl] || null)) continue;
        if (want) tgtSh[gl] = [...want]; else delete tgtSh[gl];
        moved = true; if (!changed.includes(gl)) changed.push(gl);
      }
      if (moved) (inputs as any).shapeFromGl = tgtSh;
    }
    if (srcPlan) {
      const before0 = JSON.stringify([...((t.budget.inputs as any)?.offPlan || [])].map(String).sort());
      (inputs as any).offPlan = withOff((t.budget.inputs as any)?.offPlan);
      if (JSON.stringify((inputs as any).offPlan) !== before0) for (const gl of srcOff) if (!changed.includes(gl)) changed.push(gl);
    }
    const built = buildLines({ ...t, budget: { ...t.budget, inputs } }, inputs, t.lines);
    const before = new Map(t.lines.map((l) => [l.gl_code, l]));
    const rvAll = recalcReview(t.lines, built.lines);
    const moved = rvAll.rows.filter((x) => !x.rounding).length, rounding = rvAll.rows.length - moved;
    const locked = gls.filter((gl) => before.get(gl)?.override).length;
    Object.assign(row, { formulas: changed.length, lines: moved, rounding, locked, noiBefore: noiOf(t.lines), noiAfter: noiOf(built.lines), stale: t.budget.calc_version !== ENGINE_VERSION });
    // the preview lists every line that moves, as the Recalc review (Troy 2026-11-30: "it should preview before I apply it")
    if (dryRun) {
      const rv = rvAll;
      Object.assign(row, { rows: rv.rows, income: rv.income, expense: rv.expense, refs: histRefs(t, rv.rows.map((x) => x.gl)),
        monthLabels: monthLabels(Number(t.budget.year), Number(t.budget.inputs?.startMonth) || 1) });
    }
    if (!dryRun && (changed.length || moved)) {
      await captureSnapshot(t, `Before formulas copied from ${from}`, user);
      await query('update budgets set inputs=$2, updated_at=now() where id=$1', [bid, JSON.stringify(inputs)]);
      await saveLines(bid, built.lines, true);
    }
    budgets.push(row);
  }
  const sets: any[] = [];
  for (const sid of setIds) {
    const s = (await query('select id, name, data from formula_sets where id=$1', [sid])).rows[0];
    if (!s) continue;
    const data = (s.data || { rules: {}, settings: {} }) as FormulaSet;
    const out = copyFormulas({ rules: data.rules || {}, baseline: { glFit: { ...(data.fit || {}) } } } as BudgetInputs, { rules: srcF.rules, secGrowth: null }, gls, [], { pct, fill: srcF.fill, fit: srcFit });
    // the set keeps fit only on GLs it holds no rule for (a rule carries its own fit)
    const setFit = Object.fromEntries(Object.entries(((out.inputs.baseline as any)?.glFit || {}) as Record<string, number>).filter(([gl, f]) => f > 0 && !out.inputs.rules?.[gl]));
    const offNext = srcPlan ? withOff(data.offPlan) : data.offPlan;
    const offMoved = JSON.stringify(offNext || []) !== JSON.stringify(data.offPlan || []);
    if (!dryRun && (out.changed.length || offMoved)) await query('update formula_sets set data=$2 where id=$1', [sid, JSON.stringify({ ...data, rules: out.inputs.rules, ...(Object.keys(setFit).length ? { fit: setFit } : {}), ...(offNext && offNext.length ? { offPlan: offNext } : {}) })]);
    sets.push({ id: sid, name: s.name, formulas: out.changed.length });
  }
  if (!dryRun) logChange(user, 'copy formulas', { from: id, sections, pct, budgets: budgets.filter((b) => !b.skipped).map((b) => b.id), sets: sets.map((x) => x.id), gls: gls.length });
  res.json({ ok: true, dryRun, from, gls: gls.length, budgets, sets });
}));

/* ---------------- Summary tab + panel headers ----------------
   GET /summary?year= : every property's latest budget for the year, with its summary columns —
   the "Schedule" table and the per-region "Avg." panel are assembled on the client. */
router.get('/summary', h(async (req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear() + 1;
  const rows = (await query(
    `select distinct on (b.property_code) b.id, b.property_code, b.budget_type, b.status, b.updated_at, p.name, p.market, p.units
       from budgets b join properties p on p.code = b.property_code
      where b.year = $1 order by b.property_code, b.updated_at desc`, [year])).rows as any[];
  const out: any[] = [];
  const review = await loadReviewRules();
  const reviewNa = await loadReviewNa();
  // the budgets load five at a time (one after another took ~1.5s for the 15 ND budgets on every Summary / Review load)
  const loaded = await mapLimit(rows, 5, (r: any) => loadBudget(r.id));
  for (const [k, r] of rows.entries()) {
    const lb = loaded[k];
    if (!lb) continue;
    const lines = effectiveLines(lb);
    // the review checklist: each rule on this budget's months laid out Jan..Dec, against its own trailing-12
    const sm = Number(lb.budget.inputs?.startMonth) || 1;
    const calOf = (m: Months | undefined): number[] | null => (m ? Array.from({ length: 12 }, (_, c) => m[(c - (sm - 1) + 12) % 12] || 0) : null);
    const byGl = new Map(lines.map((l) => [l.gl_code, l.months]));
    const unitsR = Number(lb.budget.inputs?.units) || Number(r.units) || 0;
    /* YEAR-OVER-YEAR ONLY ON A FULL YEAR (Troy 2026-11-18: "make sure % comparisons YoY are actually applicable and not
       based on 5 months of data"): the months of the trailing-12 that are this property's own posted history — the
       statement's live months, and for an acquisition only the months since closing (the rest is the seller's year
       split over our GLs). Under 12, a % over the T12 is not a year-over-year number and the check says so. */
    const ownedMonths = lb.annual && lb.acquisition?.start && lb.t12End ? (postedSinceClosing(lb.actualCal, lb.t12End, lb.acquisition.start)?.months ?? 12) : 12;
    const histMonths = Math.min(Number(lb.t12Live) || 12, ownedMonths);
    const reviewRes = review.rules.map((rule) => {
      // RE taxes on the bill or the current accrual: the % is over that year (Troy 2026-11-13) — a full year whatever the T12 holds
      const taxBase = (() => { const d: any = lb.lines.find((l) => l.gl_code === rule.gl)?.driver; return d?.reTax?.a ? d.reTax.a / 1.03 : d?.accrual ? (d.taxYear || d.accrual * 12) : null; })();
      if (lb.annual && histMonths < 12 && ['pctOverT12', 'nearT12', 'maxOverT12'].includes(rule.kind) && !(rule.kind === 'pctOverT12' && taxBase)) {
        const mark = reviewNa[rule.id]?.[String(r.property_code).toLowerCase()];
        if (mark) return { status: 'na', text: 'marked n/a', marked: { ...mark, was: 'info', wasText: '' } } as any;
        return { status: 'info', text: `only ${histMonths} month${histMonths === 1 ? '' : 's'} of history — no YoY %` } as ReviewResult;
      }
      let res: ReviewResult = reviewCell(rule, { code: r.property_code, months: calOf(byGl.get(rule.gl)), t12: lb.annual && lb.actualCal ? (lb.actualCal[rule.gl] || null) : undefined, units: unitsR,
        base: taxBase,
        // accounting: the quarterly Yardi bills (Mar / Jun / Sep / Dec) stand out beside the April fee by design
        alsoOk: rule.gl === '6102' ? [2, 5, 8, 11] : undefined });
      const ln = lines.find((l) => l.gl_code === rule.gl);
      const d: any = ln?.driver || {};
      // snow at the Minot sites is in 6924 with landscaping (the Legend contract), never 6934 (Troy 2026-11-12)
      if (rule.gl === '6934' && rule.kind === 'present' && res.status === 'n') {
        const d24: any = lines.find((l) => l.gl_code === '6924')?.driver || {};
        if (d24.method === 'contract' && (d24.items || []).some((x: any) => /legend|snow/i.test(String(x.vendor || '')))) res = { status: 'y', text: 'in 6924 with landscaping (Legend)' };
      }
      // a line on the acquisition plan follows the UW: say so instead of a plain N
      const planLine = res.status === 'n' && !!d.acq && REVIEW_FIX_KINDS.has(rule.kind);
      if (planLine) res = { status: 'info', text: `UW plan · ${res.text}` };
      // a one-time month needs a one-time amount: none in its trailing-12 (or the line itself) = nothing to move
      const hist = lb.actualCal?.[rule.gl];
      const noSpike = rule.kind === 'peak' && res.status === 'n' && spikeShare(hist && hist.some((v) => v) ? hist : (ln?.months || [])) <= 0;
      if (noSpike) res = { ...res, text: `${res.text}; no one-time amount in its T12 to move` };
      // Fix: a check it can apply, on a line not typed by hand
      if ((res.status === 'n' || planLine) && REVIEW_FIX_KINDS.has(rule.kind) && !noSpike && !(ln?.override && !d.smooth)) res = { ...res, fix: true };
      // marked not applicable by hand: n/a whatever the budget shows (what the check found stays on the hover)
      const mark = reviewNa[rule.id]?.[String(r.property_code).toLowerCase()];
      if (mark) return { status: 'na', text: 'marked n/a', marked: { ...mark, was: res.status, wasText: res.text } } as any;
      return res;
    });
    const so = summaryOf(lb, lines), cmp = compareOf(lb, lines);
    // TOTAL INCOME OVER THE T4 (Riley 2026-12-04: "add total income growth over T4 for the heat map"): the budget's total
    // income over the last four months annualized, both off the Summary's own rows (5070 + 5190)
    if (so.t4) cmp.cat.egi4 = { ref: so.t4.income, bud: so.bud.income };
    out.push({ id: r.id, code: r.property_code, name: r.name, region: String(r.market || '').trim() || 'Other', type: r.budget_type, status: r.status, updatedAt: r.updated_at,
               stale: lb.budget.calc_version !== ENGINE_VERSION, ...so, units: Number(lb.budget.inputs?.units) || Number(r.units) || 0,
               cmp, review: reviewRes });
  }
  const years = (await query('select distinct year from budgets order by year desc')).rows.map((x: any) => Number(x.year));
  res.json({ year, years, properties: out, guidance: await loadGuidance(), reviewRules: review.rules, reviewDefault: review.isDefault });
}));
/* REVIEW FIX (Troy 2026-11-18: "likely worth adjusting default formulas for some of the specific lines based on the
   checks, or at least making it adjustable from there"): puts the ticked budgets' line on the check's pattern — a
   one-time month (inputs.timing once), the same each quarter (timing quarters), no growth over the T12
   (baseline.glGrowth 0; 5110 off the delinquency chain), a monthly bill's T12 smoothed (inputs.gapFill). A save
   point first; a line on the acquisition plan comes off it (offPlan); a hand-typed line is left alone and said so. */
router.post('/review-fix', h(async (req, res) => {
  const ruleId = String(req.body?.ruleId || '');
  const ids: number[] = [...new Set<number>((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isFinite(n)))];
  // PREVIEW FIRST (Troy 2026-11-18: "need better insight when hitting fix into what it is changing in what month for
  // which properties, with ability to exclude some of the fixes"): dryRun = what each budget's lines would do, by month
  const dryRun = req.body?.dryRun === true;
  const review = await loadReviewRules();
  const rule = review.rules.find((r) => r.id === ruleId);
  if (!rule || !REVIEW_FIX_KINDS.has(rule.kind)) return res.status(400).json({ error: 'That check has no fix' });
  if (!ids.length) return res.status(400).json({ error: 'Pick at least one budget' });
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const user = req.session.username || '';
  const gl = rule.gl;
  const out: any[] = [];
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const code = String(lb.budget.property_code).toUpperCase();
    const ln = lb.lines.find((l) => l.gl_code === gl);
    const d: any = ln?.driver || {};
    if (ln?.override && !d.smooth) { out.push({ id, code, skipped: 'typed by hand — left alone' }); continue; }
    const inp: any = JSON.parse(JSON.stringify(lb.budget.inputs || {}));
    let what = '';
    if (rule.kind === 'peak') {
      const m = Math.round(Number(rule.month) || 0);
      if (!(m >= 1 && m <= 12)) { out.push({ id, code, skipped: 'the check has no month' }); continue; }
      inp.timing = { ...(inp.timing || {}), [gl]: { kind: 'once', month: m } }; what = `one-time part to ${MON[m - 1]}`;
      // a line dropped under the $1,000 T12 floor comes back on its own months (a shape picked on the row), then moves
      if (d.method === 'dropped') { inp.baseline = { ...(inp.baseline || {}), glShape: { ...((inp.baseline || {}).glShape || {}), [gl]: 'actual' } }; what += ' (budgeted again: it was under the $1,000 floor)'; }
    } else if (rule.kind === 'quarterlySame') {
      inp.timing = { ...(inp.timing || {}), [gl]: { kind: 'quarters' } }; what = 'the same each quarter';
    } else if (rule.kind === 'maxOverT12' || rule.kind === 'nearT12') {
      inp.baseline = { ...(inp.baseline || {}), glGrowth: { ...((inp.baseline || {}).glGrowth || {}), [gl]: 0 } };
      if (gl === '5110') { inp.recoveryChain = false; delete inp.recoveryPct; }
      what = 'no growth over the T12';
    } else if (rule.kind === 'every') {
      inp.gapFill = { ...(inp.gapFill || {}), [gl]: true }; what = 'billing smoothed (catch-up bills spread back, missed months filled)';
    }
    if (d.acq) { inp.offPlan = [...new Set<string>([...((inp.offPlan || []) as string[]).map(String), gl])].sort(); what += ' (off the UW plan)'; }
    // the fix's own effect: the budget rebuilt on its current inputs vs rebuilt with the fix — so a budget on older
    // formulas does not show every other recalculation change as part of the fix
    const now = buildLines(lb, lb.budget.inputs, lb.lines).lines;
    const built = buildLines(lb, inp, lb.lines).lines;
    const labels = monthLabels(Number(lb.budget.year), Number(lb.budget.inputs?.startMonth) || 1);
    const nowBy = new Map(now.map((l) => [l.gl_code, l.months]));
    const changes = built.map((l) => {
      const o = nowBy.get(l.gl_code) || zero12();
      const ms = l.months.map((v, i) => ({ i, b: Number(o[i]) || 0, a: Number(v) || 0 })).filter((x) => Math.abs(x.a - x.b) >= 1);
      if (!ms.length) return null;
      return { gl: l.gl_code, name: lb.coaMap.get(l.gl_code)?.name || '', main: l.gl_code === gl,
        months: ms.map((x) => ({ m: labels[x.i], before: r2(x.b), after: r2(x.a) })), before: r2(sum(o)), after: r2(sum(l.months)) };
    }).filter(Boolean).sort((a: any, b: any) => (b.main ? 1 : 0) - (a.main ? 1 : 0) || Math.abs(b.after - b.before) - Math.abs(a.after - a.before));
    // lines a recalculation alone would move (the budget was last built on older formulas)
    const savedBy = new Map(lb.lines.map((l) => [l.gl_code, l.months]));
    const stale = now.filter((l) => { const o = savedBy.get(l.gl_code) || zero12(); return l.months.some((v, i) => Math.abs((Number(v) || 0) - (Number(o[i]) || 0)) >= 1); }).length;
    const noi = (ls: BudgetLine[]) => r2(sum(rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get('7280') || zero12()));
    // the check's line as SAVED vs as it would be saved: when the fix is already the default, this is what the save moves
    const savedL = savedBy.get(gl) || zero12(), builtL = built.find((l) => l.gl_code === gl)?.months || zero12();
    const recalcMain = builtL.map((v, i) => ({ i, b: Number(savedL[i]) || 0, a: Number(v) || 0 })).filter((x) => Math.abs(x.a - x.b) >= 1)
      .map((x) => ({ m: labels[x.i], before: r2(x.b), after: r2(x.a) }));
    const row = { id, code, what, changes, stale, recalcMain, savedBefore: r2(sum(savedL)), noiSaved: noi(lb.lines), noiBefore: noi(now), noiAfter: noi(built) };
    if (dryRun) { out.push(row); continue; }
    await captureSnapshot(lb, `Before review fix ${gl}`, user);
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inp)]);
    const lb2 = (await loadBudget(id))!;
    await saveLines(id, buildLines(lb2, inp, lb2.lines).lines, true);
    out.push(row);
  }
  if (!dryRun) logChange(user, 'review fix', { rule: rule.id, gl, ids });
  res.json({ ok: true, dryRun, rule: rule.id, gl, results: out });
}));

/* Rename the Summary panel's column headers ("Nov. 23 T12" …) — no recalculation. */
router.post('/budgets/:id/summary-labels', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const cur = { ...((lb.budget.inputs?.summaryLabels as any) || {}) };
  for (const k of ['t12', 't4', 'draft'] as const) {
    if (req.body?.[k] === undefined) continue;
    const v = String(req.body[k] || '').trim().slice(0, 40);
    if (v) cur[k] = v; else delete cur[k];
  }
  const inputs = { ...(lb.budget.inputs || {}), summaryLabels: Object.keys(cur).length ? cur : null };
  await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify(inputs)]);
  res.json(budgetView((await loadBudget(id))!));
}));

/* What the compare card's Target column ties to: the T12 (default) or the T3 annualized (Troy 2026-11-12).
   A view choice only — nothing is recalculated. */
router.post('/budgets/:id/tie-basis', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const basis = req.body?.basis === 't3' ? 't3' : 't12';
  if (basis === 't3' && !lb.refs.some((r) => r.key === 'ann3')) return res.status(400).json({ error: 'No T3 annualized on file for this budget' });
  const inputs = { ...(lb.budget.inputs || {}), tieBasis: basis === 't3' ? 't3' : undefined };
  await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify(inputs)]);
  res.json(budgetView((await loadBudget(id))!));
}));
/* Save the compare card's typed growth targets (T12 and / or T3) WITHOUT recalculating: a target feeds no line
   until "tie" is pressed. Saving through PUT /budgets/:id rebuilt every line, so typing a target on a budget built
   on older formulas quietly moved numbers nobody picked (Troy's rule: never auto-adjust). Body: { growthTargets?,
   growthTargetsT3? } — each a full map of subtotal -> growth (fraction); null clears it. */
router.post('/budgets/:id/targets', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const clean = (o: any): Record<string, number> => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => /^[\w]{1,12}$/.test(k) && Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)]));
  const inputs: any = { ...(lb.budget.inputs || {}) };
  for (const k of ['growthTargets', 'growthTargetsT3'] as const) if (req.body?.[k] !== undefined) inputs[k] = clean(req.body[k]);
  await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify(inputs)]);
  res.json(budgetView((await loadBudget(id))!));
}));

/* Sign-off on the defaults a budget is running on (Troy 2026-11-09, devil's advocate #4):
   records who reviewed them and a fingerprint of what they were, WITHOUT regenerating —
   the editor shows "changed since reviewed" when the fingerprint no longer matches. */
router.post('/budgets/:id/ack-defaults', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const hash = String(req.body?.hash || '').slice(0, 4000);
  const ack = req.body?.clear ? null : { by: req.session.username || '', at: new Date().toISOString(), hash };
  const inputs = { ...(lb.budget.inputs || {}), defaultsAck: ack };
  await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify(inputs)]);
  logChange(req.session.username || '', ack ? 'review budget defaults' : 'clear defaults review', { id });
  res.json(budgetView((await loadBudget(id))!));
}));

router.post('/budgets/:id/tie-noi', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const ref = refOf(lb);
  if (!ref) return res.status(400).json({ error: lb.annual ? 'No statement linked to compare to' : 'No UW snapshot linked' });
  // optional chooser: which categories flex — persisted for future ties/regens
  let flex: string[] = lb.budget.inputs?.noiFlexPcodes || DEFAULT_NOI_FLEX;
  let inclFormulas: boolean = lb.budget.inputs?.noiFlexFormulas === true;
  if (typeof req.body?.includeFormulas === 'boolean') inclFormulas = req.body.includeFormulas;
  if ((Array.isArray(req.body?.flexPcodes) && req.body.flexPcodes.length) || typeof req.body?.includeFormulas === 'boolean') {
    if (Array.isArray(req.body?.flexPcodes) && req.body.flexPcodes.length) flex = req.body.flexPcodes.map(String);
    await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify({ ...lb.budget.inputs, noiFlexPcodes: flex, noiFlexFormulas: inclFormulas })]);
  }
  const lines = applyRounding(tieNoiToUw(lb.lines, lb.coaMap, ref.noi, flex, inclFormulas));
  await saveLines(id, lines);
  logChange(req.session.username || '', `tie NOI to ${lb.refLabel}`, { id, target: ref.noi, flex });
  res.json(budgetView((await loadBudget(id))!));
}));

router.post('/budgets/:id/tie-income', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const ref = refOf(lb);
  if (!ref) return res.status(400).json({ error: lb.annual ? 'No statement linked to compare to' : 'No UW snapshot linked' });
  // optional chooser: which contra-income line absorbs — persisted as the default
  let gl = lb.budget.inputs?.tieIncomeGl || '5003';
  if (typeof req.body?.gl === 'string' && req.body.gl) {
    gl = req.body.gl;
    await query('update budgets set inputs=$2 where id=$1', [id, JSON.stringify({ ...lb.budget.inputs, tieIncomeGl: gl })]);
  }
  const lines = applyRounding(tieIncomeToUw(lb.lines, lb.coaMap, ref.egi, gl));
  await saveLines(id, lines);
  logChange(req.session.username || '', `tie income to ${lb.refLabel}`, { id, target: ref.egi, gl });
  res.json(budgetView((await loadBudget(id))!));
}));

/* Bulk MROUND: sets a STANDING per-line rounding multiple — a modifier that
   applies immediately and re-applies after every regeneration / formula
   change. NOT a lock: lines stay live on their formulas. multiple=0 clears. */
router.post('/budgets/:id/round', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const multiple = Number(req.body?.multiple);
  const gls: string[] = Array.isArray(req.body?.gls) ? req.body.gls.map(String) : [];
  if (!Number.isFinite(multiple) || multiple < 0) return res.status(400).json({ error: 'multiple must be ≥ 0 (0 clears rounding)' });
  if (!gls.length) return res.status(400).json({ error: 'pick at least one line' });
  const glSet = new Set(gls);
  let touched = 0;
  let lines = lb.lines.map((l) => {
    if (!glSet.has(l.gl_code)) return l;
    touched++;
    return { ...l, round: multiple };
  });
  if (!touched) return res.status(400).json({ error: 'no matching lines' });
  if (multiple === 0) {
    // clearing: regenerate so non-overridden lines return to unrounded values
    await saveLines(id, lines);
    const lb2 = (await loadBudget(id))!;
    const built = buildLines(lb2, lb2.budget.inputs, lb2.lines);
    await saveLines(id, built.lines, true);
  } else {
    lines = applyRounding(lines);
    await saveLines(id, lines);
  }
  logChange(req.session.username || '', 'set standing MROUND', { id, multiple, lines: touched });
  res.json(budgetView((await loadBudget(id))!));
}));

/* ANNUAL growth-target tie. Troy: nothing derives from an underwriting — each
   subtotal gets a growth % vs the reference (T12 / CY budget) and "tie" moves
   the growth FACTORS of that subtotal's T12-based lines (uniform shift) until
   the subtotal lands on reference × (1 + target). GPR solves the uniform
   monthly % instead; a subtotal with no factor-driven lines falls back to a
   proportional rebalance. 'opex' spreads over every expense category but the
   management fee; 'noi' sets the opex total that yields the NOI target. */
const GROWTH_EXPENSE_PCODES = ['6', '8', '9', '10', '11', '12', '13', '14'];
router.post('/budgets/:id/tie-growth', h(async (req, res) => {
  const id = Number(req.params.id);
  const key = String(req.body?.pcode || '');
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.annual) return res.status(400).json({ error: 'Growth targets are for annual budgets' });
  // a new acquisition's year runs off its Year-1 plan: the plan is laid over every unlocked NOI line as the last
  // step of every build, so moving formulas here would change nothing. Say so instead of doing nothing.
  const ref = refOf(lb);
  if (!ref) return res.status(400).json({ error: 'No statement linked to compare to' });
  /* A NEW ACQUISITION'S YEAR RUNS OFF THE ACQUISITION PLAN (Troy 2026-11-13: "or tie any categories to UW"). The plan is
     laid over every unlocked NOI line last, so moving formulas would be undone. "tie" here scales the category's plan
     lines by one factor (inputs.acqTie[pcode], applied in buildLines' overlay) until the category lands on UW × (1 +
     target). Lines off the plan, contracts and locked lines are not moved; their gap stays as variance. Rent-roll GPR
     (category 1 with a rent roll, and the GPR lever) still solves the monthly steps below. { clear: true } unties. */
  if (acqPlanOn(lb.budget.inputs, lb.y1Plan)) {
    const lever0 = req.body?.lever === 'gpr' ? 'gpr' : 'vacancy';
    const rollOn = Number(lb.budget.inputs?.gpr?.baseMonthly) > 0;
    if (key === '7') return res.status(400).json({ error: 'Management fee follows income — set its % under Assumptions' });
    if (key === 'loss') return res.status(400).json({ error: 'Loss to lease is its own model (UAD burnoff / flat / ramp) — set it under Assumptions' });
    const viaSteps = (key === '1' && rollOn) || ((key === 'rental' || key === 'income') && lever0 === 'gpr');
    if ((key === 'rental' || key === 'income') && lever0 === 'gpr' && !rollOn) return res.status(400).json({ error: 'GPR runs on the acquisition plan here (no UAD linked), so there are no market-rent steps to solve. Tie with the vacancy lever, or tie the categories. Nothing was changed.' });
    if (!viaSteps) {
      const pinputs: BudgetInputs = JSON.parse(JSON.stringify(lb.budget.inputs));
      const members: string[] = key === 'opex' || key === 'noi' ? GROWTH_EXPENSE_PCODES : key === 'rental' || key === 'income' ? ['3'] : [key];
      if (!['rental', 'income', 'opex', 'noi'].includes(key) && !(PCODES as readonly string[]).includes(key)) return res.status(400).json({ error: `Unknown subtotal ${key}` });
      const tie0: Record<string, number> = { ...((pinputs as any).acqTie || {}) };
      const user0 = req.session.username || '';
      const build = (t: Record<string, number>): BudgetLine[] => { (pinputs as any).acqTie = t; return buildLines({ ...lb, budget: { ...lb.budget, inputs: pinputs } }, pinputs, lb.lines).lines; };
      if (req.body?.clear) {
        const t = { ...tie0 }; for (const p of members) delete t[p];
        // the tie keys whose categories are no longer tied are forgotten (a formula set re-solves the rest)
        const tk = { ...((pinputs as any).acqTieKeys || {}) } as Record<string, number>;
        const memOf = (k: string) => (k === 'opex' || k === 'noi' ? GROWTH_EXPENSE_PCODES : k === 'rental' || k === 'income' ? ['3'] : [k]);
        for (const k of Object.keys(tk)) if (memOf(k).some((p) => members.includes(p))) delete tk[k];
        (pinputs as any).acqTieKeys = tk;
        const lines = build(t);
        await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(pinputs)]);
        await saveLines(id, lines, true);
        logChange(user0, 'untie category from UW', { id, pcode: key });
        return res.json(budgetView((await loadBudget(id))!));
      }
      const pct = req.body?.pct != null && req.body.pct !== '' ? Number(req.body.pct) : Number((lb.budget.inputs as any)?.growthTargets?.[key] ?? 0);
      if (!Number.isFinite(pct)) return res.status(400).json({ error: `No target for ${key}` });
      const pc = (gl: string) => { const a = lb.coaMap.get(gl); return a?.kind === 'detail' ? String(a.pcode || '') : ''; };
      const catSum = (ls: BudgetLine[], ps: string[]) => ls.reduce((a, l) => (ps.includes(pc(l.gl_code)) ? r2(a + sum(l.months)) : a), 0);
      const totOf = (ls: BudgetLine[], code: string) => sum(rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get(code) || zero12());
      const planSum = (ls: BudgetLine[]) => ls.reduce((a, l) => (members.includes(pc(l.gl_code)) && !l.override && (l.driver as any)?.acq ? a + sum(l.months) : a), 0);
      let want: number, measure: (ls: BudgetLine[]) => number;
      if (key === 'rental') { want = r2(['1', 'loss', '2', '3'].reduce((a, p) => a + (ref.y1[p] || 0), 0) * (1 + pct)); measure = (ls) => totOf(ls, '5070'); }
      else if (key === 'income') { want = r2(ref.egi * (1 + pct)); measure = (ls) => totOf(ls, '5500'); }
      else if (key === 'opex') { want = r2(ref.toe * (1 + pct) - catSum(lb.lines, ['7'])); measure = (ls) => catSum(ls, members); }
      else if (key === 'noi') { const t0 = computeTieout(lb.lines, lb.coaMap, ref); want = r2(t0.egi.budget - ref.noi * (1 + pct) - catSum(lb.lines, ['7'])); measure = (ls) => catSum(ls, members); }
      else { want = r2((ref.y1[key] || 0) * (1 + pct)); measure = (ls) => catSum(ls, members); }
      const scaled = (x: number) => { const t = { ...tie0 }; for (const p of members) t[p] = Math.max(0, Math.round((tie0[p] ?? 1) * x * 1e6) / 1e6); return t; };
      let x = 1;
      let lines = build(scaled(1));
      let f = measure(lines);
      const onPlan = planSum(lines);
      if (!onPlan) return res.status(400).json({ error: 'Every line in this subtotal is off the acquisition plan, a contract or locked, so there is nothing on the plan to scale. Change those lines on their rows (or put them back on the UW plan). Nothing was changed.' });
      let slope = onPlan;
      const tol = Math.max(1, Math.abs(want) * 0.0005);
      for (let pass = 0; pass < 12 && Math.abs(want - f) > tol; pass++) {
        const nx = Math.max(0, x + (want - f) / (slope || 1e-9));
        const nl = build(scaled(nx));
        const nf = measure(nl);
        if (Math.abs(nx - x) > 1e-12 && Math.abs(nf - f) > 1e-6) slope = (nf - f) / (nx - x);
        x = nx; f = nf; lines = nl;
        if (x === 0) break;
      }
      if (Math.abs(want - f) > Math.max(tol, Math.abs(want) * 0.001)) {
        return res.status(400).json({ error: `Scaling the plan lines does not get this subtotal to ${(pct * 100).toFixed(2)}% over UW (it stops at ${Math.round(f).toLocaleString()} against ${Math.round(want).toLocaleString()}) — the rest sits in lines off the plan, contracts or locked lines. Nothing was changed.` });
      }
      (pinputs as any).acqTie = scaled(x);
      // which subtotal was tied and to what (a formula set re-solves it on another budget, Troy 2026-11-18); a tie on
      // OpEx / NOI replaces the single-category ties under it
      {
        const tk = { ...((pinputs as any).acqTieKeys || {}) } as Record<string, number>;
        const memOf = (k: string) => (k === 'opex' || k === 'noi' ? GROWTH_EXPENSE_PCODES : k === 'rental' || k === 'income' ? ['3'] : [k]);
        for (const k of Object.keys(tk)) if (k !== key && memOf(k).some((p) => members.includes(p))) delete tk[k];
        tk[key] = pct;
        (pinputs as any).acqTieKeys = tk;
      }
      await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(pinputs)]);
      await saveLines(id, lines, true);
      logChange(user0, 'tie category to UW (acquisition plan)', { id, pcode: key, pct, target: want, factor: Math.round(x * 1e6) / 1e6 });
      return res.json(budgetView((await loadBudget(id))!));
    }
  }
  const inputs: BudgetInputs = JSON.parse(JSON.stringify(lb.budget.inputs));
  // TIE BASIS (Troy 2026-11-12: "Need an option of which to tie to, T3 or T12. It can be a toggle"): with
  // basis 't3' the % is growth over the T3 annualized (last three actual months x 4). Its targets are kept
  // apart (growthTargetsT3) so flipping the toggle never rewrites the T12 ones. The tie itself is unchanged:
  // the T3 target is turned into the same dollar subtotal, expressed as growth over the reference.
  const basis: 't12' | 't3' = req.body?.basis === 't3' ? 't3' : 't12';
  const tmap: 'growthTargets' | 'growthTargetsT3' = basis === 't3' ? 'growthTargetsT3' : 'growthTargets';
  const targets = { ...((inputs as any)[tmap] || {}) };
  const pctIn = req.body?.pct != null && req.body.pct !== '' ? Number(req.body.pct) : targets[key];
  if (!Number.isFinite(pctIn)) return res.status(400).json({ error: `No growth target set for ${key}` });
  if (key === '7') return res.status(400).json({ error: 'Management fee follows income — set its % under Assumptions' });
  targets[key] = pctIn;
  (inputs as any)[tmap] = targets;
  // the subtotal of `key` in a reference column (UwSnapshotData shape: y1 by pcode + egi / toe / noi)
  const subOf = (c: { y1: Record<string, number>; egi: number; toe: number; noi: number }): number =>
    key === 'rental' ? ['1', 'loss', '2', '3'].reduce((a, p) => a + (c.y1[p] || 0), 0)
      : key === 'income' ? c.egi : key === 'opex' ? c.toe : key === 'noi' ? c.noi : (c.y1[key] || 0);
  let pct = pctIn;
  let t3Sub: number | null = null;
  if (basis === 't3') {
    const t3 = lb.refs.find((r) => r.key === 'ann3')?.cat;
    if (!t3) return res.status(400).json({ error: 'No T3 annualized on file for this budget (it needs at least three months of actuals) — tie to the T12' });
    t3Sub = subOf(t3 as any);
    const refSub = subOf(ref as any);
    if (!t3Sub || !refSub) return res.status(400).json({ error: `Nothing in this subtotal on the ${t3Sub ? 'reference' : 'T3 annualized'} to grow from` });
    pct = (t3Sub * (1 + pctIn)) / refSub - 1;
  }
  const user = req.session.username || '';

  // which detail lines move, and what their total must become
  let members: string[];
  let target: number;
  const catOf = (lines: BudgetLine[], ps: string[]) => lines.reduce((a, l) => { const acc = lb.coaMap.get(l.gl_code); return acc?.kind === 'detail' && ps.includes(acc.pcode || '') ? r2(a + sum(l.months)) : a; }, 0);
  if (key === 'rental' || key === 'income') {
    // Total Rental Income / Total Income (exec team 2027: the totals that must hold). Troy picks the lever:
    //  'vacancy' scales the monthly vacancy % (shape kept) — rental income moves almost 1:1 with it;
    //  'gpr' solves the market-rent steps. With loss to lease following GPR (per-lease burnoff), most of
    //  a market-rent change lands in loss to lease, so GPR alone often cannot reach the target.
    // Secant passes on the measured response; a target the lever cannot reach is refused, not saved.
    const lever: 'vacancy' | 'gpr' = req.body?.lever === 'vacancy' ? 'vacancy' : req.body?.lever === 'gpr' ? 'gpr' : (inputs.tieLevers?.[key] || 'vacancy');
    const code = key === 'rental' ? '5070' : '5500';
    const refTot = key === 'rental' ? ['1', 'loss', '2', '3'].reduce((a, p) => a + (ref.y1[p] || 0), 0) : ref.egi;
    if (!refTot) return res.status(400).json({ error: 'No reference total to grow from' });
    const want = r2(refTot * (1 + pct));
    const totOf = (ls: BudgetLine[]) => sum(rollup(new Map(ls.map((l) => [l.gl_code, l.months]))).get(code) || zero12());
    const lineOf = (ls: BudgetLine[], gl: string) => ls.find((l) => l.gl_code === gl);
    const steps0 = (inputs.gpr?.growthPct || zero12()).slice() as Months;
    const vac0 = (inputs.vacancyPct || zero12()).slice() as Months;
    const base = inputs.gpr?.baseMonthly > 0 ? inputs.gpr.baseMonthly : (lb.actualCal?.['4994'] || zero12())[(lb.lastMonth || 10) - 1] || 0;
    if (lever === 'gpr') {
      if (lineOf(lb.lines, '4994')?.override) return res.status(400).json({ error: 'GPR is overridden — release it first' });
      if (!base) return res.status(400).json({ error: 'No GPR base (UAD or last actual month)' });
    } else {
      if (lineOf(lb.lines, '5031')?.override) return res.status(400).json({ error: 'Vacancy (5031) is overridden — release it first' });
      if (!vac0.some((v) => v)) return res.status(400).json({ error: 'No vacancy % to scale — set it under Assumptions' });
    }
    let solved: ReturnType<typeof gprStepsForTarget> | null = null;
    const build = (x: number): BudgetLine[] => {
      if (lever === 'gpr') {
        solved = gprStepsForTarget(base, steps0, x);
        inputs.gpr = { ...(inputs.gpr || { baseMonthly: 0, growthPct: zero12() }), growthPct: solved.growthPct };
      } else inputs.vacancyPct = vac0.map((v) => Math.max(0, Math.round(v * x * 1e6) / 1e6)) as Months;
      return buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lb.lines).lines;
    };
    const tol = Math.max(1, Math.abs(want) * 0.0002);
    // the GPR solver works on the rent roll GPR (4994 + HAP)
    let x = lever === 'gpr' ? ['4994', '4995', '4996'].reduce((a, g) => a + sum(lineOf(lb.lines, g)?.months || zero12()), 0) : 1;
    let f = totOf(lb.lines);
    const vacDollars = -sum(lineOf(lb.lines, '5031')?.months || zero12());
    let slope = lever === 'gpr' ? (x ? f / x : 1) : -(vacDollars || 1);
    let lines = lb.lines;
    for (let pass = 0; pass < 12 && Math.abs(want - f) > tol; pass++) {
      let nx = x + (want - f) / (slope || 1e-9);
      if (lever === 'vacancy') nx = Math.max(0, nx);
      const nl = build(nx);
      const nf = totOf(nl);
      if (Math.abs(nx - x) > 1e-12 && Math.abs(nf - f) > 1e-6) slope = (nf - f) / (nx - x);
      x = nx; f = nf; lines = nl;
      if (lever === 'vacancy' && x === 0 && f < want) break;              // vacancy is already zero
    }
    if (Math.abs(want - f) > Math.max(tol, Math.abs(want) * 0.001)) {
      // say it on the basis the target was typed on
      const reach = t3Sub ? (f - t3Sub) / Math.abs(t3Sub) : (f - refTot) / Math.abs(refTot);
      return res.status(400).json({ error: `${lever === 'gpr' ? 'GPR' : 'Vacancy'} alone does not get ${key === 'rental' ? 'Total Rental Income' : 'Total Income'} to ${(pctIn * 100).toFixed(2)}% over the ${t3Sub ? 'T3 annualized' : 'reference'} — it reaches ${(reach * 100).toFixed(2)}%.${lever === 'gpr' ? ' Loss to lease follows GPR, so most of a market-rent change lands there; try vacancy, or the loss-to-lease renewal / burnoff boxes.' : ''} Nothing was changed.` });
    }
    inputs.tieLevers = { ...(inputs.tieLevers || {}), [key]: lever };
    const how = lever === 'gpr' ? `GPR to ${Math.round(x)}${solved ? ` — ${gprStepsSummary((solved as any).growthPct)}` : ''}` : `vacancy % scaled ×${x.toFixed(4)}`;
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
    await saveLines(id, lines, true);
    logChange(user, 'tie growth target', { id, pcode: key, pct: pctIn, basis, target: want, lever, how });
    return res.json(budgetView((await loadBudget(id))!));
  }
  if (key === 'opex') { members = GROWTH_EXPENSE_PCODES; target = r2(ref.toe * (1 + pct) - catOf(lb.lines, ['7'])); }
  else if (key === 'noi') {
    const tie = computeTieout(lb.lines, lb.coaMap, ref);
    members = GROWTH_EXPENSE_PCODES;
    target = r2(tie.egi.budget - ref.noi * (1 + pct) - catOf(lb.lines, ['7']));
  } else {
    if (!(PCODES as readonly string[]).includes(key)) return res.status(400).json({ error: `Unknown subtotal ${key}` });
    members = [key]; target = r2((ref.y1[key] || 0) * (1 + pct));
  }

  let lines = lb.lines;
  let how = '';
  if (key === 'loss') return res.status(400).json({ error: 'Loss to lease is its own model (UAD burnoff / flat / ramp) — set it under Assumptions' });
  if (key === '2' || key === '3') {
    // contra-income: the lines are % of GPR (+ vacancy %, + flat October lines) —
    // scale every percentage by the same k so the subtotal lands exactly
    // (recapture rides on the other concessions and scales by itself)
    if (!catOf(lines, [key])) return res.status(400).json({ error: 'Nothing in this subtotal to scale' });
    let kTotal = 1;
    for (let pass = 0; pass < 4; pass++) {
      const cur = catOf(lines, [key]);
      if (!cur || Math.abs(target - cur) <= Math.max(1, Math.abs(target) * 0.0005)) break;
      const k = target / cur;
      kTotal *= k;
      const pg = { ...(inputs.pctGpr || {}) };
      const gg = { ...((inputs.baseline && inputs.baseline.glGrowth) || {}) };
      for (const l of lines) {
        const acc = lb.coaMap.get(l.gl_code);
        if (acc?.kind !== 'detail' || acc.pcode !== key || l.override) continue;
        const d: any = l.driver || {};
        if (d.method === 'pctGpr') pg[l.gl_code] = Math.round(d.pct * k * 1e6) / 1e6;
        else if (d.method === 'vacancy') inputs.vacancyPct = (inputs.vacancyPct || []).map((v) => Math.round(v * k * 1e6) / 1e6) as Months;
        else if (d.method === 'baseline') gg[l.gl_code] = Math.max(-0.95, Math.round(((1 + (d.pct || 0)) * k - 1) * 1e6) / 1e6);
      }
      inputs.pctGpr = pg;
      inputs.baseline = { ...(inputs.baseline || ({} as any)), glGrowth: gg };
      lines = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lines).lines;
    }
    how = `percentages scaled ×${kTotal.toFixed(4)}`;
  } else if (key === '1') {
    // GPR: base × Σ cumulative steps = target (bisection), pattern preserved
    const gprLine = lines.find((l) => l.gl_code === '4994');
    if (gprLine?.override) return res.status(400).json({ error: 'GPR is overridden — release it first' });
    const base = inputs.gpr?.baseMonthly > 0 ? inputs.gpr.baseMonthly : (lb.actualCal?.['4994'] || zero12())[(lb.lastMonth || 10) - 1] || 0;
    if (!base) return res.status(400).json({ error: 'No GPR base (UAD or last actual month)' });
    // the month steps on file keep their places and scale together; only a
    // budget with NO steps falls back to a uniform monthly rate
    const solved = gprStepsForTarget(base, inputs.gpr?.growthPct as Months | undefined, target);
    inputs.gpr = { ...(inputs.gpr || { baseMonthly: 0, growthPct: zero12() }), growthPct: solved.growthPct };
    lines = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lines).lines;
    how = solved.k != null ? `GPR steps scaled ×${solved.k} — ${gprStepsSummary(solved.growthPct)}`
      : `GPR uniform monthly growth ${((solved.g || 0) * 100).toFixed(3)}% (no month steps were set — put increases in specific months under GPR to keep them there)`;
  } else {
    const isMember = (l: BudgetLine) => { const acc = lb.coaMap.get(l.gl_code); return acc?.kind === 'detail' && members.includes(acc.pcode || ''); };
    const adjustable = (l: BudgetLine) => { const d: any = l.driver; return isMember(l) && !l.override && d?.method === 'baseline' && d.src !== 'budget' && !d.pcts && sum(l.months) !== 0; };
    if (!lines.some(adjustable)) {
      if (members.length > 1) return res.status(400).json({ error: 'No trailing-12 × factor lines left to move in the expense categories' });
      lines = rebalanceCategory(lines, lb.coaMap, key, target);
      how = 'proportional rebalance (no factor-driven lines)';
    } else {
      // up to 4 passes: MROUND and the Jan/Dec edge rules make the response slightly non-linear
      let shiftTotal = 0;
      // secant steps: the first shift assumes only the factor lines move; the
      // measured response then sets the slope (burden lines ride on wages, MROUNDs
      // and the Jan/Dec edge rules make it non-linear) — lands in 2–3 passes
      let prevCur: number | null = null, prevDelta = 0;
      for (let pass = 0; pass < 10; pass++) {
        const cur = catOf(lines, members);
        if (Math.abs(target - cur) <= Math.max(1, Math.abs(target) * 0.0005)) break;
        const adj = lines.filter(adjustable);
        const pctOf = (l: BudgetLine): number => (l.driver as any)?.pct || 0;
        const effBase = adj.reduce((a, l) => a + sum(l.months) / (1 + pctOf(l)), 0);
        if (!effBase) break;
        const slope = prevCur != null && prevDelta && (cur - prevCur) / prevDelta > effBase * 0.2 ? (cur - prevCur) / prevDelta : effBase;
        const delta = (target - cur) / slope;
        prevCur = cur; prevDelta = delta;
        shiftTotal += delta;
        const gg = { ...((inputs.baseline && inputs.baseline.glGrowth) || {}) };
        for (const l of adj) gg[l.gl_code] = Math.max(-0.95, Math.round((pctOf(l) + delta) * 1e6) / 1e6);
        inputs.baseline = { ...(inputs.baseline || ({} as any)), glGrowth: gg };
        lines = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lines).lines;
      }
      how = `growth factors shifted ${(shiftTotal * 100).toFixed(2)} pts`;
    }
  }
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
  await saveLines(id, lines, true);
  logChange(user, 'tie growth target', { id, pcode: key, pct: pctIn, basis, target, how });
  res.json(budgetView((await loadBudget(id))!));
}));

/* QUARTER SHIFT (Troy 2026-11-11): preview, apply or clear `inputs.qShift`. Preview builds the budget
   with the shift and reports NOI by quarter before / after and what each picked line moved; nothing is
   saved unless apply=true and the shift lands (a shift the picked lines cannot fully carry is refused). */
router.post('/budgets/:id/qshift', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.annual) return res.status(400).json({ error: 'The quarter shift is for annual budgets' });
  const body = req.body || {};
  const inputs: BudgetInputs = JSON.parse(JSON.stringify(lb.budget.inputs));
  const before = effectiveLines(lb);
  if (body.clear) {
    inputs.qShift = null;
  } else {
    const targets = (Array.isArray(body.targets) ? body.targets : []).slice(0, 4).map((v: any) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)));
    while (targets.length < 4) targets.push(null);
    const gls = (Array.isArray(body.gls) ? body.gls : []).map(String).filter((g: string) => /^\d{4}$/.test(g));
    if (!targets.some((v: any) => v != null)) return res.status(400).json({ error: 'Type the NOI share for at least one quarter' });
    if (!gls.length && !body.vacancy && !body.increases) return res.status(400).json({ error: 'Pick what carries the shift: expense lines, vacancy timing, or phasing the expense increases' });
    inputs.qShift = { targets, gls, vacancy: !!body.vacancy, increases: !!body.increases };
  }
  const built = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lb.lines).lines;
  const after = effectiveLines({ ...lb, lines: built, budget: { ...lb.budget, inputs } });
  const nb = noiQuarters(before), na = noiQuarters(after);
  const qOf = (m: Months) => [0, 1, 2, 3].map((q) => r2(m[q * 3] + m[q * 3 + 1] + m[q * 3 + 2]));
  const moved = built.filter((l) => (l.driver as any)?.qShift).map((l) => {
    const b = before.find((x) => x.gl_code === l.gl_code);
    const qb = qOf(b ? b.months : zero12()), qa = qOf(l.months);
    return { gl: l.gl_code, name: lb.coaMap.get(l.gl_code)?.name || '', before: qb, after: qa, moved: r2(qa.reduce((a, v, q) => a + Math.abs(v - qb[q]), 0) / 2) };
  });
  const lam = (built.find((l) => (l.driver as any)?.qShift)?.driver as any)?.qShift?.lam ?? null;
  const targets = (built.find((l) => (l.driver as any)?.qShift)?.driver as any)?.qShift?.targets || null;
  // typed lines and a new acquisition's Year-1 months are laid on after the engine: check the shares really land
  const naTot = na.reduce((a, b) => a + b, 0);
  const landed = !targets || (naTot !== 0 && na.every((v, q) => Math.abs(v / naTot - targets[q]) < 0.002));
  const report = { before: nb, after: na, moved, lam, capped: lam != null && lam < 0.999, targets, landed };
  if (body.apply) {
    if (!body.clear && (!moved.length || report.capped || !landed)) return res.status(400).json({ error: report.capped ? `The picked lines can only carry ${Math.round((lam || 0) * 100)}% of that shift without a quarter dropping under half its formula amount — pick more lines or a smaller shift. Nothing was changed.` : !moved.length ? 'None of the picked lines could move (typed, contract or no amount). Nothing was changed.' : 'The shift does not land: typed lines or the Year-1 plan months hold part of those quarters in place. Nothing was changed.', report });
    await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(inputs)]);
    await saveLines(id, built, true);
    logChange(req.session.username || '', body.clear ? 'quarter shift cleared' : 'quarter shift', { id, qShift: inputs.qShift });
    return res.json({ report, view: budgetView((await loadBudget(id))!) });
  }
  res.json({ report });
}));

router.post('/budgets/:id/rebalance', h(async (req, res) => {
  const id = Number(req.params.id);
  const pcode = String(req.body?.pcode || '');
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const inputs: BudgetInputs = lb.budget.inputs;
  // target: abs categories tie to UW $; GPR-relative categories tie to pct × current GPR
  let target: number | null = null;
  const gprAnnual = sum(lb.lines.find((l) => l.gl_code === '4994')?.months || zero12());
  if (lb.annual) {
    // annual: "tie" a category = match the reference (T12 / CY budget) total
    const ref = refOf(lb);
    if (!ref) return res.status(400).json({ error: 'No statement linked to compare to' });
    if (pcode === '7') return res.status(400).json({ error: 'Management fee is % of income — use recalc instead' });
    target = r2(ref.y1[pcode] || 0);
  } else if (['4', '5', '6', '8', '9', '10', '11', '12', '13', '14'].includes(pcode)) {
    if (inputs.catBasis?.[pcode] === 'perUnit' && lb.comps?.units && inputs.units) {
      // per-unit basis: tie to comp $/unit × subject units across the category's detail GLs
      let compCat = 0;
      for (const [gl, v] of Object.entries(lb.comps.byGl)) {
        const acc = lb.coaMap.get(gl);
        if (acc?.kind === 'detail' && acc.pcode === pcode) compCat += v;
      }
      target = r2((compCat / lb.comps.units) * inputs.units);
    } else {
      target = r2(inputs.uwAbs?.[pcode] || 0);
    }
  }
  else if (pcode === '2') target = -r2(inputs.concessionPct * gprAnnual);
  else if (pcode === '3') target = -r2(inputs.rentalLossPct * gprAnnual);
  else if (pcode === 'loss') target = -r2(inputs.ltl.targetPct * gprAnnual);
  else if (pcode === '7') target = null; // mgmt fee is % of income — use recalc instead
  if (target == null) return res.status(400).json({ error: `Category ${pcode} cannot be rebalanced directly` });
  const lines = applyRounding(rebalanceCategory(lb.lines, lb.coaMap, pcode, target));
  await saveLines(id, lines);
  logChange(req.session.username || '', 'rebalance category', { id, pcode, target });
  res.json(budgetView((await loadBudget(id))!));
}));

router.delete('/budgets/:id', requireAdmin, h(async (req, res) => {
  await query('delete from budgets where id=$1', [Number(req.params.id)]);
  logChange(req.session.username || '', 'delete budget', { id: req.params.id });
  res.json({ ok: true });
}));

/* Delete an uploaded snapshot / model. Budget links are FK 'on delete set
   null', so pointing budgets are unlinked automatically; each one is then
   regenerated so its lines stop reflecting the deleted data. */
const SNAPSHOT_KINDS: Record<string, { table: string; col: string; cols?: string[] }> = {
  uw: { table: 'uw_snapshots', col: 'uw_snapshot_id' },
  rent: { table: 'rent_snapshots', col: 'rent_snapshot_id' },
  t12: { table: 't12_snapshots', col: 't12_snapshot_id' },
  comp: { table: 'comp_sets', col: 'comp_set_id' },
  payroll: { table: 'payroll_models', col: 'payroll_model_id' },
  // annual mode: a statement may be a budget's trailing-12 OR its CY budget
  stmt: { table: 'stmt_snapshots', col: 'py_stmt_id', cols: ['py_stmt_id', 'cy_budget_stmt_id'] },
  template: { table: 'template_snapshots', col: 'template_id' },
};
/* Payroll model wage aggregates are EDITABLE — when a re-upload/repoint isn't
   the fix, edit the numbers in place; every budget linked to the model
   regenerates (line overrides are still respected by regenerate). */
router.get('/payroll-models/:id', h(async (req, res) => {
  const r = (await query('select id, label, data from payroll_models where id=$1', [Number(req.params.id)])).rows[0];
  if (!r) return res.status(404).json({ error: 'Not found' });
  res.json({ id: r.id, label: r.label, properties: r.data?.properties || {} });
}));
router.put('/payroll-models/:id', requireAdmin, h(async (req, res) => {
  const id = Number(req.params.id);
  const r = (await query('select data from payroll_models where id=$1', [id])).rows[0];
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { label, properties } = req.body || {};
  const data = { ...r.data };
  if (properties && typeof properties === 'object') {
    const clean: Record<string, Record<string, number>> = {};
    for (const [code, wages] of Object.entries(properties as Record<string, any>)) {
      clean[code] = {};
      for (const [gl, v] of Object.entries(wages || {})) clean[code][gl] = r2(Number(v) || 0);
    }
    data.properties = clean;
    data.editedAt = new Date().toISOString();
  }
  await query('update payroll_models set label=coalesce($2,label), data=$3 where id=$1', [id, label ?? null, JSON.stringify(data)]);
  // linkAll: point EVERY budget at this model — the recovery path when
  // budgets got detached and nothing points anywhere
  if (req.body?.linkAll) {
    await query('update budgets set payroll_model_id=$1, updated_at=now()', [id]);
  }
  const affected = (await query('select id from budgets where payroll_model_id=$1', [id])).rows.map((x: any) => x.id);
  for (const bid of affected) {
    const lb = (await loadBudget(bid))!;
    const built = buildLines(lb, lb.budget.inputs, lb.lines);
    await saveLines(bid, built.lines, true);
  }
  logChange(req.session.username || '', 'edit payroll model', { id, regenerated: affected.length, linkAll: !!req.body?.linkAll });
  res.json({ ok: true, regenerated: affected.length });
}));

router.delete('/uploads/data/:kind/:id', requireAdmin, h(async (req, res) => {
  const k = SNAPSHOT_KINDS[String(req.params.kind)];
  if (!k) return res.status(400).json({ error: `Unknown snapshot kind "${req.params.kind}"` });
  const id = Number(req.params.id);
  const cols = k.cols || [k.col];
  const affected = (await query(`select id, property_code, ${cols.join(', ')} from budgets where ${cols.map((c) => `${c}=$1`).join(' or ')}`, [id])).rows;
  // which column(s) each budget used (stmt kind: actual vs budget statement)
  const stmtKind = k.table === 'stmt_snapshots' ? (await query('select kind from stmt_snapshots where id=$1', [id])).rows[0]?.kind : null;
  const del = await query(`delete from ${k.table} where id=$1`, [id]);
  if (!del.rowCount) return res.status(404).json({ error: 'Not found' });
  // budgets that pointed at the deleted row RE-POINT to the newest remaining
  // upload of the same kind by default (per property where applicable; for
  // payroll, the newest model that covers the property) — so deleting a stale
  // upload swaps budgets to the fresh one and keeps their payroll/rent/T12
  // formulas alive instead of reverting them to UW allocation.
  let repointed = 0;
  for (const b of affected) {
    let replacement: number | null = null;
    if (k.table === 'payroll_models') {
      const rows = await query('select id, data from payroll_models order by created_at desc');
      replacement = rows.rows.find((r: any) => r.data?.properties?.[b.property_code])?.id ?? rows.rows[0]?.id ?? null;
    } else if (k.table === 'comp_sets') {
      replacement = (await query('select id from comp_sets order by created_at desc limit 1')).rows[0]?.id ?? null;
    } else if (k.table === 'stmt_snapshots') {
      replacement = (await query(`select id from stmt_snapshots where property_code=$1 and kind=$2 order by created_at desc limit 1`, [b.property_code, stmtKind || 'actual'])).rows[0]?.id ?? null;
    } else {
      replacement = (await query(`select id from ${k.table} where property_code=$1 order by created_at desc limit 1`, [b.property_code])).rows[0]?.id ?? null;
    }
    const col = k.table === 'stmt_snapshots' ? (stmtKind === 'budget' ? 'cy_budget_stmt_id' : 'py_stmt_id') : k.col;
    await query(`update budgets set ${col}=$2, updated_at=now() where id=$1`, [b.id, replacement]);
    if (replacement) repointed++;
    const lb = (await loadBudget(b.id))!;
    const built = buildLines(lb, lb.budget.inputs, lb.lines);
    await saveLines(b.id, built.lines, true);
  }
  logChange(req.session.username || '', `delete ${req.params.kind} snapshot`, { id, budgets: affected.length, repointed });
  res.json({ ok: true, unlinked: affected.length, repointed });
}));

/* ---------------- exports ---------------- */

/** "Troy Steiss" → "TS" — exports carry the exporter's initials. */
const initialsOf = (user: string): string =>
  (user || '').trim().split(/\s+/).map((w) => w[0]).join('').toUpperCase() || 'XX';
const mmddyyyy = (): string => {
  const n = new Date();
  return `${String(n.getMonth() + 1).padStart(2, '0')}${String(n.getDate()).padStart(2, '0')}${n.getFullYear()}`;
};

/** Review-workbook arguments: acquisition budgets carry the UW book; annual
    budgets carry their reference columns (T12 actuals, CY budget, 4-mo
    annualized) and the template facts instead. */
/** How the trailing-12 was built, for the Budget Comps header (spec 1.5): "T12 = Nov 2025–Oct 2026"; "T12 = Jan–Oct 2026
    × 12/10 (Nov–Dec 2025 excluded)"; a plan-run acquisition: "T12 = Sep–Oct 2026 posted + seller actuals (Nov 2025–Aug
    2026 from the seller T12)". The first one or two owned months are left out on purpose (partial months, unposted bills,
    closing credits and true-ups). */
function t12BasisText(lb: LoadedBudget): string {
  if (!lb.annual || !lb.t12End) return '';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const end = lb.t12End.year * 12 + lb.t12End.month - 1;
  const win = Array.from({ length: 12 }, (_, k) => end - 11 + k);               // absolute months, oldest first
  const name = (a: number) => `${MON[((a % 12) + 12) % 12]} ${Math.floor(a / 12)}`;
  const out = new Set([...(lb.t12Dead || []), ...(lb.t12Startup || []), ...(lb.t12Missing || [])]);
  // runs of consecutive months as "Nov–Dec 2025", "Nov 2025–Aug 2026"
  const runs = (ms: number[]): string => {
    const rs: number[][] = [];
    for (const a of ms) { const last = rs[rs.length - 1]; if (last && last[last.length - 1] === a - 1) last.push(a); else rs.push([a]); }
    return rs.map((r) => {
      const a = r[0], b = r[r.length - 1];
      if (a === b) return name(a);
      return Math.floor(a / 12) === Math.floor(b / 12) ? `${MON[a % 12]}–${name(b)}` : `${name(a)}–${name(b)}`;
    }).join(', ');
  };
  const excluded = win.filter((a) => out.has(name(a)));
  const live = win.filter((a) => !out.has(name(a)));
  if (!excluded.length) return `T12 = ${runs(win)}`;
  const actualLabel = lb.refs.find((r) => r.key === 'actual')?.label || '';
  if (/seller/i.test(actualLabel)) return `T12 = ${runs(live)} posted + seller actuals (${runs(excluded)} from the seller T12)`;
  return `T12 = ${runs(live)} × 12/${live.length} (${runs(excluded)} excluded)`;
}
/** VALUES ON in the labels (Troy 2026-12-03), now always null: EVERY LABEL READS THE T12 SHOWN (Troy 2026-12-04: "Just
    make it so that all labels default to Nov T12"). The email and the exports no longer name a Values on T12; lines left
    on an older one are one-offs, shown on their own rows. */
function valuesOnOf(_lb: LoadedBudget): { mon: string; period: string } | null {
  return null;
}
export function reviewArgs(lb: LoadedBudget, prop: any, compName: string): ReviewArgs {
  return {
    propertyCode: lb.budget.property_code, propertyName: prop?.name || lb.budget.property_code,
    year: lb.budget.year, units: Number(lb.budget.inputs?.units) || prop?.units || 0,
    coa: lb.coa, lines: effectiveLines(lb), inputs: lb.budget.inputs, uw: lb.annual ? null : lb.uw,
    compWeights: lb.annual ? null : (lb.comps?.byGl || null), compUnits: lb.annual ? null : (lb.comps?.units || null), compName,
    annual: lb.annual, refs: lb.annual ? lb.refs : [], refLabel: lb.refLabel, template: lb.template,
    valuesOn: valuesOnOf(lb)?.period ?? null,
    payrollHist: lb.annual ? {
      t12: lb.actualCal, t12Label: lb.refs.find((r) => r.key === 'actual')?.label || 'T12 actuals',
      budget: lb.budgetCal, budgetLabel: lb.refs.find((r) => r.key === 'budget')?.label || 'CY budget',
    } : null,
    // the Budget Comps sheet: its column headers, the property's region, the T12 NOI windows on file
    summaryLabels: summaryLabelsOf(lb),
    region: String(prop?.market || '').trim() || 'Other',
    noiTrend: lb.noiTrend.map((t) => ({ label: t.label, noi: t.noi })),
    t12Basis: summaryBasisText(lb),
    fyBudget: lb.fyBudget ? { label: lb.fyBudget.label, ...refColumn(lb.fyBudget.cal), nMonths: lb.fyBudget.nMonths, period: lb.fyBudget.period,
      sameAsRef: (lb.refs.find((r) => r.key === 'budget')?.period ?? null) === lb.fyBudget.period } : null,
    // the engine's own precedence (generateAnnualLines): typed on the budget, else the UAD leases, else the template's
    expirations: lb.annual ? ((lb.budget.inputs?.expirations || []).some((v: number) => v) ? lb.budget.inputs.expirations
      : lb.leases?.length ? expirationsFromLeases(lb.leases, Number(lb.budget.year), { asOf: lb.rollAsOf, startMonth: Number(lb.budget.inputs?.startMonth) || 1 })
      : lb.template?.leaseExpirations?.some((v: number) => v) ? lb.template.leaseExpirations : null) : null,
    t12End: lb.t12End || null,
    companionNoi: lb.companionNoi,
    companion: companionView(lb),
    // the % over T12 column needs a full year of the property's own history (an acquisition: months since closing)
    histMonths: lb.annual ? Math.min(Number(lb.t12Live) || 12, lb.acquisition?.start && lb.t12End ? (postedSinceClosing(lb.actualCal, lb.t12End, lb.acquisition.start)?.months ?? 12) : 12) : undefined,
  };
}

/** Every export captures the budget as a save point — one per budget per day
    per user (repeat exports of the same state don't stack up). */
async function captureExportPoint(lb: LoadedBudget, user: string): Promise<void> {
  const name = `exported ${initialsOf(user)} ${mmddyyyy()}`;
  const last = (await query(
    'select name, summary from budget_snapshots where budget_id=$1 order by created_at desc limit 1', [lb.budget.id]
  )).rows[0];
  if (last && last.name === name && JSON.stringify(last.summary) === JSON.stringify(snapshotSummary(lb))) return;
  await captureSnapshot(lb, name, user);
}

/** The lines a Yardi CSV carries: the budget's, with HAP taken out of GPR at the last posted month when the budget's HAP
    lines are $0 (hapOutOfGpr; Troy 2026-12-03). Only the CSV: the tool and the draft workbook show the budget as built. */
/** The companion book as the view / workbook show it: the build, its code and name, and check 4 (the fee). */
function companionView(lb: LoadedBudget): { build: CompanionBuild; cfg: CompanionInputs; code: string; name?: string; fee: { expected: number; actual: number; diff: number } | null; solved: boolean; labels: Record<string, string>; spReview: SpReview; spMissing: string[]; histCompare: Record<HistDecMode, HistCompare | null> | null } | null {
  if (!lb.companion) return null;
  const fb = feeBasisOf(lb, lb.budget.inputs, lb.lines);
  const fee = fb ? feeCheck(lb.lines, lb.companion.build, fb.rates, fb.before) : null;
  const d: any = lb.lines.find((l) => l.gl_code === '6112')?.driver || {};
  // the fee's basis carries the companion's income as built now (else a Recalc / save re-solves it)
  const solved = Array.isArray(d.feeExtra) && d.feeExtra.every((v: number, i: number) => Math.abs(v - lb.companion!.build.income[i]) < 1);
  const ml = monthLabels(lb.budget.year, Number(lb.budget.inputs?.startMonth) || 1);
  const b = lb.companion.build;
  const labels = Object.fromEntries(b.lines.map((l) => [l.gl_code, companionDriverLabel(l, b, (i) => ml[i] || '')]));
  const { history, missing } = spHistoryOf(lb);
  const spReview = companionSpReview({ tpnd: lb.lines, build: b, cfg: lb.companion.cfg, history, about: spAboutOf(lb.lines) });
  // the statement grid's history columns (T12 / T11 / T11 + next December's budget), all three built so the toggle is instant
  const t12 = lb.companion.hist?.t12Stmt, startMonth = Number(lb.budget.inputs?.startMonth) || 1;
  const histCompare = t12 ? Object.fromEntries((['keep', 'drop', 'budget'] as HistDecMode[]).map((mode) =>
    [mode, companionHistCompare({ lines: b.lines, startMonth, t12, bud: lb.companion!.hist?.budStmt, mode, fold: CSV_FOLD })])) as Record<HistDecMode, HistCompare | null> : null;
  return { build: b, cfg: lb.companion.cfg, code: lb.companion.code, name: companionNames.get(lb.companion.code), fee, solved, labels, spReview, spMissing: missing, histCompare };
}
/** The SP review's history columns: the parent's T12 and last year's budget (the budget's own reference columns), the
    companion's newest T12 and budget on file; `missing` names the ones not loaded (the Data page takes them). */
function spHistoryOf(lb: LoadedBudget): { history: SpHistory[]; missing: string[] } {
  const P = String(lb.budget.property_code).toUpperCase(), C = String(lb.companion?.code || '').toUpperCase();
  const spOnly = (t: Record<string, number> | undefined): Record<string, number> => Object.fromEntries(Object.entries(t || {}).filter(([gl]) => +gl >= 7321 && +gl <= 7499).map(([gl, v]) => [gl, r2(Number(v) || 0)]));
  const ref = (key: string) => lb.refs.find((r) => r.key === key) as any;
  const a = ref('actual'), bud = ref('budget');
  const history: SpHistory[] = [], missing: string[] = [];
  if (a) history.push({ label: `${P} T12`, period: a.period || '', by: spOnly(a.byGl) }); else missing.push(`${P} T12`);
  const ct = lb.companion?.hist?.t12;
  if (ct) history.push(ct); else missing.push(`${C} T12`);
  if (bud) history.push({ label: `${P} budget`, period: bud.period || '', by: spOnly(bud.byGl) }); else missing.push(`${P} budget`);
  const cb = lb.companion?.hist?.budget;
  if (cb) history.push(cb); else missing.push(`${C} budget`);
  return { history, missing };
}
/** What each SP line of the parent is built from, in words: its note, the contracts on it, typed or a formula. */
function spAboutOf(lines: BudgetLine[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of lines) {
    if (!(+l.gl_code >= 7321 && +l.gl_code <= 7489)) continue;
    const d: any = l.driver || {};
    const parts: string[] = [];
    if (l.note) parts.push(String(l.note));
    if (d.method === 'contract' && Array.isArray(d.items)) parts.push(d.items.map((x: any) => `${x.vendor || 'contract'} $${Math.round(Number(x.annual) || 0).toLocaleString('en-US')}`).join(', '));
    else if (l.override || d.method === 'manual') { if (!parts.length) parts.push('typed on the grid'); }
    else if (d.method) parts.push(String(d.method));
    out[l.gl_code] = parts.join(' · ');
  }
  return out;
}
const companionNames = new Map<string, string>([['tpndc', 'The Plaza Commercial']]);

/* THE COMPANION BOOK'S SETTINGS (TPNDC on TPND, Troy 2026-12-04). Saves inputs.companion (null removes it) and nothing
   else is rebuilt: the companion is built on read. The parent's fee carries the companion's income in its basis, so a
   % of income fee that is not typed is re-solved on the stored lines (only 6112 moves). `replaceTypedNoi` drops a typed
   companion NOI on the split so the return reads the built one (the setup dialog's tick). */
/* A book built before the linked budget existed (2026-12-08): make the companion's own budget now. */
router.post('/budgets/:id/companion/budget', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.companion) return res.status(400).json({ error: 'Build the companion book first.' });
  await ensureCompanionBudget(lb, lb.companion.code, req.session.username || '');
  res.json(budgetView((await loadBudget(id))!));
}));
router.put('/budgets/:id/companion', h(async (req, res) => {
  const id = Number(req.params.id);
  const lb = await loadBudget(id);
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.annual) return res.status(400).json({ error: 'A companion book is for annual budgets.' });
  const split = allocOutFor(lb.budget.inputs, lb.budget.property_code);
  if (!split) return res.status(400).json({ error: 'This budget has no journal split to a companion property.' });
  const cfg = req.body?.companion;
  if (cfg !== null && (typeof cfg !== 'object' || !cfg.lease || !(Number(cfg.lease.monthly) >= 0))) return res.status(400).json({ error: 'companion.lease.monthly is required' });
  const next: any = { ...(lb.budget.inputs || {}) };
  if (cfg === null) delete next.companion; else next.companion = { ...cfg, code: String(cfg.code || split.to).toLowerCase() };
  if (req.body?.replaceTypedNoi && next.allocOut && next.allocOut.cocNoi != null) { const { cocNoi: _c, ...rest } = next.allocOut; next.allocOut = rest; }
  delete next.contracts;   // the register's, loaded on read
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [id, JSON.stringify(next)]);
  logChange(req.session.username || '', cfg === null ? 'companion removed' : 'companion settings', { id, code: split.to }, id);
  // Build makes the companion's own budget (once): the normal grid, linked to this one
  if (cfg !== null) await ensureCompanionBudget(lb, String(next.companion.code), req.session.username || '');
  const lb2 = (await loadBudget(id))!;
  const fee = lb2.lines.find((l) => l.gl_code === '6112');
  if (fee) {
    const solved = solveFeeWithCompanion(lb2, lb2.budget.inputs, lb2.lines);
    const nf = solved.lines.find((l) => l.gl_code === '6112')!;
    if (nf !== fee && (JSON.stringify(nf.months) !== JSON.stringify(fee.months) || JSON.stringify(nf.driver) !== JSON.stringify(fee.driver))) {
      await query('update budget_lines set months=$3, driver=$4 where budget_id=$1 and gl_code=$2', [id, '6112', JSON.stringify(nf.months), JSON.stringify(nf.driver)]);
      noteLineDiffs(id, diffLines([fee], [nf]));
    }
  }
  res.json(budgetView((await loadBudget(id))!));
}));

/* THE COMPANION VIEW ON UNSAVED SETTINGS (the SP review, Troy 2026-12-04: "make sure the interface is very easy to
   understand and work"): the panel posts its draft and gets the whole book back built on it (lines, checks, billing,
   the SP review), so every change shows before Save. Nothing is saved; the fee is not re-solved (Save does that). */
router.post('/budgets/:id/companion/preview', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const split = lb.annual ? allocOutFor(lb.budget.inputs, lb.budget.property_code) : null;
  const cfg = req.body?.companion;
  if (!split || !cfg || typeof cfg !== 'object' || !cfg.lease) return res.status(400).json({ error: 'companion settings and a journal split are required' });
  const inputs = { ...(lb.budget.inputs || {}), companion: { ...cfg, code: String(cfg.code || split.to).toLowerCase() } };
  const co = await companionOf(inputs, split, lb.lines, Number(lb.budget.year), String(lb.budget.property_code), lb.rosterLink, Number(lb.budget.id));
  if (!co) return res.status(400).json({ error: 'Could not build the companion book' });
  res.json({ companionBook: companionView({ ...lb, companion: co }) });
}));

/* The companion's Yardi budget CSV (property tpndc), the same byte-exact format as every other upload. */
router.get('/budgets/:id/companion.csv', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!lb.companion) return res.status(400).json({ error: 'No companion book on this budget.' });
  const start = lb.budget.inputs?.startMonth || 1;
  const calYear = Number(req.query.calYear) || lb.budget.year;
  if (calYear !== lb.budget.year && calYear !== lb.budget.year + 1) return res.status(400).json({ error: `calYear must be ${lb.budget.year} or ${lb.budget.year + 1}` });
  const cutoff = Math.max(0, Math.min(11, Number(req.query.cutoff) || 0));
  const sliced: BudgetLine[] = lb.companion.build.lines.map((l) => ({ ...l, months: calendarSlice(l.months, lb.budget.year, start, calYear) }));
  const stamp = mmddyyyy();
  const ini = initialsOf(req.session.username || '');
  const code = lb.companion.code;
  const isRevision = cutoff > 0 || (calYear === lb.budget.year && start > 1);
  const desc = String(req.query.desc || '') || `${code} ${calYear} Budget ${isRevision ? 'Revision' : 'Upload'} ${ini} ${stamp}`;
  const csv = buildBudgetCsv(lb.coa, sliced, { propertyId: code, year: calYear, description: desc, cutoffMonth: cutoff });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${code.toUpperCase()} ${calYear} Budget ${isRevision ? 'Revision' : 'Upload'} ${ini} ${stamp}.csv"`);
  res.send(csv);
}));

function csvLines(lb: LoadedBudget): BudgetLine[] {
  return hapOutOfGpr(effectiveLines(lb), lb.actualCal, lb.lastMonth).lines;
}

router.get('/budgets/:id/export.csv', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const start = lb.budget.inputs?.startMonth || 1;
  // an ownership-year budget uploads as calendar-year slices: ?calYear=<year|year+1>
  const calYear = Number(req.query.calYear) || lb.budget.year;
  if (calYear !== lb.budget.year && calYear !== lb.budget.year + 1) {
    return res.status(400).json({ error: `calYear must be ${lb.budget.year} or ${lb.budget.year + 1}` });
  }
  const cutoff = Math.max(0, Math.min(11, Number(req.query.cutoff) || 0));
  let sliced: BudgetLine[] = csvLines(lb).map((l) => ({
    ...l, months: calendarSlice(l.months, lb.budget.year, start, calYear),
  }));
  // a closed partial month BEFORE the ownership window (close mid-Aug, start
  // Sep) rides along in its calendar column, 1:1 to what posted
  sliced = injectPreStartActuals(sliced, lb.coa, lb.budget.inputs?.actuals, lb.budget.year, start, calYear);
  const stamp = mmddyyyy();
  const ini = initialsOf(req.session.username || '');
  const isRevision = cutoff > 0 || (calYear === lb.budget.year && start > 1);
  const desc = String(req.query.desc || '') ||
    `${lb.budget.property_code} ${calYear} Budget ${isRevision ? 'Revision' : 'Upload'} ${ini} ${stamp}`;
  const csv = buildBudgetCsv(lb.coa, sliced, {
    propertyId: lb.budget.property_code, year: calYear, description: desc, cutoffMonth: cutoff,
  });
  const fname = `${lb.budget.property_code.toUpperCase()} ${calYear} Budget ${isRevision ? 'Revision' : 'Upload'} ${ini} ${stamp}.csv`;
  await captureExportPoint(lb, req.session.username || '');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(csv);
}));

router.get('/budgets/:id/export.xlsx', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const prop = (await query('select * from properties where code=$1', [lb.budget.property_code])).rows[0];
  let compName = '';
  if (lb.budget.comp_set_id) {
    compName = (await query('select name from comp_sets where id=$1', [lb.budget.comp_set_id])).rows[0]?.name || '';
  }
  const buf = await buildReviewWorkbook(reviewArgs(lb, prop, compName));
  await captureExportPoint(lb, req.session.username || '');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  // Troy's naming convention: "CWND 2026 Budget Draft TS 08212026.xlsx"
  res.setHeader('Content-Disposition', `attachment; filename="${lb.budget.property_code.toUpperCase()} ${lb.budget.year} Budget Draft ${initialsOf(req.session.username || '')} ${mmddyyyy()}.xlsx"`);
  res.send(buf);
}));

/* THE BUDGET SUMMARY EMAIL as an .eml draft (Troy 2026-11-19: Riley's "<Property> <Year> Budget Summary" emails to Andy):
   the notes off the Summary sheet's columns (src/budget-email.ts), the budget workbook attached under the email's name. */
const EMAIL_SENDERS: { re: RegExp; name: string; title: string; email: string }[] = [
  { re: /troy|steiss|^ts$/i, name: 'Troy Steiss', title: 'Multifamily Analyst', email: 'tsteiss@monarchinvestment.com' },
];
// POST carries the Summary table drawn by the browser (a PNG data URL, `png`), placed under the text; GET has no picture
const summaryEmailRoute = h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const prop = (await query('select * from properties where code=$1', [lb.budget.property_code])).rows[0] || {};
  let compName = '';
  if (lb.budget.comp_set_id) compName = (await query('select name from comp_sets where id=$1', [lb.budget.comp_set_id])).rows[0]?.name || '';
  const lines = effectiveLines(lb);
  const s = summaryOf(lb, lines);
  const inputs = lb.budget.inputs || {};
  const capital = Number(inputs.capital) || 0;
  const k = kpis(new Map(lines.map((l) => [l.gl_code, l.months])), capital, lb.companionNoi?.amount || 0);
  const year = Number(lb.budget.year);
  const startAbs = year * 12 + ((Number(inputs.startMonth) || 1) - 1);
  // the latest quarterly distribution before the budget starts; a distribution paid in October is Q3's (Riley: "8% Q3 2025
  // distribution" in December 2025)
  const dist = ((lb.template as any)?.distHist || [])
    .map((x: any) => { const m = /^(\d{4})-(\d{2})/.exec(String(x?.date || '')); return m && /quarter/i.test(String(x.type)) ? { abs: +m[1] * 12 + +m[2] - 1, pct: Number(x.pct) || 0 } : null; })
    .filter((x: any) => x && x.abs < startAbs).sort((a: any, b: any) => b.abs - a.abs)[0] || null;
  const distQ = dist ? (() => { const a = dist.abs - 1; return { pct: dist.pct, label: `Q${Math.floor((a % 12) / 3) + 1} ${Math.floor(a / 12)}` }; })() : null;
  const fee = lines.find((l) => l.gl_code === '6112');
  const feeD = (fee?.driver || {}) as any;
  const tax = (lines.find((l) => l.gl_code === '6116')?.driver || {}) as any;
  const taxBasis = tax.reTax ? `from the ${tax.reTax.branch === 'UW' ? 'UW' : 'tax bill'}` : tax.accrual ? `the current accrual + ${Math.round((tax.pct || 0) * 1000) / 10}%` : null;
  const sp = lines.filter((l) => { const n = Number(l.gl_code); return n >= 7321 && n <= 7499; })
    .map((l) => ({ name: lb.coaMap.get(l.gl_code)?.name || l.gl_code, amount: r2(sum(l.months)), note: l.note || null }))
    .filter((x) => Math.abs(x.amount) >= 1);
  const sender = EMAIL_SENDERS.find((x) => x.re.test(req.session.username || '')) || null;
  const pm = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).png || ''));
  const png = pm && pm[1].length < 12e6 ? Buffer.from(pm[1], 'base64') : null;
  const pngW = Math.max(400, Math.min(1000, Number((req.body || {}).width) || 760));
  const mon = s.labels.t12.match(/^([A-Za-z]+\.)/)?.[1] || '';
  const mail = budgetEmail({
    propName: String(prop.name || lb.budget.property_code.toUpperCase()), propCode: lb.budget.property_code,
    city: String(prop.market || '').replace(/,?\s+[A-Z]{2}$/, '').trim(), year, units: s.units, capital,
    t12Mon: mon, valuesMon: valuesOnOf(lb)?.mon ?? null, t12: s.t12, t4: s.t4, t4Name: `T${s.t4n}`, refLab: s.refName === 'UW' ? s.labels.t12 : null, bud: s.bud, coc: k.coc,
    fy: s.cyBudgetNoi != null ? { year: year - 1, noi: s.cyBudgetNoi } : null,
    dist: distQ,
    fee: { pct: Number(inputs.mgmtPct || feeD.pct || 0), byQuarter: Array.isArray(feeD.byQuarter) ? feeD.byQuarter : null, picked: Array.isArray(feeD.picked) ? feeD.picked : null, rates: Array.isArray(feeD.rates) ? feeD.rates.map(Number) : null },
    sp, taxBasis, sender: sender ? { name: sender.name, title: sender.title, email: sender.email } : null,
  }, { imageCid: png ? 'budget-summary@nd-budget-tool' : null, imageWidth: png ? pngW : undefined });
  // the email's workbook leads with the Yardi template's standard Summary (Troy 2026-12-02: "This template only needs to
  // be in the email export"); the panel follows on Budget Comps
  const wb = await buildReviewWorkbook({ ...reviewArgs(lb, prop, compName), standardSummary: true });
  await captureExportPoint(lb, req.session.username || '');
  const safe = mail.subject.replace(/[\\/:*?"<>|]+/g, '-');
  const eml = toEml({ to: BUDGET_EMAIL_TO, cc: BUDGET_EMAIL_CC, subject: mail.subject, html: mail.html, text: mail.text,
    attachment: { filename: `${safe}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: Buffer.from(wb as any) },
    inline: png ? { cid: 'budget-summary@nd-budget-tool', filename: `${safe}.png`, contentType: 'image/png', data: png } : null });
  logChange(req.session.username || '', 'budget summary email', { id: lb.budget.id });
  res.setHeader('Content-Type', 'message/rfc822');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}.eml"`);
  res.send(eml);
});
router.get('/budgets/:id/summary-email.eml', summaryEmailRoute);
router.post('/budgets/:id/summary-email.eml', summaryEmailRoute);

/* ONE FOLDER PER REGION in the download-all zips (Troy 2026-11-18: "If I download all, I want 3 folders broken down by
   regional"): the dashboard's region groups (Minot, Williston / Watford, Bismarck / Jamestown; app.js REGION_GROUPS),
   with "-" for the "/" a folder name cannot hold; anything else under its market, else "Other". */
const ZIP_REGIONS: { name: string; re: RegExp }[] = [
  { name: 'Minot', re: /minot/i },
  { name: 'Williston-Watford', re: /williston|watford/i },
  { name: 'Bismarck-Jamestown', re: /bismarck|jamestown/i },
];
export function regionFolder(market: string | null | undefined): string {
  const m = String(market || '').trim();
  const g = ZIP_REGIONS.find((x) => x.re.test(m));
  return (g ? g.name : m || 'Other').replace(/[\\/:*?"<>|]+/g, '-');
}

/* One Budget Draft workbook PER PROPERTY for the ticked budgets (Troy 2026-11-18, on the Williston portfolio
   workbook: "I do not want conjoined budgets like this"): a zip of the same file each budget's own export gives,
   under its own name ("ECND 2027 Budget Draft TS 11182026.xlsx"); each budget is captured as a save point. */
router.get('/export/drafts.zip', h(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'ids required (comma-separated budget ids)' });
  const user = req.session.username || '';
  const ini = initialsOf(user);
  const stamp = mmddyyyy();
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  let n = 0;
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const prop = (await query('select * from properties where code=$1', [lb.budget.property_code])).rows[0];
    let compName = '';
    if (lb.budget.comp_set_id) compName = (await query('select name from comp_sets where id=$1', [lb.budget.comp_set_id])).rows[0]?.name || '';
    const wbBuf = await buildReviewWorkbook(reviewArgs(lb, prop, compName));
    zip.file(`${regionFolder(prop?.market)}/${lb.budget.property_code.toUpperCase()} ${lb.budget.year} Budget Draft ${ini} ${stamp}.xlsx`, wbBuf);
    await captureExportPoint(lb, user);
    n++;
  }
  if (!n) return res.status(404).json({ error: 'No budgets to export' });
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  logChange(user, 'budget drafts export', { ids });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="Budget Drafts ${ini} ${stamp}.zip"`);
  res.send(buf);
}));

/** A budget's Yardi upload CSVs, one per calendar year it touches: the same bytes as its own export.csv (csvLines, the
    calendar slice, the pre-start actuals, the CSV_FOLD in buildBudgetCsv). The bundle and the CSV-only zip share it. */
function yardiCsvFiles(lb: LoadedBudget, ini: string, stamp: string, cutoff: number): { calYear: number; name: string; csv: string }[] {
  const code = lb.budget.property_code.toUpperCase();
  const start = lb.budget.inputs?.startMonth || 1;
  return (start > 1 ? [lb.budget.year, lb.budget.year + 1] : [lb.budget.year]).map((calYear) => {
    let sliced: BudgetLine[] = csvLines(lb).map((l) => ({ ...l, months: calendarSlice(l.months, lb.budget.year, start, calYear) }));
    sliced = injectPreStartActuals(sliced, lb.coa, lb.budget.inputs?.actuals, lb.budget.year, start, calYear);
    const kind = cutoff > 0 || (calYear === lb.budget.year && start > 1) ? 'Revision' : 'Upload';
    const csv = buildBudgetCsv(lb.coa, sliced, {
      propertyId: lb.budget.property_code, year: calYear,
      description: `${lb.budget.property_code} ${calYear} Budget ${kind} ${ini} ${stamp}`,
      cutoffMonth: calYear === lb.budget.year ? cutoff : 0,
    });
    return { calYear, name: `${code} ${calYear} Budget ${kind} ${ini} ${stamp}.csv`, csv };
  });
}

/* YARDI CSVs ONLY for the ticked budgets (Troy 2026-12-08: "Why isnt there a Yardi CSV option in the export"): the
   same files as the All exports zip's Yardi Uploads folders, without the drafts. One file downloads as the CSV itself;
   several come as a zip, a folder per region with its "<year> Yardi Uploads". Each budget is captured as a save point. */
router.get('/export/csvs.zip', h(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'ids required (comma-separated budget ids)' });
  const cutoff = Math.max(0, Math.min(11, Number(req.query.cutoff) || 0));
  const user = req.session.username || '';
  const ini = initialsOf(user);
  const stamp = mmddyyyy();
  const files: { path: string; name: string; csv: string }[] = [];
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const prop = (await query('select market from properties where code=$1', [lb.budget.property_code])).rows[0];
    const folder = regionFolder(prop?.market);
    for (const f of yardiCsvFiles(lb, ini, stamp, cutoff)) files.push({ path: `${folder}/${f.calYear} Yardi Uploads/${f.name}`, name: f.name, csv: f.csv });
    await captureExportPoint(lb, user);
  }
  if (!files.length) return res.status(404).json({ error: 'No budgets to export' });
  logChange(user, 'yardi csv export', { ids, cutoff });
  if (files.length === 1) {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${files[0].name}"`);
    return res.send(files[0].csv);
  }
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const f of files) zip.file(f.path, f.csv);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="Yardi Uploads ${ini} ${stamp}.zip"`);
  res.send(buf);
}));

/* Bundle: ALL exports for the selected budgets in one zip, organized by
   report type — "<year> Yardi Uploads/", "Budget Drafts/" — each subfolder
   holding every selected site's file under the standard names. */
router.get('/export/bundle.zip', h(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'ids required (comma-separated budget ids)' });
  const cutoff = Math.max(0, Math.min(11, Number(req.query.cutoff) || 0));
  const user = req.session.username || '';
  const ini = initialsOf(user);
  const stamp = mmddyyyy();
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const id of ids) {
    const lb = await loadBudget(id);
    if (!lb) continue;
    const code = lb.budget.property_code.toUpperCase();
    const prop = (await query('select * from properties where code=$1', [lb.budget.property_code])).rows[0];
    const folder = regionFolder(prop?.market);   // Minot / Williston-Watford / Bismarck-Jamestown, each with its uploads and drafts
    for (const f of yardiCsvFiles(lb, ini, stamp, cutoff)) zip.file(`${folder}/${f.calYear} Yardi Uploads/${f.name}`, f.csv);
    let compName = '';
    if (lb.budget.comp_set_id) compName = (await query('select name from comp_sets where id=$1', [lb.budget.comp_set_id])).rows[0]?.name || '';
    const wbBuf = await buildReviewWorkbook(reviewArgs(lb, prop, compName));
    zip.file(`${folder}/Budget Drafts/${code} ${lb.budget.year} Budget Draft ${ini} ${stamp}.xlsx`, wbBuf);
    await captureExportPoint(lb, user);
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  logChange(user, 'bundle export', { ids, cutoff });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="Budget Exports ${ini} ${stamp}.zip"`);
  res.send(buf);
}));

/* All-sites workbook: every budget's Budget/Summary/Raw Data tabs by site +
   a live Portfolio rollup tab. ?ids=1,2,3 exports just those budgets (e.g.
   the 4 Bismarck sites in one workbook, the 2 Jamestown in another);
   ?year= filters; default = every budget. */
router.get('/export/portfolio.xlsx', h(async (req, res) => {
  const year = Number(req.query.year) || null;
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
  const rows = ids.length
    ? (await query('select id from budgets where id = any($1) order by property_code', [ids])).rows
    : (await query(
        year ? 'select id from budgets where year=$1 order by property_code' : 'select id from budgets order by property_code',
        year ? [year] : []
      )).rows;
  if (!rows.length) return res.status(404).json({ error: 'No budgets to export' });
  // label = the shared portfolio name when the selection is one portfolio
  const pf = (await query(
    `select distinct coalesce(pf.name, '') as name
       from budgets b join properties p on p.code = b.property_code
       left join portfolios pf on pf.id = p.portfolio_id
      where b.id = any($1)`, [rows.map((r: any) => r.id)]
  )).rows.map((r: any) => r.name).filter(Boolean);
  const label = pf.length === 1 ? pf[0] : year ? `${year} Budgets` : 'Selected Budgets';
  const sites: ReviewArgs[] = [];
  for (const r of rows) {
    const lb = (await loadBudget(r.id))!;
    const prop = (await query('select * from properties where code=$1', [lb.budget.property_code])).rows[0];
    let compName = '';
    if (lb.budget.comp_set_id) compName = (await query('select name from comp_sets where id=$1', [lb.budget.comp_set_id])).rows[0]?.name || '';
    sites.push(reviewArgs(lb, prop, compName));
    await captureExportPoint(lb, req.session.username || '');
  }
  const buf = await buildPortfolioWorkbook(sites, label);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${label.toUpperCase()} Budget Draft ${initialsOf(req.session.username || '')} ${mmddyyyy()}.xlsx"`);
  res.send(buf);
}));

/* Import an EDITED review-workbook draft back into the budget (Troy 2026-11-16: "it needs to upload formulas back into
   the system, not hard coded values"). The prior state is captured as a save point. Each Budget month is compared with
   what the file was EXPORTED with, not with the budget as it stands now (a recalc since the export would otherwise turn
   every line into typed numbers): the file's own Formulas sheet; for an older export without one, the export save point
   named in the file name ("… Budget Draft TS 11162026" → "exported TS 11162026"), else the latest export save point,
   else the budget itself. Only the months that differ become hard-coded cells, exactly as if typed in the grid (the line
   keeps its formula, flagged revised, `hard` = those months); every other line stays on its formula and is rebuilt.
   Months closed to actuals are left alone. Summary D27 updates capital. */
/* IMPORT REVIEW (Troy 2026-11-19: "When I import/upload a Excel file, I would like for it to go through a GL by GL review
   covering all changes made. I want to be able to see notes, T12 revised, prior T12, Current Model T12, with columns in
   red where changes were made on excel. Should be able to accept, flag for review, or deny changes"). An imported draft
   no longer goes straight in: `draftChanges` lists, per GL, the months the file changed (vs what it was exported with)
   and a changed note; the list is held on the budget (`inputs.importReview`) and shown GL by GL in the editor (the
   file's year, the current model's year, the trailing-12, the file's months with the changed ones in red). Per GL:
   accept (applied as typed cells, exactly as the one-step import did), flag (held, still pending, to decide later), or
   deny (dropped). Capital (Summary D27) is a decision of its own. Nothing is applied until a decision says so.
   FLAGGED ROWS ARE EDITABLE (Troy 2026-11-24: "if flagged, I would like for user to be able to make manual adjustments
   within those boxes for the GL in each month before accepting/applying the changes to the budget"): a month typed in
   the review replaces the file's number for that month (`edited`, the file's own months kept in `fileMonths`). A month
   typed back to what the model has drops out of the change; any other month joins it. Accept applies the edited row. */
/* ONLY WHAT THE WORKBOOK CHANGED, OVER $1,000 (Troy 2026-12-03: "It is adding additional items to the review that WEREN'T
   changed in the workbook … I want the items the excel file saw changed, so long as those items are over a threshold";
   threshold $1,000, "Apply by default" for the rest). Each GL's change is the workbook's own: the file minus what it was
   exported with, over the months that change the budget (`change`). A GL over IMPORT_REVIEW_MIN either way is held for
   review; the rest go in straight away as an accepted GL would (typed cells, the IMPORT chip, its note — a save point
   first) and are listed under the review (`smallApplied`). A line the tool figures from other lines (the fee on income, a
   % of GPR) whose months are still the workbook's own formulas on its own rate moved only because what it reads moved:
   not a change (followsInWorkbook). The review shows each held GL with the budget's months as they are now, the
   workbook's number only in the months it changed, so a line changed in the tool since never reads as going back. */
export const IMPORT_REVIEW_MIN = 1000;
type ImportReviewRow = { gl: string; months: number[]; typed: number[]; note: string | null; status: 'pending' | 'flagged'; file?: string; edited?: number[]; fileMonths?: number[]; change?: number };
type ImportSmall = { gl: string; change: number; cells: number; note: boolean; file?: string };
interface ImportReview { file: string; at: string; by: string; base: string; capital: { from: number; to: number } | null; rows: ImportReviewRow[]; smallApplied?: ImportSmall[] }
/** A line the tool works out from other lines (the management fee on income, a % of GPR) whose changed months are still
    the workbook's formulas, on the same rate the line has: moved by the lines it reads, not changed in the workbook. */
function followsInWorkbook(l: BudgetLine | undefined, gl: string, typed: number[], parsed: ReviewDraft, lb: LoadedBudget): boolean {
  const d: any = l?.driver || {};
  if (!l || l.override || (d.method !== 'mgmtPct' && d.method !== 'pctGpr')) return false;
  if (!typed.every((i) => parsed.glFormula?.[gl]?.[i])) return false;
  const typedPct = (lb.budget.inputs as any)?.pctGpr?.[gl];
  const rate = d.method === 'pctGpr' && typedPct != null ? Number(typedPct) : Number(d.pct);
  const f = parsed.glFactor?.[gl];
  return f != null && Number.isFinite(rate) && Math.abs(f - rate) < 1e-6;
}

/** Budget-year month indexes (0-11) closed to actuals. */
function closedMonthIdx(lb: LoadedBudget): Set<number> {
  const out = new Set<number>();
  for (const key of Object.keys(lb.budget.inputs?.actuals || {})) {
    const { calYear, calMonth } = parseActualKey(key);
    const ai = ownershipIndexOf(Number(lb.budget.year), lb.budget.inputs?.startMonth || 1, calYear, calMonth);
    if (ai >= 0) out.add(ai);
  }
  return out;
}
export async function draftChanges(lb: LoadedBudget, parsed: ReviewDraft, filename: string): Promise<{ rows: ImportReviewRow[]; base: string; capital: { from: number; to: number } | null }> {
  // the baseline: what the file was exported with
  let base: Record<string, number[]> | null = parsed.exported, baseFrom = 'the file\'s Formulas sheet';
  if (!base) {
    const fm = filename.match(/Budget Draft\s+([A-Za-z]{1,6})\s+(\d{8})/i);
    const named = fm ? (await query(`select name, lines from budget_snapshots where budget_id=$1 and name=$2 order by created_at desc limit 1`, [lb.budget.id, `exported ${fm[1].toUpperCase()} ${fm[2]}`])).rows[0] : null;
    const snap = named || (await query(`select name, lines from budget_snapshots where budget_id=$1 and name like 'exported %' order by created_at desc limit 1`, [lb.budget.id])).rows[0];
    if (snap) {
      base = Object.fromEntries(((snap.lines || []) as BudgetLine[]).map((l) => [l.gl_code, (l.months || []).map((v) => Number(v) || 0)]));
      baseFrom = `the save point "${snap.name}"`;
    } else {
      base = Object.fromEntries(effectiveLines(lb).map((l) => [l.gl_code, l.months.map((v) => Number(v) || 0)]));
      baseFrom = 'the budget as it stands (no export save point found)';
    }
  }
  // months closed to actuals are not plan months
  const actIdx = closedMonthIdx(lb);
  const byGl = new Map(lb.lines.map((l) => [l.gl_code, l]));
  // what the budget has now: a month the file shares with it changes nothing (Troy 2026-11-30)
  const nowBy = new Map(effectiveLines(lb).map((l) => [l.gl_code, l.months]));
  const out = new Map<string, ImportReviewRow>();
  for (const [gl, m] of Object.entries(parsed.glMonths)) {
    const a = lb.coaMap.get(gl);
    if (!a || a.kind !== 'detail') continue;
    const moved = draftChangedMonths(m, base[gl], nowBy.get(gl), actIdx);
    // an earlier import's number the RM has since deleted in the same workbook (clearedImportMonths)
    const cleared = clearedImportMonths(m, nowBy.get(gl), (byGl.get(gl)?.driver as any)?.imported?.months, actIdx).filter((i) => !moved.includes(i));
    const typed = [...moved, ...cleared].sort((x, y) => x - y);
    if (!typed.length) continue;
    if (!cleared.length && followsInWorkbook(byGl.get(gl), gl, typed, parsed, lb)) continue;
    // the change: file less what it was exported with; a deleted import, file less what the budget holds now
    const change = r2(moved.reduce((a2, i) => a2 + (Number(m[i]) || 0) - (Number(base![gl]?.[i]) || 0), 0)
      + cleared.reduce((a2, i) => a2 - (Number(nowBy.get(gl)?.[i]) || 0), 0));
    out.set(gl, { gl, months: m.map((v) => r2(Number(v) || 0)), typed, note: null, status: 'pending', change });
  }
  /* RMs' NOTES COME BACK (Troy 2026-11-18): a note typed in the Budget sheet's "Notes for Budget Upload" column replaces the
     line's note when it differs from what the file was exported with (its Formulas sheet; an older export: the line's
     note now). A cleared note clears it. The export's own "REVIEW: ... and no note" flag is not a note. */
  for (const [gl, raw] of Object.entries(parsed.glNotes || {})) {
    const a = lb.coaMap.get(gl);
    if (!a || a.kind !== 'detail') continue;
    const txt = String(raw || '').trim().slice(0, 500);
    if (/^REVIEW: .* vs the T12 and no note$/.test(txt)) continue;
    const cur = String(byGl.get(gl)?.note || '').trim();
    const was = parsed.exportedNotes ? String(parsed.exportedNotes[gl] || '').trim() : cur;
    if (txt === was || txt === cur) continue;
    if (!byGl.get(gl) && !txt) continue;
    const r = out.get(gl) || { gl, months: (parsed.glMonths[gl] || []).map((v) => r2(Number(v) || 0)), typed: [], note: null, status: 'pending' as const, change: 0 };
    r.note = txt;
    out.set(gl, r);
  }
  const capital = parsed.capital != null && Math.abs(parsed.capital - (Number(lb.budget.inputs?.capital) || 0)) >= 1
    ? { from: Number(lb.budget.inputs?.capital) || 0, to: parsed.capital } : null;
  return { rows: [...out.values()], base: baseFrom, capital };
}
/** Accepted import rows onto the budget's lines: the changed months become typed cells (the line keeps its formula,
    flagged revised, `hard` = those months), a changed note replaces the line's note. */
function applyDraftRows(lb: LoadedBudget, rows: ImportReviewRow[], src?: { file: string; by: string }): { changed: number; cells: number; notes: { gl: string; name: string; note: string }[] } {
  const at = new Date().toISOString();
  const byGl = new Map(lb.lines.map((l) => [l.gl_code, l]));
  let changed = 0, cells = 0;
  const notes: { gl: string; name: string; note: string }[] = [];
  for (const r of rows) {
    let l = byGl.get(r.gl);
    if (!l) { l = { gl_code: r.gl, months: zero12(), driver: { method: 'manual' } as any, override: false, note: '' }; lb.lines.push(l); byGl.set(r.gl, l); }
    if (r.typed.length) {
      const wasOverride = l.override;
      const prev: any = l.driver || {};
      // the formula's own months before the import (a line still on its formula), so the grid can tell an import that
      // only moved the level from one that replaced the shape (importShapeOf); a later import keeps the first one's
      const formula = !wasOverride && prev.method && prev.method !== 'manual' ? l.months.map((v) => r2(Number(v) || 0))
        : (prev.imported && Array.isArray(prev.imported.formula) ? prev.imported.formula : null);
      const next = [...l.months] as Months;
      for (const i of r.typed) next[i] = r2(Number(r.months[i]) || 0);
      l.months = next;
      l.override = true;
      l.driver = prev.method && prev.method !== 'manual' ? { ...prev, revised: true } : { method: 'manual' } as any;
      const smoothed = !!prev.smooth || prev.method === 'smooth';
      if (!wasOverride || Array.isArray(prev.hard) || smoothed) (l.driver as any).hard = [...new Set<number>([...(wasOverride && Array.isArray(prev.hard) ? prev.hard : []), ...r.typed])].sort((x, y) => x - y);
      /* IMPORT REVISIONS (Troy 2026-12-01: "make import revisions a notation chip with its own formatting"): the months an
         accepted import set, and where they came from; the grid shows an IMPORT chip and colours those cells. A month typed
         over in the review itself (r.edited) is the user's own number, not the file's. A later import adds its months. */
      if (src) {
        const fromFile = r.typed.filter((i) => !(r.edited || []).includes(i));
        const was = prev.imported && Array.isArray(prev.imported.months) ? prev.imported.months : [];
        const mon = [...new Set<number>([...was.filter((i: number) => !r.typed.includes(i)), ...fromFile])].sort((x, y) => x - y);
        if (mon.length) (l.driver as any).imported = { file: String(r.file || src.file || '').slice(0, 120), by: src.by, at, months: mon, ...(formula ? { formula } : {}) };
        else delete (l.driver as any).imported;
      }
      changed++; cells += r.typed.length;
    }
    if (r.note != null) { l.note = r.note; notes.push({ gl: r.gl, name: lb.coaMap.get(r.gl)?.name || '', note: r.note }); }
  }
  return { changed, cells, notes };
}
/** Held review rows against the budget as it stands now (Troy 2026-11-30: "A lot of items being flagged that are not
    changing at all"): each row keeps only the months the budget does not already have; a row left with none and no
    note changes nothing and drops out (it was held before the budget moved, or before this check existed).
    SMALL NUMBERS ARE FILTERED OUT (Troy 2026-12-03, on reviews held before the $1,000 rule: "Just filter out small
    numbers"): a row whose months move the budget's year by IMPORT_REVIEW_MIN or less either way is not listed (its
    note with it), unless a month was typed in the review itself. Nothing is applied by this; the line stays as it is. */
function liveReviewRows(rows: ImportReviewRow[], lines: BudgetLine[]): ImportReviewRow[] {
  const now = new Map(lines.map((l) => [l.gl_code, l.months]));
  return rows.map((r) => ({ ...r, typed: stillChanging(r.typed || [], r.months, now.get(r.gl)) }))
    .filter((r) => r.typed.length || r.note != null)
    .filter((r) => {
      if ((r.edited || []).length) return true;
      const m = now.get(r.gl);
      const change = r.typed.reduce((a, i) => a + (Number(r.months[i]) || 0) - (Number(m?.[i]) || 0), 0);
      return Math.abs(change) > IMPORT_REVIEW_MIN;
    });
}
/** The held import review, GL by GL, for the editor card: the file's months and year, the current model's, the T12's. */
export function importReviewView(lb: LoadedBudget, lines?: BudgetLine[]) {
  const ir = lb.budget.inputs?.importReview as ImportReview | undefined;
  if (!ir || (!ir.rows?.length && !ir.capital)) return null;
  const effLines = lines || effectiveLines(lb);
  const eff = new Map(effLines.map((l) => [l.gl_code, l]));
  const live = liveReviewRows(ir.rows || [], effLines);
  if (!live.length && !ir.capital) return null;
  const start = Number(lb.budget.inputs?.startMonth) || 1;
  const yr = (m: number[] | null | undefined) => (m ? r2(m.reduce((a, v) => a + (Number(v) || 0), 0)) : null);
  const rows = live.map((r) => {
    const a = lb.coaMap.get(r.gl);
    const model = eff.get(r.gl)?.months || zero12();
    const t12 = lb.annual && lb.actualCal?.[r.gl] ? rotate12(lb.actualCal[r.gl], start) : null;
    // the workbook's number only where it changed the month; every other month as the budget has it now
    const months = model.map((v, i) => (r.typed.includes(i) ? Number(r.months[i]) || 0 : Number(v) || 0));
    return { ...r, months, name: a?.name || '', section: a?.section || '', order: a?.display_order ?? 0, model, t12,
      fileYear: yr(months), modelYear: yr(model), t12Year: yr(t12), curNote: eff.get(r.gl)?.note || lb.lines.find((l) => l.gl_code === r.gl)?.note || '' };
  }).sort((x, y) => (x.order || 0) - (y.order || 0));
  const smallApplied = (ir.smallApplied || []).map((x) => ({ ...x, name: lb.coaMap.get(x.gl)?.name || '' }));
  return { file: ir.file, at: ir.at, by: ir.by, base: ir.base, capital: ir.capital, rows, smallApplied, min: IMPORT_REVIEW_MIN, months: monthLabels(lb.budget.year, start), closed: [...closedMonthIdx(lb)].sort((a, b) => a - b) };
}

// step 1: read the file into a held review (nothing applied)
router.post('/budgets/:id/import-draft', upload.single('file'), h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!req.file) return res.status(400).json({ error: 'No file' });
  const parsed = parseReviewDraft(req.file.buffer);
  if (parsed.code && parsed.code !== lb.budget.property_code) {
    return res.status(400).json({ error: `Draft is for ${parsed.code.toUpperCase()}, this budget is ${lb.budget.property_code.toUpperCase()}` });
  }
  const d = await holdDraft(lb, parsed, req.file.originalname, req.session.username || '');
  const view: any = budgetView((await loadBudget(lb.budget.id))!);
  view.importResult = { review: true, ...d };
  res.json(view);
}));
/** Hold one site's draft on its budget for the GL-by-GL review (nothing applied). A new file's GLs replace the same GLs
    still held from an earlier import; the others stay held. */
export async function holdDraft(lb: LoadedBudget, parsed: ReviewDraft, filename: string, user: string) {
  const d = await draftChanges(lb, parsed, filename);
  const file = filename.slice(0, 120);
  const big = d.rows.filter((r) => Math.abs(r.change || 0) > IMPORT_REVIEW_MIN);
  const small = d.rows.filter((r) => Math.abs(r.change || 0) <= IMPORT_REVIEW_MIN);
  // the workbook's changes of $1,000 or less go in now, as accepted GLs (a save point first)
  let smallCells = 0;
  if (small.length) {
    await captureSnapshot(lb, `before import small changes ${file.slice(0, 30)}`, user);
    const ap = applyDraftRows(lb, small.map((r) => ({ ...r, file })), { file, by: user });
    smallCells = ap.cells;
    await saveLines(lb.budget.id, buildLines(lb, lb.budget.inputs, lb.lines).lines, true);
    logChange(user, 'import draft workbook: small changes applied', { id: lb.budget.id, file: filename, gls: small.map((r) => r.gl), cells: ap.cells, notes: ap.notes.length });
  }
  const lb2 = small.length ? (await loadBudget(lb.budget.id))! : lb;
  const prev = lb2.budget.inputs?.importReview as ImportReview | undefined;
  const fresh = new Set(d.rows.map((r) => r.gl));
  const kept = liveReviewRows((prev?.rows || []).filter((r) => !fresh.has(r.gl)), effectiveLines(lb2)).map((r) => ({ ...r, file: r.file || prev!.file }));
  const smallApplied: ImportSmall[] = [...small.map((r) => ({ gl: r.gl, change: r.change || 0, cells: r.typed.length, note: r.note != null, file })),
    ...(prev?.smallApplied || []).filter((x) => !fresh.has(x.gl))];
  const review: ImportReview = { file, at: new Date().toISOString(), by: user, base: d.base,
    capital: d.capital || prev?.capital || null, rows: [...big.map((r) => ({ ...r, file })), ...kept], smallApplied };
  const inputs: BudgetInputs = { ...lb2.budget.inputs, importReview: review } as any;
  if (!review.rows.length && !review.capital) delete (inputs as any).importReview;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  const cells = big.reduce((a, r) => a + r.typed.length, 0);
  logChange(user, 'import draft workbook (review)', { id: lb.budget.id, file: filename, gls: big.length, cells, small: small.length, base: d.base, capital: !!d.capital });
  return { gls: big.length, cells, notes: big.filter((r) => r.note != null).length, capital: !!d.capital, base: d.base, held: review.rows.length,
    small: small.length, smallCells, smallList: small.map((r) => ({ gl: r.gl, name: lb.coaMap.get(r.gl)?.name || '', change: r.change || 0, note: r.note != null })) };
}

/* SEVERAL DRAFTS AT ONCE (Troy 2026-11-30: "a way to drop in / import multiple budgets at the same time … like draft
   workbooks"). Files: any number of Budget Draft .xlsx, the "Budget Drafts" .zip the dashboard exports (every .xlsx in
   it), or an all-sites workbook (one entry per "<CODE> Budget" tab). Each site is matched to a budget by the property in
   its title (else the file name) and its year; `dryRun` lists the matches and what each would hold, nothing saved.
   Then `assign` (JSON { key: budgetId | 0 }) holds each kept site on its budget's import review, exactly as that
   budget's own Import would; the review's Accept / Flag / Deny applies it. A site whose property differs from the
   budget picked for it is refused. */
router.post('/import-drafts', upload.array('files', 60), h(async (req, res) => {
  const files = (req.files || []) as Express.Multer.File[];
  if (!files.length) return res.status(400).json({ error: 'Pick at least one draft workbook (.xlsx) or a zip of them' });
  const dryRun = String(req.body?.dryRun || '') === '1';
  let assign: Record<string, number> = {};
  try { assign = req.body?.assign ? JSON.parse(String(req.body.assign)) : {}; } catch { return res.status(400).json({ error: 'assign is not valid JSON' }); }
  const user = req.session.username || '';
  // the workbooks, a zip opened into its .xlsx files (Excel lock files and Mac metadata skipped)
  const books: { file: string; buf: Buffer }[] = [];
  const skipped: { file: string; error: string }[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.originalname)) {
      const { default: JSZip } = await import('jszip');
      let zip;
      try { zip = await JSZip.loadAsync(f.buffer); } catch { skipped.push({ file: f.originalname, error: 'Not a readable zip' }); continue; }
      const entries = Object.values(zip.files).filter((z) => !z.dir && /\.xlsx$/i.test(z.name) && !/(^|\/)(~\$|\._)|__MACOSX\//.test(z.name)).sort((a, b) => a.name.localeCompare(b.name));
      if (!entries.length) skipped.push({ file: f.originalname, error: 'No .xlsx files in the zip' });
      for (const z of entries) books.push({ file: `${f.originalname} › ${z.name.split('/').pop()}`, buf: await z.async('nodebuffer') });
    } else if (/\.xlsx$/i.test(f.originalname)) books.push({ file: f.originalname, buf: f.buffer });
    else skipped.push({ file: f.originalname, error: 'Not an .xlsx or .zip' });
  }
  const budgets = (await query('select id, property_code, year, budget_type, label from budgets order by year desc, id desc')).rows as any[];
  const codes = new Set(budgets.map((b) => String(b.property_code).toLowerCase()));
  const optOf = (b: any) => ({ id: Number(b.id), code: String(b.property_code).toUpperCase(), year: Number(b.year), type: b.budget_type === 'annual' ? 'annual' : 'acquisition', label: b.label || '' });
  const items: any[] = [];
  for (const [bi, bk] of books.entries()) {
    let sites: ReturnType<typeof parseReviewDrafts>;
    try { sites = parseReviewDrafts(bk.buf); } catch (e) { items.push({ key: `${bi}:0`, file: bk.file, sheet: '', error: (e as Error).message, options: [] }); continue; }
    for (const [si, s] of sites.entries()) {
      const key = `${bi}:${si}`;
      const base = { key, file: bk.file, sheet: sites.length > 1 ? s.sheet : '' };
      if (!s.draft) { items.push({ ...base, error: s.error, options: [] }); continue; }
      // the property: the sheet title, else a code at the start of the file name ("ECND 2027 Budget Draft TS …")
      const fromName = (bk.file.split('›').pop() || '').trim().match(/^([a-z0-9]{3,6})\b/i)?.[1]?.toLowerCase();
      const code = s.draft.code || (fromName && codes.has(fromName) ? fromName : null);
      const fileYear = (bk.file.split('›').pop() || '').match(/\b(20\d\d)\b/)?.[1];
      const year = Number(fileYear) || s.draft.year || null;
      const options = budgets.filter((b) => !code || String(b.property_code).toLowerCase() === code);
      // that property's budget for the year (an acquisition's title year can be its start year: either year counts)
      const match = options.find((b) => Number(b.year) === year) || options.find((b) => s.draft!.year && Number(b.year) === s.draft!.year) || (code && options.length === 1 ? options[0] : null);
      const pick = assign[key] !== undefined ? Number(assign[key]) || 0 : match ? Number(match.id) : 0;
      const row: any = { ...base, code: code ? code.toUpperCase() : null, year, match: match ? Number(match.id) : 0, options: options.map(optOf) };
      if (!code) row.warn = 'The property could not be read from the workbook or its file name: pick the budget.';
      else if (!options.length) row.error = `No ${code.toUpperCase()} budget in the tool`;
      else if (!match) row.warn = `No ${code.toUpperCase()} ${year || ''} budget: pick one.`;
      if (pick && !row.error) {
        const lb = await loadBudget(pick);
        if (!lb) row.error = 'That budget no longer exists';
        else if (code && String(lb.budget.property_code).toLowerCase() !== code) row.error = `Draft is for ${code.toUpperCase()}, that budget is ${String(lb.budget.property_code).toUpperCase()}`;
        else if (dryRun) {
          const d = await draftChanges(lb, s.draft, bk.file.split('›').pop()!.trim());
          const big = d.rows.filter((r) => Math.abs(r.change || 0) > IMPORT_REVIEW_MIN);
          row.preview = { gls: big.length, cells: big.reduce((a, r) => a + r.typed.length, 0), notes: big.filter((r) => r.note != null).length, small: d.rows.length - big.length, capital: d.capital, base: d.base,
            waiting: ((lb.budget.inputs?.importReview as ImportReview | undefined)?.rows || []).length };
        } else {
          row.held = await holdDraft(lb, s.draft, bk.file.split('›').pop()!.trim(), user);
          row.budgetId = pick;
        }
      }
      items.push(row);
    }
  }
  if (!dryRun) logChange(user, 'import drafts (bulk, review)', { files: files.map((f) => f.originalname), held: items.filter((x) => x.held).map((x) => x.budgetId) });
  res.json({ dryRun, items, skipped });
}));
/* CHANGE LOG for one budget (admin only; Troy 2026-11-24). Newest first, `limit` (default 100) at a time; `before` = the
   last id shown, for the next page. Anything still queued is saved first so the list is current. */
router.get('/budgets/:id/changes', requireAdmin, h(async (req, res) => {
  const id = Number(req.params.id);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const before = Number(req.query.before) || null;
  await flushChangeLog();
  const rows = (await query(
    `select id, at, username, action, detail, source from change_log
      where $1 = any(budget_ids) and ($2::int is null or id < $2)
      order by id desc limit $3`, [id, before, limit + 1])).rows;
  res.json({ entries: rows.slice(0, limit), more: rows.length > limit });
}));

/** One month of a held row set in the review: a month typed back to the model's number drops out of the change; one
    that differs from the file's number is the user's own (edited, the file's months kept in fileMonths). */
function setReviewMonth(row: ImportReviewRow, i: number, value: number, model: number) {
  if (!row.fileMonths) row.fileMonths = [...row.months];
  row.months = [...row.months];
  row.months[i] = value;
  const typed = new Set(row.typed);
  if (Math.abs(value - model) < 0.5) typed.delete(i); else typed.add(i);
  row.typed = [...typed].sort((a, b) => a - b);
  const edited = new Set(row.edited || []);
  if (Math.abs(value - (Number(row.fileMonths[i]) || 0)) < 0.5) edited.delete(i); else edited.add(i);
  row.edited = [...edited].sort((a, b) => a - b);
  if (!row.edited.length) delete row.fileMonths;
}
/* A GL'S TOTAL IN THE REVIEW (Troy 2026-12-03: "Within a review, allow for me to change the total of any GL, and apply it
   by month maintaining the same shape. For ex, 5% example increases all months by 5%"). body { gl, total } or { gl, pct }
   (0.05 = +5%): the row's months as the review shows them (the file's where it changed them, the budget's elsewhere)
   scaled to the new total in the same shape (scaleKeepShape; closed months stay). Each month then reads as set in the
   review, and Accept applies them. Returns the budget view. */
router.put('/budgets/:id/import-review/row', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const ir = lb.budget.inputs?.importReview as ImportReview | undefined;
  if (!ir) return res.status(400).json({ error: 'No import waiting for review on this budget' });
  const gl = String(req.body?.gl || '');
  const row = ir.rows.find((r) => r.gl === gl);
  if (!row) return res.status(404).json({ error: `GL ${gl} is not in the import review` });
  const pct = req.body?.pct != null ? Number(req.body.pct) : null;
  const total = req.body?.total != null ? Number(req.body.total) : null;
  if (pct == null && total == null) return res.status(400).json({ error: 'total or pct required' });
  if ((pct != null && !Number.isFinite(pct)) || (total != null && !Number.isFinite(total))) return res.status(400).json({ error: 'total / pct must be a number' });
  const closed = closedMonthIdx(lb);
  const model = (effectiveLines(lb).find((l) => l.gl_code === gl)?.months || zero12()).map((v) => Number(v) || 0);
  const shown = model.map((v, i) => (row.typed.includes(i) ? Number(row.months[i]) || 0 : v));
  const next = scaleKeepShape(shown, closed, pct != null ? { pct } : { total: total! });
  for (let i = 0; i < 12; i++) if (!closed.has(i)) setReviewMonth(row, i, next[i], model[i]);
  const inputs: BudgetInputs = { ...lb.budget.inputs, importReview: ir } as any;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  logChange(req.session.username || '', 'import review: GL total set', { id: lb.budget.id, gl, total: pct == null ? total : undefined, pct: pct ?? undefined });
  res.json(budgetView((await loadBudget(lb.budget.id))!));
}));
// a month typed by hand into a held row (flagged rows: the review card's month boxes). body { gl, i, value }
router.put('/budgets/:id/import-review/cell', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const ir = lb.budget.inputs?.importReview as ImportReview | undefined;
  if (!ir) return res.status(400).json({ error: 'No import waiting for review on this budget' });
  const gl = String(req.body?.gl || '');
  const i = Number(req.body?.i);
  const value = r2(Number(req.body?.value));
  const row = ir.rows.find((r) => r.gl === gl);
  if (!row) return res.status(404).json({ error: `GL ${gl} is not in the import review` });
  if (!Number.isInteger(i) || i < 0 || i > 11) return res.status(400).json({ error: 'month index must be 0-11' });
  if (!Number.isFinite(value)) return res.status(400).json({ error: 'value must be a number' });
  if (closedMonthIdx(lb).has(i)) return res.status(400).json({ error: 'That month is closed to actuals' });
  setReviewMonth(row, i, value, Number(effectiveLines(lb).find((l) => l.gl_code === gl)?.months[i]) || 0);
  const inputs: BudgetInputs = { ...lb.budget.inputs, importReview: ir } as any;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  logChange(req.session.username || '', 'import review: month edited', { id: lb.budget.id, gl, month: i, value });
  res.json({ gl, months: row.months, typed: row.typed, edited: row.edited, fileMonths: row.fileMonths || null });
}));
// step 2: the decisions. body { decisions: { [gl]: 'accept' | 'flag' | 'deny' }, capital?: 'accept' | 'deny' }
router.post('/budgets/:id/import-review', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const ir = lb.budget.inputs?.importReview as ImportReview | undefined;
  if (!ir) return res.status(400).json({ error: 'No import waiting for review on this budget' });
  const dec: Record<string, string> = req.body?.decisions || {};
  const capDec = String(req.body?.capital || '');
  // only the months the budget does not already have: Accept never hard-codes a month to the number it already holds,
  // and a row with nothing left to change is not kept waiting (Troy 2026-11-30)
  const live = liveReviewRows(ir.rows || [], effectiveLines(lb));
  const accept = live.filter((r) => dec[r.gl] === 'accept');
  const keep = live.filter((r) => dec[r.gl] !== 'accept' && dec[r.gl] !== 'deny').map((r) => (dec[r.gl] === 'flag' ? { ...r, status: 'flagged' as const } : r));
  const user = req.session.username || '';
  const capAccept = !!ir.capital && capDec === 'accept';
  if (accept.length || capAccept) await captureSnapshot(lb, `before import review ${String(ir.file || '').slice(0, 30)}`, user);
  const applied = applyDraftRows(lb, accept, { file: ir.file, by: user });
  const inputs: BudgetInputs = { ...lb.budget.inputs } as any;
  if (capAccept) inputs.capital = ir.capital!.to;
  const capital = capDec === 'accept' || capDec === 'deny' ? null : ir.capital;
  if (keep.length || capital) (inputs as any).importReview = { ...ir, rows: keep, capital };
  else delete (inputs as any).importReview;
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  if (accept.length || capAccept) {
    const built = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lb.lines);
    await saveLines(lb.budget.id, built.lines, true);
  }
  const denied = ir.rows.filter((r) => dec[r.gl] === 'deny').length, flagged = keep.filter((r) => r.status === 'flagged').length;
  logChange(user, 'import review decisions', { id: lb.budget.id, file: ir.file, accepted: accept.length, denied, flagged, pending: keep.length - flagged, capital: capDec || null });
  const view: any = budgetView((await loadBudget(lb.budget.id))!);
  view.importResult = { decided: true, accepted: accept.length, cells: applied.cells, notes: applied.notes.length, denied, flagged, pending: keep.length - flagged, capital: capAccept ? ir.capital!.to : null };
  res.json(view);
}));

/* ---------------- actualize a closed month (partial-month rule) ----------------
   Troy: after the first partial month of ownership closes, that month is
   budgeted 1:1 to what posted (Cash book). The upload is the month-end Yardi
   Property Comparison; the budget picks its own property's Actual column.
   Result lives on inputs.actuals["YYYY-MM"] — plan lines are untouched. */
router.post('/budgets/:id/actualize', upload.single('file'), h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  if (!req.file) return res.status(400).json({ error: 'No file' });
  const parsed = parseComparisonActuals(req.file.buffer);
  const code = String(lb.budget.property_code).toLowerCase();
  if (!parsed.properties.includes(code)) {
    return res.status(400).json({ error: `The report has no ${code.toUpperCase()} Actual column (found: ${parsed.properties.map((p) => p.toUpperCase()).join(', ') || 'none'})` });
  }
  if (parsed.book && !/cash/i.test(parsed.book)) {
    return res.status(400).json({ error: `Report book is "${parsed.book}" — budgets are compared on the Cash book; re-export the comparison with Book = Cash` });
  }
  const year = Number(lb.budget.year);
  const start = lb.budget.inputs?.startMonth || 1;
  const idx = ownershipIndexOf(year, start, parsed.calYear, parsed.calMonth);
  const preStart = idx < 0 && parsed.calYear === year && parsed.calMonth < start;
  if (idx < 0 && !preStart) {
    const lbl = monthLabels(year, start);
    return res.status(400).json({ error: `${parsed.period} is outside this budget (${lbl[0]} – ${lbl[11]}${start > 1 ? `, or the partial closing month before ${lbl[0]}` : ''})` });
  }
  const rows = parsed.rows.map((r) => ({ gl: r.gl, name: r.name, amount: r.actual[code] || 0 }));
  const { glMonths, summary } = actualizeFromComparison(lb.coa, rows);
  if (!summary.mirrored && !summary.remapped.length) {
    return res.status(400).json({ error: `No ${code.toUpperCase()} postings found for ${parsed.period}` });
  }
  const user = req.session.username || '';
  await captureSnapshot(lb, `before actualize ${parsed.period}`, user);
  const key = actualKey(parsed.calYear, parsed.calMonth);
  const entry: ActualizedMonth = {
    period: parsed.period, book: parsed.book || 'Cash', source: req.file.originalname.slice(0, 80),
    appliedAt: new Date().toISOString(), appliedBy: user, glMonths, summary,
  };
  const inputs: BudgetInputs = { ...lb.budget.inputs, actuals: { ...(lb.budget.inputs?.actuals || {}), [key]: entry } };
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  logChange(user, 'actualize month', {
    id: lb.budget.id, key, file: req.file.originalname, mirrored: summary.mirrored,
    remapped: summary.remapped.length, excluded: summary.excluded.length, unmapped: summary.unmapped.length,
  });
  const view: any = budgetView((await loadBudget(lb.budget.id))!);
  view.actualizeResult = { key, index: idx, preStart, ...entry };
  res.json(view);
}));

router.delete('/budgets/:id/actualize/:key', h(async (req, res) => {
  const lb = await loadBudget(Number(req.params.id));
  if (!lb) return res.status(404).json({ error: 'Not found' });
  const key = String(req.params.key);
  const acts: Record<string, ActualizedMonth> = { ...(lb.budget.inputs?.actuals || {}) };
  if (!acts[key]) return res.status(404).json({ error: `No actualized month ${key}` });
  const user = req.session.username || '';
  await captureSnapshot(lb, `before releasing actuals ${acts[key].period}`, user);
  delete acts[key];
  const inputs: BudgetInputs = { ...lb.budget.inputs, actuals: Object.keys(acts).length ? acts : null };
  await query('update budgets set inputs=$2, updated_at=now() where id=$1', [lb.budget.id, JSON.stringify(inputs)]);
  logChange(user, 'release actualized month', { id: lb.budget.id, key });
  res.json(budgetView((await loadBudget(lb.budget.id))!));
}));

/* Bulk: revise Yardi budget CSVs (as exported from Yardi, or the files last
   uploaded) so the closed month = posted actuals. A Yardi export can hold
   SEVERAL budgets in one file (one //Budget block per property) — each block
   is revised with ITS OWN property's postings, read from its header record,
   never from the UI, and the file is re-emitted complete and in order. Every
   other cell is kept verbatim, so changes made directly in Yardi are never
   undone. The matching budget in the tool (same property, that calendar year
   inside its window) records the actualized month; with adopt=1 its plan also
   takes that block's other months (YARDI overrides) so a later tool export
   can't undo Yardi-side edits. */
router.post('/actualize-csv', upload.fields([{ name: 'comparison', maxCount: 1 }, { name: 'csv', maxCount: 20 }]), h(async (req, res) => {
  const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
  const cmpFile = files.comparison?.[0];
  const csvFiles = files.csv || [];
  if (!cmpFile) return res.status(400).json({ error: 'The month-end Property Comparison (.xlsx) is required' });
  if (!csvFiles.length) return res.status(400).json({ error: 'At least one budget CSV is required' });
  const parsed = parseComparisonActuals(cmpFile.buffer);
  if (parsed.book && !/cash/i.test(parsed.book)) {
    return res.status(400).json({ error: `Report book is "${parsed.book}" — budgets are compared on the Cash book; re-export the comparison with Book = Cash` });
  }
  const adopt = String(req.body?.adopt || '') === '1';
  const user = req.session.username || '';
  const stamp = `${initialsOf(user)} ${mmddyyyy()}`;
  const coa = await loadCoa();
  const results: any[] = [];
  const outFiles: { filename: string; csv: string; codes: string[] }[] = [];
  for (const f of csvFiles) {
    let blocks: BudgetCsvParsed[];
    try { blocks = parseBudgetCsvBlocks(f.buffer); }
    catch (e: any) { results.push({ file: f.originalname, error: e?.message || String(e), warnings: [] }); continue; }
    const pieces: string[] = [];
    const codes: string[] = [];
    const fileResults: any[] = [];
    for (const base of blocks) {
      const code = base.propertyId;
      const r: any = { file: f.originalname, code, warnings: [] as string[] };
      try {
        if (!parsed.properties.includes(code)) throw new Error(`the comparison has no ${code.toUpperCase()} Actual column`);
        if (parsed.calYear !== base.year) throw new Error(`${parsed.period} is not in this budget's calendar year (${base.year})`);
        const rows = parsed.rows.map((x) => ({ gl: x.gl, name: x.name, amount: x.actual[code] || 0 }));
        const { glMonths, summary } = actualizeFromComparison(coa, rows);
        if (!summary.mirrored && !summary.remapped.length) throw new Error(`no ${code.toUpperCase()} postings for ${parsed.period}`);
        const rev = reviseBudgetCsv(base, parsed.calMonth, glMonths, { stamp });
        pieces.push(rev.csv);
        codes.push(code);
        Object.assign(r, {
          period: parsed.period, description: rev.description, rewritten: rev.rewritten, appended: rev.appended,
          summary, glCount: Object.keys(glMonths).length,
        });
        // record the month on the matching budget (the CSV year is the budget's
        // start year, or the following year for the Jan–… slice)
        const b = (await query(
          'select id from budgets where lower(property_code)=$1 and (year=$2 or year=$2-1) order by (year=$2) desc, updated_at desc limit 1',
          [code, base.year]
        )).rows[0];
        if (!b) { r.warnings.push(`no budget for ${code.toUpperCase()} covering ${base.year} in the tool — CSV revised, nothing recorded`); fileResults.push(r); continue; }
        const lb = (await loadBudget(b.id))!;
        r.budgetId = b.id;
        await captureSnapshot(lb, `before actualize ${parsed.period} (Yardi CSV)`, user);
        const key = actualKey(parsed.calYear, parsed.calMonth);
        const entry: ActualizedMonth = {
          period: parsed.period, book: parsed.book || 'Cash',
          source: `${cmpFile.originalname.slice(0, 60)} + ${f.originalname.slice(0, 60)} [${code}]`,
          appliedAt: new Date().toISOString(), appliedBy: user, glMonths, summary,
        };
        const inputs: BudgetInputs = { ...lb.budget.inputs, actuals: { ...(lb.budget.inputs?.actuals || {}), [key]: entry } };
        let adopted: { changed: number } | null = null;
        if (adopt) {
          const start = inputs.startMonth || 1;
          const byGl = new Map(base.rows.map((x) => [x.gl, x.amounts]));   // THIS block's rows only
          let changed = 0;
          for (const l of lb.lines) {
            const a = lb.coaMap.get(l.gl_code);
            if (!a || a.kind !== 'detail' || a.csv_order == null) continue;
            const am = byGl.get(l.gl_code);
            if (!am) continue;
            const next = [...l.months] as Months;
            let diff = false;
            for (let i = 0; i < 12; i++) {
              if (calYearOf(Number(lb.budget.year), start, i) !== base.year) continue;   // other calendar year: not in this CSV
              const cm = calMonthOf(start, i);
              if (cm === parsed.calMonth) continue;                                      // the actualized month is an overlay, never plan
              const v = r2(am[cm - 1] || 0);
              if (Math.abs(v - (l.months[i] || 0)) >= 0.005) { next[i] = v; diff = true; }
            }
            if (!diff) continue;
            l.months = next;
            l.override = true;
            l.driver = { method: 'yardiCsv', file: f.originalname.slice(0, 40) } as any;
            changed++;
          }
          adopted = { changed };
        }
        await query('update budgets set inputs=$2, updated_at=now() where id=$1', [b.id, JSON.stringify(inputs)]);
        const built = buildLines({ ...lb, budget: { ...lb.budget, inputs } }, inputs, lb.lines);
        await saveLines(b.id, built.lines, true);
        logChange(user, 'actualize month (Yardi CSV)', { id: b.id, key, file: f.originalname, adopted: adopted?.changed ?? null, appended: rev.appended.length });
        r.adopted = adopted;
      } catch (e: any) {
        r.error = e?.message || String(e);
        pieces.push(budgetCsvBlockText(base));   // keep the file complete: this budget goes out unchanged
        r.warnings.push('this budget was left unchanged in the output file');
      }
      fileResults.push(r);
    }
    if (pieces.length) {
      const year = blocks[0].year;
      const label = codes.length === 0 ? 'Budget' : codes.length <= 3 ? codes.map((c) => c.toUpperCase()).join('-') : `${codes.length} sites`;
      const filename = `${label} ${year} Budget Revision ${stamp}.csv`;
      outFiles.push({ filename, csv: pieces.join(''), codes });
      for (const r of fileResults) r.filename = filename;
    }
    results.push(...fileResults);
  }
  res.json({ period: parsed.period, book: parsed.book, results, files: outFiles.map(({ filename, csv, codes }) => ({ filename, csv, codes })) });
}));

/* ---------------- admin: properties & COA ---------------- */
router.post('/properties', requireAdmin, h(async (req, res) => {
  const { code, name, units, market, portfolioId, role } = req.body || {};
  if (!code) return res.status(400).json({ error: 'code required' });
  await query(
    `insert into properties(code, name, units, market, portfolio_id, role) values($1,$2,$3,$4,$5,$6)
     on conflict (code) do update set name=excluded.name, units=excluded.units, market=excluded.market,
       portfolio_id=excluded.portfolio_id, role=excluded.role`,
    [String(code).toLowerCase(), name || '', Number(units) || 0, market || '', portfolioId || null, role || 'subject']
  );
  res.json({ ok: true });
}));

router.put('/gl/:code', requireAdmin, h(async (req, res) => {
  const { pcode, curve, active } = req.body || {};
  await query('update gl_accounts set pcode=coalesce($2,pcode), curve=coalesce($3,curve), active=coalesce($4,active) where code=$1',
    [req.params.code, pcode ?? null, curve ?? null, typeof active === 'boolean' ? active : null]);
  res.json({ ok: true });
}));

/* error handler */
export function apiErrors(err: any, _req: Request, res: Response, _next: NextFunction) {
  console.error(err);
  res.status(500).json({ error: err?.message || 'Server error' });
}

/* Budget Tool SPA — no framework, mirrors the SP Tracker pattern.
   State flows: /api/state (lists) + /api/budgets/:id (editor payload). */
'use strict';

const REGIONS_UI = { nd: 'North Dakota', kc: 'KC East', copeka: 'Copeka' };   // keys mirror REGIONS in src/db.ts
const S = {
  auth: null,          // {authed, username, isAdmin, appTitle}
  state: null,         // {coa, portfolios, properties, budgets, uwSnapshots, compSets, rentSnapshots}
  view: 'summary',     // summary (the main page, Troy 2026-11-18) | dash | uploads | editor | settings
  bv: null,            // budget view payload {budget, lines, tieout, kpis, uw, compWeights}
  showZero: false,
  // the seller T12 rows under the grid's subtotals (a new acquisition), remembered per browser
  sellerRows: (() => { try { return localStorage.getItem('bt-seller-rows') === '1'; } catch (_) { return false; } })(),
  // the returns row under NOI: by month ('m') or quarter ('q')
  cocView: (() => { try { return localStorage.getItem('bt-cocview') || 'm'; } catch (_) { return 'm'; } })(),
  upload: { kind: 'yardi_template', files: [], parsed: null, busy: false, msg: '', err: '' },
  err: '',
  theme: localStorage.getItem('bt-theme') || 'light',
  // region (Troy 2026-11-11): North Dakota or KC East — fully separate data (its own DB schema).
  // Held per TAB and sent on every request, so two tabs on different regions never cross-write.
  region: REGIONS_UI[localStorage.getItem('bt-region')] ? localStorage.getItem('bt-region') : 'nd',
  hiddenCols: new Set(JSON.parse(localStorage.getItem('bt-hidecols') || '[]')),
  undo: { budgetId: null, stack: [] },   // snapshots of {lines, inputs} before each change
  showDist: localStorage.getItem('bt-dist') === '1',
  showQDist: localStorage.getItem('bt-qdist') === '1',   // the same % of the year, by quarter
  pendingRow: null,                      // in-progress row edit buffer {gl, months, dirty}
  gridScroll: null,
  // pay-rates tab: its own gate + working set (st = /payroll/state, cycle = /payroll/cycles/:id)
  pay: { st: null, cycle: null, cycleId: null, region: '*', iterId: null, compare: true, loading: false, err: '', msg: '', newCycle: false },
};

function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  localStorage.setItem('bt-theme', S.theme);
}

/* driver metadata: colour class + short tag + label for the formula a row uses */
/* A NEW ACQUISITION'S YEAR RUNS OFF ITS PLAN (Troy 2026-11-12: "CWND still has references all over for T12 that mean
   nothing"): every NOI line is the plan's level (UW, Year 1 / Year 2 by months, moved toward the pace since closing) on
   its history pattern, so the T12 formulas, T12 fits, section T12 pickers and the "annualized T12" badges say nothing
   about how the numbers were made. They are not shown on these budgets. */
const acqRuns = () => !!(S.bv && S.bv.annual && S.bv.y1Plan && S.bv.y1Plan.on && S.bv.y1Plan.acq);
const ACQ_CAT = { '1': 'GPR', loss: 'loss to lease', '2': 'concessions', '3': 'rental loss', '4': 'utility income', '5': 'other income', '6': 'insurance', '7': 'management fee', '8': 'RE & PP taxes', '9': 'admin', '10': 'payroll', '11': 'marketing', '12': 'utilities', '13': 'R&M', '14': 'rehab' };
function acqChip(l, m) {
  const a = l.driver.acq || {}, y = (S.bv.y1Plan && S.bv.y1Plan.acq) || {};
  const n1 = (y.y1Idx || []).length, n2 = (a.after || y.afterIdx || []).length;
  const acc = (S.state.coa || []).find((x) => x.code === l.gl_code) || {};
  const cat = ACQ_CAT[acc.pcode] || ('cat ' + (acc.pcode || '?'));
  const pace = a.pace != null && Math.abs(a.pace - 1) >= 0.005 ? a.pace : null;
  const how = a.turns ? 'the turn curve (lease expirations + 1 month)' : a.hist ? `the property's own history (${a.hist === 'posted+seller' ? 'months posted since closing + the seller T12' : a.hist === 'posted' ? 'posted months' : 'the seller T12'})` : "the Year-1 budget's own monthly pattern";
  // the chip says WHERE the number comes from, nothing else (Troy 2026-11-18: "The UW-Hist- -13% type chips are massively
  // confusing and the % makes no sense"). The old % was the pace gap × the fit share, a blend nobody could read. The
  // hover spells out the level against UW in dollars and the months' pattern.
  const tag = `UW PLAN${a.tie != null ? ' · TIED' : ''}`;
  const lvl = pace && a.fit ? (pace - 1) * a.fit : 0;
  const label = `From the acquisition (UW) plan.
• Level: ${cat} for the year = ${n1} month${n1 === 1 ? '' : 's'} of UW Year 1${n2 ? ` + ${n2} month${n2 === 1 ? '' : 's'} of Year 1 grown at the UW Year-2 trend (${(((a.trend || 0)) * 100).toFixed(1)}%)` : ''}.${pace ? `
• Since closing, ${cat} has posted at ${(pace * 100).toFixed(0)}% of the UW pace. With the plan fit at ${Math.round((a.fit || 0) * 100)}%, the level was moved ${lvl >= 0 ? 'up' : 'down'} ${Math.abs(lvl * 100).toFixed(1)}% from UW toward that pace.` : ''}${a.fit ? `
• This GL's share of ${cat} leans ${Math.round(a.fit * 100)}% toward what actually posted.` : ''}
• Months follow ${how}.${a.tie != null ? `
• ${cat} is tied on the compare card: its plan lines ×${Number(a.tie).toFixed(4)} (untie there).` : ''}`;
  return { cls: 'drv-fee', tag, label };
}
function drvMeta(l) {
  const m0 = drvMetaCore(l);
  const ish = importShapeFor(l);
  // a plan line keeps its UW chip when smoothed (smoothing locks the months but keeps the formula); the SMOOTH / FIT /
  // Q-SHIFT chips below ride along (Troy 2026-11-12: "Need to still be able to fit to curve, smooth, etc")
  const onPlan = !ish && acqRuns() && l && l.driver && l.driver.acq && (!l.override || l.driver.smooth);
  const m = onPlan ? acqChip(l, m0) : m0;
  // smoothing sits ON TOP of the line's formula: the formula keeps its chip, SMOOTH is a second one
  const extra = [];
  if (l && l.driver && l.driver.smooth && l.driver.method !== 'smooth') {
    extra.push({ cls: 'drv-t12', tag: 'SMOOTH', label: `Missed-bill smoothing ×${l.driver.smooth.passes || 0} on top of this formula: spikes spread into the surrounding months, no negative months, every month rounded to $${l.driver.smooth.mult || 5}. The months are now fixed; 🔓 puts the line back on its formula.` });
  }
  if (l && l.driver && l.driver.qShift) { const q = l.driver.qShift; extra.push({ cls: 'drv-fee', tag: q.capped ? 'Q-SHIFT·cap' : 'Q-SHIFT', label: `Carries part of the quarter shift: its year total is unchanged, its dollars sit in other quarters so NOI lands at ${(q.targets || []).map((v, i) => `Q${i + 1} ${(v * 100).toFixed(1)}%`).join(' · ')}${q.capped ? ` — stopped at ${Math.round(q.lam * 100)}% of the shift (a quarter reached half its formula amount)` : ''}. More → Shift NOI between quarters…` }); }
  /* PAYROLL SOURCE CHIP (Troy 2026-12-01: "Can you just add it as a new chip to those GL's?"): on a plan-run budget every
     payroll row says where it comes from, UW plan or the Payroll tab, and the chip moves it (this row or all of them) */
  const paySrc = acqRuns() && l && payrollGls().includes(l.gl_code);
  if (paySrc) {
    const off = ((S.bv.budget.inputs || {}).offPlan || []).map(String).includes(l.gl_code);
    const own = (S.bv.budget.inputs || {}).wageSource === 'manual' ? 'own history' : 'Payroll tab';
    extra.push({ cls: off ? 'drv-pay' : 'drv-fee', tag: off ? (own === 'own history' ? 'SRC: OWN' : 'SRC: PAY TAB') : 'SRC: UW', paysrc: l.gl_code,
      label: off ? `Off the acquisition plan: this payroll line comes from the ${own} (wages from the roster + raises; the other payroll lines are % of wages). Its gap to UW shows on the compare card.` : 'On the acquisition plan: this payroll line follows UW (moved toward what has posted).' });
  }
  if (!paySrc && acqRuns() && l && (((S.bv.budget.inputs || {}).offPlan || []).includes(l.gl_code))) extra.push({ cls: 'drv-man', tag: 'OFF PLAN', label: 'Taken off the acquisition plan: this line runs on its own formula; its gap to UW shows on the compare card. Row menu → Put back on the UW plan.' });
  if (l && l.driver && l.driver.deadFill) { const f = l.driver.deadFill; extra.push({ cls: 'drv-t12', tag: `FILLED ${f.months.length} MO`, label: `This line posts every month since closing, but its formula left ${f.months.map((i) => MONTHS[i]).join(', ')} at $0 (the months before closing come from the seller's category totals, which did not carry this GL). ${f.keptTotal ? 'Its year total stays; the months are re-spread' : 'Those months are filled at the line\'s own level'} on ${f.from.match(/^\d{4}/) ? `${f.from} (a comparable line)` : f.from}. Type over a month to set it by hand.` }); }
  if (l && l.driver && l.driver.recoveryCap) { const c = l.driver.recoveryCap; extra.push({ cls: 'drv-man', tag: 'RECOVERY 90%', label: `Utility recovery test (${c.group}${c.group.startsWith('flat fee') ? ' — a flat-fee property: every utility reim but trash and pest, against water, sewer, gas and electric together' : ''}): the reimbursements came to ${(c.ratio * 100).toFixed(1)}% of their expense ($${money(c.expense)}) — over 100% — so this group was reset to ${Math.round(c.to * 100)}% of the expense. This line was $${money(c.was)}.` }); }
  if (l && l.driver && l.driver.taxFloor) { const f = l.driver.taxFloor; extra.push({ cls: 'drv-man', tag: 'FLOOR T12+3%', label: `Taxes never go down: this line's formula came to $${money(f.was)}, under the trailing-12 $${money(f.t12)} × ${(1 + (f.pct || 0.03)).toFixed(2)} = $${money(f.floor)}, so it is raised to that (its monthly pattern kept). Type over the line to set it by hand.` }); }
  // a GL figured from the new T12 while the rest of the budget is on the prior one (row menu → Calculated on)
  /* the chip is the switch (Troy 2026-12-02: "If the review is applied, just toggle the newly added chip to change the
     basis"): NEW T12 on a line moved to the newer T12; PRIOR T12 on a line still on the older one whose own T12 moved by
     more than $1,000 between the two (the review's threshold). Click flips it. */
  { const tb = S.bv && S.bv.t12Basis; const gl = l && l.gl_code;
    // NEW T12 only while the base is behind the T12 shown (Values on earlier); with the T12 shown as the base (the
    // default, Troy 2026-12-04) a line on it is plain and the lines left on the older T12 carry PRIOR T12
    const on = gl && tb && tb.calc && tb.base && !t12OnPrior(gl) ? ((S.bv.budget.inputs || {}).t12GlThrough || {})[gl] : null;
    if (on) extra.push({ cls: 'drv-t12', tag: 'NEW T12', t12tog: gl, label: `Figured from the T12 to ${ymLabel(on)}; the rest of the budget is on the T12 to ${ymLabel(tb.calc)}. Click to put it back on the prior T12.` });
    else if (gl && tb && tb.calc && t12OnPrior(gl) && tb.priorByGl && Math.abs((tb.priorByGl[gl] || 0) - rowT12(gl)) > 1000) {
      extra.push({ cls: 'drv-base', tag: 'PRIOR T12', t12tog: gl, label: `Figured from the T12 to ${ymLabel(tb.calc)} ($${money(tb.priorByGl[gl] || 0)}); the T12 shown, to ${ymLabel(tb.used)}, has $${money(rowT12(gl))}. Click to figure it from the new T12.` });
    } }
  if (l && l.driver && l.driver.shapeFrom) extra.push({ cls: 'drv-base', tag: `SHAPE·${String(l.driver.shapeFrom).toUpperCase()}`, label: l.driver.shapeMissing ? `The months this property does not have (${l.driver.shapeMissing.map((i) => (S.bv.monthLabels || MONTHS)[i]).join(', ')}) follow the ${String(l.driver.shapeFrom).toUpperCase()} curve at this property's own level (its own months stay as its formula made them). Row menu → Monthly shape from another property…, or More → Seasonality from another property…` : `Months on the ${String(l.driver.shapeFrom).toUpperCase()} curve; the year total is this line's own formula (row menu → Monthly shape from another property…)` });
  if (l && l.driver && l.driver.fitT12) extra.push({ fit: true, cls: 'drv-t12', tag: `FIT ${Math.round(l.driver.fitT12 * 100)}%${l.driver.fitTo === 'flat' ? '→FLAT' : ''}`, label: l.driver.fitTo === 'flat' ? `Months lean ${Math.round(l.driver.fitT12 * 100)}% toward a flat month (year total unchanged) — the FIT chip` : `Months lean ${Math.round(l.driver.fitT12 * 100)}% toward this GL's own trailing-12 months (year total unchanged) — row menu or section header "fit to T12"` });
  if (l && l.driver && l.driver.recoveryTarget) { const c = l.driver.recoveryTarget; extra.push({ cls: 'drv-t12', tag: `RECOVERY ${Math.round(c.to * 100)}%`, label: `Recovery target (${c.group}): this group's reimbursements are set to ${Math.round(c.to * 100)}% of its expense ($${money(c.expense)}) — the formula gave ${(c.ratio * 100).toFixed(1)}%. This line was $${money(c.was)}. Row menu → Recovery target…` }); }
  // small T12 lines moved onto this GL before its formula read the history (More → Small T12 lines)
  if (l && l.driver && l.driver.movedIn) { const mi = l.driver.movedIn; extra.push({ cls: 'drv-int', tag: `+${(mi.from || []).length} MOVED`, label: `$${money(mi.t12 || 0)} of trailing-12 moved in from ${(mi.from || []).map((g) => `${g} ${glName(g)}`).join(', ')} (small T12 lines) before this formula read the history (More → Small T12 lines…)` }); }
  // one-time items taken out of this GL's trailing-12 before the formula read it (More → One-time items)
  if (l && l.driver && l.driver.oneTime) extra.push({ cls: 'drv-t12', tag: '−1X', label: `$${money(l.driver.oneTime)} of one-time items taken out of the trailing-12 before this formula read it (More → One-time items out of the T12…)` });
  // when the money lands (the review checklist, 2026-11-18): the one-time part's month, or the same each quarter
  if (l && l.driver && l.driver.timing) { const t = l.driver.timing; extra.push(t.kind === 'quarters'
    ? { cls: 'drv-corp', tag: 'QTR =', label: 'The same amount each calendar quarter (the review checklist: bonuses). Turn off with inputs.timing or the Review tab.' }
    : { cls: 'drv-corp', timing: l.gl_code, tag: `1X·${MONTHS[(t.month || 1) - 1].toUpperCase()}`, label: `One-time part $${money(t.amount || 0)} (${Math.round((t.share || 0) * 100)}% of its trailing-12 was its largest spike) budgeted in ${MONTHS[(t.month || 1) - 1]}; the rest stays on the line's own months (a second spike in the history stays where it posted). Year total unchanged. Row menu → When it lands…` }); }
  if (l && l.driver && l.driver.giftCards) { const g = l.driver.giftCards; extra.push({ cls: 'drv-pay', tag: `GIFT·${MONTHS[(g.month || 11) - 1].toUpperCase()}`, label: `Gift cards: $${money(g.perEmployee)} × ${(+g.heads).toFixed(2).replace(/\.?0+$/, '')} employees allocated here (Pay-rates roster, each at its allocation) = $${money(g.amount)} in ${MONTHS[(g.month || 11) - 1]}${g.replaced ? `, in place of last year's $${money(g.replaced)} spike` : ''}; the rest of the line on its own months.` }); }
  // a utility bill's T12 smoothed before the formula read it (Troy 2026-11-23): catch-up bills spread back, credits netted
  if (l && l.driver && l.driver.billSmooth) {
    const bs = l.driver.billSmooth, parts = [];
    for (const s of bs.spread || []) parts.push(`${MONTHS[s.from - 1]}'s catch-up bill gave $${money(s.amount)} back to ${s.to.map((m) => MONTHS[m - 1]).join(', ')}`);
    for (const c of bs.credits || []) parts.push(`${MONTHS[c.at - 1]}'s $${money(c.amount)} credit netted against the months around it`);
    if ((bs.filled || []).length) parts.push(`${bs.filled.map((m) => MONTHS[m - 1]).join(', ')} still had no bill: brought up to the months around it, $${money(bs.refill || 0)} taken from the other months in proportion`);
    extra.push({ cls: 'drv-t12', tag: 'SMOOTHED', label: `The trailing-12 was smoothed before the formula read it: ${parts.join('; ')}. The T12 total is kept: nothing is added. Turn it off from the row menu.` });
  }
  if (l && l.driver && Array.isArray(l.driver.gapFill) && l.driver.gapFill.length) extra.push({ cls: 'drv-t12', tag: 'GAP FILL', label: `The trailing-12 missed ${l.driver.gapFill.map((m) => MONTHS[m - 1]).join(', ')}: filled from the months either side before the formula read it (a monthly bill hits every month).` });
  // position vacancy on a wage row (Troy 2026-12-02): the % taken off its wages, the full-staff year on hover
  if (l && !l.override && l.driver && l.driver.posVac && l.driver.posVac.pct) { const v = l.driver.posVac; extra.push({ cls: 'drv-pay', tag: `VAC ${+(v.pct * 100).toFixed(2)}%`, label: `Position vacancy: ${+(v.pct * 100).toFixed(2)}% of this row's wages left unpaid while seats sit open — full staff $${money(v.gross)}, budgeted $${money(v.gross * (1 - v.pct))} for the year. Taxes and benefits follow the lower wages. Change it in the row's box.` }); }
  // IMPORT revisions (Troy 2026-12-01: "make import revisions a notation chip with its own formatting"): months an accepted
  // workbook import set; those cells carry the import's own colour (td.m.imp) until typed over by hand
  if (l && l.override && l.driver && l.driver.imported && (l.driver.imported.months || []).length) {
    const lab = S.bv.monthLabels || MONTHS;
    if (ish !== 'own') extra.push({ cls: 'drv-imp', tag: `IMPORT·${l.driver.imported.months.length} MO`, label: importChipLabel(l) });
    // THE IMPORT ACROSS THE GL (Troy 2026-12-03: "an import line may need adjustment. I need a chip that only shows for
    // items with an import which allows me to show those values for the entire GL" → "Repeat last imported month"): every
    // open month takes the last imported month's value; months locked to posted actuals stay. Hidden once they all match.
    const fill = importFillOf(l);
    if (fill) extra.push({ cls: 'drv-imp', tag: 'IMPORT → ALL MO', impfill: l.gl_code, label: `Click to set every month of this GL to $${money(fill.value)}, the last imported month (${lab[fill.last] || MONTHS[fill.last]}); ${fill.n} month${fill.n === 1 ? '' : 's'} change${fill.n === 1 ? 's' : ''}${fill.closed ? ', months locked to posted actuals stay' : ''}. Undo puts it back.` });
  }
  // the recurring-journal split (TPND → TPNDC)
  if (l && l.driver && l.driver.allocOut) { const a = l.driver.allocOut; extra.push({ keep: true, cls: 'drv-corp', tag: `−${Math.round(a.pct * 10000) / 100}%`, label: `${Math.round(a.pct * 10000) / 100}% of this line moves to ${String(a.to).toUpperCase()} by recurring journal: $${money(a.gross)} gross, $${money(a.out)} to ${String(a.to).toUpperCase()} (Assumptions → journal split)` }); }
  /* AN IMPORT THAT TOOK THE LINE OVER (Troy 2026-12-04: "When I take an import line, It should get rid of all chips that
     are no longer applicable"): the chips that said how the formula made the months (fit, smoothing, a borrowed shape,
     one-time timing, floors, recovery resets, T12 adjustments, which T12) go; the import's own chips, the payroll source,
     off plan and the journal split stay */
  const shown = ish ? extra.filter((x) => x.keep || x.paysrc || x.cls === 'drv-imp' || x.tag === 'OFF PLAN') : extra;
  return shown.length ? { ...m, extra: shown } : m;
}
/** the shape an imported line reads as (bv.importShapes: flat, the formula it replaced, the T12's months, 1-2-1
    weighted, zero; 'own' = every open month imported and nothing fits), or null while the formula still made part of it */
function importShapeFor(l) {
  const sh = l && l.override && l.driver && l.driver.imported && S.bv && S.bv.importShapes ? S.bv.importShapes[l.gl_code] : null;
  return sh || null;
}
function importChipLabel(l) {
  const im = l.driver.imported, lab = (S.bv && S.bv.monthLabels) || MONTHS;
  return `Set by an accepted import: ${im.months.map((i) => lab[i] || MONTHS[i]).join(', ')} from ${im.file || 'a workbook'}${im.by ? `, accepted by ${im.by}` : ''}${im.at ? ` on ${new Date(im.at).toLocaleDateString()}` : ''}. Type over a month to make it your own number; 🔓 puts the line back on its formula.`;
}
/** IMPORT + THE CLOSEST FORMULA (Troy 2026-12-04: "it would discern the closest formula and notate that as the chip. For
    example, if it was flatlined in the excel file over a WAVG, it ideally shows Import chip and flatline"): the line's
    own chip names the shape its months read as, beside the IMPORT chip; nothing fits = the IMPORT chip alone */
function importShapeChip(l, sh) {
  const closed = new Set(((S.bv || {}).actualMonths || []).filter((a) => a.index >= 0).map((a) => a.index));
  const open = l.months.filter((_, i) => !closed.has(i));
  const avg = open.length ? open.reduce((a, v) => a + (Number(v) || 0), 0) / open.length : 0;
  const tail = ' Read from the months as they stand (the import replaced the formula, so its chips are gone); type over a month and it is read again. 🔓 puts the line back on its formula.';
  switch (sh) {
    case 'flat': return { cls: 'drv-flat', tag: 'FLATLINE', label: `Imported flat: $${money(avg)} every ${closed.size ? 'open ' : ''}month.${tail}` };
    case 'zero': return { cls: 'drv-int', tag: 'ZERO', label: `The import set every ${closed.size ? 'open ' : ''}month to $0.${tail}` };
    case 'actual': return { cls: 'drv-base', tag: 'SAME MO', label: `Imported months follow this GL's own trailing-12, same calendar month, at the import's level.${tail}` };
    case 'wavg': return { cls: 'drv-base', tag: 'WAVG', label: `Imported months follow this GL's trailing-12 on the 1-2-1 weighted distribution, at the import's level.${tail}` };
    case 'formula': { const b = drvMetaBase(l); return { ...b, label: `${b.label} — the imported months keep this formula's monthly shape, at the import's level.${tail}` }; }
    default: {
      const typed = l.driver.imported.months.length < 12 - closed.size ? ' The other months were typed by hand.' : '';
      return { cls: 'drv-imp', tag: `IMPORT·${l.driver.imported.months.length} MO`, label: `${importChipLabel(l)}${typed} Its months match no formula (flat, the formula it replaced, the T12's months or 1-2-1 weighted).` };
    }
  }
}
/* The chip a formula choice produces, shown BESIDE the choice wherever formulas are picked (Troy
   2026-11-11: "colored chips … next to different formula options when picking out, so that the
   code/color for each is more clear"). Same tag + colour as the grid's Fx chip. */
const SHAPE_CHIP = { actual: ['drv-base', 'SAME MO'], wavg: ['drv-base', 'WAVG'], flat: ['drv-flat', 'FLATLINE'], curve: ['drv-base', 'CURVE'], avgnz: ['drv-base', 'AVG≠0'], last: ['drv-base', 'LAST'], turns: ['drv-base', 'TURNS'] };
const chipHtml = (cls, tag) => `<span class="drv ${cls} optchip">${esc(tag)}</span>`;
const shapeChip = (k) => (SHAPE_CHIP[k] ? chipHtml(SHAPE_CHIP[k][0], SHAPE_CHIP[k][1]) : '');
/** does this GL have a real seasonal curve (electric, heat, snow …)? With none, "seasonal curve" is just T12 ÷ 12 */
const glHasCurve = (gl) => { const a = ((S.state && S.state.coa) || []).find((x) => x.code === gl); return !!(a && a.curve && a.curve !== 'flat'); };
/* <select> options cannot hold a chip: they carry the tag and the chip's colours instead */
const _chipStyleCache = {};
function chipStyle(cls) {
  if (_chipStyleCache[cls] != null) return _chipStyleCache[cls];
  const el = document.createElement('span'); el.className = `drv ${cls}`; el.style.position = 'absolute'; el.style.visibility = 'hidden';
  document.body.appendChild(el);
  const cs = getComputedStyle(el); const st = `background-color:${cs.backgroundColor}; color:${cs.color}`;
  el.remove();
  return (_chipStyleCache[cls] = st);
}
const shapeOpt = (k, text, extra = '') => { const c = SHAPE_CHIP[k]; return `<option value="${k}" ${extra} ${c ? `style="${chipStyle(c[0])}"` : ''}>${c ? `${c[1]} · ` : ''}${text}</option>`; };
/** The last imported month's value and how many open months differ from it (null = nothing to fill, or no import). */
function importFillOf(l) {
  const im = l && l.override && l.driver && l.driver.imported;
  if (!im || !(im.months || []).length) return null;
  const closed = new Set(((S.bv || {}).actualMonths || []).filter((a) => a.index >= 0).map((a) => a.index));
  const open = im.months.filter((i) => !closed.has(i));
  if (!open.length) return null;
  const last = Math.max(...open);
  const value = Math.round((Number(l.months[last]) || 0) * 100) / 100;
  const n = l.months.filter((v, i) => !closed.has(i) && Math.abs((Number(v) || 0) - value) >= 0.005).length;
  return n ? { last, value, n, closed: closed.size, months: l.months.map((v, i) => (closed.has(i) ? v : value)) } : null;
}
/** is this GL's line on the older T12 still in play (bv.t12Basis.onPrior, worked out on the server)? */
const t12OnPrior = (gl) => { const tb = (S.bv && S.bv.t12Basis) || {}; return !!tb.calc && (tb.onPrior || []).includes(gl); };
const drvExtraHtml = (dm) => (dm.extra || []).map((x) => (x.impfill
  ? `<button class="drv drv-has ${x.cls}" data-impfill="${esc(x.impfill)}" style="margin-left:3px" title="${esc(x.label)}">${x.tag}</button>`
  : x.t12tog
  ? `<button class="drv drv-has ${x.cls}" data-t12tog="${esc(x.t12tog)}" style="margin-left:3px" title="${esc(x.label)}">${x.tag}<span class="drv-more" aria-hidden="true">⇄</span></button>`
  : x.paysrc
  ? `<button class="drv drv-has ${x.cls}" data-paysrc="${esc(x.paysrc)}" style="margin-left:3px" title="${esc(x.label)} — click to move this line or every payroll line between UW and the Payroll tab">${x.tag}<span class="drv-more" aria-hidden="true">▾</span></button>`
  : x.timing
  ? `<button class="drv drv-has ${x.cls}" data-timing="${esc(x.timing)}" style="margin-left:3px" title="${esc(x.label)} — click to change the month (this budget, or the region's checklist)">${x.tag}<span class="drv-more" aria-hidden="true">▾</span></button>`
  : `<span class="drv ${x.cls}" style="margin-left:3px" title="${esc(x.label)}">${x.tag}</span>`)).join('');
function drvMetaCore(l) {
  const ish = importShapeFor(l);
  if (ish) return importShapeChip(l, ish);
  const m = drvMetaBase(l);
  // hand-revised cells on a formula line keep the formula's identity — the
  // revision is dictated as a * on the tag, never demoted to MAN
  if (l && l.driver && l.driver.revised && m.tag !== 'MAN' && m.tag !== '—') {
    return { ...m, tag: m.tag + '*', label: m.label + ' — cells hand-revised' };
  }
  // months still inside ownership Year 1 come from the property's Y1 budget, the rest from the formula
  if (l && l.driver && Array.isArray(l.driver.y1) && l.driver.y1.length && !l.override) {
    const y = l.driver.y1, span = `${MONTHS[y[0]]}–${MONTHS[y[y.length - 1]]}`;
    return m.tag === 'MAN' || m.tag === '—' ? { ...m, cls: 'drv-fee', tag: 'Y1', label: `${span} from the Year-1 budget; nothing budgeted after` } : { ...m, tag: 'Y1+' + m.tag, label: `${span} from the Year-1 budget; then ${m.label}` };
  }
  return m;
}
// where each UW category's seller T12 shows in the grid: the subtotal that holds it (R&M spans the three maintenance
// sections, so it sits under the maintenance subtotal; insurance / fee / taxes under fixed administrative)
const SELLER_AT = { '5004': ['1', 'loss'], '5029': ['2'], '5049': ['3'], '5190': ['4', '5'], '6170': ['6', '7', '8'], '6370': ['9'], '6470': ['10'], '6570': ['11'], '6670': ['12'], '7098': ['13', '14'] };
const PCODE_NAMES = { '1': 'GPR', loss: 'Loss to lease', '2': 'Concessions', '3': 'Rental loss', '4': 'Utility income', '5': 'Other income', '6': 'Insurance', '7': 'Management fee', '8': 'RE & PP taxes', '9': 'Admin', '10': 'Payroll', '11': 'Marketing', '12': 'Utilities', '13': 'R&M', '14': 'Rehab' };
function drvMetaBase(l) {
  if (!l) return { cls: 'drv-none', tag: '—', label: 'No formula (zero)' };
  const method = (l.driver || {}).method;
  // an override with a named formula keeps its identity (T3, MINOT, …);
  // only free-typed cells show as MAN
  // a linked companion budget (TPNDC, Troy 2026-12-08): every line's formula in words, typed lines included
  const lk = S.bv && S.bv.linkedTo && !S.bv.linkedTo.removed ? S.bv.linkedTo : null;
  if (l.override && (!method || method === 'manual')) return { cls: 'drv-man', tag: 'MAN', label: lk && lk.labels[l.gl_code] ? lk.labels[l.gl_code] : 'Manual override' };
  if (method === 'companion') return { cls: 'drv-rr', tag: (lk ? lk.code : 'tpnd').toUpperCase(), label: lk && lk.labels[l.gl_code] ? `Linked to ${lk.code.toUpperCase()}: ${lk.labels[l.gl_code]}` : `Linked to ${(lk ? lk.code : 'the parent').toUpperCase()}` };
  // HAP is GPR (Troy 2026-11-12): the HAP lines budget nothing, 4994 carries every unit at market rent
  if ((l.driver || {}).hapInGpr) return { cls: 'drv-rr', tag: 'IN GPR', label: 'HAP is rent: budgeted inside 4994 TENANT GROSS POTENTIAL (every unit at market rent), so this line is zero. The T12 and CY budget columns carry it inside 4994 too.' };
  switch (method) {
    case 't3avg': return { cls: 'drv-comp', tag: 'T3', label: `T3 avg of ${l.driver.srcName || 'this GL'} × ${(((l.driver || {}).pct || 0)).toFixed(1)}% → MROUND $10` };
    case 'wavg': return { cls: l.driver.srcType === 'seller' ? 'drv-t12' : 'drv-comp', tag: 'WAVG', label: `1-2-1 weighted distribution of ${l.driver.basis === 'budget' ? 'the current-year budget for ' : ''}${l.driver.srcName || ''} × ${((l.driver.pct || 0)).toFixed(1)}%${l.driver.mult ? ` → MROUND $${l.driver.mult}` : ''}` };
    case 'gpr': return { cls: 'drv-rr', tag: l.driver.month0 ? 'GPR·START' : l.driver.hapIn ? 'UAD+HAP' : l.driver.hap ? 'UAD−HAP' : 'UAD', label: `GPR — steps: ${gprStepsSummary(((S.bv && S.bv.budget && S.bv.budget.inputs) || {}).gpr ? S.bv.budget.inputs.gpr.growthPct : null)}${l.driver.month0 ? ` · starts at the typed $${money(l.driver.month0)} in the first month and the steps run on from it (the UAD's level is replaced) — type 0 in the first month, or empty the box in the steps popover, to go back to the UAD` : ''}${l.driver.hapIn ? ` · every unit at market rent, HAP included ($${money(l.driver.hapIn)}/mo of it is HAP; 4995 / 4996 budget nothing)` : l.driver.hap ? ` · the UAD's GPR less HAP $${money(l.driver.hap)}/mo (4995 / 4996), so GPR + HAP = the UAD GPR ($${money(l.driver.gross || 0)} for the year)` : ''}` };
    case 'ltl': {
      const lt = (S.bv && S.bv.budget && S.bv.budget.inputs && S.bv.budget.inputs.ltl) || {};
      const d = l.driver || {};
      const how = lt.mode === 'flat' ? 'held flat (no burnoff)' : lt.mode === 'ramp' ? 'ramp to a % of GPR' : lt.mode === 'pct' ? `${(Math.abs(d.pctGpr || 0) * 100).toFixed(2)}% of each month's GPR (${d.basis === 'typed' ? 'typed' : 'the trailing-12 ratio'}) — moves with every GPR change` : (S.bv && S.bv.leaseCount) ? 'per-lease burnoff at each turnover' : 'burnoff on lease expirations';
      if (lt.mode === 'pct') return { cls: 'drv-rr', tag: 'LTL·%GPR', label: `Loss to lease — ${how} · the % is the box to the right (method under Assumptions)` };
      const hapTxt = d.hap ? ` · HAP $${money(d.hap)}/mo is rent, not loss to lease: it sits inside GPR (4994) and never burns; this line is only market − resident rent − HAP${d.hapEst ? " — HAP placed from the subsidy total of an older rent-roll upload on the lowest-rent leases" : ''}${d.hapUnplaced ? `; $${money(d.hapUnplaced)}/mo could not be matched to a lease` : ''}` : '';
      const m0Txt = lt.month0 != null ? ` · starts at the typed ${money(-Math.abs(lt.month0))} in the first month and runs on from there${d.k ? ` (every lease's gap scaled ×${d.k})` : ''} — to go back to the formula's own start, empty the row's Month 1 $ box (↺) or type 0 in the first month` : '';
      return { cls: 'drv-rr', tag: `${d.hap ? 'LTL·HAP' : 'LTL'}${lt.month0 != null ? '·START' : ''}`, label: `Loss to lease — ${how}${m0Txt}${lt.followGpr !== false && lt.mode !== 'ramp' ? ', deepens with GPR growth' : ''} · renewal %, burnoff on renewal / move-in are the boxes to the right (method + "follows GPR" under Assumptions)${hapTxt}` };
    }
    case 'vacancy': {
      const d = l.driver;
      const gb = d.hapBase ? 'GPR + HAP' : 'GPR';   // the vacancy base: 4994 + the HAP lines (Troy 2026-11-25)
      if (d.shaped === 'expirations') return { cls: 'drv-rr', tag: 'VAC·EXP', label: `Vacancy averages ${(d.avg * 100).toFixed(2)}% of ${gb} for the year. Month by month it carries over: ${d.startPct != null ? `it starts from the last actual month (${(d.startPct * 100).toFixed(1)}%), ` : d.anchor === 'steady' ? 'not anchored on the last actual month (every month scales with the average), ' : ''}move-outs land the month after a lease expires and empty units fill gradually (slowest in winter) — ${(Math.min(...d.pcts) * 100).toFixed(1)}% to ${(Math.max(...d.pcts) * 100).toFixed(1)}%${d.weight != null && d.weight < 1 ? ` (${Math.round(d.weight * 100)}% weight on expirations)` : ''}${d.startPct != null ? '. The early months are what that start leaves behind, so a change to the average lands mostly on the later months — untick "starts from the last actual month" under Assumptions to scale every month' : ''}` };
      if (d.shaped === 'typed') return { cls: 'drv-rr', tag: '%GPR', label: `Vacancy % of ${gb} typed month by month (averages ${(d.avg * 100).toFixed(2)}%)` };
      if (d.vacMonths && Object.keys(d.vacMonths).length) return { cls: 'drv-rr', tag: `VAC·${Object.keys(d.vacMonths).length} TYPED`, label: `Vacancy typed for ${Object.entries(d.vacMonths).map(([i, p]) => `${MONTHS[Number(i)]} ${(p * 100).toFixed(2)}%`).join(', ')} of ${gb} (the row under this line); the other months on the formula${d.avg != null ? ` (averages ${(d.avg * 100).toFixed(2)}%)` : ''}` };
      return { cls: 'drv-rr', tag: '%GPR', label: d.avg != null ? `Vacancy ${(d.avg * 100).toFixed(2)}% of ${gb} every month (set flat, or the lease expirations on file cover fewer than nine months)` : `% of ${gb}` };
    }
    case 'contract': {
      const d = l.driver, items = (d.items || []).map((x) => `${x.vendor || 'contract'} $${money(x.annual)}${x.review ? ` [${x.review.rowId}]` : ''}`).join(' + ');
      // contracts filed from the ND budget review workbook keep its teal (Troy 2026-11-12: their own chip and colour)
      const fromReview = (d.items || []).some((x) => x.review);
      // every contract line in the review style (Troy 2026-11-18: "I like formatting of Contract RV much more"): teal
      // chip, teal months, hover = what bills in that month
      const up = d.pct ? ` + ${(d.pct * 100).toFixed(2)}% over contract cost` : '';
      return { cls: 'drv-rev', tag: (d.mode === 'add' ? 'CONTRACT+' : 'CONTRACT') + (fromReview ? '·RV' : ''), label: `${d.mode === 'add' ? 'Formula plus known contracts' : 'Known contracts'}: ${items}${up}${fromReview ? ' — [A…] = from the ND 2027 Budget Review' : ''}; hover a teal month for what bills in it (More → Contracts & known costs…)` };
    }
    case 'flatFee': if (l.driver.schedule) return { cls: 'drv-rr', tag: 'FEE SCHED', label: `Flat-fee package schedule: $${money(l.driver.F, 2)} per occupied unit on the fee, $${money(l.driver.R, 2)} on RUBS until each lease switches at expiration (${Math.round((l.driver.share[0] || 0) * 100)}% on the fee in the first month, ${Math.round((l.driver.share[11] || 0) * 100)}% by the last) × budgeted occupancy; this GL takes ${Math.round((l.driver.weight || 0) * 1000) / 10}% of it (last actual month's mix)` };
      return { cls: 'drv-rr', tag: 'FLAT FEE', label: `Flat utility fee per occupied unit — ${MONTHS[(l.driver.lastMonth || 1) - 1]} actual $${money(l.driver.base || 0)} × budgeted occupancy ÷ ${((l.driver.occLast || 1) * 100).toFixed(1)}% occupied that month (ties to the vacancy assumption)${l.driver.pct ? ` × ${(l.driver.pct * 100).toFixed(1)}% fee increase` : ''}` };
    case 'catShare': return { cls: 'drv-uw', tag: 'UW', label: `UW category ${l.driver.pcode} share` };
    // set by the ND 2027 Budget Review workbook (Troy 2026-11-12): its own chip and colour; the months it set are
    // bold teal in the grid and their hover names the review row(s) each is tied to
    case 'review': { const rv = l.driver.rev || {}; const ids = Object.keys(rv.rows || {});
      return { cls: 'drv-rev', tag: 'REVIEW', label: `From the ND 2027 Budget Review (${rv.file || 'workbook'}${rv.at ? `, ${new Date(rv.at).toLocaleDateString()}` : ''}${rv.by ? ` by ${rv.by}` : ''}): ${ids.map((id) => `${id} ${(rv.rows[id] || {}).item || ''} (${(rv.rows[id] || {}).action || ''}, ${(rv.rows[id] || {}).firmness || ''})`).join('; ')}${l.driver.from ? ` — was on ${l.driver.from}` : ''}. Locked: 🔓 puts the line back on its formula.` }; }
    case 'perUnitComp': return { cls: 'drv-comp', tag: 'MINOT', label: `Minot $${l.driver.perUnit}/unit × units` };
    case 'payrollModel': return { cls: 'drv-pay', tag: 'PAY', label: l.driver.live ? `Payroll tab wages — roster rates with each person's raise from "${l.driver.cycle || 'the raise cycle'}" — January at the current rate, half the increase in February, all of it from March${l.driver.draft ? ' · PRELIMINARY: raise entries are not finalized for every region feeding this property — Recalc picks up changes' : ' · finalized'}` : l.driver.roster ? 'Pay-rates roster wages (raises prorated — no March step)' : 'Payroll model wages', tag: l.driver.live && l.driver.draft ? 'PAY·prelim' : 'PAY' };
    case 'burdenRatio': { const bs = l.driver.basis === 'budget' ? 'CY budget ratio' : l.driver.basis === 'mix' ? 'avg of T12 actual & CY budget ratios' : 'T12 actual ratio';
      return { cls: 'drv-pay', tag: l.driver.from ? `%WAGES·${String(l.driver.from).toUpperCase()}` : '%WAGES', label: `${((l.driver.ratio || 0) * 100).toFixed(1)}% of wages (${S.bv && S.bv.annual ? `same-month ${bs} × that month's budgeted wages — keeps the quarterly / seasonal shape` : 'Minot ratio'})${l.driver.from ? ` — the % and the monthly shape are taken from ${String(l.driver.from).toUpperCase()}'s history, applied to this property's own wages` : ''}` }; }
    case 'mgmtPct': { const fy = l.driver.firstYear;
      if (Array.isArray(l.driver.picked) && l.driver.picked.some((v) => v != null)) {
        const ql = quarterLabels(), au = Array.isArray(l.driver.autoRates) ? l.driver.autoRates : [];
        return { cls: 'drv-fee', tag: '%INC·QTR', label: `Management fee on the prior month's income, set by quarter: ${l.driver.picked.map((v, i) => `${ql[i]} ${v == null ? `auto ${au.length ? `${+(au[i * 3] * 100).toFixed(2)}%` : ''}` : `${+(v * 100).toFixed(2)}% (picked)`}`).join(', ')}${fy ? `. First-year rate ${((fy.pct || 0) * 100).toFixed(2)}% through ${fy.through} where no quarter is picked` : ''}` };
      }
      const bq = Array.isArray(l.driver.byQuarter) ? l.driver.byQuarter : null;
      const qLab = quarterLabels();
      // a quarter's tier is on the income from the month after it ends; the fee bills a month in arrears, so the 2nd
      // month after the quarter (Troy 2026-12-07): Q1's from the 5th budget month; Q4's is next year's
      const mLab = (S.bv && S.bv.monthLabels) || MONTHS;
      const from = (i) => (i < 3 ? `from ${String(mLab[(i + 1) * 3 + 1]).replace(/[-\s]\d+$/, '')}` : 'next year');
      const qTxt = bq ? ` · by quarter: ${bq.map((q, i) => (q ? `${qLab[i]} return ${(q.ret * 100).toFixed(1)}% → ${q.pct != null ? `${(q.pct * 100).toFixed(2)}%` : 'fee %'} ${from(i)}` : `${qLab[i]} blank → ${((l.driver.pct || 0) * 100).toFixed(2)}% ${from(i)}`)).join(', ')}${l.driver.noMatrix ? " · ⚠ the linked template has no fee matrix, so a typed return can't set the fee" : ''}` : '';
      if (bq) return { cls: 'drv-fee', tag: fy ? '%INC·Y1·RET' : '%INC·RET', label: `Management fee on the prior month's income${fy ? `; ${((fy.pct || 0) * 100).toFixed(2)}% for the first 12 months of ownership (through ${fy.through})` : ''}${qTxt}. Each typed return reads the template's fee matrix; the new rate is on the income from the month after that quarter ends, so the fee moves the 2nd month after it (billed a month in arrears)` };
      return { cls: 'drv-fee', tag: fy ? '%INC·Y1' : '%INC', label: fy ? `Management fee: ${((fy.pct || 0) * 100).toFixed(2)}% for the first 12 months of ownership (income through ${fy.through}; ${fy.months} fee month${fy.months === 1 ? '' : 's'} of this budget), then ${((l.driver.pct || 0) * 100).toFixed(2)}% — on the prior month's income` : `${((l.driver.pct || 0) * 100).toFixed(2)}% of ${l.driver.priorMonth ? 'prior-month ' : ''}income${Array.isArray(l.driver.feeExtra) ? ` — basis includes ${String(l.driver.feeExtraFrom || 'companion').toUpperCase()} income ($${money(l.driver.feeExtra.reduce((a, b) => a + (Number(b) || 0), 0))} for the year${l.driver.feeExtraDraft ? `, from the ${String(l.driver.feeExtraFrom || 'companion').toUpperCase()} tab's draft: not built yet` : ''})` : ''}` }; }
    case 'interest': return { cls: 'drv-int', tag: 'INT', label: 'Interest (loan × rate × days)' };
    case 'sellerUtil': return { cls: 'drv-t12', tag: 'SLR', label: 'Seller statement level (× growth)' };
    case 'sellerLine': return l.driver.basis === 'budget'
      ? { cls: 'drv-t12', tag: 'CY BUD', label: `Current-year budget by month: ${l.driver.name || ''} × ${(l.driver.pct || 0).toFixed(1)}%` }
      : { cls: 'drv-t12', tag: 'SLR', label: `${S.bv && S.bv.annual ? 'T12 actuals' : 'Seller'}: ${l.driver.name || ''} × ${(l.driver.pct || 0).toFixed(1)}%` };
    case 'recovery': return { cls: 'drv-t12', tag: 'REC', label: `${((l.driver.pct || 0) * 100).toFixed(1)}% of prior-month ${l.driver.src ? `← ${l.driver.src}` : 'billing'}` };
    case 'charges': return { cls: 'drv-rr', tag: 'CHG', label: 'Rent-roll charges × 12' };
    case 'zero': {
      const sm = l.driver.small;
      if (sm && sm.to) return { cls: 'drv-int', tag: `MOVED→${sm.to}`, label: `Small T12 line: its trailing-12 ($${money(sm.t12 || 0)}) is moved onto ${sm.to} ${glName(sm.to)}, whose own formula budgets it. This line carries nothing (More → Small T12 lines…)` };
      if (sm) return { cls: 'drv-int', tag: 'ZERO·SMALL', label: `Small T12 line ($${money(sm.t12 || 0)} of trailing-12) zeroed out: nothing budgeted. Its history stays as it posted (More → Small T12 lines…)` };
      return { cls: 'drv-int', tag: 'ZERO', label: 'Zeroed out — this GL carries nothing' };
    }
    case 'dropped': return { cls: 'drv-drop', tag: '<$1K', label: `NOT budgeted: the trailing-12 was $${money(l.driver.t12 || 0)}, and the template drops lines at or under $${money(l.driver.limit || 1000)}. Click to budget it at T12 ÷ 12` };
    case 't12curve': return { cls: 'drv-t12', tag: 'T12C', label: `${l.driver.basis === 'budget' ? 'Current-year budget' : S.bv && S.bv.annual ? 'Own' : 'Seller'} ${l.driver.name || ''} ${l.driver.basis === 'budget' ? '' : 'T12 '}TOTAL × ${(l.driver.pct || 0).toFixed(1)}% on ${l.driver.shape === 'minot' ? 'the Minot' : l.driver.shape || 'flat'} curve${l.driver.mult ? ` → MROUND $${l.driver.mult}` : ''}` };
    case 'linkLine': return { cls: 'drv-fee', tag: 'LINK', label: `= ${l.driver.src || ''} ${l.driver.srcName || ''} × ${l.driver.weight ?? 1} — follows it live on every regeneration` };
    case 'yardiCsv': return { cls: 'drv-man', tag: 'YARDI', label: `Adopted from the Yardi budget CSV${l.driver.file ? ` (${l.driver.file})` : ''} — the month as it sits in Yardi` };
    case 'imported': return { cls: 'drv-man', tag: 'IMP', label: `Imported from draft workbook${l.driver.file ? ` (${l.driver.file})` : ''}` };
    case 'smooth': return { cls: 'drv-t12', tag: 'SMOOTH', label: `Missed-bill smoothing ×${l.driver.passes || 0}${l.driver.of ? ` of ${String(l.driver.of).toUpperCase()}${l.driver.srcName ? ' ' + l.driver.srcName : ''}` : ''} — spikes spread into surrounding months, total kept` };
    case 'flatline': return { cls: 'drv-flat', tag: 'FLATLINE', label: l.driver.per === 'year' ? `Flatline: $${money(l.driver.amount || 0)} per year typed, ÷ 12 = $${money((l.driver.amount || 0) / 12)} every month` : `Flatline: $${money(l.driver.amount || 0)} per month typed, every month ($${money((l.driver.amount || 0) * 12)} a year)` };
    case 'setTotal': return { cls: 'drv-man', tag: 'TOTAL', label: `Total set to ${Math.round(l.driver.total || 0).toLocaleString()} — ${l.driver.of ? `${String(l.driver.of).toUpperCase()} distribution kept` : 'prior distribution kept'}` };
    /* ---- annual (template) rules ---- */
    case 'baseline': {
      const d = l.driver;
      // RE taxes from the current accrual (Troy 2026-11-13: "revisit taxes as a whole for all formats")
      // RE tax from the bill (change spec §2)
      if (d.reTax) { const t = d.reTax; return { cls: 'drv-base', tag: t.branch === 'UW' ? 'TAX·UW Y2' : `TAX·${t.branch}`, label: t.branch === 'UW' ? `RE taxes = the UW book's Taxes tab, Ryan PP, Year 2: $${money(t.tax)} (the sale is already in that number), ÷ 12 flat${t.source ? ` · ${t.source}` : ''}` : `RE taxes from the bill${t.mfShare ? ` (this property's ${(t.mfShare * 100).toFixed(2)}% share of the whole property's bill: $${money(t.tax)})` : ''}: A = the year-before estimate × 1.03 = $${money(t.a || 0)}${t.b != null ? `; B = the sale reassessed (market × 90.5% × the 2025 ad valorem rate × 95% + specials) × 1.03 = $${money(t.b)}` : ''}; the higher wins${t.branch === 'B' ? ' (B)' : ''}: $${money(t.tax)}, ÷ 12 flat${t.source ? ` · ${t.source}` : ''}` }; }
      if (d.accrual) return { cls: 'drv-base', tag: d.taxNoInputs ? '⚠ACCRUAL' : 'ACCRUAL', label: `RE taxes: this year's cost $${money(d.taxYear || d.accrual * 12)} (what has posted this calendar year + the rest at the current monthly accrual $${money(d.accrual)}, the latest posted month that repeats; a one-off true-up month is skipped; a property bought this year: the accrual × 12) × ${(1 + (d.pct || 0)).toFixed(3)}, spread evenly · T12 ${Math.round(d.base || 0).toLocaleString('en-US')}. Type a % on the row to change the increase; pick a formula on the row to leave the accrual.` };
      // "last month, flat" whose last month had no bill budgets the T12's own months (TPND 6104, 2026-11-19)
      let shape = { actual: d.lastEmpty ? "same calendar month (its last month had no bill, so not 'last month, flat')" : 'same calendar month', wavg: '1-2-1 weighted distribution', flat: 'T12 ÷ 12 flat', curve: `T12 total on the GL curve${d.fit ? `, fit ${Math.round(d.fit * 100)}% to its own T12 months` : ''}`, last: 'last actual month, flat', avgnz: 'average of active months, flat', turns: `turnover curve: T12 total on lease expirations + 1 mo lag${d.turns ? ` (${Math.round(d.turns)} expirations)` : ''}${d.fit ? `, fit ${Math.round(d.fit * 100)}% to its own T12 months` : ''}` }[d.shape] || d.shape;
      const factor = d.pcts ? `+ Conservice forecast ${(Math.min(...d.pcts) * 100).toFixed(0)}–${(Math.max(...d.pcts) * 100).toFixed(0)}% by month` : `× ${(1 + (d.pct || 0)).toFixed(3)}`;
      // a GL with no seasonal curve on "curve" is exactly T12 ÷ 12 — show it as that, not CURVE (Troy 2026-11-11)
      const flatCurve = d.shape === 'curve' && !glHasCurve(l.gl_code);
      if (flatCurve) shape = `T12 ÷ 12 flat (this GL has no seasonal curve)${d.fit ? `, fit ${Math.round(d.fit * 100)}% to its own T12 months` : ''}`;
      const tag = d.src === 'budget' ? 'CYB' : d.pcts ? 'UTIL' : flatCurve ? SHAPE_CHIP.flat[1] : (SHAPE_CHIP[d.shape] || SHAPE_CHIP.actual)[1];
      const foldTxt = d.folded ? ` · ${d.folded} credit month${d.folded === 1 ? '' : 's'} in the history folded into the other months (no negative budget months; total kept)` : '';
      const lastWarn = d.lastDev != null ? ` · ⚠ last actual month is ${d.lastDev > 0 ? '+' : ''}${Math.round(d.lastDev * 100)}% vs the T12 average — one month is setting the year (shape menu: T12 ÷ 12 flat)` : '';
      // FLATLINE months have a fill of their own (Troy 2026-11-24: "Make flatline formatting include cell fill")
      return { cls: d.lastDev == null && tag === SHAPE_CHIP.flat[1] ? 'drv-flat' : 'drv-base', tag: d.lastDev != null ? '⚠LAST' : tag, label: `${d.src === 'budget' ? 'CY budget' : 'Own trailing-12 actual'} — ${shape} ${factor}${d.mult ? ` → MROUND $${d.mult}` : ''} · T12 ${Math.round(d.base || 0).toLocaleString()}${foldTxt}${d.drift ? ` · tilted ${(d.drift * 100).toFixed(1)}% January to December (costs drift up through the year; year total unchanged)` : ''}${d.rule ? ' · default shape and factor from the 2026 GRKS draft (not set for this property)' : ''}${lastWarn}` };
    }
    case 'pctGpr': if (l.gl_code === '5035' && (l.driver.basis === 'uw' || l.driver.basis === 'typed' || l.driver.basis === 'posted')) { const u = l.driver.uwBundle, p2 = (v) => `${(v * 100).toFixed(2)}%`; const uwTxt = u ? `UW vacancy + DQ ${p2(u.pct)} (Year 1 ${p2(u.p1)} × ${u.n1}/12${u.n1 < 12 ? ` + Year 2 ${p2(u.p2)} × ${12 - u.n1}/12` : ''}) less this budget's vacancy ${p2(l.driver.vac || 0)} = ${p2(Math.max(0, u.pct - (l.driver.vac || 0)))} of GPR` : ''; return { cls: 'drv-base', tag: l.driver.basis === 'uw' ? 'DQ·UW−VAC' : l.driver.basis === 'typed' ? '%GPR' : '%NET RENT·POSTED', label: l.driver.basis === 'uw' ? `Current delinquency = ${uwTxt}, every month on GPR. Type a % in the box to use your own (clear the box to come back here).` : l.driver.basis === 'typed' ? `Current delinquency = ${p2(Math.abs(l.driver.pct || 0))} of GPR, typed on this budget.${uwTxt ? ` The default would be ${uwTxt}.` : ''} Clear the box to use the default.` : `Current delinquency = the posted rate since closing, ${p2(Math.abs(l.driver.pct || 0))} of net rental income, every month.` }; }
      return { cls: 'drv-base', tag: l.driver.of === 'net' ? '%NET RENT' : l.driver.of === 'netgpr' ? '%NET GPR' : '%GPR', label: `${((l.driver.pct || 0) * 100).toFixed(2)}% of ${l.driver.of === 'net' ? 'net rental income' : l.driver.of === 'netgpr' ? 'net GPR' : 'GPR'} (${l.driver.basis === 'last' ? 'last-month' : 'trailing-12'} ratio)${l.driver.capped ? ` — CAPPED at each month's budgeted delinquency (the ratio alone gave ${money(l.driver.uncapped || 0)} for the year; collections cannot exceed what is delinquent)` : ''}` };
    case 'badDebtRecovery': return { cls: 'drv-base', tag: 'REC·60D', label: `${((l.driver.pct || 0) * 100).toFixed(1)}% of what is still uncollected 60 days on is recovered: each month = rate × (current delinquency two months back − prior period collections one month back). Rate = the trailing-12's recovery $${money(l.driver.t12 || 0)} ÷ its uncollected $${money(l.driver.t12Uncollected || 0)} (delinquency − collections). Follows 5035 / 5036 whatever formula they are on.` };
    case 'perOccupiedUnit': return { cls: 'drv-base', tag: `$${l.driver.rate}/OCC`, label: `$${l.driver.rate} per occupied unit per month: $${l.driver.rate} × ${l.driver.units} units × each month's occupancy (1 − the budgeted vacancy %)${l.driver.share ? ' × the share of leases on the flat-fee package' : ''}. Its own line, never folded into utility reimbursement.` };
    case 'collectionFee': return { cls: 'drv-base', tag: `${Math.round((l.driver.pct || 0) * 100)}% REC`, label: `Collection fees = ${Math.round((l.driver.pct || 0) * 100)}% of bad debt recovery (5110), month by month${l.driver.of ? ' — 5110 as built by its own formula (the delinquency chain is off); the % is the box to the right, blank it in the row menu to go back to this line\'s own history' : ''}.` };
    case 'collections': return { cls: 'drv-base', tag: '%PRIOR DQ', label: `Follows current delinquency (5035) whatever formula it is on. ${((l.driver.pct || 0) * 100).toFixed(1)}% of the PREVIOUS month's delinquency is collected${l.driver.basis === 't12' ? ` (the trailing-12's collections ÷ its delinquency${l.driver.postedRate != null ? '; nothing was collected in the months posted since closing' : ''})` : l.driver.basis === 'plan' ? ' (the acquisition plan\'s own collections ÷ delinquency; nothing posted or in the T12 to measure)' : l.driver.basis === 'posted' ? ' (what the months posted since closing collected against the month before)' : l.driver.basis === 'typed' ? ' (typed on this budget)' : l.driver.basis === 'none' ? ' — NO RATE: nothing collected in the posted months, the T12 or the plan; type a % in the box' : ''} (January collects against the last actual month's $${money(l.driver.startDq || 0)}). Higher delinquency one month means higher collections the next; it can never exceed that delinquency${l.driver.capped ? ` — the trailing-12 collected ${((l.driver.t12Rate || 0) * 100).toFixed(0)}% of its delinquency (older balances), capped here at 100%` : ''}` };
    case 'recapture': return { cls: 'drv-base', tag: 'RECAP', label: `${((l.driver.pct || 0) * 100).toFixed(1)}% recapture of the other concession lines (T12 ratio)` };
    case 'perTurn': if (l.driver.admin) {
      const v = l.driver.vcr;
      const vTxt = v ? ` + VCR admin fees ${money(v.amount)} (${money(v.count)} last year × $${money(v.fee, 2)}${v.increase ? `: $${money(v.current, 2)} + $${money(v.increase, 2)}` : ''}${v.cap ? `, cap $${money(v.cap)}` : ''})` : ' · no VCR counts on file (the linked template predates the VcrAdmin sheet: re-upload a 2027 template pull)';
      return { cls: 'drv-base', tag: v ? 'SETUP+VCR' : 'SETUP', label: `$${money(l.driver.amount)} setup fee per move-in${l.driver.typed ? ' (typed)' : ' (default)'} × ${money(l.driver.turns)} projected move-ins${vTxt}. The 2027 template's 5157 formula` };
    }
    return { cls: 'drv-base', tag: l.driver.typed ? 'TURNS' : 'T12·TURNS', label: l.driver.typed
      ? `$${money(l.driver.amount)} per move-in (typed) × ${money(l.driver.turns)} projected move-ins, on the months they happen`
      : `$${money(l.driver.amount)} per move-in × ${money(l.driver.turns)} projected move-ins. The $ per move-in is the T12 (${money(l.driver.t12 || 0)}) ÷ the starting move-ins (${money(l.driver.startTurns || 0)}: the template's expirations at its renewal %, the budget's starting inputs), so the year starts at the T12 and moves with the renewal % and expirations` };
    case 'suggested': return { cls: 'drv-corp', tag: 'CORP', label: `Corporate budget suggestion${l.driver.note ? ` — ${l.driver.note}` : ''}` };
    case 'corpRate': return { cls: 'drv-corp', tag: '$/UNIT', label: `Corporate rate${l.driver.perUnitYr ? ` $${l.driver.perUnitYr}/unit/yr` : ''}${l.driver.flatMo ? ` + $${l.driver.flatMo}/mo` : ''}` };
    case 'debtService': return { cls: 'drv-int', tag: 'DEBT', label: `Yardi amortization schedule — ${l.driver.kind}${l.driver.loan ? ` (${l.driver.loan})` : ''}` };
    default: return { cls: 'drv-none', tag: '—', label: 'No formula (zero / manual)' };
  }
}

function pushUndo() {
  if (!S.bv) return;
  if (S.undo.budgetId !== S.bv.budget.id) S.undo = { budgetId: S.bv.budget.id, stack: [] };
  S.undo.stack.push({
    lines: JSON.parse(JSON.stringify(S.bv.planLines || S.bv.lines)),   // the PLAN — actualized months overlay on read
    inputs: JSON.parse(JSON.stringify(S.bv.budget.inputs || {})),
    calcVersion: S.bv.budget.calc_version || null,   // so Undo also puts back which formula version the lines were built on
  });
  if (S.undo.stack.length > 25) S.undo.stack.shift();
}

async function doUndo(budgetId) {
  const snap = S.undo.stack.pop();
  if (!snap) return;
  S.bv = await POST(`/budgets/${budgetId}/restore`, snap);
  render();
}

/* ---------------- api ---------------- */
/* the tab's region rides on every call (X-Region) and on every download link (?region=) */
const rUrl = (u) => u + (u.includes('?') ? '&' : '?') + 'region=' + S.region;
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    headers: { 'X-Region': S.region, ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) },
    ...opts,
    body: opts.body instanceof FormData ? opts.body : opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const GET = (p) => api(p);
const POST = (p, body) => api(p, { method: 'POST', body });
const PUT = (p, body) => api(p, { method: 'PUT', body });
const DEL = (p) => api(p, { method: 'DELETE' });

/* ---------------- fmt ---------------- */
const money = (v, dp = 0) => v == null ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const money2 = (v) => money(v, 2);
const pctf = (v) => v == null ? '' : (v * 100).toFixed(1) + '%';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtd = (d) => (d ? new Date(d).toLocaleDateString() : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sumM = (m) => (m || []).reduce((a, b) => a + (Number(b) || 0), 0);
/* Blended increase of a year total over its trailing-12, as text. Signed reference, like the
   compare card: a contra line shrinking 10% reads -10%. No T12 to compare to reads "new". */
function t12PctText(total, t12) {
  if (!t12) return Math.abs(total) >= 0.5 ? 'new' : '';
  const g = (total - t12) / t12;
  return `${g > 0 ? '+' : ''}${(g * 100).toFixed(1)}%`;
}
/* live: while a row is being typed, show what its total now comes out to vs the T12 */
function liveT12Pct(gl, total) {
  const td = document.querySelector(`td[data-t12pct="${gl}"]`);
  if (!td) return;
  td.textContent = t12PctText(total, Number(td.dataset.t12) || 0);
  td.classList.add('man', 'live');
  const bd = document.querySelector(`td[data-basispct="${gl}"]`);
  if (bd) { bd.textContent = t12PctText(total, Number(bd.dataset.t12) || 0); bd.classList.add('man', 'live'); }
}

/* Corporate rate defaults by budget year — mirrors corpRatesFor() in shared/annual.ts, keep in step.
   2027+: 6310 = $58.17/unit/yr + $513/mo (Payroll Budget Workbook 2027 rev2, 6451 folded in);
   6108 insurance = $275/unit/yr (2026-27 blanket policy year). */
function corpDefaults(year) {
  return { 6108: { perUnitYr: Number(year) >= 2027 ? 275 : 285 }, 6310: Number(year) >= 2027 ? { perUnitYr: 58.17, flatMo: 513 } : { perUnitYr: 43.14, flatMo: 483 }, 6320: { perUnitYr: 7.86 }, 6560: { perUnitYr: 24.76 } };
}

/* parse "5" or "5,5,4.5,..." into 12 fractions (input given in %) */
function parse12(text, fallback) {
  const parts = String(text || '').split(',').map((x) => parseFloat(x.trim())).filter((x) => Number.isFinite(x));
  if (!parts.length) return fallback;
  const vals = parts.length === 12 ? parts : Array(12).fill(parts[0]);
  return vals.map((v) => v / 100);
}
const show12 = (arr) => {
  if (!arr || !arr.length) return '';
  const pcts = arr.map((v) => +(v * 100).toFixed(3));
  return pcts.every((v) => v === pcts[0]) ? String(pcts[0]) : pcts.join(', ');
};

/* ---------------- boot ---------------- */
async function boot() {
  applyTheme();
  document.body.dataset.region = S.region;
  S.auth = await GET('/auth/status').catch(() => ({ authed: false }));
  if (S.auth.authed) S.state = await GET('/state');
  render();
}
async function refreshState() { S.state = await GET('/state'); }

/* Switch the tab to another region: drop everything loaded from the old one (open budget,
   undo stack, payroll working set, summary, upload preview) and reload its lists. */
async function switchRegion(r) {
  if (!REGIONS_UI[r] || r === S.region) return;
  if (S.pendingRow && S.pendingRow.dirty && !confirm('You have an unsaved row edit. Switch region and discard it?')) return;
  S.region = r;
  try { localStorage.setItem('bt-region', r); } catch {}
  document.body.dataset.region = r;
  S.view = 'summary'; S.bv = null; S.pendingRow = null; S.sum = null; S.revRules = null; S.err = '';
  S.undo = { budgetId: null, stack: [] };
  S.upload = { kind: 'yardi_template', files: [], parsed: null, busy: false, msg: '', err: '' };
  S.pay = { st: null, cycle: null, cycleId: null, region: '*', iterId: null, compare: true, loading: false, err: '', msg: '', newCycle: false };
  S.state = await GET('/state');
  render();
}

/* ---------------- render root ---------------- */
// Right-hand pane width: drag the grip on its left edge; remembered per browser.
const SIDE_W_DEFAULT = 400;
function sideWidthMax() { return Math.max(320, Math.round(window.innerWidth * 0.7)); }
function sideWidth() {
  let w = SIDE_W_DEFAULT;
  try { w = Number(localStorage.getItem('bt-side-w')) || SIDE_W_DEFAULT; } catch { /* storage blocked */ }
  return Math.min(Math.max(w, 300), sideWidthMax());
}
document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest && e.target.closest('.editor .sidegrip');
  if (!grip || e.button !== 0) return;
  const ed = grip.closest('.editor');
  const side = ed.querySelector('.side');
  const startX = e.clientX, startW = side.getBoundingClientRect().width;
  let w = startW;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  ed.classList.add('resizing');
  const move = (ev) => {
    w = Math.min(Math.max(startW + (startX - ev.clientX), 300), sideWidthMax());
    ed.style.setProperty('--side-w', `${Math.round(w)}px`);
  };
  const up = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
    ed.classList.remove('resizing');
    try { localStorage.setItem('bt-side-w', String(Math.round(w))); } catch { /* storage blocked */ }
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
});
document.addEventListener('dblclick', (e) => {
  const grip = e.target.closest && e.target.closest('.editor .sidegrip');
  if (!grip) return;
  try { localStorage.removeItem('bt-side-w'); } catch { /* storage blocked */ }
  grip.closest('.editor').style.setProperty('--side-w', `${SIDE_W_DEFAULT}px`);
});

function render() {
  const gw = document.querySelector('.gridwrap');
  if (gw) S.gridScroll = { top: gw.scrollTop, left: gw.scrollLeft };
  const app = document.getElementById('app');
  // the WHOLE app wears the Monarch skin (Troy 2026-10-30) — body.monarch is
  // set in index.html; the old chrome only survives underneath as fallbacks
  if (!S.auth || !S.auth.authed) { app.innerHTML = loginView(); wireLogin(); return; }
  app.innerHTML = `
    <div class="topbar">
      <span class="brand">${esc(S.auth.appTitle || 'Budget Tool')}</span>
      <span class="region-toggle" role="group" aria-label="Region" title="Each region's budgets, data, payroll and settings are kept fully separate">
        ${Object.entries(REGIONS_UI).map(([k, label]) => `<button data-region="${k}" class="${S.region === k ? 'on' : ''}" aria-pressed="${S.region === k}">${esc(label)}</button>`).join('')}
      </span>
      <nav>
        <button data-v="summary" class="${S.view === 'summary' ? 'on' : ''}" title="The main page: every budget for the year, by region, against the T12 / UW and the guidance">Summary</button>
        <button data-v="dash" class="${S.view === 'dash' ? 'on' : ''}">Budgets</button>
        ${S.view === 'editor' && S.bv ? `<span class="crumb">›</span><button data-v="editor" class="on">${esc(S.bv.budget.property_code)} ${S.bv.budget.year}</button>` : ''}
        <button data-v="contracts" class="${S.view === 'contracts' ? 'on' : ''}" title="Every property's contracts for a budget year, changed row by row">Contracts</button>
        <button data-v="uploads" class="${S.view === 'uploads' ? 'on' : ''}">Data</button>
        <button data-v="payroll" class="${S.view === 'payroll' ? 'on' : ''}">Payroll</button>
        <button data-v="settings" class="${S.view === 'settings' ? 'on' : ''}">Settings</button>
      </nav>
      <span class="spacer"></span>
      <button class="theme" id="theme-toggle" title="Toggle dark mode">${S.theme === 'dark' ? '☀' : '🌙'}</button>
      <span class="who">${esc(S.auth.username)}${S.auth.isAdmin ? ' · admin' : ''}<button id="logout">Sign out</button></span>
    </div>
    <div class="wrap${S.view === 'editor' || S.view === 'payroll' || S.view === 'summary' || S.view === 'contracts' ? ' wide' : ''}" id="main"></div>`;
  document.querySelectorAll('.topbar nav button').forEach((b) =>
    b.addEventListener('click', () => { S.view = b.dataset.v; if (S.view === 'summary') S.sum = null;   /* always reload: budgets may have changed */ if (S.view === 'contracts' && S.ct) S.ct.data = null; render(); }));
  document.getElementById('logout').addEventListener('click', async () => { await POST('/logout'); location.reload(); });
  document.querySelectorAll('.region-toggle button').forEach((b) => b.addEventListener('click', () => switchRegion(b.dataset.region)));
  document.getElementById('theme-toggle').addEventListener('click', () => { S.theme = S.theme === 'dark' ? 'light' : 'dark'; applyTheme(); render(); });
  const main = document.getElementById('main');
  if (S.view === 'dash') renderDash(main);
  else if (S.view === 'uploads') renderUploads(main);
  else if (S.view === 'summary') renderSummary(main);
  else if (S.view === 'editor') { renderEditor(main); editorViewToggle(main); }
  else if (S.view === 'payroll') renderPayroll(main);
  else if (S.view === 'settings') renderSettings(main);
  else if (S.view === 'contracts') renderContracts(main);
}

/* ---------------- login ---------------- */
function loginView() {
  return `<div class="wrap"><div class="card login">
    <h2>Budget Tool</h2>
    <div class="fld"><label>Name</label><input id="lu" autocomplete="username"></div>
    <div class="fld"><label>Password</label><input id="lp" type="password"></div>
    <div class="err" id="lerr"></div>
    <button class="btn" id="lgo">Sign in</button>
  </div></div>`;
}
function wireLogin() {
  const go = async () => {
    try {
      await POST('/login', { username: document.getElementById('lu').value, password: document.getElementById('lp').value });
      await boot();
    } catch (e) { document.getElementById('lerr').textContent = e.message; }
  };
  document.getElementById('lgo').addEventListener('click', go);
  document.getElementById('lp').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

/* A small popup menu anchored under a button. `html` is the body (buttons /
   labels), `wire(menu)` attaches handlers; any click inside that is not on a
   checkbox closes it. */
function popMenu(anchorBtn, html, wire) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = html;
  const r = anchorBtn.getBoundingClientRect();
  document.body.appendChild(menu);
  const w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  menu.addEventListener('click', (e) => { e.stopPropagation(); if (e.target.closest('button') && !e.target.closest('[data-keep]')) menu.remove(); });
  const close = () => { menu.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  setTimeout(() => { document.addEventListener('click', close, { once: true }); document.addEventListener('keydown', onKey); }, 0);
  if (wire) wire(menu);
  return menu;
}

/* ---------------- dashboard ---------------- */
/* REGIONS IN TROY'S ORDER (2026-11-16: "Go Minot, Williston/Watford, Bismarck/JT"): a property's market folds into its
   region group; anything else (KC East markets) keeps its own name and sorts after, alphabetically. */
const REGION_GROUPS = [
  { name: 'Minot', re: /minot/i },
  { name: 'Williston / Watford', re: /williston|watford/i },
  { name: 'Bismarck / Jamestown', re: /bismarck|jamestown/i },
];
function regionGroup(market) {
  const m = String(market || '').trim();
  const g = REGION_GROUPS.find((x) => x.re.test(m));
  return g ? g.name : (m || 'Other');
}
function regionRank(name) {
  const i = REGION_GROUPS.findIndex((x) => x.name === name);
  return i >= 0 ? i : REGION_GROUPS.length;
}
const regionSort = (a, b) => regionRank(a) - regionRank(b) || String(a).localeCompare(String(b));
function guideDashCell(gd) {
  if (!gd) return '<td class="muted">—</td>';
  const p = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);
  const cls = gd.bad ? 'gbad' : gd.flags ? 'gchk' : 'gok';
  // a new acquisition: against the UW for the year, not the annualized T12 (Troy 2026-11-12)
  if (gd.kind === 'uw') {
    const c = gd.coc || {};
    return `<td class="gdash ${cls}" title="${esc(['UW scorecard: budget vs the UW for the calendar year (Year 1 and Year 2 weighted by months), Year-1 NOI, cash-on-cash vs the UW, NOI posted since closing vs plan', ...(gd.miss || [])].join(' · '))}"><b>NOI vs UW ${p(gd.growth.noi)}</b><div class="muted" style="font-size:10.5px">${c.uw != null ? `CoC ${c.budget != null ? (c.budget * 100).toFixed(1) + '%' : '—'} vs UW ${(c.uw * 100).toFixed(1)}% · ` : ''}inc ${p(gd.growth.income)} · exp ${p(gd.growth.expense)}${gd.bad || gd.flags ? ` · ${gd.bad + gd.flags} to look at` : ''}</div></td>`;
  }
  return `<td class="gdash ${cls}" title="${esc((gd.miss || []).join(' · ') || 'on target')}"><b>NOI ${p(gd.growth.noi)}</b><div class="muted" style="font-size:10.5px">inc ${p(gd.growth.income)} · exp ${p(gd.growth.expense)}${gd.bad || gd.flags ? ` · ${gd.bad + gd.flags} to look at` : ''}</div></td>`;
}
/* ONE table (Troy 2026-11-12: "why is this two different tables?"): every property for the budget year picked, its
   budget's figures on the same row (Income, OpEx, NOI, Δ NOI / Δ EGI, Guidance, CoC, status), the reports on file
   (click the pill for the list), and Open / + Start. A property not started for the year shows its reports and
   + Start with the figures blank. Export / Recalculate with nothing ticked act on the budgets of the year shown. */
// which categories of a new acquisition's year follow the property's own history (seller T12 + posted since closing)
// each category's pace since closing (posted ÷ what UW expected for the same months)
function acqPaceTxt(a) {
  const LBL = { '1': 'GPR', loss: 'LTL', '2': 'concessions', '3': 'rental loss', '4': 'utility income', '5': 'other income', '6': 'insurance', '7': 'fee', '8': 'taxes', '9': 'admin', '10': 'payroll', '11': 'marketing', '12': 'utilities', '13': 'R&M', '14': 'rehab' };
  const pc = (a && a.pace) || {};
  const ks = Object.keys(pc).filter((k) => Math.abs(pc[k] - 1) >= 0.02);
  if (!Object.keys(pc).length) return ' (fewer than two posted months: no pace yet, levels stay on UW)';
  // the pace counts only inside 75%–133% (two or three months carry start-up noise)
  return ks.length ? ` (pace vs UW: ${ks.map((k) => `${LBL[k] || 'cat ' + k} ${pc[k] >= 1 ? '+' : ''}${((pc[k] - 1) * 100).toFixed(0)}%`).join(', ')})` : ' (every category on UW pace)';
}
function acqShapedTxt(a) {
  const LBL = { '4': 'utility income', '5': 'other income', '9': 'admin', '11': 'marketing', '12': 'utilities' };
  const sh = (a && a.shaped) || {};
  const ks = Object.keys(sh);
  if (!ks.length) return a && a.hasSeller ? 'the Year-1 budget\'s own pattern (no usable seller / posted months by category)' : 'the Year-1 budget\'s own pattern (no seller T12 linked to the acquisition budget)';
  const src = new Set(Object.values(sh));
  return `the property's own history for ${ks.map((k) => LBL[k] || 'cat ' + k).join(', ')} (${src.has('posted+seller') ? 'posted since closing + the seller T12' : src.has('posted') ? 'posted' : 'the seller T12'}); rent, payroll, fixed costs on the Year-1 budget's pattern`;
}
function renderDash(el) {
  const st = S.state;
  const pl = propertyListHtml(st);
  const year = pl.year || S.dashYear || new Date().getFullYear() + 1;
  const yearBudgets = st.budgets.filter((b) => b.year === year);
  const hasAcq = yearBudgets.some((b) => b.budget_type !== 'annual') || yearBudgets.some((b) => (b.dash || {}).capital);
  const years = [...new Set([year, ...st.budgets.map((b) => b.year), new Date().getFullYear() + 1])].sort((a, b) => b - a);
  const notStarted = (pl.rows || []).filter((r) => !r.b).length;
  const repsPill = (r) => (r.missingReq.length ? `<span class="pill miss">${r.missingReq.length} required missing</span>` : r.missingRec.length ? `<span class="pill rec">${r.missingRec.length} recommended missing</span>` : '<span class="pill ok">all on file</span>');
  /* PERCENTAGES AGAINST THE TARGET, NOT DOLLARS (Troy 2026-11-16: "If target is UW, it should show NOI vs UW target. If
     it is T12 target, then it is growth over T12. I dont care about the $ values for income/opex/NOI per se, I'd rather
     see a summary of change %'s or comparisons to targets. Think simplified high level version of the Summary page"):
     each budget's NOI / income / OpEx as a % against its target — the UW for the year on a new acquisition, growth over
     the T12 on the rest — coloured like the Summary (income and NOI floors, OpEx a ceiling). Dollars are on hover. */
  const G = st.guidance || null;
  const pctTxt = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);
  const budgetCells = (b) => {
    const d = b.dash || {};
    const sm = d.startMonth > 1 ? `${MONTHS[d.startMonth - 1]}-${String(b.year).slice(2)} – ${MONTHS[(d.startMonth + 10) % 12]}-${String(b.year + 1).slice(2)}` : String(b.year);
    const ov = (d.overridesFormula || 0) + (d.overridesFixed || 0);
    const gd = d.guide || null;
    const uwT = !!gd && gd.kind === 'uw';
    const g = (gd && gd.growth) || {};
    const tgt = gd ? (uwT ? `UW ${b.year}` : 'T12') : (d.refLabel || '—');
    // income / NOI are floors, OpEx a ceiling: UW = at or better than UW; T12 = the guidance numbers
    const floorI = uwT ? -GUIDE_EPS : G ? G.incomePct - GUIDE_EPS : null;
    const floorN = uwT ? -GUIDE_EPS : G ? G.noiPct - GUIDE_EPS : null;
    const ceilE = uwT ? GUIDE_EPS : G ? expenseCeil(G) + GUIDE_EPS : null;
    const cell = (v, ok, tip, big) => (v == null ? '<td class="muted">—</td>' : `<td class="dpct ${ok == null ? '' : ok ? 'gin' : 'gout'}" title="${esc(tip)}">${big ? `<b>${pctTxt(v)}</b>` : pctTxt(v)}</td>`);
    const vs = uwT ? `vs UW ${b.year}` : 'over the T12';
    const noiTip = `NOI ${vs}${d.noi != null ? ` · budget ${money(d.noi)}` : ''}${d.noiVar != null && d.refLabel ? ` (${d.noiVar >= 0 ? '+' : ''}${money(d.noiVar)} vs ${d.refLabel})` : ''}${floorN != null ? ` · target ${uwT ? 'at or above UW' : `${(G.noiPct * 100).toFixed(1)}% or better`}` : ''}`;
    const look = gd ? (gd.bad || 0) + (gd.flags || 0) : null;
    return {
      budget: `<b>${sm}</b> <span class="muted">${b.budget_type === 'annual' ? 'annual' : 'acquisition · UW Y1'}</span><div class="muted" style="font-size:11px">${ov ? `${ov} override${ov === 1 ? '' : 's'}` : 'no overrides'}${d.savePoints ? ` · ${d.savePoints} save pt${d.savePoints === 1 ? '' : 's'}` : ''}</div>`,
      figs: `<td class="muted" title="${uwT ? 'A new acquisition: the UW for the calendar year (Year 1 and Year 2 by months)' : 'Growth over the October T12 (the 2027 guidance)'}">${esc(tgt)}</td>
        ${cell(g.noi, g.noi == null || floorN == null ? null : g.noi >= floorN, noiTip, true)}
        ${cell(g.income, g.income == null || floorI == null ? null : g.income >= floorI, `Total income ${vs}${d.income != null ? ` · budget ${money(d.income)}` : ''}`)}
        ${cell(g.expense, g.expense == null || ceilE == null ? null : g.expense <= ceilE, `Total OpEx ${vs}${d.expense != null ? ` · budget ${money(d.expense)}` : ''}`)}
        <td class="${look == null ? 'muted' : look ? 'gout' : 'gin'}" title="${esc(gd ? ((gd.miss || []).join(' · ') || 'everything on target') : 'no scorecard')}">${look == null ? '—' : look ? `${look} to look at` : '✓ on target'}</td>
        ${hasAcq ? `<td>${d.coc != null ? (d.coc * 100).toFixed(1) + '%' : '—'}${uwT && gd.coc && gd.coc.uw != null ? `<div class="muted" style="font-size:10.5px">UW ${(gd.coc.uw * 100).toFixed(1)}%</div>` : d.capital ? `<div class="muted" style="font-size:10.5px">on ${money(d.capital)}</div>` : ''}</td>` : ''}`,
    };
  };
  const nFig = 5 + (hasAcq ? 1 : 0);
  const cols = 8 + nFig;
  // by region, in Troy's order (2026-11-16): Minot, Williston / Watford, Bismarck / Jamestown
  const plRows = (pl.rows || []).slice().sort((x, y) => regionSort(regionGroup(x.p.market), regionGroup(y.p.market)) || x.p.code.localeCompare(y.p.code));
  let lastRg = null;
  const body = plRows.map((r) => {
    const { p } = r;
    const rg = regionGroup(p.market);
    const rgHead = rg !== lastRg ? `<tr class="rgnhead"><td colspan="${cols}">${esc(rg)} <span class="muted">· ${plRows.filter((x) => regionGroup(x.p.market) === rg).length} properties</span></td></tr>` : '';
    lastRg = rg;
    // the name opens the budget (Troy 2026-11-16: "I should be able to click a property name and get into the budget");
    // the Reports pill still unfolds the reports on file
    const firstB = r.bs && r.bs.length ? r.bs[0] : null;
    const propCell = `<td class="${firstB ? 'popen' : 'pname'}" ${firstB ? `data-open-b="${firstB.id}" title="Open the ${year} budget"` : `data-p="${esc(p.code)}" title="click for the reports on file"`}><b class="plink">${esc(p.code)}</b> · <span class="plink">${esc(p.name)}</span><div class="muted" style="font-size:10.5px">${p.units ? `${p.units} units` : ''}${p.market ? ` · ${esc(p.market)}` : ''}</div></td>`;
    const detail = `<tr class="pdetail" data-pd="${esc(p.code)}" hidden><td colspan="${cols}"></td></tr>`;
    if (!r.b) {
      return `${rgHead}<tr class="nostart"><td></td>${propCell}
        <td><span class="pill none">Not started</span>${r.others.length ? ` <span class="muted" style="font-size:11px">has ${r.others.join(', ')}</span>` : ''}</td>
        <td class="st pclick" data-p="${esc(p.code)}">${repsPill(r)}</td>
        <td colspan="${nFig}" class="muted" style="font-size:11.5px">${r.missingReq.length ? `needs ${r.missingReq.map((x) => x.label.toLowerCase()).join(' and ')} first` : ''}</td>
        <td></td><td></td>
        <td class="go"><button class="btn sub sm" data-rowstart="${esc(p.code)}" title="Start the ${year} budget for ${esc(p.code)}">+ Start</button></td></tr>${detail}`;
    }
    return rgHead + r.bs.map((b, k) => {
      const c = budgetCells(b);
      return `<tr class="click" data-id="${b.id}">
        <td><input type="checkbox" data-sel="${b.id}"></td>
        ${k === 0 ? propCell : '<td></td>'}
        <td>${c.budget}</td>
        <td class="st pclick" data-p="${esc(p.code)}">${k === 0 ? repsPill(r) : ''}</td>
        ${c.figs}
        <td>${bstPill(b.status)}${irWaiting(b) ? `<div class="gout" style="font-size:10.5px; white-space:nowrap" title="An imported draft is held on this budget: open it to accept, flag or deny each GL">⇪ ${irWaiting(b)} GL${irWaiting(b) === 1 ? '' : 's'} to review</div>` : ''}${b.dash && b.dash.t12Waiting ? `<div class="t12wait" style="font-size:10.5px; white-space:nowrap" title="A newer T12 changes these lines: open the budget to accept, flag or deny each one">⟳ ${b.dash.t12Waiting} T12 line${b.dash.t12Waiting === 1 ? '' : 's'} to review</div>` : ''}</td>
        <td class="muted">${new Date(b.updated_at).toLocaleDateString()}</td>
        <td class="go" style="white-space:nowrap">${S.auth.isAdmin ? `<button class="rb" data-del="${b.id}" title="Delete this budget">🗑</button>` : ''}</td></tr>`;
    }).join('') + detail;
  }).join('');
  el.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:10px; gap:8px; flex-wrap:wrap">
        <h2 style="margin:0">Budgets <span class="badge">${(pl.rows || []).length} properties</span>${notStarted ? ` <span class="pill none" style="margin-left:6px">${notStarted} not started for ${year}</span>` : ''}</h2>
        <div class="row" style="align-items:center; gap:8px; flex-wrap:wrap">
          <label class="muted" style="font-size:12px">Budget year</label><select id="dash-year">${years.map((y) => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <button class="btn sub" id="dash-dform" title="The formula and seasonal curve every line uses by default, for all budgets on the defaults. One pick sets a whole section.">ƒ Default formulas</button>
          <button class="btn sub" id="dash-export" title="Exports for the ticked budgets (all of ${year}'s if none ticked)">⬇ Export ▾</button>
          <button class="btn" id="newb">+ New budget</button>
        </div>
      </div>
      ${(pl.rows || []).length ? `<table class="list plist"><tr><th><input type="checkbox" id="sel-all" title="Select all of ${year}'s budgets"></th><th>Property</th><th>${year} budget</th><th>Reports</th><th title="What the %s are measured against: the UW for the year (new acquisitions) or the October T12 (growth over it)">Target</th><th title="NOI vs UW (new acquisitions) or growth over the T12. Green = at or above the target / guidance">NOI</th><th title="Total income vs the target. Green = at or above it">Income</th><th title="Total OpEx vs the target. Green = at or below it">OpEx</th><th title="The scorecard: items off the guidance (T12) or off UW (new acquisitions). Hover for the list">Guidance</th>${hasAcq ? '<th>CoC</th>' : ''}<th>Status</th><th>Updated</th><th></th></tr>
        ${body}</table>` : `<p class="muted">No properties yet. Click <b>+ New budget</b> — for an annual budget you only need the property's Yardi budget template (budgetYSR…xlsm); it carries the trailing-12 actuals and the current-year budget. Add the UAD for the GPR anchor and per-lease burnoff.</p>`}
    </div>
    <dialog id="newdlg"></dialog>
    <dialog class="assump" id="pm-dlg"></dialog>
    <dialog class="assump" id="actcsv-dlg"></dialog>`;

  wirePropertyList(el, pl);
  el.querySelectorAll('[data-open-b]').forEach((td) => td.addEventListener('click', async (e) => { e.stopPropagation(); await openBudget(Number(td.dataset.openB)); }));
  el.querySelectorAll('tr.click').forEach((tr) => tr.addEventListener('click', async (e) => {
    if (e.target.dataset.del || e.target.closest('.pclick') || e.target.closest('.pname')) return;
    await openBudget(Number(tr.dataset.id));
  }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Delete this budget?')) return;
    await DEL(`/budgets/${b.dataset.del}`);
    await refreshState(); render();
  }));
  document.getElementById('newb').addEventListener('click', () => { S.nb = null; newBudgetDialog(); });
  const selectedIds = () => [...el.querySelectorAll('[data-sel]')].filter((c) => c.checked).map((c) => c.dataset.sel);
  el.querySelectorAll('[data-sel]').forEach((c) => c.addEventListener('click', (e) => e.stopPropagation()));
  const selAll = document.getElementById('sel-all');
  if (selAll) selAll.addEventListener('click', (e) => {
    e.stopPropagation();
    el.querySelectorAll('[data-sel]').forEach((c) => { c.checked = selAll.checked; });
  });
  document.getElementById('dash-dform').addEventListener('click', () => openDefaultFormulas());
  const shownIds = () => yearBudgets.map((x) => x.id);
  document.getElementById('dash-export').addEventListener('click', (e) => {
    e.stopPropagation();
    const n = selectedIds().length;
    popMenu(e.currentTarget, `
      <div class="rm-head">${n ? `${n} ticked budget${n === 1 ? '' : 's'}` : `All ${yearBudgets.length} of ${year}'s budgets`}</div>
      <button data-x="pf" title="One Budget Draft workbook per property — the same file each budget's own export gives. One budget downloads as its workbook; several come as a zip of separate files in one folder per region (never one combined workbook)">⬇ Budget Draft workbooks (one per property)</button>
      <button data-x="csv" title="The Yardi budget upload CSV for each budget, the same file its own export gives (5160 folded into 5161, HAP out of GPR where its lines are $0). One budget downloads as its CSV; several come as a zip, a folder per region with its Yardi Uploads">⬇ Yardi CSVs (one per property)</button>
      <button data-x="imp" title="Bring edited Budget Draft workbooks back in, several at once: pick or drop the .xlsx files (or the drafts zip). Each goes to its budget's import review, where every GL is accepted, flagged or denied — nothing changes before that.">⇪ Import edited drafts…</button>
      <button data-x="zip" title="ZIP of every export: one folder per region (Minot, Williston-Watford, Bismarck-Jamestown), each with its Yardi Uploads per year + Budget Drafts — each budget saved as an iteration">⬇ All exports (zip)</button>
      <button data-x="recalc" title="Re-run every formula on the ticked budgets (when none is ticked: all of the year's but those Submitted, Approved or Posted — tick one to include it), so a changed default or formula reaches each one. Shows NOI before and after per budget first; hand-typed lines stay; each budget gets a save point.">↻ Recalculate…</button>
      <button data-x="act" title="Partial-month rule off the budget as it sits in Yardi: upload the month-end Property Comparison (Cash) + each property's budget CSV — every CSV comes back with the closed month set 1:1 to what posted">✓ Actualize from Yardi CSVs…</button>`, (menu) => {
      menu.querySelector('[data-x="recalc"]').addEventListener('click', () => { const ids = selectedIds(); if (ids.length) { openRecalcMany(ids.map(Number)); return; } const h = holdFinal(shownIds()); if (!h.ids.length && h.held.length) { alert(`Every budget shown is Submitted, Approved or Posted (${h.held.map((x) => x.label).join(', ')}), so none is recalculated. Tick one to recalculate it.`); return; } openRecalcMany(h.ids, h.held); });
      // one workbook per property (Troy 2026-11-18: "I do not want conjoined budgets like this")
      menu.querySelector('[data-x="pf"]').addEventListener('click', () => {
        const ids = selectedIds().length ? selectedIds() : shownIds();
        if (!ids.length) return;
        window.open(rUrl(ids.length === 1 ? `/api/budgets/${ids[0]}/export.xlsx` : `/api/export/drafts.zip?ids=${ids.join(',')}`), '_blank');
      });
      // Yardi CSVs only (Troy 2026-12-08: "Why isnt there a Yardi CSV option in the export")
      menu.querySelector('[data-x="csv"]').addEventListener('click', () => { const ids = selectedIds().length ? selectedIds() : shownIds(); if (ids.length) window.open(rUrl(`/api/export/csvs.zip?ids=${ids.join(',')}`), '_blank'); });
      menu.querySelector('[data-x="zip"]').addEventListener('click', () => { const ids = selectedIds(); const all = ids.length ? ids : shownIds(); if (all.length) window.open(rUrl(`/api/export/bundle.zip?ids=${all.join(',')}`), '_blank'); });
      menu.querySelector('[data-x="act"]').addEventListener('click', () => openActualizeCsv());
      menu.querySelector('[data-x="imp"]').addEventListener('click', () => openImportDrafts());
    });
  });
}

/* ---- Properties list (Troy 2026-11-03): every property, the budget for the
   chosen year or "Not started", and — click in — which reports are on file and
   which are missing. With a current Yardi template on file that ONE file is the requirement (it
   carries the trailing-12 and the CY budget — Troy 2026-11-11: "Why do I still need to upload the T12
   statement and T12 Budget when the budget template has them?"); without one, the two statements
   are required. A UAD and the payroll roster are recommended. ---- */
function propertyReports(st, code, budget, year) {
  // a report counts for `year` only when it is current: a trailing-12 that ends in the
  // year before the budget (or a template built for that budget year) — last year's
  // files are "stale", not "on file"
  const yearOf = (period) => { const m = String(period || '').match(/(\d{4})(?!.*\d{4})/); return m ? Number(m[1]) : null; };
  const current = (period) => { const y = yearOf(period); return y == null ? true : y >= (year || new Date().getFullYear() + 1) - 1; };
  const tpls = (st.templates || []).filter((x) => x.property_code === code);
  const stmts = (st.stmtSnapshots || []).filter((x) => x.property_code === code);
  const rents = (st.rentSnapshots || []).filter((x) => x.property_code === code);
  const fmtd = (d) => (d ? new Date(d).toLocaleDateString() : '');
  const newest = (arr) => arr.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
  const tplCur = tpls.filter((x) => !year || Number(x.budget_year) === year);
  const tpl = newest(tplCur) || newest(tpls), act = newest(stmts.filter((x) => x.kind === 'actual' && current(x.period))) || newest(stmts.filter((x) => x.kind === 'actual')), bud = newest(stmts.filter((x) => x.kind === 'budget' && current(x.period))) || newest(stmts.filter((x) => x.kind === 'budget')), rent = newest(rents);
  const tplOk = !!tpl && (!year || Number(tpl.budget_year) === year);
  const actOk = !!act && current(act.period), budOk = !!bud && current(bud.period);
  const stale = (x, what) => `stale — have ${x.period || what}, need the ${what} for ${year}`;
  const inp = (budget && budget.inputs) || {};
  // Payroll wages: an annual budget follows the Payroll tab by default — on file when a raise
  // cycle effective in the budget year books staff to this property (st.rosterYears), unless
  // the budget opted out (wageSource 'manual'). Else an applied roster / linked payroll model.
  const cov = (st.rosterYears || {})[String((budget && budget.year) || year)];
  const covHere = cov && cov.codes && cov.codes[code] ? cov.codes[code] : null;
  const followsTab = !!covHere && (!budget || budget.budget_type === 'annual') && inp.wageSource !== 'manual';
  const payOk = followsTab || (!!budget && (inp.wagesFromRoster === true || !!budget.payroll_model_id));
  function payItem() {
    return { key: 'payroll', label: 'Payroll wages', need: 'recommended', ok: payOk,
      sub: followsTab ? `${budget ? 'follows' : 'will follow'} the Payroll tab · ${cov.label} · ${covHere.draft ? 'draft raises' : 'raises finalized'}`
        : payOk ? (inp.wagesFromRoster ? 'Pay-rates roster applied' : 'payroll model linked')
        : inp.wageSource === 'manual' ? 'set to its own history in Assumptions — trailing-12 wages × the raise %'
        : `no raise cycle effective in ${(budget && budget.year) || year} books staff here — Payroll tab → start the cycle (until then: trailing-12 wages × the raise %)` };
  }
  // the template carries both statements: with a current template on file it is ONE item, not three
  if (tplOk && tpl.actual_period) return [
    { key: 'template', label: 'Yardi budget template', need: 'required', ok: true,
      sub: `budget ${tpl.budget_year} · T12 ${tpl.actual_period}${tpl.budget_period ? ` · budget ${tpl.budget_period}` : ''} · ${fmtd(tpl.created_at)}` },
    { key: 'rent', label: 'UAD', need: 'recommended', ok: !!rent,
      sub: rent ? `${rent.as_of ? fmtd(rent.as_of) : ''} · ${rent.units || '?'} units` : 'unit-level — per-lease loss to lease and market rents' },
    payItem(),
  ];
  return [
    { key: 'actual', label: 'Trailing-12 actual statement', need: 'required', ok: actOk || (tplOk && !!tpl.actual_period),
      sub: actOk ? `${act.period || ''} · ${fmtd(act.created_at)}` : tplOk && tpl.actual_period ? `from the Yardi template · ${tpl.actual_period}` : act ? stale(act, '12 months') : 'Property Comparison (Cash), 12 months — or the Yardi template' },
    { key: 'budget', label: 'Current-year budget statement', need: 'required', ok: budOk || (tplOk && !!tpl.budget_period),
      sub: budOk ? `${bud.period || ''} · ${fmtd(bud.created_at)}` : tplOk && tpl.budget_period ? `from the Yardi template · ${tpl.budget_period}` : bud ? stale(bud, 'current-year budget') : 'the reference column every tie compares to' },
    { key: 'template', label: 'Yardi budget template', need: 'recommended', ok: tplOk,
      sub: tplOk ? `budget ${tpl.budget_year} · ${fmtd(tpl.created_at)}` : tpl ? `have the ${tpl.budget_year} template — the ${year} one carries this year's T12, budget, expirations, debt and suggestions` : 'budgetYSR…xlsm — carries the T12 and current-year budget (then neither statement is needed)' },
    { key: 'rent', label: 'UAD', need: 'recommended', ok: !!rent,
      sub: rent ? `${rent.as_of ? fmtd(rent.as_of) : ''} · ${rent.units || '?'} units` : 'unit-level — per-lease loss to lease and market rents' },
    payItem(),
  ];
}
function propertyListHtml(st) {
  // every subject property, plus any comp that already owns a budget. The role is an admin
  // setting (Settings → Properties); the Minot sites are subjects since migration 010.
  const budgeted = new Set(st.budgets.map((b) => b.property_code));
  const subjects = st.properties.filter((p) => p.role === 'subject' || budgeted.has(p.code)).sort((a, b) => (a.market || '').localeCompare(b.market || '') || a.code.localeCompare(b.code));
  if (!subjects.length) return { html: '', rows: [] };
  const years = [...new Set(st.budgets.map((b) => b.year))].sort((a, b) => b - a);
  const nextYear = new Date().getFullYear() + 1;
  if (!years.includes(nextYear)) years.unshift(nextYear);
  const year = S.dashYear && years.includes(S.dashYear) ? S.dashYear : years[0];
  S.dashYear = year;
  const rows = subjects.map((p) => {
    const mine = st.budgets.filter((b) => b.property_code === p.code);
    const bs = mine.filter((x) => x.year === year).sort((x, y) => new Date(y.updated_at) - new Date(x.updated_at));
    const b = bs[0] || null;
    const others = [...new Set(mine.filter((x) => x.year !== year).map((x) => x.year))].sort((a, c) => c - a);
    const reports = propertyReports(st, p.code, b, year);
    const missingReq = reports.filter((r) => r.need === 'required' && !r.ok);
    const missingRec = reports.filter((r) => r.need === 'recommended' && !r.ok);
    return { p, b, bs, others, reports, missingReq, missingRec };
  });
  const notStarted = rows.filter((r) => !r.b).length;
  const html = `
    <div class="card">
      <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:10px">
        <h2 style="margin:0">Properties <span class="badge">${rows.length}</span>${notStarted ? ` <span class="pill none" style="margin-left:6px">${notStarted} not started for ${year}</span>` : ''}</h2>
        <div class="row" style="align-items:center; gap:8px"><label class="muted" style="font-size:12px">Budget year</label><select id="dash-year">${years.map((y) => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
      </div>
      <table class="list plist"><tr><th>Property</th><th>Units</th><th>Region</th><th>${year} budget</th><th>Reports</th><th>Updated</th><th></th></tr>
        ${rows.map(({ p, b, others, missingReq, missingRec }) => {
          const reps = missingReq.length ? `<span class="pill miss">${missingReq.length} required missing</span>` : missingRec.length ? `<span class="pill rec">${missingRec.length} recommended missing</span>` : '<span class="pill ok">all on file</span>';
          const stat = b ? `${bstPill(b.status)}${b.budget_type === 'annual' ? '' : ' <span class="muted">acquisition</span>'}`
            : `<span class="pill none">Not started</span>${others.length ? ` <span class="muted" style="font-size:11px">has ${others.join(', ')}</span>` : ''}`;
          return `<tr class="pclick" data-p="${esc(p.code)}" title="click for the reports on file">
            <td><b>${esc(p.code)}</b> · ${esc(p.name)}</td><td>${p.units || ''}</td><td class="muted">${esc(p.market || '')}</td>
            <td class="st">${stat}</td><td class="st">${reps}</td><td class="muted">${b ? new Date(b.updated_at).toLocaleDateString() : ''}</td>
            <td class="go">${b ? `<button class="btn sm" data-rowopen="${b.id}" title="Open the ${year} budget">Open</button>` : `<button class="btn sub sm" data-rowstart="${esc(p.code)}" title="Start the ${year} budget for ${esc(p.code)}">+ Start</button>`}</td></tr>
            <tr class="pdetail" data-pd="${esc(p.code)}" hidden><td colspan="7"></td></tr>`;
        }).join('')}
      </table>
    </div>`;
  return { html, rows, year };
}
function wirePropertyList(el, pl) {
  const sel = el.querySelector('#dash-year');
  if (sel) sel.addEventListener('change', () => { S.dashYear = Number(sel.value); render(); });
  // straight into the budget from the row (Troy 2026-11-09) — no need to unfold the property first
  el.querySelectorAll('[data-rowopen]').forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); await openBudget(Number(b.dataset.rowopen)); }));
  el.querySelectorAll('[data-rowstart]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); S.nb = { prop: b.dataset.rowstart, year: pl.year }; S.newType = 'annual'; newBudgetDialog(); }));
  el.querySelectorAll('.pclick, .pname').forEach((tr) => tr.addEventListener('click', (e) => {
    e.stopPropagation();
    const code = tr.dataset.p;
    const det = el.querySelector(`tr.pdetail[data-pd="${code}"]`);
    const open = !det.hidden;
    el.querySelectorAll('tr.pdetail').forEach((d) => { d.hidden = true; });
    if (open) return;
    const r = pl.rows.find((x) => x.p.code === code);
    const icon = (x) => (x.ok ? '<span class="pill ok">✓ on file</span>' : x.need === 'required' ? '<span class="pill miss">✗ missing</span>' : '<span class="pill rec">◦ recommended</span>');
    det.firstElementChild.innerHTML = `
      <div class="row" style="justify-content:space-between; align-items:center">
        <div><b>${esc(r.p.name)}</b> — ${r.b ? `${pl.year} budget ${bstPill(r.b.status)}` : `<span class="pill none">Not started for ${pl.year}</span>`}
          ${r.missingReq.length ? `<span class="muted" style="margin-left:8px">needs ${r.missingReq.map((x) => x.label.toLowerCase()).join(' and ')} before a budget can be built</span>` : ''}</div>
        <div class="row" style="gap:6px">
          ${r.b ? `<button class="btn" data-open="${r.b.id}">Open budget</button>` : `<button class="btn" data-start="${esc(code)}" ${r.missingReq.length ? 'title="upload the missing reports first — the dialog can take them inline"' : ''}>+ Start ${pl.year} budget</button>`}
          <button class="btn sub" data-data="${esc(code)}">Upload data</button>
        </div>
      </div>
      <div class="reports">${r.reports.map((x) => `<div class="rep">${icon(x)}<span><b>${esc(x.label)}</b><div class="sub">${esc(x.sub)}</div></span></div>`).join('')}</div>`;
    det.hidden = false;
    det.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); await openBudget(Number(b.dataset.open)); }));
    det.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); S.nb = { prop: b.dataset.start, year: pl.year }; S.newType = 'annual'; newBudgetDialog(); }));
    det.querySelectorAll('[data-data]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); S.view = 'uploads'; render(); }));
  }));
}

/* Everything on file, one table, grouped by property. A template's own two
   statements are implied by the template row (not listed twice). */
function dataOnFileHtml(st) {
  const tplUploads = new Set((st.templates || []).map((t) => t.upload_id));
  const fmtd = (d) => (d ? new Date(d).toLocaleDateString() : '');
  const rows = [];
  for (const t of st.templates || []) rows.push({ prop: t.property_code, kind: 'Yardi template', detail: `budget ${t.budget_year}${t.actual_period ? ` · T12 ${t.actual_period}` : ''}${t.budget_period ? ` · CY budget ${t.budget_period}` : ''}`, sub: t.label, added: t.created_at, del: `template:${t.id}` });
  for (const x of (st.stmtSnapshots || []).filter((x) => !tplUploads.has(x.upload_id))) rows.push({ prop: x.property_code, kind: x.kind === 'budget' ? 'CY budget statement' : 'T12 statement', detail: `${x.period || ''}${x.book ? ` · ${x.book}` : ''}`, sub: x.label, added: x.created_at, del: `stmt:${x.id}` });
  for (const r of st.rentSnapshots || []) rows.push({ prop: r.property_code, kind: r.report === 'uad' ? 'UAD' : 'Rent roll (old upload — use a UAD)', detail: `${r.as_of ? fmtd(r.as_of) : ''} · ${r.units || '?'}u · mkt ${money(r.market_monthly)}/mo · in-place ${money(r.inplace_monthly)}/mo`, added: r.created_at, del: `rent:${r.id}` });
  for (const u of st.uwSnapshots || []) rows.push({ prop: u.property_code, kind: 'UW book', detail: `${u.units ?? ''}u · NOI ${money(u.noi)}`, sub: u.label, added: u.created_at, del: `uw:${u.id}` });
  for (const x of st.t12Snapshots || []) rows.push({ prop: x.property_code, kind: 'Seller T12', detail: `${x.period || ''}${x.book ? ` · ${x.book}` : ''}`, sub: x.label, added: x.created_at, del: `t12:${x.id}` });
  for (const p of st.payrollModels || []) rows.push({ prop: '', kind: 'Payroll model', detail: p.label, added: p.created_at, del: `payroll:${p.id}`, edit: p.id });
  for (const c of st.compSets || []) rows.push({ prop: '', kind: 'Comp set', detail: `${c.name}${c.period ? ` · ${c.period}` : ''}${c.book ? ` · ${c.book}` : ''}`, added: c.created_at, del: `comp:${c.id}` });
  if (!rows.length) return '<p class="muted">Nothing on file yet — drop a file above.</p>';
  rows.sort((a, b) => (a.prop || '~').localeCompare(b.prop || '~') || a.kind.localeCompare(b.kind) || new Date(b.added) - new Date(a.added));
  let last = null;
  return `<table class="list"><tr><th>Property</th><th>Data</th><th>Detail</th><th>Added</th><th></th></tr>
    ${rows.map((r) => { const first = r.prop !== last; last = r.prop; return `<tr>
      <td>${first ? `<b>${esc(r.prop || 'shared')}</b>` : ''}</td>
      <td>${esc(r.kind)}</td>
      <td>${esc(r.detail)}${r.sub ? `<div class="muted" style="font-size:10.5px">${esc(r.sub)}</div>` : ''}</td>
      <td class="muted">${fmtd(r.added)}</td>
      <td style="white-space:nowrap">${S.auth.isAdmin ? `${r.edit ? `<button class="rb" data-pmedit="${r.edit}" title="Edit the wage numbers in place — linked budgets regenerate">✎</button> ` : ''}<button class="rb" data-deld="${r.del}" title="Delete — budgets pointing at it re-point to the newest remaining upload and regenerate">🗑</button>` : ''}</td>
    </tr>`; }).join('')}</table>`;
}
function wireDataOnFile(el) {
  el.querySelectorAll('[data-deld]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const [kind, id] = b.dataset.deld.split(':');
    if (!confirm(`Delete this ${kind === 'payroll' ? 'payroll model' : kind + ' snapshot'}? Budgets pointing at it re-point to the newest remaining upload (or unlink if none is left) and regenerate.`)) return;
    const resp = await DEL(`/uploads/data/${kind}/${id}`);
    S.upload.msg = `Deleted · ${resp.repointed || 0} budget(s) re-pointed to the newest upload${(resp.unlinked || 0) > (resp.repointed || 0) ? `, ${resp.unlinked - resp.repointed} unlinked` : ''}`;
    await refreshState(); render();
  }));
  el.querySelectorAll('[data-pmedit]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openPayrollEditor(Number(b.dataset.pmedit)); }));
}

function newBudgetDialog() {
  const st = S.state;
  const dlg = document.getElementById('newdlg');
  const subjects = st.properties.filter((p) => p.role === 'subject');
  const yearNow = new Date().getFullYear() + 1;
  if (!S.newType) S.newType = (st.templates || []).length || !st.uwSnapshots.length ? 'annual' : 'new_acq';
  const annual = S.newType === 'annual';
  const nb = S.nb || (S.nb = {});           // selections survive the re-render after an inline upload
  const KIND_LABEL = { yardi_template: 'Yardi budget template (budgetYSR…xlsm)', rent_roll: 'UAD', payroll: 'payroll model', statement: '12 Month Statement / Budget', payroll_template: 'payroll template sheet' };
  // a picker: select + an Upload button that parses, saves and selects the file right here
  const pick = (id, label, hint, uploadKind) => `
    <div class="fld" style="flex:1; min-width:240px"><label>${label}${hint ? ` <span class="muted">— ${hint}</span>` : ''}</label>
      <div class="row" style="gap:6px; flex-wrap:nowrap"><select id="${id}" style="flex:1; min-width:0"></select>${uploadKind ? `<button class="btn sub" data-up="${uploadKind}" data-for="${id}" title="Upload a ${KIND_LABEL[uploadKind]} and use it">⬆</button>` : ''}</div>
    </div>`;
  dlg.innerHTML = `
    <h2>New budget</h2>
    <div class="row" style="margin-bottom:10px; gap:16px">
      <label title="Calendar-year operating budget for a property Monarch already runs — levels from its own trailing-12 and the Yardi template rules; nothing ties automatically"><input type="radio" name="nb-type" value="annual" ${annual ? 'checked' : ''}> <b>Annual operating budget</b></label>
      <label title="UW Year 1 for a new acquisition: 12 ownership months from the start month, ties to the UW book"><input type="radio" name="nb-type" value="new_acq" ${!annual ? 'checked' : ''}> New acquisition (UW Year 1)</label>
    </div>
    ${annual ? `
    <div class="row">
      <div class="fld"><label>Property</label><select id="nb-prop">${subjects.map((p) => `<option value="${p.code}">${p.code} — ${esc(p.name)}</option>`).join('')}</select></div>
      <div class="fld"><label>Budget year</label><input id="nb-year" type="number" value="${nb.year || yearNow}" style="width:90px"></div>
      <div class="fld" style="flex:1; min-width:260px"><label title="How each history-based line is built: its shape, increase factor and rounding, plus the formula settings. Saved from a finished budget with More → Save formulas as…. Nothing is assumed — pick one.">Formula set <span class="muted">— which saved formulas this budget starts on</span></label>
        <select id="nb-fset">${formulaSetOptions(nb.fset)}</select></div>
    </div>
    <div class="row" style="margin-top:8px">${pick('nb-tpl', 'Yardi budget template', 'the one file you need — budgetYSR…xlsm carries the trailing-12 actuals AND the current-year budget, plus debt, expirations and corporate suggestions', 'yardi_template')}</div>
    <p class="muted" id="nb-tplnote" style="font-size:11.5px; margin:4px 0 8px"></p>
    <details id="nb-stmts" ${nb.py || nb.cyb ? 'open' : ''} style="margin:0 0 8px"><summary class="muted" style="font-size:12px; cursor:pointer">No template? Use separate Yardi statements instead</summary>
      <div class="row" style="margin-top:6px">
        ${pick('nb-py', 'Trailing-12 actuals by GL', 'only without a template — Yardi 12 Month Statement export, Nov–Oct', 'statement')}
        ${pick('nb-cyb', 'Current-year budget', 'only without a template — 12 Month Budget export', 'statement')}
      </div>
      <p class="muted" style="font-size:11px; margin:4px 0 0">A statement picked here replaces the template's own for that column. Leave both at — none — when the template is picked.</p>
    </details>
    <div class="row">
      ${pick('nb-rent', 'UAD (Unit Availability Details)', 'GPR anchor, per-lease LTL, lease expirations (turn costs follow them +1 mo)', 'rent_roll')}
      ${pick('nb-pay', 'Payroll model', 'wages', 'payroll')}
    </div>
    <p class="muted" style="font-size:11.5px; margin:10px 0 0">Every line starts as the same month last year × the GRKS foundation factor (admin 5%, maintenance 10%, reims 5%, utilities 5%), October-actual lines flat, GPR off the UAD, vacancy at the October %, mgmt fee at the T12 %, debt off the template's schedule (else loan × rate in Assumptions, else the last actual month), payroll from the model. Nothing ties on its own — review the Δ columns.</p>` : `
    <div class="row">
      <div class="fld"><label>Property</label><select id="nb-prop">${subjects.map((p) => `<option value="${p.code}">${p.code} — ${esc(p.name)}</option>`).join('')}</select></div>
      <div class="fld"><label>Budget year</label><input id="nb-year" type="number" value="${nb.year || yearNow}" style="width:90px"></div>
    </div>
    <div class="row" style="margin-top:8px">
      ${pick('nb-uw', 'UW book', 'tie-out target', null)}
      ${pick('nb-rent', 'UAD (Unit Availability Details)', 'GPR anchor', 'rent_roll')}
    </div>
    <div class="row" style="margin-top:8px">
      ${pick('nb-comp', 'Comp set', 'line distribution', null)}
      ${pick('nb-t12', 'Seller T12', 'monthly shapes', null)}
      ${pick('nb-pay', 'Payroll model', 'wages', 'payroll')}
    </div>
    <p class="muted" style="font-size:11.5px; margin:8px 0 0">UW books, comp sets and seller statements are added on the Data page.</p>`}
    <div class="err" id="nb-err"></div>
    <div class="row" style="margin-top:12px; justify-content:flex-end">
      <button class="btn sub" id="nb-x">Cancel</button>
      <button class="btn" id="nb-go">Create &amp; generate</button>
    </div>
    <input type="file" id="nb-file" accept=".xlsx,.xls,.xlsm" style="display:none">`;
  const $ = (id) => dlg.querySelector('#' + id);
  const setSel = (id, opts, cur, fallback) => {
    const e = $(id); if (!e) return;
    e.innerHTML = `<option value="">— none —</option>` + opts;
    const want = cur != null && [...e.options].some((o) => o.value === String(cur)) ? String(cur) : (fallback != null ? String(fallback) : '');
    e.value = want;
  };
  const tplNote = () => {
    const n = $('nb-tplnote'); if (!n) return;
    const tpl = (st.templates || []).find((x) => String(x.id) === $('nb-tpl').value);
    const py = (st.stmtSnapshots || []).find((x) => String(x.id) === $('nb-py').value);
    n.textContent = tpl
      ? `The template carries the trailing-12 actuals${tpl.actual_period ? ` (${tpl.actual_period})` : ''} and the ${tpl.budget_year - 1} budget${tpl.budget_period ? ` (${tpl.budget_period})` : ''}${py ? ' — the statement picked above is used instead where it is set.' : '.'}`
      : py ? `Building off the ${py.period || ''} statement alone — GPR off the UAD (or the October actual), expirations off the UAD leases, debt from Assumptions (loan × rate) or the last actual month flat.`
      : 'Pick or upload the Yardi budget template (⬆) — it carries the trailing-12 and the current-year budget.';
  };
  // a Nov–Oct statement budgets the year after its last month
  const yearFromPeriod = (period) => { const m = String(period || '').match(/(\d{4})\s*$/); return m ? Number(m[1]) + 1 : null; };
  const fillSnaps = () => {
    const code = $('nb-prop').value;
    const rents = st.rentSnapshots.filter((r) => r.property_code === code);
    setSel('nb-rent', rents.map((r) => `<option value="${r.id}">${r.as_of ? new Date(r.as_of).toLocaleDateString() : ''} · mkt ${money(r.market_monthly)}/mo${r.units ? ` · ${r.units}u` : ''}</option>`).join(''), nb.rent, rents[0]?.id);
    setSel('nb-pay', (st.payrollModels || []).map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join(''), nb.pay, (st.payrollModels || [])[0]?.id);
    if (annual) {
      const tpls = (st.templates || []).filter((x) => x.property_code === code);
      const pys = (st.stmtSnapshots || []).filter((x) => x.property_code === code && x.kind === 'actual');
      const cybs = (st.stmtSnapshots || []).filter((x) => x.property_code === code && x.kind === 'budget');
      // statements the template already carries are not offered twice
      const tplStmts = new Set(tpls.flatMap((x) => [x.py_stmt_id, x.cy_budget_stmt_id]).filter(Boolean).map(Number));
      const own = (list) => list.filter((x) => !tplStmts.has(Number(x.id)));
      setSel('nb-tpl', tpls.map((x) => `<option value="${x.id}">${esc(x.label)} (${x.budget_year})</option>`).join(''), nb.tpl, tpls[0]?.id);
      // separate statements are a fallback for a property with no template: never pre-picked when one
      // exists (a picked statement replaces the template's own T12 / budget — Troy 2026-11-11)
      const noTpl = !tpls.length;
      setSel('nb-py', own(pys).map((x) => `<option value="${x.id}">${esc(x.period || '')} · ${esc(x.label)}</option>`).join(''), nb.py, noTpl ? own(pys)[0]?.id : null);
      setSel('nb-cyb', own(cybs).map((x) => `<option value="${x.id}">${esc(x.period || '')} · ${esc(x.label)}</option>`).join(''), nb.cyb, noTpl ? own(cybs)[0]?.id : null);
      if (noTpl && $('nb-stmts')) $('nb-stmts').open = true;
      const tpl = tpls.find((x) => String(x.id) === $('nb-tpl').value);
      const py = pys.find((x) => String(x.id) === $('nb-py').value);
      if (!nb.year) $('nb-year').value = (tpl && tpl.budget_year) || (py && yearFromPeriod(py.period)) || yearNow;
      tplNote();
    } else {
      const uws = st.uwSnapshots.filter((u) => u.property_code === code);
      const t12s = (st.t12Snapshots || []).filter((x) => x.property_code === code);
      setSel('nb-uw', uws.map((u) => `<option value="${u.id}">${esc(u.label)} (NOI ${money(u.noi)})</option>`).join(''), nb.uw, uws[0]?.id);
      setSel('nb-t12', t12s.map((x) => `<option value="${x.id}">${esc(x.label)} (${esc(x.period)})</option>`).join(''), nb.t12, t12s[0]?.id);
      setSel('nb-comp', st.compSets.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join(''), nb.comp, null);
    }
  };
  // remember the form so an inline upload's re-render keeps what was chosen
  const remember = () => {
    const v = (id) => { const e = $(id); return e && e.value ? Number(e.value) : null; };
    Object.assign(nb, { prop: $('nb-prop').value, year: Number($('nb-year').value) || null, tpl: v('nb-tpl'), rent: v('nb-rent'), pay: v('nb-pay'), py: v('nb-py'), cyb: v('nb-cyb'), uw: v('nb-uw'), t12: v('nb-t12'), comp: v('nb-comp') });
  };
  // default to the property whose template was added most recently (annual) — the list is newest-first
  const firstSrc = annual ? [...(st.stmtSnapshots || []).filter((x) => x.kind === 'actual'), ...(st.templates || [])].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).find((x) => subjects.some((p) => p.code === x.property_code)) : null;
  if (nb.prop && subjects.some((p) => p.code === nb.prop)) $('nb-prop').value = nb.prop;
  else if (firstSrc) $('nb-prop').value = firstSrc.property_code;
  fillSnaps();
  $('nb-prop').addEventListener('change', () => { nb.tpl = nb.rent = nb.py = nb.cyb = nb.uw = nb.t12 = null; nb.year = null; fillSnaps(); });
  if ($('nb-tpl')) $('nb-tpl').addEventListener('change', () => { const tpl = (st.templates || []).find((x) => String(x.id) === $('nb-tpl').value); if (tpl) $('nb-year').value = tpl.budget_year || yearNow; tplNote(); });
  if ($('nb-py')) $('nb-py').addEventListener('change', () => { const py = (st.stmtSnapshots || []).find((x) => String(x.id) === $('nb-py').value); const y = py && yearFromPeriod(py.period); if (y && !$('nb-tpl').value) $('nb-year').value = y; tplNote(); });
  dlg.querySelectorAll('input[name="nb-type"]').forEach((r) => r.addEventListener('change', () => { S.newType = r.value; S.nb = null; newBudgetDialog(); }));
  $('nb-x').addEventListener('click', () => dlg.close());
  // inline uploads: parse → save → re-render the dialog with the new file selected
  dlg.querySelectorAll('[data-up]').forEach((btn) => btn.addEventListener('click', () => {
    const file = $('nb-file');
    file.onchange = async () => {
      const f = file.files[0]; file.value = '';
      if (!f) return;
      remember();
      btn.disabled = true; btn.textContent = '…'; $('nb-err').textContent = '';
      try {
        const got = await dlgUpload(btn.dataset.up, f, nb.prop);
        await refreshState();
        if (got.propertyCode) nb.prop = got.propertyCode;
        if (got.templateId) { nb.tpl = got.templateId; nb.year = got.budgetYear || nb.year; }
        if (got.rentSnapshotId) nb.rent = got.rentSnapshotId;
        if (got.payrollModelId) nb.pay = got.payrollModelId;
        if (got.pyStmtId && btn.dataset.up === 'statement') nb.py = got.pyStmtId;
        if (got.cyBudgetStmtId && btn.dataset.up === 'statement') nb.cyb = got.cyBudgetStmtId;
        if (btn.dataset.up === 'statement' && !got.pyStmtId && !got.cyBudgetStmtId) got.warning = 'That file did not read as a 12 Month Statement or 12 Month Budget export.';
        newBudgetDialog();
        const err = got.warning ? got.warning : '';
        if (err) document.getElementById('newdlg').querySelector('#nb-err').textContent = err;
      } catch (e) { btn.disabled = false; btn.textContent = '⬆'; $('nb-err').textContent = e.message; }
    };
    file.click();
  }));
  if ($('nb-fset')) $('nb-fset').addEventListener('change', (e) => { nb.fset = e.target.value; });   // survives the re-render after an inline upload
  $('nb-go').addEventListener('click', async () => {
    try {
      const v = (id) => { const e = $(id); return e ? (Number(e.value) || null) : null; };
      if (annual && !v('nb-tpl') && !v('nb-py')) throw new Error('Pick or upload the Yardi budget template first — it carries the trailing-12 and the current-year budget.');
      const fset = annual && $('nb-fset') ? $('nb-fset').value : null;
      if (annual && !fset) throw new Error('Pick a formula set — a saved one, or the template defaults. Nothing is assumed for you.');
      const bv = await POST('/budgets', {
        propertyCode: $('nb-prop').value,
        year: Number($('nb-year').value),
        budgetType: annual ? 'annual' : 'new_acq',
        uwSnapshotId: v('nb-uw'), compSetId: v('nb-comp'), rentSnapshotId: v('nb-rent'),
        t12SnapshotId: v('nb-t12'), payrollModelId: v('nb-pay'),
        templateId: v('nb-tpl'), pyStmtId: v('nb-py'), cyBudgetStmtId: v('nb-cyb'),
        formulaSet: fset,
      });
      dlg.close(); S.nb = null;
      await refreshState();
      S.bv = bv; S.view = 'editor'; render();
      // a saved set's row-tool lines, smoothing and ties are rebuilt on the new budget's own data (Troy 2026-11-18)
      if (fset && /^\d+$/.test(String(fset))) {
        try {
          const meta = await GET(`/formula-sets/${fset}`);
          const rp = meta.replay;
          if (rp && (Object.keys(rp.lines || {}).length || (rp.ties || []).length)) {
            const out = await replayFormulaSet(bv.budget, rp);
            render();
            if (out.skipped.length) alert(`Formula set "${meta.name}": ${out.lines.length} line(s) rebuilt, ${out.smooth.length} smoothed, ${out.ties.length} tie(s).\nNot carried:\n- ${out.skipped.join('\n- ')}`);
          }
        } catch (e) { alert(`The budget was made, but replaying the formula set's lines failed: ${e.message}`); }
      }
    } catch (e) { $('nb-err').textContent = e.message; }
  });
  if (!dlg.open) dlg.showModal();
}

/* One-file upload from inside a dialog: parse, map to a property, save.
   Returns the ids created (propertyCode, templateId, pyStmtId, cyBudgetStmtId,
   rentSnapshotId, payrollModelId) so the caller can select them. */
async function dlgUpload(kind, file, currentProp) {
  const fd = new FormData();
  const known = (code) => code && S.state.properties.some((p) => p.code === code);
  if (kind === 'yardi_template' || kind === 'statement') {
    fd.append('files', file);
    const parsed = await api(`/uploads/parse-many?kind=${kind}`, { method: 'POST', body: fd });
    const f = parsed.files[0];
    if (f.error) throw new Error(f.error);
    let code = f.propertyGuess || guessProp(f.template?.name || f.statement?.label);
    if (kind === 'statement' && !code) code = currentProp;                 // untitled statement → the property being budgeted
    if (!code) throw new Error('Could not tell which property this file is for');
    const resp = await POST('/uploads/apply', { kind, filename: file.name, payload: parsed, mappings: [{ index: 0, propertyCode: code }], relink: false });
    const c = resp.created[0] || {};
    return { propertyCode: c.propertyCode || code, templateId: c.templateId, pyStmtId: c.pyStmtId, cyBudgetStmtId: c.cyBudgetStmtId, budgetYear: f.template?.budgetYear };
  }
  fd.append('file', file);
  const parsed = await api(`/uploads/parse?kind=${kind}`, { method: 'POST', body: fd });
  if (kind === 'rent_roll') {
    // the roll covers every property — save each one the chart knows, select the current one
    const mappings = parsed.properties.map((p) => ({ sourceCode: p.code, sourceName: p.name, propertyCode: known(p.code) ? p.code : guessProp(p.name) || null })).filter((m) => m.propertyCode);
    if (!mappings.length) throw new Error('No property in this UAD matches the chart — upload it on the Data page to map by hand');
    const resp = await POST('/uploads/apply', { kind, filename: file.name, payload: parsed, mappings, relink: false });
    const mine = (resp.created || []).find((c) => c.propertyCode === currentProp);
    return { rentSnapshotId: mine?.id, warning: mine ? '' : `UAD saved for ${resp.created.length} propert${resp.created.length === 1 ? 'y' : 'ies'}, but ${currentProp} was not in it.` };
  }
  if (kind === 'payroll') {
    const resp = await POST('/uploads/apply', { kind, filename: file.name, payload: parsed, name: parsed.payroll?.label || file.name.replace(/\.xlsx?$/i, ''), relink: false });
    return { payrollModelId: resp.payrollModelId };
  }
  throw new Error(`Cannot upload a ${kind} here`);
}

async function openBudget(id) {
  S.bv = await GET(`/budgets/${id}`);
  S.view = 'editor';
  render();
}

/* ---------------- data (uploads) ---------------- */
const UPLOAD_KINDS = [
  ['yardi_template', 'Yardi budget template (budgetYSR…xlsm)'],
  ['rent_roll', 'Unit Availability Details (UAD) — Yardi export as is; a rent roll is not accepted'],
  ['statement', 'Monarch 12 Month Statement / 12 Month Budget'],
  ['month_actuals', 'Property Comparison — one month\'s actuals for every property (adds the month to each T12)'],
  ['payroll_template', 'Payroll Budget Workbook — a property payroll sheet (tie-out reference)'],
  ['payroll', 'ND payroll model (wage aggregates)'],
  ['uw_book', 'UW book model (.xlsx)'],
  ['comparison', 'Property comparison (comp set)'],
  ['seller_t12', 'Seller T12 statement (monthly actuals)'],
  ['review_apply', 'ND budget review workbook (its Apply tab)'],
];
function renderUploads(el) {
  const u = S.upload;
  const files = u.files || [];
  const multi = u.kind === 'yardi_template' || u.kind === 'statement' || u.kind === 'payroll_template';
  el.innerHTML = `
    <div class="card">
      <h2>Add data</h2>
      <div class="drop" id="drop" tabindex="0">
        <div><b>Drop files here</b> or <span class="link">choose files</span></div>
        <div class="muted" style="font-size:11.5px; margin-top:4px">Yardi budget templates · UADs (Unit Availability Details) · Monarch statements · payroll model · UW books · comp sets · SP notes by GL (CSV: property, gl, …, note) — the type is recognized from the file. Several templates or statements at once is fine.</div>
        <input type="file" id="up-file" accept=".xlsx,.xls,.xlsm,.csv" multiple style="display:none">
      </div>
      ${files.length ? `<div class="row" style="margin-top:10px; align-items:center">
        <span>${files.length === 1 ? esc(files[0].name) : `${files.length} files`}</span>
        <span class="muted">read as</span>
        <select id="up-kind">${UPLOAD_KINDS.map(([k, l]) => `<option value="${k}" ${u.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn sub" id="up-parse" ${u.busy ? 'disabled' : ''}>${u.busy ? 'Reading…' : 'Read again'}</button>
        <button class="rb" id="up-clear" title="Forget these files">✕</button>
      </div>` : ''}
      ${u.kind === 'yardi_template' && files.length ? '<p class="muted" style="font-size:11.5px">Everything in the template is read EXCEPT the pasted payroll roster (restricted — individual compensation never enters the tool). Each file saves the trailing-12 actuals, the current-year budget and the template facts (debt schedule, fee matrix, Conservice forecasts, corporate suggestions, lease expirations).</p>' : ''}
      ${u.err ? `<div class="err">${esc(u.err)}</div>` : ''}
      ${u.msg ? `<div class="ok">${esc(u.msg)}</div>` : ''}
      <div id="up-preview"></div>
    </div>
    ${monthHeldHtml()}
    ${reviewStoredHtml()}
    <div class="card">
      <h2>On file</h2>
      ${dataOnFileHtml(S.state)}
    </div>
    <dialog class="assump" id="pm-dlg"></dialog>`;
  const drop = el.querySelector('#drop');
  const input = el.querySelector('#up-file');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); takeFiles([...e.dataTransfer.files]); });
  input.addEventListener('change', () => { takeFiles([...input.files]); input.value = ''; });
  const parse = async () => {
    const fs = S.upload.files || [];
    if (!fs.length) return;
    u.busy = true; u.err = ''; u.msg = ''; render();
    try {
      const fd = new FormData();
      if (u.kind === 'yardi_template' || u.kind === 'statement' || u.kind === 'payroll_template') {
        for (const f of fs) fd.append('files', f);
        u.parsed = await api(`/uploads/parse-many?kind=${u.kind}`, { method: 'POST', body: fd });
      } else {
        if (fs.length > 1) throw new Error(`A ${UPLOAD_KINDS.find((k) => k[0] === u.kind)[1]} is read one file at a time — drop the others separately`);
        fd.append('file', fs[0]);
        u.parsed = await api(`/uploads/parse?kind=${u.kind}`, { method: 'POST', body: fd });
      }
    } catch (e) { u.err = e.message; u.parsed = null; }
    if (u.parsed && u.parsed.kind === 'month_actuals') S.monthHeld = undefined;   // a new drop replaces an open review of that month
    u.busy = false; render();
  };
  async function takeFiles(fs) {
    if (!fs.length) return;
    /* LINE NOTES BY GL (Troy 2026-12-04: "make sure this sheet can just be dropped into one place as a CSV"): a CSV whose
       header names property, gl and note writes each row's note on that property's annual budget of the file's year
       (in its name, e.g. "2027 SP notes by GL - ND.csv"; else the latest year). Notes only; a line that already has a
       different note is shown before it is replaced. */
    if (fs.length === 1 && /\.(csv|tsv|txt)$/i.test(fs[0].name)) {
      const text = await fs[0].text();
      const head = (text.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '').toLowerCase();
      if (/\bproperty\b/.test(head) && /\bgl\b/.test(head) && /\bnote/.test(head)) {
        const m = fs[0].name.match(/20\d\d/);
        openNotesPaste({ global: true, text, fileName: fs[0].name, year: m ? Number(m[0]) : null });
        return;
      }
    }
    u.files = fs; u.parsed = null; u.err = ''; u.msg = ''; u.busy = true; render();
    try {
      const fd = new FormData();
      for (const f of fs) fd.append('files', f);
      const det = await api('/uploads/detect', { method: 'POST', body: fd });
      const kinds = [...new Set(det.files.map((f) => f.kind).filter(Boolean))];
      if (kinds.length === 1 && det.files.every((f) => f.kind)) { u.kind = kinds[0]; await parse(); return; }
      u.busy = false;
      u.err = kinds.length > 1
        ? `These files are different types (${kinds.join(', ')}) — drop one type at a time.`
        : `Could not recognize ${det.files.filter((f) => !f.kind).map((f) => f.name || f.filename).join(', ')} — pick what it is and press Read again.`;
      render();
    } catch (e) { u.busy = false; u.err = e.message; render(); }
  }
  const kindSel = el.querySelector('#up-kind');
  if (kindSel) kindSel.addEventListener('change', (e) => { u.kind = e.target.value; u.parsed = null; u.err = ''; parse(); });
  const parseBtn = el.querySelector('#up-parse');
  if (parseBtn) parseBtn.addEventListener('click', parse);
  const clearBtn = el.querySelector('#up-clear');
  if (clearBtn) clearBtn.addEventListener('click', () => { u.files = []; u.parsed = null; u.err = ''; u.msg = ''; render(); });
  if (u.parsed) renderUploadPreview(el.querySelector('#up-preview'), u.parsed);
  wireDataOnFile(el);
  wireMonthHeld(el);
  { const b = el.querySelector('#rv-open'); if (b) b.addEventListener('click', () => openReviewApply()); }
  { const b = el.querySelector('#rv-refile'); if (b) b.addEventListener('click', async () => {
    if (!confirm('Move what the review workbook already put in as REVIEW lines (set / at-least / add rows) under Contracts & known costs on every budget it went into? Each line is rebuilt from its contracts; fee-rate and reclass rows stay. A save point is taken first on each budget.')) return;
    try {
      const r = await POST('/review-apply/refile', { uploadId: S.revStored && S.revStored.id });
      const done = (r.log || []).filter((x) => x.changes.length);
      alert(done.length ? done.map((x) => `${x.site.toUpperCase()}: ${x.changes.map((c) => `${c.gl} ${money(c.old)} → ${money(c.new)} (${c.rows.join(', ')})`).join('; ')}`).join(String.fromCharCode(10)) : 'Nothing to re-file: no REVIEW line from this workbook is made only of set / at-least / add rows.');
      S.revStored = undefined; render();
    } catch (e) { alert(e.message || String(e)); }
  }); }
}
/* ---- the ND budget review workbook, kept on the Data page (Troy 2026-11-12: "I need to be able to drop it into
   data once, not redrop the same sheet"): dropped once, saved like any upload; this card names the newest one, the
   sites it covers and where it has gone in, and opens Preview & apply from the saved copy. ---- */
// does the site have an annual budget for the workbook's year (its name: "ND 2027 Budget Review")?
function rvHasBudget(site, st) {
  const m = String((st && st.filename) || '').match(/20\d\d/); const yr = m ? Number(m[0]) : new Date().getFullYear() + 1;
  return ((S.state && S.state.budgets) || []).some((b) => String(b.property_code).toLowerCase() === site && b.budget_type === 'annual' && Number(b.year) === yr);
}
function reviewStoredHtml() {
  if (S.revStored === undefined) { S.revStored = null; GET('/review-apply/stored').then((r) => { S.revStored = r.stored || false; render(); }).catch(() => { S.revStored = false; }); return ''; }
  const st = S.revStored;
  if (!st) return '';
  const applied = Object.values(st.applied || {});
  const doneSites = new Set(applied.map((a) => String(a.site || '').toLowerCase()));
  return `<div class="card">
    <div class="row" style="justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap">
      <h2 style="margin:0">ND budget review workbook</h2>
      <span>${applied.length ? `<button class="btn secondary" id="rv-refile" title="Move what this workbook already put in as REVIEW lines (set / at-least / add rows) under Contracts &amp; known costs on every budget it went into, rebuilt from those contracts like a fresh apply. Fee-rate and reclass rows stay REVIEW lines. A save point first on each budget.">Re-file contracts</button> ` : ''}<button class="btn" id="rv-open" title="Plan the saved workbook's Apply tab on each site's budget, tick what goes in, apply (a save point first)">Preview &amp; apply…</button></span>
    </div>
    <p class="muted" style="font-size:12px; margin:6px 0 0"><b>${esc(st.filename)}</b> · saved ${new Date(st.uploadedAt).toLocaleDateString()}${st.uploadedBy ? ` by ${esc(st.uploadedBy)}` : ''} · ${st.rows} rows, ${st.push} to push · drop a newer copy here to replace it. A site with no budget yet (◷) takes it automatically when its budget is made.</p>
    <div style="display:flex; flex-wrap:wrap; gap:4px 10px; margin-top:6px; font-size:12px">${st.sites.map((c) => `<span class="${doneSites.has(c) ? 'ok' : 'muted'}" style="margin:0" title="${doneSites.has(c) ? `applied ${applied.filter((a) => String(a.site).toLowerCase() === c).map((a) => `${new Date(a.at).toLocaleDateString()}${a.by ? ` by ${a.by}` : ''}${a.auto ? ' when the budget was made' : ''} (${(a.gls || []).join(', ')})`).join('; ')}` : rvHasBudget(c, st) ? 'not applied yet: Preview & apply' : 'no budget yet: goes in automatically when its budget is made'}">${doneSites.has(c) ? '✓' : rvHasBudget(c, st) ? '○' : '◷'} ${esc(c.toUpperCase())}</span>`).join('')}</div>
  </div>`;
}
function renderReviewUploadPreview(el, parsed) {
  const by = {};
  for (const r of parsed.rows) { by[r.site] = by[r.site] || { n: 0, push: 0 }; by[r.site].n++; if (r.push) by[r.site].push++; }
  el.innerHTML = `<h3>ND budget review workbook — Apply tab</h3>
    <p class="muted" style="font-size:12px">${parsed.rows.length} rows, ${parsed.push} to push, ${parsed.sites.length} sites: ${parsed.sites.map((c) => `${esc(c.toUpperCase())} ${by[c].push}/${by[c].n}`).join(' · ')}. Saving keeps it on the Data page: apply it to each site's budget from there, now or as budgets are drafted, without dropping it again.</p>
    <div class="row" style="margin-top:8px"><button class="btn" id="up-apply">Save to Data</button></div>`;
  el.querySelector('#up-apply').addEventListener('click', async () => {
    try {
      await POST('/uploads/apply', { kind: 'review_apply', filename: parsed.filename, payload: { rows: parsed.rows } });
      Object.assign(S.upload, { files: [], parsed: null, err: '', msg: `Saved ${parsed.filename}. Preview & apply it below.` });
      S.revStored = undefined;
      render();
    } catch (e) { S.upload.err = e.message; render(); }
  });
}

function propOptions(selected) {
  return `<option value="">— skip —</option>` + S.state.properties.map((p) =>
    `<option value="${p.code}" ${p.code === selected ? 'selected' : ''}>${p.code} — ${esc(p.name)}</option>`).join('');
}
function guessProp(text) {
  const t = String(text || '').toLowerCase();
  for (const p of S.state.properties) {
    if (t === p.code) return p.code;
    const words = String(p.name || '').toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    if (words.length && words.every((w) => t.includes(w))) return p.code;
    if (t.includes(String(p.name || '').toLowerCase()) && p.name) return p.code;
  }
  for (const p of S.state.properties) {
    const first = String(p.name || '').toLowerCase().split(/\s+/)[0];
    if (first && first.length > 3 && t.includes(first)) return p.code;
  }
  return '';
}

function renderUploadPreview(el, parsed) {
  if (parsed.kind === 'review_apply') return renderReviewUploadPreview(el, parsed);
  if (parsed.kind === 'month_actuals') return renderMonthActualsPreview(el, parsed);
  if (parsed.kind === 'yardi_template' || parsed.kind === 'statement' || parsed.kind === 'payroll_template') return renderAnnualUploadPreview(el, parsed);
  if (parsed.kind === 'uw_book') {
    el.innerHTML = `<h3>Sheets found — map each to a property</h3>
      <div class="mapping"><table class="list"><tr><th>Sheet</th><th>Units</th><th>UW EGI</th><th>UW NOI</th><th></th><th>Property</th></tr>
      ${parsed.sheets.map((s, i) => `<tr>
        <td>${esc(s.sheetName)}${s.isPortfolio ? '<span class="badge">portfolio</span>' : ''}</td>
        <td>${s.data.units || ''}</td><td>${money(s.data.egi)}</td><td>${money(s.data.noi)}</td><td></td>
        <td><select data-map="${i}">${propOptions(s.isPortfolio ? '' : guessProp(s.propertyGuess))}</select></td>
      </tr>`).join('')}</table></div>
      <div class="row" style="margin-top:10px"><button class="btn" id="up-apply">Save snapshots</button></div>`;
    el.querySelector('#up-apply').addEventListener('click', async () => {
      const mappings = [...el.querySelectorAll('[data-map]')].map((sel, i) => ({
        sheetName: parsed.sheets[Number(sel.dataset.map)].sheetName, propertyCode: sel.value || null,
      })).filter((m) => m.propertyCode);
      if (!mappings.length) { S.upload.err = 'Map at least one sheet to a property'; render(); return; }
      await POST('/uploads/apply', { kind: 'uw_book', filename: parsed.filename, payload: parsed, mappings });
      S.upload.msg = `Saved ${mappings.length} UW snapshot(s)`; S.upload.parsed = null;
      await refreshState(); render();
    });
  } else if (parsed.kind === 'rent_roll') {
    el.innerHTML = `<h3>Properties in this UAD</h3>
      <div class="mapping"><table class="list"><tr><th>Source</th><th>Units</th><th>Leases</th><th>Market/mo</th><th>In-place/mo</th><th>As of</th><th>Property</th></tr>
      ${parsed.properties.map((p, i) => `<tr>
        <td>${esc(p.code || p.name)}</td><td>${p.units}</td>
        <td>${(p.leases || []).length ? `${p.leases.length} ✓` : '<span class="muted">summary</span>'}</td>
        <td>${money(p.marketMonthly)}</td><td>${money(p.inPlaceMonthly)}</td>
        <td>${esc(p.asOf || '')}</td>
        <td><select data-map="${i}">${propOptions(p.code && S.state.properties.some((x) => x.code === p.code) ? p.code : guessProp(p.name))}</select></td>
      </tr>`).join('')}</table></div>
      <div class="row" style="margin-top:10px">
        <label style="align-self:center" title="Point every existing budget of a mapped property at its new snapshot and regenerate — manual overrides and MROUNDs are kept; unit-level rolls switch LTL to the per-lease burnoff. GPR base and other inputs stay as-is.">
          <input type="checkbox" id="up-relink" checked> Relink existing budgets & regenerate</label>
        <button class="btn" id="up-apply">Save rent snapshots</button>
      </div>`;
    el.querySelector('#up-apply').addEventListener('click', async () => {
      const mappings = [...el.querySelectorAll('[data-map]')].map((sel) => {
        const src = parsed.properties[Number(sel.dataset.map)];
        return { sourceCode: src.code, sourceName: src.name, propertyCode: sel.value || null };
      }).filter((m) => m.propertyCode);
      if (!mappings.length) { S.upload.err = 'Map at least one row'; render(); return; }
      const relink = el.querySelector('#up-relink').checked;
      const resp = await POST('/uploads/apply', { kind: 'rent_roll', filename: parsed.filename, payload: parsed, mappings, relink });
      S.upload.msg = `Saved ${mappings.length} rent snapshot(s)${relink ? ` · relinked ${resp.relinked || 0} budget(s)` : ''}`; S.upload.parsed = null;
      await refreshState(); render();
    });
  } else if (parsed.kind === 'seller_t12') {
    const t = parsed.t12;
    el.innerHTML = `<h3>Seller T12 preview</h3>
      <p>${esc(t.label)} · ${esc(t.period)} · ${esc(t.book)} · ${t.rows.length} detail GL rows</p>
      <div class="row">
        <div class="fld"><label>Property</label><select id="t12-prop">${propOptions(guessProp(t.label))}</select></div>
        <button class="btn" id="up-apply">Save T12 snapshot</button>
      </div>
      <p class="muted">Monthly shapes from this statement drive seasonality for admin, payroll, marketing, utilities, insurance, taxes and utility/other income on budgets that link it.</p>`;
    el.querySelector('#up-apply').addEventListener('click', async () => {
      const code = el.querySelector('#t12-prop').value;
      if (!code) { S.upload.err = 'Pick a property'; render(); return; }
      await POST('/uploads/apply', { kind: 'seller_t12', filename: parsed.filename, payload: parsed, mappings: [{ propertyCode: code }] });
      S.upload.msg = 'T12 snapshot saved'; S.upload.parsed = null;
      await refreshState(); render();
    });
  } else if (parsed.kind === 'payroll') {
    const p = parsed.payroll;
    const subjects = S.state.properties.filter((x) => x.role === 'subject').map((x) => x.code);
    const rows = Object.entries(p.properties).filter(([code]) => subjects.includes(code));
    const gls = ['6402', '6404', '6405', '6407'];
    el.innerHTML = `<h3>Payroll model preview <span class="badge">property-level aggregates only</span></h3>
      <p>${p.employeeRows} roster rows aggregated. Individual compensation is never stored (org data policy).</p>
      ${p.unmappedPositions.length ? `<p class="err">Unmapped positions (defaulted to 6404): ${p.unmappedPositions.map(esc).join(', ')}</p>` : ''}
      <table class="list"><tr><th>Property</th><th>6402 Admin</th><th>6404 Maint</th><th>6405 Landscaping</th><th>6407 Rover</th><th>Total</th></tr>
      ${rows.map(([code, w]) => `<tr><td><b>${code}</b></td>${gls.map((g) => `<td>${money(w[g] || 0)}</td>`).join('')}<td><b>${money(gls.reduce((a, g) => a + (w[g] || 0), 0))}</b></td></tr>`).join('')}</table>
      <div class="row" style="margin-top:10px">
        <div class="fld"><label>Model name</label><input id="pm-name" value="${esc(parsed.filename.replace(/\.xlsx?$/i, ''))}" style="min-width:280px"></div>
        <label style="align-self:center" title="Point every budget of a property this model covers at the NEW model and regenerate — without this, budgets keep the old upload. Each budget's Data sources panel shows and can change which model it points at.">
          <input type="checkbox" id="pm-relink" checked> Relink existing budgets & regenerate</label>
        <button class="btn" id="up-apply">Save payroll model</button>
      </div>`;
    el.querySelector('#up-apply').addEventListener('click', async () => {
      const relink = el.querySelector('#pm-relink').checked;
      const resp = await POST('/uploads/apply', { kind: 'payroll', filename: parsed.filename, payload: parsed, name: el.querySelector('#pm-name').value, relink });
      S.upload.msg = `Payroll model saved${relink ? ` · relinked ${resp.relinked || 0} budget(s)` : ''}`; S.upload.parsed = null;
      await refreshState(); render();
    });
  } else if (parsed.kind === 'comparison') {
    const c = parsed.comparison;
    const guessUnits = c.properties
      .map((code) => S.state.properties.find((p) => p.code === code))
      .filter(Boolean).reduce((a, p) => a + (p.units || 0), 0);
    el.innerHTML = `<h3>Comp set preview ${c.monthly ? '<span class="badge">12-month budget — per-GL seasonality</span>' : ''}</h3>
      <p>${esc(c.label)} · ${esc(c.period)} · Book ${esc(c.book)} · ${c.monthly ? '' : `properties: <b>${c.properties.join(', ')}</b> · `}${c.rows.length} GL rows</p>
      <div class="row">
        <div class="fld"><label>Comp set name</label><input id="cs-name" value="${esc(c.label || parsed.filename)}" style="min-width:280px"></div>
        <div class="fld"><label>Total comp units (for $/unit basis)</label><input id="cs-units" value="${guessUnits || ''}" style="width:110px"></div>
        <button class="btn" id="up-apply">Save comp set</button>
      </div>
      ${c.monthly ? '<p class="muted">Line-level monthly shapes from this budget will drive seasonality; enter the comp portfolio\'s total units to enable the $/unit level basis.</p>' : ''}`;
    el.querySelector('#up-apply').addEventListener('click', async () => {
      await POST('/uploads/apply', {
        kind: 'comparison', filename: parsed.filename, payload: parsed,
        name: el.querySelector('#cs-name').value,
        units: Number(el.querySelector('#cs-units').value) || 0,
      });
      S.upload.msg = 'Comp set saved'; S.upload.parsed = null;
      await refreshState(); render();
    });
  }
}

/* ---------------- budget editor ---------------- */
function renderEditor(el) {
  const bv = S.bv;
  if (!bv) { el.innerHTML = '<p class="muted">No budget open.</p>'; return; }
  const b = bv.budget;
  const prop = S.state.properties.find((p) => p.code === b.property_code) || { name: b.property_code, units: 0 };
  const inp = b.inputs || {};
  const k = bv.kpis;
  const linesByGl = new Map(bv.lines.map((l) => [l.gl_code, l]));
  const totals = clientRollup(linesByGl);

  const labels = S.bv.monthLabels || MONTHS;
  const start = inp.startMonth || 1;
  const windowLabel = start > 1 ? `${labels[0]} – ${labels[11]}` : `${b.year}`;
  const acts = bv.actualMonths || [];
  el.innerHTML = `
    <div class="row bhead" style="justify-content:space-between; margin-bottom:10px">
      <div>
        <h2 style="margin:0">${esc(prop.name)} <span class="muted">(${esc(b.property_code)}) — ${bv.annual ? `${b.year} annual budget` : `Year 1 budget · ${windowLabel}`}</span></h2>
        ${bv.linkedTo ? `<div class="co-linked">${bv.linkedTo.removed ? `<b>${esc(bv.linkedTo.code.toUpperCase() || 'The parent')} no longer builds this book:</b> the lines as last saved.` : `<b>Linked to ${esc(bv.linkedTo.code.toUpperCase())} ${bv.linkedTo.year}.</b> Every line follows ${esc(bv.linkedTo.code.toUpperCase())}'s budget and its ${esc(String(b.property_code).toUpperCase())} tab settings; a line you type stays (MAN) until you unlock it. Hover a chip for its formula.`} <button class="btn sub" id="co-parent" data-pid="${bv.linkedTo.id}">Open ${esc(bv.linkedTo.code.toUpperCase() || 'parent')}</button></div>` : ''}
        <div class="meta">${bv.annual && acqRuns() ? (() => { const a = bv.y1Plan.acq; return ` <span class="badge" title="This year runs off the acquisition plan, tied to UW: each category n/12 of Year 1 and Year 2 by months, moved toward its pace since closing, months on the property's own history. The trailing-12 is mostly before Monarch owned it, so nothing here is built on it.">Acquisition plan · UW ${esc(String(bv.budget.year))}</span> <span class="badge" title="Months posted since closing (the start-up month left out) — what the pace is measured on">${a.liveMonths ?? a.postedMonths ?? 0} mo posted since closing${a.start ? ` (owned from ${esc(a.start)})` : ''}</span>`; })() : bv.annual ? (() => { const t12 = (bv.refs || []).find((r) => r.key === 'actual'); return t12 ? ` <span class="badge" title="The property's own trailing-12 actuals drive every PY-based line; last actual month = ${MONTHS[(bv.lastMonth || 10) - 1]}">T12 ${esc(t12.period)}</span>${(bv.t12Missing || []).length ? ` <span class="badge" style="color:var(--bad)" title="No statement on file covers ${esc(bv.t12Missing.join(', '))} — those months are ZERO in the trailing-12, so every same-month line is zero there. Upload last year's 12 Month Statement (Data page or ⬆ in New budget) or export the statement for ${esc(t12.period)} directly.">⚠ T12 missing ${esc(bv.t12Missing.join(', '))}</span>` : ''}${(bv.t12Dead || []).length ? ` <span class="badge" style="color:var(--warn)" title="${esc(bv.t12Dead.join(', '))} had no rent — the property was not operating (pre-acquisition). Those months are filled with each line's average over the ${bv.t12Live} live months, so the T12 column, the same-month rules and the chart all read as ${bv.t12Live} months annualized.">${bv.t12Live} mo annualized · ${esc(bv.t12Dead.join(', '))} pre-acquisition</span>` : ''}${(bv.t12Startup || []).length ? ` <span class="badge" style="color:var(--warn)" title="New acquisition: the first month${bv.t12Startup.length > 1 ? 's' : ''} of operations (${esc(bv.t12Startup.join(', '))}) ${bv.t12Startup.length > 1 ? 'are' : 'is'} LEFT OUT of the history — a partial month of rent, closing entries and catch-up bills. Filled with each line's average over the remaining months, like the pre-acquisition months. Change how many are left out under Assumptions.">start-up ${esc(bv.t12Startup.join(', '))} left out</span>` : ''}${(bv.t12Early || []).length ? ` <span class="badge" style="color:var(--bad)" title="${esc(bv.t12Early.join(' and '))} ${bv.t12Early.length > 1 ? 'are months' : 'is month'} 2-3 of operations and still IN the history${bv.t12Live <= 3 ? ` — and the whole history is only ${bv.t12Live} month${bv.t12Live === 1 ? '' : 's'}, annualized` : ''}. Early months often carry start-up noise (missing bills, one-time costs, light staffing). Check the lines against them before trusting the budget; leave them out too under Assumptions if they look off.">⚠ review ${esc(bv.t12Early.join(', '))} (month 2-3 of operations)</span>` : ''}` : ' <span class="badge" style="color:var(--warn)" title="No trailing-12 statement linked — upload the Yardi budget template or a 12 Month Statement">⚠ no T12 statement</span>'; })() + (bv.template ? ` <span class="badge" title="Yardi budget template on file: debt schedule, fee matrix, Conservice utility forecasts, corporate suggestions, lease expirations">template ${esc(String(bv.template.budgetYear || ''))}</span>` : '') : ''}${acts.length ? ` <span class="badge" title="Closed months budgeted 1:1 to posted actuals">✓ actuals: ${acts.map((a) => esc(a.period)).join(', ')}</span>` : ''}</div>
      </div>
      <div class="row">
        <button class="btn sub" id="undo-btn" ${S.undo.budgetId === b.id && S.undo.stack.length ? '' : 'disabled'}>↶ Undo${S.undo.budgetId === b.id && S.undo.stack.length ? ` (${S.undo.stack.length})` : ''}</button>
        <button class="btn sub" id="recalc" title="Re-run every formula line on the current inputs (overrides kept). Shows every line that would move first; nothing saves until you confirm.">↻ Recalc…</button>
        <button class="btn sub" id="more-btn">⋯ More ▾</button>
        <button class="btn sub" id="ex-btn">⬇ Export ▾</button>
        <button class="btn" id="assump-open">⚙ Assumptions</button>
        <input type="file" id="imp-file" accept=".xlsx" style="display:none">
      </div>
    </div>
    ${staleBannerHtml(bv)}
    ${importReviewHtml(bv)}
    ${t12ReviewHtml(bv)}
    <div class="kpis">
      ${kpiCard('Total income', k.income, prop.units)}
      ${kpiCard('Total expense', k.expense, prop.units)}
      ${kpiCard('NOI', k.noi, prop.units)}
      ${kpiCard('Interest', k.interest, prop.units)}
      ${kpiCard(k.sp ? 'Cash flow before SP' : 'Cash flow · no SP budgeted', k.cashFlow, prop.units)}
      <div class="kpi" title="(NOI − interest − principal${k.companionNoi ? ` + ${String((S.bv.companionNoi || {}).to || 'companion').toUpperCase()} NOI $${money(k.companionNoi)}${(S.bv.companionNoi || {}).from === 't12' ? ' (its trailing-12 statement)' : ''}` : ''}) ÷ capital. Special projects are NOT deducted${k.sp ? '' : ' and none are budgeted yet'}${k.principal ? '' : '; no principal is budgeted'}."><div class="lbl">Cash on cash${k.sp ? ' before SP' : ''}</div><div class="val">${k.coc != null ? pctf(k.coc) : '—'}</div><div class="sub">${inp.capital ? 'on ' + money(inp.capital) : 'set capital'}${S.bv.allocOut ? (S.bv.companionNoi ? ` · incl. ${String(S.bv.companionNoi.to).toUpperCase()} NOI ${money(S.bv.companionNoi.amount)}${S.bv.companionNoi.from === 't12' ? ' (T12)' : ''}` : ` · <span style="color:var(--bad)">${String(S.bv.allocOut.to).toUpperCase()} NOI not counted — More → Journal split</span>`) : ''}</div></div>
    </div>
    <div class="editor${localStorage.getItem('bt-side') === '0' ? ' noside' : ''}" style="--side-w:${sideWidth()}px">
      <div>
        <div class="legend">
          ${(() => {
            const used = new Set(bv.lines.filter((l) => l.months && l.months.some((v) => v)).map((l) => drvMeta(l).cls));
            if (acts.length) used.add('drv-act');
            const items = [['drv-rr', 'UAD / income'], ['drv-uw', 'UW tie'], ['drv-comp', 'Minot comps'], ['drv-pay', 'Payroll tab / model'], ['drv-fee', '% of income'], ['drv-int', bv.annual ? 'Debt schedule / zero' : 'Interest'],
              ['drv-base', "This property's own history"], ['drv-flat', 'Flatline (same every month)'], ['drv-corp', 'Corporate rate / suggestion'], ['drv-t12', 'Seller stmt / recovery'], ['drv-man', 'Manual override'], ['drv-act', 'Posted actuals (locked month)']];
            return items.filter(([c]) => used.has(c)).map(([c, lb]) => `<span><span class="dot ${c}"></span>${lb}</span>`).join('');
          })()}
          <span class="muted">${bv.linkedTo ? `· hover a chip for its formula; type over a line to change it (the settings are on ${esc(bv.linkedTo.code.toUpperCase())}'s ${esc(String(b.property_code).toUpperCase())} tab)` : "· click a row's chip to change its formula"}</span>
          <button class="chip" id="tag-key" title="What every chip on the grid means">? chip key</button>
          ${defaultsChipHtml(bv)}
          ${droppedChipHtml(bv)}
          ${bv.hist && bv.hist.seller ? `<button class="chip hist-all" id="seller-rows" title="Show the seller T12 month by month under each subtotal, by UW category (the seller's chart maps to ours by category, not GL). Reference rows, not part of the budget — this is the history the months follow for utilities, utility / other income, admin and marketing">${S.sellerRows ? '▾ hide seller T12' : '▸ seller T12 by category'}</button>` : ''}
          ${bv.hist && (bv.hist.t12 || bv.hist.budget) ? `<button class="chip hist-all" id="hist-all" title="Unfold the prior trailing-12 and current-year budget by month under every GL — reference rows, not part of the budget">${S.histAll ? '▾ hide history' : '▸ history under every GL'}</button>` : ''}
    ${bv.hist && bv.hist.payroll ? (() => { const tpl = Object.values(bv.hist.payroll.cal).reduce((a, m) => a + m.reduce((x, y) => x + y, 0), 0); const bud = (bv.categoryTotals && bv.categoryTotals['10']) ?? null; const d = bud == null ? null : bud - tpl; return `<button class="chip paytie-chip" id="paytie-open" title="${esc(bv.hist.payroll.label)} — Seth's payroll template for this property: budget payroll ${money(bud)} vs template ${money(tpl)}. Click to unfold the template under every payroll GL (reference rows; the budget is not changed).">payroll template Δ ${d == null ? '' : `${d >= 0 ? '+' : ''}${money(d)}`}${tpl && d != null ? ` (${((d / Math.abs(tpl)) * 100).toFixed(1)}%)` : ''}</button>`; })() : ''}
          ${(() => {
            const ov = bv.lines.filter((l) => l.override);
            if (!ov.length) return '';
            const fixed = ov.filter((l) => !l.driver || !l.driver.method || l.driver.method === 'manual' || l.driver.method === 'setTotal').length;
            return `<button class="rb" id="ovr-btn" title="Audit this budget's overridden lines — release old MROUND-locks back to live formulas">🔓 overrides: ${ov.length - fixed} formula · ${fixed} fixed</button>`;
          })()}
        </div>
        <div class="gridwrap">${gridHtml(bv, totals)}</div>
      </div>
      <div class="sidegrip" title="Drag to widen or narrow this pane · double-click to reset"></div>
      <div class="side">
        <div class="card">
          <h2>Monthly trend</h2>
          ${trendSvg(bv)}
        </div>
        <div class="card tie">
          <h2>${bv.annual ? `Compare to <select data-refsrc style="font-size:12px; margin-left:4px">
              ${(() => { const u = (bv.refs || []).find((r) => r.key === 'uw'); return u ? `<option value="uw" ${bv.refKey === 'uw' ? 'selected' : ''} title="${esc(u.period)}">${esc(u.label)} (Year-1 plan + UW trend)</option>` : ''; })()}
              <option value="actual" ${bv.refKey === 'actual' || bv.refKey === 'target' ? 'selected' : ''}>Trailing-12 actuals</option>
              <option value="budget" ${bv.refKey === 'budget' ? 'selected' : ''} ${(bv.refs || []).some((r) => r.key === 'budget') ? '' : 'disabled'}>${esc((((bv.refs || []).find((r) => r.key === 'budget') || {}).label || 'Current-year budget').replace(/^budget /i, 'Budget '))}</option>
            </select>` : 'Tie-out vs UW'}</h2>
          ${acts.some((a) => a.index >= 0) ? `<p class="muted" style="margin:0 0 6px; font-size:11.5px">✓ ${acts.filter((a) => a.index >= 0).map((a) => esc(a.period)).join(', ')} locked to posted actuals — that month's actual-vs-plan gap shows here as variance.</p>` : ''}
          ${tieHtml(bv)}
        </div>
        <div class="card">
          <h2>Data sources</h2>
          <p class="muted" style="margin:0 0 6px; font-size:11.5px">Which uploads this budget points at. Change one → relink + regenerate (overrides kept).</p>
          ${dataLinksHtml(bv)}
        </div>
      </div>
    </div>
    <dialog class="assump" id="assump-dlg"></dialog>
    <dialog class="assump" id="round-dlg"></dialog>
    <dialog class="assump" id="copy-dlg"></dialog>
    <dialog class="assump" id="ovr-dlg"></dialog>
    <dialog class="assump" id="sp-dlg"></dialog>
    <dialog class="assump" id="act-dlg"></dialog>
    <dialog class="assump" id="actcsv-dlg"></dialog>`;

  // exports: cutoff (zero calendar months through) lives in the menu, remembered per session
  S.exCutoff = S.exCutoff || 0;
  const exportCsv = (yr) => { if (okToExport(S.bv)) window.open(rUrl(`/api/budgets/${b.id}/export.csv?calYear=${yr}&cutoff=${S.exCutoff}`), '_blank'); };
  const exportAll = async () => {
    if (!okToExport(S.bv)) return;
    const urls = [
      `/api/budgets/${b.id}/export.csv?calYear=${b.year}&cutoff=${S.exCutoff}`,
      ...(start > 1 ? [`/api/budgets/${b.id}/export.csv?calYear=${b.year + 1}&cutoff=${S.exCutoff}`] : []),
      `/api/budgets/${b.id}/export.xlsx`,
    ];
    for (const u2 of urls) {
      const a = document.createElement('a');
      a.href = rUrl(u2); a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
      await new Promise((r) => setTimeout(r, 800));
    }
    S.bv = await GET(`/budgets/${b.id}`);   // pick up the export save point
    render();
  };
  document.getElementById('ex-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    /* VALUES ON / COMPARED TO (Troy 2026-12-03: "toggle all of the T12 labels ... prior to generating the email and export, I
       could say based on Oct T12 for values, but compared to Nov T12" → two picks): Compared to = the T12 every column,
       label, growth % and the email read (inputs.t12Through); Values on = the T12 the lines are built on
       (inputs.t12CalcThrough), never later than Compared to. Saved on the budget, so the email and every export follow. */
    const tb = bv.annual ? (bv.t12Basis || null) : null;
    const tEnds = tb && (tb.ends || []).length ? tb.ends : null;
    const cmpYm = tb ? tb.used : null, valYm = tb ? (tb.base || tb.used) : null;
    const t12Opt = (e, cur, maxYm) => `<option value="${esc(e.ym)}" ${e.ym === cur ? 'selected' : ''} ${maxYm && e.ym > maxYm ? 'disabled' : ''}>${esc(MONTHS[Number(e.ym.slice(5)) - 1])} ${esc(e.ym.slice(2, 4))} T12${e.latest ? ' (latest)' : ''}</option>`;
    popMenu(e.currentTarget, `
      ${tEnds ? `<div class="rm-head">T12</div>
      <label data-keep style="display:flex; gap:6px; align-items:center; justify-content:space-between" title="The default T12 the lines are built on. Changing it recalculates nothing: each line stays on the T12 it is on, and a line on another one is a one-off (Calculated on, in its row menu). Labels, the email and the exports read Compared to.">Values on <select data-t12vals style="font-size:12px">${tEnds.map((x) => t12Opt(x, valYm, cmpYm)).join('')}</select></label>
      <label data-keep style="display:flex; gap:6px; align-items:center; justify-content:space-between" title="The T12 the budget is compared to: the T12 column, every label, growth % and the summary email.">Compared to <select data-t12cmp style="font-size:12px">${tEnds.map((x) => t12Opt(x, cmpYm, null)).join('')}</select></label>` : ''}
      <div class="rm-head"${tEnds ? ' style="margin-top:4px"' : ''}>Export</div>
      <button data-x="all" title="The ${b.year} Yardi CSV${start > 1 ? `, the ${b.year + 1} Yardi CSV` : ''} and the Budget Draft workbook in one go — the budget is captured as a save point"><b>⬇ All exports</b></button>
      <button data-x="csv1">⬇ ${b.year} Yardi CSV${start > 1 ? ` (${labels[0]}–Dec)` : ''}</button>
      ${start > 1 ? `<button data-x="csv2">⬇ ${b.year + 1} Yardi CSV (Jan–${labels[11].split('-')[0]})</button>` : ''}
      <button data-x="xlsx">⬇ Review workbook (Budget Draft)</button>
      <label data-keep style="display:flex; gap:6px; align-items:center">CSV: zero months through <select data-cutoff style="font-size:12px"><option value="0">— none —</option>${MONTHS.slice(0, 11).map((m, i) => `<option value="${i + 1}" ${S.exCutoff === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <div class="rm-head" style="margin-top:4px">Bring back</div>
      <button data-x="imp" title="Upload an EDITED Budget Draft workbook — the current state is saved as its own iteration first, then every changed month imports as an override (IMP chip); Summary D27 updates capital">⬆ Import edited draft…</button>
      <button data-x="act" title="Partial-month rule: after a month closes, upload its Yardi Property Comparison (Cash) and that month is budgeted 1:1 to what posted — locked through recalcs and exports">✓ Actualize a closed month…${acts.length ? ` (${acts.length})` : ''}</button>`, (menu) => {
      menu.querySelector('[data-cutoff]').addEventListener('change', (ev) => { S.exCutoff = Number(ev.target.value) || 0; });
      const vSel = menu.querySelector('[data-t12vals]'), cSel = menu.querySelector('[data-t12cmp]');
      if (cSel) cSel.addEventListener('change', async () => {
        const c = cSel.value;
        // labels only: no line recalculates (Troy 2026-12-04); each line keeps the T12 it is on
        try { pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: { t12Through: c === tb.latest ? null : c, t12CalcThrough: valYm < c ? valYm : null } }); render(); } catch (err) { alert(err.message); }
      });
      if (vSel) vSel.addEventListener('change', async () => {
        const v = vSel.value;
        // NO RECALC (Troy 2026-12-04: "it should not be forcing a recalc when changed"): the default T12 moves; every line
        // stays on the T12 it is on (a line on another one becomes a one-off), so no number changes
        try { pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: { t12CalcThrough: v < cmpYm ? v : null } }); render(); toastMsg(`Values on the ${ymLabel(v)} T12 by default. No line recalculated.`); } catch (err) { alert(err.message); }
      });
      menu.querySelector('[data-x="all"]').addEventListener('click', exportAll);
      menu.querySelector('[data-x="csv1"]').addEventListener('click', () => exportCsv(b.year));
      const c2 = menu.querySelector('[data-x="csv2"]'); if (c2) c2.addEventListener('click', () => exportCsv(b.year + 1));
      menu.querySelector('[data-x="xlsx"]').addEventListener('click', () => window.open(rUrl(`/api/budgets/${b.id}/export.xlsx`), '_blank'));
      menu.querySelector('[data-x="imp"]').addEventListener('click', () => document.getElementById('imp-file').click());
      menu.querySelector('[data-x="act"]').addEventListener('click', () => openActualize(b));
    });
  });
  document.getElementById('more-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const anchor = e.currentTarget;
    const ov = bv.lines.filter((l) => l.override);
    const fixed = ov.filter((l) => !l.driver || !l.driver.method || l.driver.method === 'manual' || l.driver.method === 'setTotal').length;
    const sideOn = localStorage.getItem('bt-side') !== '0';
    /* MORE, IN GROUPS (Troy 2026-11-20: "Please sort out the more menu. Its kind of a mess currently"): share / export,
       formulas, inputs that shape the lines, and the view. Same actions as before; only the order and the headings. */
    const inp0 = bv.budget.inputs || {};
    const grp = (t) => `<div class="rm-head rm-grp-head">${t}</div>`;
    popMenu(anchor, `
      ${grp('Share &amp; save')}
      <button data-x="email" title="Riley's &quot;<Property> <Year> Budget Summary&quot; email to Andy, written from this budget: return, NOI, income, expenses and special projects against the T12 and T4, the Summary table as a picture, the budget workbook attached. Downloads an .eml that opens in Outlook as an unsent draft to edit; yellow = fill in.">✉ Budget summary email (.eml)</button>
      <button data-x="sp" title="Named, permanent save points for this budget — capture the current iteration, restore any earlier one">⎘ Save points${(bv.savePoints || []).length ? ` (${bv.savePoints.length})` : ''}</button>
      ${grp('Formulas')}
      ${bv.annual ? `<button data-x="bshape" title="Pick one formula (turn curve, 1-2-1 weighted, T12 ÷ 12…) and tick the lines it applies to, across any sections">∿ Formula for lines…</button>` : ''}
      <button data-x="round" title="Round selected lines' months to a multiple">⌁ MROUND lines…</button>
      ${ov.length ? `<button data-x="ovr" title="Audit this budget's overridden lines — release old MROUND-locks back to live formulas">🔓 Overrides: ${ov.length - fixed} formula · ${fixed} fixed</button>` : ''}
      ${bv.annual ? `<button data-x="fsave" title="Save every formula on this budget — each line's shape, increase factor and rounding, the zero-outs and the formula settings — under a name, to start other budgets from. Hand-typed cells and dollar amounts are NOT saved.">★ Save formulas as…</button>
      <button data-x="fapply" title="Give this budget a saved formula set. Its own per-line shape / factor choices are replaced by the set's; overrides, dollars, GPR and the vacancy average stay.">☆ Apply a saved formula set…</button>` : ''}
      <button data-x="copy" title="Replay another budget's named formulas here, re-evaluated on this property's own data">⧉ Copy formulas from another budget…</button>
      ${bv.annual ? `<button data-x="fpush" title="Give the way this budget builds whole sections (e.g. Contract Services) to the other budgets you pick. Only those sections change there; preview first.">⇉ Copy section formulas to other budgets…</button>
      <button data-x="dform" title="The formula and seasonal curve every line uses by default, for ALL budgets on the defaults (this one ${bv.followsDefaults ? 'is' : 'is on a named saved set, so it is not'} among them). One pick sets a whole section.">ƒ Default formulas (all budgets)…</button>` : ''}
      ${bv.annual ? `${grp('Costs &amp; adjustments')}
      <button data-x="contracts" title="Signed contracts and recurring costs (snow, elevators, SmartRent, annual invoices, a commercial lease…). A line with a contract on it takes the contract amounts instead of its history.">✎ Contracts &amp; known costs…${(inp0.contracts || []).length ? ` (${inp0.contracts.length})` : ''}</button>
      <button data-x="smallt12" title="Every line whose trailing-12 is under $200 (or the limit you set): zero them out, or move their balances onto another GL (one for all, or a different GL per line). Only the lines you pick change.">⊘ Small T12 lines (under $${money(Number(inp0.smallT12Limit) || 200)})…${Object.keys(inp0.smallT12 || {}).length ? ` (${Object.keys(inp0.smallT12).length})` : ''}</button>
      <button data-x="onetime" title="Take one-time items (an unreversed accrual, a one-off repair, a catch-up bill) out of the trailing-12 before the formulas read it">✂ One-time items out of the T12…${(inp0.t12Adjust || []).length ? ` (${inp0.t12Adjust.length})` : ''}</button>
      <button data-x="shapeall" title="Spread every seasonal line (other income, utilities, R&amp;M, admin, marketing…) on another property's monthly curve in one step — e.g. ECND for PHND / FHND's months before they were owned. Each line keeps its own year total.">〰 Seasonality from another property…${Object.keys(inp0.shapeFromGl || {}).length ? ` (${Object.keys(inp0.shapeFromGl).length} lines)` : ''}</button>
      <button data-x="qshift" title="Move NOI share between quarters on the lines you pick (aggressive Q4, conservative Q1…); the year's NOI stays the same. Also on the NOI row's % by quarter.">◫ Shift NOI between quarters…${inp0.qShift ? ' ✓' : ''}</button>
      <button data-x="feesched" title="Flat-fee utility package by bedroom count: reimbursement income from fee × occupied units, with RUBS leases switching at expiration">⌂ Flat-fee package schedule…</button>
      <button data-x="split" title="Recurring journal split to a companion property (TPND → TPNDC 41.11%)">⇄ Journal split to another property…</button>` : ''}
      ${S.auth && S.auth.isAdmin ? `${grp('Admin')}
      <button data-x="clog" title="Every change to this budget: who made it, when, whether it came from an imported file, and the lines it moved. Admins only.">🕘 Change log…</button>` : ''}
      ${grp('View')}
      <button data-x="cols">▦ Columns…</button>
      <button data-x="side">${sideOn ? '⏵ Hide side panel' : '⏴ Show side panel'}</button>
      <label><input type="checkbox" data-x="zero" ${S.showZero ? 'checked' : ''}> Show zero rows</label>
      <label title="Show each total row's monthly % of the year"><input type="checkbox" data-x="dist" ${S.showDist ? 'checked' : ''}> % distribution on totals — by month</label>
      <label title="Show each total row's quarterly % of the year"><input type="checkbox" data-x="qdist" ${S.showQDist ? 'checked' : ''}> % distribution on totals — by quarter</label>`, (menu) => {
      menu.querySelector('[data-x="email"]').addEventListener('click', () => downloadSummaryEmail(b));
      menu.querySelector('[data-x="sp"]').addEventListener('click', () => openSavePoints(b));
      menu.querySelector('[data-x="round"]').addEventListener('click', () => openRoundDialog(b));
      { const bs = menu.querySelector('[data-x="bshape"]'); if (bs) bs.addEventListener('click', () => openBulkFormula(b)); }
      { const dfm = menu.querySelector('[data-x="dform"]'); if (dfm) dfm.addEventListener('click', () => openDefaultFormulas()); }
      menu.querySelector('[data-x="copy"]').addEventListener('click', () => openCopyFormulas(b));
      { const fs1 = menu.querySelector('[data-x="fsave"]'); if (fs1) fs1.addEventListener('click', () => saveFormulaSet(b)); }
      { const fs2 = menu.querySelector('[data-x="fapply"]'); if (fs2) fs2.addEventListener('click', () => openApplyFormulaSet(b)); }
      { const fs3 = menu.querySelector('[data-x="fpush"]'); if (fs3) fs3.addEventListener('click', () => openCopyFormulasOut(b)); }
      { const c1 = menu.querySelector('[data-x="contracts"]'); if (c1) c1.addEventListener('click', () => openContracts(b)); }
      { const c2 = menu.querySelector('[data-x="onetime"]'); if (c2) c2.addEventListener('click', () => openOneTime(b)); }
      { const c3 = menu.querySelector('[data-x="smallt12"]'); if (c3) c3.addEventListener('click', () => openSmallT12(b)); }
      { const c3 = menu.querySelector('[data-x="shapeall"]'); if (c3) c3.addEventListener('click', () => openShapeFrom(b, null, null)); }
      { const c3 = menu.querySelector('[data-x="feesched"]'); if (c3) c3.addEventListener('click', () => openFeeSchedule(b)); }
      { const c4 = menu.querySelector('[data-x="split"]'); if (c4) c4.addEventListener('click', () => openAllocSplit(b)); }
      { const c5 = menu.querySelector('[data-x="qshift"]'); if (c5) c5.addEventListener('click', () => openQShift(b, (((bv.budget.inputs || {}).qShift) || {}).targets || [null, null, null, null])); }
      const o = menu.querySelector('[data-x="ovr"]'); if (o) o.addEventListener('click', () => openOverridesAudit(b));
      { const cl = menu.querySelector('[data-x="clog"]'); if (cl) cl.addEventListener('click', () => openChangeLog(b)); }
      menu.querySelector('[data-x="cols"]').addEventListener('click', () => setTimeout(() => openColsMenu(anchor, labels), 0));
      menu.querySelector('[data-x="side"]').addEventListener('click', () => { localStorage.setItem('bt-side', sideOn ? '0' : '1'); render(); });
      menu.querySelector('[data-x="zero"]').addEventListener('change', (ev) => { S.showZero = ev.target.checked; render(); });
      menu.querySelector('[data-x="dist"]').addEventListener('change', (ev) => { S.showDist = ev.target.checked; localStorage.setItem('bt-dist', S.showDist ? '1' : '0'); render(); });
      menu.querySelector('[data-x="qdist"]').addEventListener('change', (ev) => { S.showQDist = ev.target.checked; localStorage.setItem('bt-qdist', S.showQDist ? '1' : '0'); render(); });
    });
  });
  document.getElementById('imp-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    try {
      S.bv = await POST(`/budgets/${b.id}/import-draft`, fd);
      const ir = S.bv.importResult || {};
      // the file is held for the GL-by-GL review (Troy 2026-11-19): nothing applied yet
      if (ir.review) {
        S.irDec = null;
        const sl = ir.smallList || [];
        if (!ir.gls && !ir.capital && !sl.length) alert(`Nothing in "${f.name}" differs from what it was exported with (${ir.base}).`);
        else if (sl.length) alert(`${sl.length} GL${sl.length === 1 ? '' : 's'} the workbook changed by $1,000 or less went in by default (a save point was taken first):\n${sl.slice(0, 15).map((x) => `${x.gl} ${x.name}: ${x.change > 0 ? '+' : ''}${money(x.change)}${x.note ? ' + note' : ''}`).join('\n')}${sl.length > 15 ? `\n… and ${sl.length - 15} more` : ''}\n\n${ir.gls ? `${ir.gls} GL${ir.gls === 1 ? '' : 's'} changed by more than $1,000 ${ir.gls === 1 ? 'is' : 'are'} held for review.` : 'Nothing over $1,000 to review.'}`);
        render();
        e.target.value = '';
        return;
      }
      const nl = (ir.notes || []);
      alert(`Imported: ${ir.cells || 0} changed cell(s) on ${ir.changed || 0} line(s), now hard-coded (bold); every other line stays on its formula${ir.capitalChanged ? ` · capital set to ${money(ir.capital)}` : ''}.${nl.length ? `\n\n${nl.length} note${nl.length === 1 ? '' : 's'} brought back:\n${nl.slice(0, 12).map((x) => `${x.gl} ${x.name}: ${x.note || '(cleared)'}`).join('\n')}${nl.length > 12 ? `\n… and ${nl.length - 12} more` : ''}` : ''}\nCompared with ${ir.base || 'the export'}.\nPrior iteration saved under ⎘ Save points.`);
      render();
    } catch (e2) { alert('Import failed: ' + e2.message); }
    e.target.value = '';
  });
  wireImportReview(el, b);
  wireT12Review(el, b);
  // review every change first (Troy 2026-11-30); the dialog's button saves
  document.getElementById('recalc').addEventListener('click', () => openRecalcReview(b));
  { const sr = document.getElementById('stale-recalc'); if (sr) sr.addEventListener('click', () => openRecalcReview(b)); }
  { const tk = document.getElementById('tag-key'); if (tk) tk.addEventListener('click', openTagKey); }
  // quarter shift: the NOI row's share boxes → the lever picker with a preview
  const qsTargets = () => [0, 1, 2, 3].map((q) => { const box = el.querySelector(`input.qs-in[data-qs="${q}"]`); const v = box ? parseFloat(String(box.value).replace(/[%\s]/g, '')) : NaN; return Number.isFinite(v) ? v / 100 : null; });
  { const qo = document.getElementById('qs-open'); if (qo) qo.addEventListener('click', (e) => { e.stopPropagation(); openQShift(b, qsTargets()); }); }
  el.querySelectorAll('input.qs-in').forEach((box) => {
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openQShift(b, qsTargets()); } });
  });
  // section New / Prior T12: stays out of the header row's collapse click
  el.querySelectorAll('[data-sect12]').forEach((x) => x.addEventListener('click', (e) => {
    e.stopPropagation();
    if (x.classList.contains('on')) return;
    setSecT12Basis(b, x.dataset.sect12, x.dataset.v);
  }));
  // section increase %: stays out of the header row's collapse click; Enter / leaving the box applies
  el.querySelectorAll('input.secpct-in').forEach((box) => {
    box.parentElement.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); } });
    box.addEventListener('change', async () => {
      const bl = (S.bv.budget.inputs || {}).baseline || {};
      const secGrowth = { ...(bl.secGrowth || {}) };
      const raw = String(box.value || '').trim();
      const v = parseFloat(raw.replace(/[%,]/g, ''));
      if (raw === '') delete secGrowth[box.dataset.secpct];
      else if (Number.isFinite(v)) secGrowth[box.dataset.secpct] = v / 100;
      else { render(); return; }
      pushUndo();
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, secGrowth } } });
      render();
    });
  });
  el.querySelectorAll('input.secfit-in').forEach((box) => {
    box.parentElement.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); } });
    box.addEventListener('change', async () => {
      const raw = String(box.value || '').trim();
      const v = raw === '' ? 0 : parseFloat(raw.replace(/[%,]/g, ''));
      if (!Number.isFinite(v) || v < 0 || v > 100) { alert('Fit to T12 is a % from 0 (the pure curve) to 100 (the T12 months themselves).'); render(); return; }
      const gls = secFitLines(box.dataset.secfit).map((l) => l.gl_code);
      if (!gls.length) return;
      await setFit(b, gls, v);
      toastMsg(`${gls.length} curve line${gls.length === 1 ? '' : 's'} fit ${v}% to T12`);
    });
  });
  el.querySelectorAll('select.secshape-in').forEach((sel) => {
    sel.addEventListener('click', (e) => e.stopPropagation());
    sel.addEventListener('change', () => { const v = sel.value; if (v) setSectionShape(b, sel.dataset.secshape, v); });
  });
  { const dop = document.getElementById('dropped-open'); if (dop) dop.addEventListener('click', () => openDroppedDialog(b)); }
  { const dfo = document.getElementById('defaults-open'); if (dfo) dfo.addEventListener('click', () => openDefaultsDialog(b)); }
  document.getElementById('undo-btn').addEventListener('click', () => doUndo(b.id));
  // condensed section headers: click toggles, choice is locked in localStorage
  el.querySelectorAll('tr.header[data-sec]').forEach((tr) => tr.addEventListener('click', () => {
    const sec = tr.dataset.sec;
    if (S.gridCollapsed.has(sec)) S.gridCollapsed.delete(sec); else S.gridCollapsed.add(sec);
    localStorage.setItem('bt-collapse', JSON.stringify([...S.gridCollapsed]));
    S.gridScroll = { top: el.querySelector('.gridwrap').scrollTop, left: el.querySelector('.gridwrap').scrollLeft };
    render();
  }));
  // data-sources pickers: repoint a snapshot link, then regenerate (inputs:{}
  // forces the regen; overrides and MROUNDs are kept)
  el.querySelectorAll('[data-link]').forEach((sel) => sel.addEventListener('change', async () => {
    pushUndo();
    const body = { inputs: {} };
    body[sel.dataset.link] = sel.value ? Number(sel.value) : null;
    S.bv = await PUT(`/budgets/${b.id}`, body);
    render();
  }));
  // the whole basis: lines AND labels on the end picked (any lines held on an earlier T12 and any T12 review are let go)
  { const t = el.querySelector('[data-t12thru]'); if (t) t.addEventListener('change', async () => {
    const tb = bv.t12Basis || {};
    if ((tb.calc || bv.t12Review) && !confirm(`Put the whole budget — every line and label — on the T12 to ${ymLabel(t.value || tb.latest)}?\n\nLines held on an earlier T12${bv.t12Review ? ' and the open T12 review' : ''} are let go; the lines recalculate.`)) { t.value = tb.through || ''; return; }
    pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { recalc: true, inputs: { t12Through: t.value || null, t12CalcThrough: null, t12GlThrough: null, t12Review: null } }); render(); }); }
  { const t = el.querySelector('[data-t12rv]'); if (t) t.addEventListener('click', async () => { try { pushUndo(); S.bv = await POST(`/budgets/${b.id}/t12-review/build`, {}); const sm = ((S.bv.t12ReviewResult || {}).smallMoved || []); if (!S.bv.t12Review) alert(`No line changes by more than $1,000 on the newer T12.${sm.length ? ` ${sm.length} smaller line${sm.length === 1 ? '' : 's'} moved to the new T12 by default: ${sm.map((x) => `${x.gl} ${x.name}`).join(', ')}.` : ''} Any line can still move from its row menu (Calculated on) or its section header.`); render(); } catch (e) { alert(e.message); } }); }
  // annual: which reference the tie-out compares to (+ typed targets)
  const refSel = el.querySelector('[data-refsrc]');
  if (refSel) refSel.addEventListener('change', async () => { pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: { refSource: refSel.value } }); render(); });
  el.querySelectorAll('[data-target]').forEach((box) => box.addEventListener('change', async () => {
    const t = { ...((S.bv.budget.inputs || {}).targets || {}) };
    const v = parseFloat(String(box.value).replace(/[$,]/g, ''));
    t[box.dataset.target] = Number.isFinite(v) ? v : null;
    pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: { targets: t } }); render();
  }));
  el.querySelectorAll('.trend-chip').forEach((chip) => chip.addEventListener('click', () => {
    const sel = trendSeriesSel();
    if (sel.has(chip.dataset.trend)) sel.delete(chip.dataset.trend); else sel.add(chip.dataset.trend);
    localStorage.setItem('bt-trend', JSON.stringify([...sel]));
    render();
  }));
  document.getElementById('assump-open').addEventListener('click', () => {
    const dlg = document.getElementById('assump-dlg');
    dlg.innerHTML = `
      <h2>Assumptions — ${esc(prop.name)} (${esc(b.property_code)}) ${b.year}</h2>
      ${inputsHtml(S.bv.budget.inputs || {})}
      <div class="err" id="assump-err"></div>
      <div class="foot">
        <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">Apply recomputes every non-overridden line; manual cell edits (purple) are kept.</span>
        <button class="btn sub" id="assump-x">Cancel</button>
        <button class="btn" id="inp-apply">Apply & regenerate</button>
      </div>`;
    {
      const mode = dlg.querySelector('#in-ltlmode');
      const syncLtl = () => { const m = mode ? mode.value : 'leases'; dlg.querySelectorAll('.ltl-fr').forEach((x) => { x.style.display = m === 'leases' ? 'none' : ''; }); dlg.querySelectorAll('.ltl-r').forEach((x) => { x.style.display = m === 'ramp' ? '' : 'none'; }); };
      if (mode) { mode.addEventListener('change', syncLtl); syncLtl(); }
      dlg.querySelectorAll('details.asec').forEach((d) => d.addEventListener('toggle', () => {
        try { const o = JSON.parse(localStorage.getItem('bt-asec') || '{}'); o[d.dataset.asec] = d.open; localStorage.setItem('bt-asec', JSON.stringify(o)); } catch (_) { /* private mode */ }
      }));
    }
    dlg.querySelector('#assump-x').addEventListener('click', () => dlg.close());
    wireGprCum(dlg, 'in-gprstep');   // live cumulative % under the GPR month grid
    // Enter in a category % box hops to the next one (Troy 2026-11-09) — Apply still applies
    const blp = [...dlg.querySelectorAll('.in-blpct')];
    blp.forEach((x, i) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const n = blp[i + 1]; if (n) { n.focus(); n.select(); } } }));
    // Enter in a rent box (GPR base, the % increase in each month) = Apply & regenerate (Troy 2026-11-25: "when
    // adjusting rents growth, I should be able to hit enter instead of Apply and regen")
    dlg.querySelectorAll('.in-gprstep, #in-gprbase, #in-gprgrow').forEach((x) => x.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const btn = dlg.querySelector('#inp-apply');
      if (btn && !btn.disabled) btn.click();
    }));
    dlg.querySelector('#inp-apply').addEventListener('click', async () => {
      const btn = dlg.querySelector('#inp-apply');
      btn.disabled = true; btn.textContent = 'Applying…';
      try {
        await applyInputs(b, dlg);
      } catch (e) {
        btn.disabled = false; btn.textContent = 'Apply & regenerate';
        const errEl = dlg.querySelector('#assump-err');
        if (errEl) errEl.textContent = 'Not saved: ' + e.message;
      }
    });
    dlg.showModal();
  });

  /* Cells DISPLAY whole dollars (Troy 2026-11-09: no decimals); the stored months keep
     their cents. Showing a rounded figure never edits or locks a line — only a typed
     change marks the row dirty, and the untouched months are saved from the line data.
     Month-cell editing is ROW-BUFFERED for fast tabbing: focus selects the
     cell's text (type to replace, no ctrl+a), Tab moves along the row with no
     server round-trip, and the row saves ONCE when focus leaves it (or on
     Enter). Hidden-column safe: the buffer starts from the line data. */
  const commitRow = async () => {
    const p = S.pendingRow;
    if (!p || !p.dirty) { S.pendingRow = null; return; }
    S.pendingRow = null;
    pushUndo();
    // 5003 on its formula, only the FIRST month typed: that is where loss to lease starts, and every
    // later month runs on from it (Troy 2026-11-11) — saved as ltl.month0, the row stays live
    const ln = (S.bv.lines || []).find((l) => l.gl_code === p.gl);
    const changed = ln ? p.months.map((v, i) => Math.abs((Number(v) || 0) - (Number(ln.months[i]) || 0)) >= 0.5).reduce((a, c, i) => (c ? [...a, i] : a), []) : [];
    if (p.gl === '5003' && ln && !ln.override && ln.driver && ln.driver.method === 'ltl' && changed.length === 1 && changed[0] === 0) {
      const lt = (S.bv.budget.inputs || {}).ltl || {};
      // blank or 0 = no typed start: back to the formula's own first month (Troy 2026-11-23: "there is no way to reset that field")
      const v0 = Math.abs(Number(p.months[0]) || 0);
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { ltl: { ...lt, month0: v0 >= 0.5 ? -v0 : null } } });
      render();
      return;
    }
    const firstOnly = ln && !ln.override && ln.driver && changed.length === 1 && changed[0] === 0 && S.bv.annual;
    // 4994 on the UAD formula, only the first month typed: that is January's GPR and the monthly steps run on from it
    // (Kara / Riley 2026-11-24: "manually update the January GPR top line, & it properly flow to the rest of the months");
    // blank or 0 puts the roll back
    if (firstOnly && p.gl === '4994' && ln.driver.method === 'gpr') {
      const g = (S.bv.budget.inputs || {}).gpr || {};
      const v0 = Math.abs(Number(p.months[0]) || 0);
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { gpr: { ...g, month0: v0 >= 0.5 ? v0 : null } } });
      toastMsg(v0 >= 0.5 ? `${MONTHS[0]} GPR set to ${money(v0)}; the monthly % steps run on from it` : 'GPR back on the UAD');
      render();
      return;
    }
    // a % of GPR line (PEP, concessions, delinquency…), only the first month typed: that becomes its % of GPR, so it
    // follows every GPR step (Kara 2026-11-23: "PEP: Need to be able to set amount for Jan, then it increases with the GPR increases")
    if (firstOnly && ln.driver.method === 'pctGpr' && (ln.driver.of === 'gpr' || !ln.driver.of)) {
      const g0 = Number(((S.bv.lines || []).find((l) => l.gl_code === '4994') || {}).months?.[0]) || 0;
      const v0 = Number(p.months[0]) || 0;
      if (g0 > 0 && v0) {
        const pctV = v0 / g0;
        S.bv = await PUT(`/budgets/${b.id}`, { inputs: { pctGpr: { ...((S.bv.budget.inputs || {}).pctGpr || {}), [p.gl]: Math.round(pctV * 1e6) / 1e6 } } });
        toastMsg(`${p.gl}: ${(pctV * 100).toFixed(3)}% of GPR from ${MONTHS[0]}'s ${money(v0)}; follows the GPR steps`);
        render();
        return;
      }
    }
    // a FLATLINE line, only the first month typed: the whole year goes flat at that amount (Kara 2026-11-23: "set an
    // amount in January and then its flat across every other month")
    if (firstOnly && (ln.driver.method === 'flatline' || (ln.driver.method === 'baseline' && ln.driver.shape === 'flat'))) {
      const v0 = Math.round((Number(p.months[0]) || 0) * 100) / 100;
      S.bv = await PUT(`/budgets/${b.id}/lines/${p.gl}`, { months: Array(12).fill(v0), driver: { method: 'flatline', per: 'month', amount: v0 } });
      toastMsg(`${p.gl}: ${money(v0)} every month (Flatline)`);
      render();
      return;
    }
    S.bv = await PUT(`/budgets/${b.id}/lines/${p.gl}`, { months: p.months });
    render();
  };
  const gridwrapEl = el.querySelector('.gridwrap');
  /* THE BAR STAYS (Troy 2026-11-30: "I would like undo button/headers locked when scrolling"): the title row with Undo,
     Recalc, More and Export sticks under the top bar; the grid and the side pane size themselves to the room under it */
  const bhead = el.querySelector('.bhead');
  if (bhead) document.documentElement.style.setProperty('--bhead-h', `${Math.ceil(bhead.getBoundingClientRect().height)}px`);
  el.querySelectorAll('td.m input').forEach((box) => {
    box.addEventListener('focus', () => {
      box.select();
      const gl = box.dataset.gl;
      if (S.pendingRow && S.pendingRow.gl !== gl && S.pendingRow.dirty) commitRow();
      if (!S.pendingRow || S.pendingRow.gl !== gl) {
        const line = S.bv.lines.find((l) => l.gl_code === gl);
        S.pendingRow = { gl, months: (line ? line.months : Array(12).fill(0)).slice(), dirty: false };
      }
    });
    box.addEventListener('input', () => {
      const p = S.pendingRow;
      if (!p || p.gl !== box.dataset.gl) return;
      p.months[Number(box.dataset.i)] = parseFloat(String(box.value).replace(/,/g, '')) || 0;
      p.dirty = true;
      liveT12Pct(p.gl, sumM(p.months));
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); commitRow(); } });
  });
  if (gridwrapEl) {
    gridwrapEl.addEventListener('focusout', (e) => {
      const t = e.target;
      if (!t || !t.matches || !t.matches('td.m input')) return;
      const to = e.relatedTarget;
      const sameRow = to && to.matches && to.matches('td.m input') && to.dataset.gl === t.dataset.gl;
      if (!sameRow) commitRow();
    });
    if (S.gridScroll) { gridwrapEl.scrollTop = S.gridScroll.top; gridwrapEl.scrollLeft = S.gridScroll.left; }
  }
  { const boxes = [...el.querySelectorAll('td.note textarea')];
    // the box grows to its note (CSS field-sizing; older browsers: measured once, all reads before all writes)
    const fit = (list) => { const hs = list.map((x) => x.scrollHeight); list.forEach((x, i) => { x.style.height = `${hs[i]}px`; }); };
    const sized = window.CSS && CSS.supports && CSS.supports('field-sizing', 'content');
    if (!sized) fit(boxes.filter((x) => x.value));
    boxes.forEach((box) => {
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); box.blur(); }          // Enter saves; Shift+Enter is a new line
        if (e.key === 'Escape') { box.value = box.defaultValue; box.blur(); }
      });
      if (!sized) box.addEventListener('input', () => { box.style.height = 'auto'; fit([box]); });
      box.addEventListener('change', async () => {
        S.bv = await PUT(`/budgets/${b.id}/lines/${box.dataset.gl}`, { note: box.value.replace(/\s*\n\s*/g, ' ').trim() });
      });
    }); }
  { const np = el.querySelector('#notes-paste'); if (np) np.addEventListener('click', (e) => { e.stopPropagation(); openNotesPaste(); }); }
  el.querySelectorAll('tr.vacpct input.vacm').forEach((box) => {
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); } });
    box.addEventListener('change', async () => {
      const i = Number(box.dataset.vm);
      const cur = [...(((S.bv.budget.inputs || {}).vacancyMonthPct) || Array(12).fill(null))];
      while (cur.length < 12) cur.push(null);
      const raw = String(box.value).replace(/[%\s]/g, '');
      if (raw === '') cur[i] = null;
      else { const v = parseFloat(raw); if (!Number.isFinite(v) || v < 0 || v > 100) { alert('Type a vacancy % between 0 and 100, or clear the box'); render(); return; } cur[i] = Math.round(v * 1000) / 100000; }
      pushUndo();
      try { S.bv = await PUT(`/budgets/${b.id}`, { inputs: { vacancyMonthPct: cur.some((v) => v != null) ? cur : null } }); render(); } catch (err) { alert(err.message); }
    });
  });
  /* Year-1 total editing: type a new annual total and the months rescale
     proportionally — the line's distribution flows backwards from the total. */
  el.querySelectorAll('td.ann input').forEach((box) => {
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); } });
    box.addEventListener('input', () => { const v = parseFloat(String(box.value).replace(/[$,]/g, '')); if (Number.isFinite(v)) liveT12Pct(box.dataset.ann, v); });
    box.addEventListener('change', async () => {
      const gl = box.dataset.ann;
      const target = parseFloat(String(box.value).replace(/[$,]/g, ''));
      if (!Number.isFinite(target)) { render(); return; }
      const line = S.bv.lines.find((l) => l.gl_code === gl);
      const old = line ? line.months.reduce((a, v) => a + v, 0) : 0;
      let months;
      if (Math.abs(old) > 0.005) {
        months = line.months.map((v) => Math.round((v * target / old) * 100) / 100);
      } else {
        months = Array(12).fill(Math.round((target / 12) * 100) / 100); // no shape to keep — spread flat
      }
      // penny-fix the largest month so the total is exact
      const drift = Math.round((target - months.reduce((a, v) => a + v, 0)) * 100) / 100;
      if (drift) {
        const bi = months.reduce((mi, v, i) => Math.abs(v) > Math.abs(months[mi]) ? i : mi, 0);
        months[bi] = Math.round((months[bi] + drift) * 100) / 100;
      }
      // a new total on an imported line (Troy 2026-12-04: "if I adjust the total from an import line, I dont want it to
      // show that it is hard coded"): the months move in the import's shape and stay the import's (importScale)
      if (line && line.override && line.driver && line.driver.imported && (line.driver.imported.months || []).length) {
        pushUndo();
        S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months, importScale: true });
        render();
        return;
      }
      // keep the underlying formula's identity: "TOTAL on a WAVG shape", not a bare manual
      const prev = line && line.driver && line.driver.method && line.driver.method !== 'manual' ? line.driver : null;
      const driver = { method: 'setTotal', total: target };
      if (prev) {
        driver.of = prev.method === 'setTotal' ? (prev.of || null) : prev.method;
        if (prev.srcName || prev.name) driver.srcName = prev.srcName || prev.name;
      }
      pushUndo();
      S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months, driver });
      render();
    });
  });
  el.querySelectorAll('[data-unlock]').forEach((btn) => btn.addEventListener('click', async () => {
    pushUndo();
    S.bv = await PUT(`/budgets/${b.id}/lines/${btn.dataset.unlock}`, { override: false });
    S.bv = await POST(`/budgets/${b.id}/recalc`);
    render();
  }));
  el.querySelectorAll('[data-tools]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    // a linked companion budget's lines come from its parent: the engine's formula menu would do nothing there
    if (S.bv && S.bv.linkedTo) return;
    openRowTools(b, btn.dataset.tools, btn);
  }));
  el.querySelectorAll('button[data-steps]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openGprSteps(b, btn); }));
  el.querySelectorAll('button[data-timing]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openTimingChip(b, btn.dataset.timing, btn); }));
  el.querySelectorAll('button[data-fitgl]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openFitChip(b, btn.dataset.fitgl, btn); }));
  el.querySelectorAll('button[data-paysrc]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openPaySrcChip(b, btn.dataset.paysrc, btn); }));
  el.querySelectorAll('button[data-impfill]').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const gl = btn.dataset.impfill;
    const fill = importFillOf((S.bv.lines || []).find((x) => x.gl_code === gl));
    if (!fill) return;
    try { pushUndo(); S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months: fill.months, importFill: true }); render(); } catch (err) { alert(err.message); }
  }));
  el.querySelectorAll('button[data-t12tog]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); const gl = btn.dataset.t12tog; setGlT12Basis(b, gl, t12OnPrior(gl) ? 'new' : 'prior'); }));
  el.querySelectorAll('button[data-multi]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openMultiParams(b, btn.dataset.multi, btn); }));
  // per-GL history: click the account name to unfold / fold its reference rows
  el.querySelectorAll('td.name[data-hist]').forEach((td) => td.addEventListener('click', (e) => {
    e.stopPropagation();
    const code = td.dataset.hist;
    if (S.histAll) { S.histAll = false; S.histOpenSet = new Set([code]); }
    else if (S.histOpenSet.has(code)) S.histOpenSet.delete(code); else S.histOpenSet.add(code);
    localStorage.setItem('bt-hist', JSON.stringify([...S.histOpenSet]));
    render();
  }));
  const payTieBtn = el.querySelector('#paytie-open');
  if (payTieBtn) payTieBtn.addEventListener('click', (e) => { e.stopPropagation(); const codes = Object.keys((S.bv.hist && S.bv.hist.payroll && S.bv.hist.payroll.cal) || {}); const allOpen = codes.every((c) => S.histOpenSet.has(c)); S.histAll = false; if (allOpen) codes.forEach((c) => S.histOpenSet.delete(c)); else codes.forEach((c) => S.histOpenSet.add(c)); localStorage.setItem('bt-hist', JSON.stringify([...S.histOpenSet])); render(); });
  el.querySelectorAll('[data-cocview]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); S.cocView = b.dataset.cocview; try { localStorage.setItem('bt-cocview', S.cocView); } catch (_) { /* private mode */ } render(); }));
  const sellerBtn = el.querySelector('#seller-rows');
  if (sellerBtn) sellerBtn.addEventListener('click', (e) => { e.stopPropagation(); S.sellerRows = !S.sellerRows; try { localStorage.setItem('bt-seller-rows', S.sellerRows ? '1' : ''); } catch (_) { /* private mode */ } render(); });
  const histAllBtn = el.querySelector('#hist-all');
  if (histAllBtn) histAllBtn.addEventListener('click', (e) => { e.stopPropagation(); S.histAll = !S.histAll; if (!S.histAll) { S.histOpenSet = new Set(); localStorage.setItem('bt-hist', '[]'); } render(); });
  // inline formula params: change → patch inputs → regenerate
  // Enter on an assumption box applies it and lands on the NEXT row's box (Troy 2026-11-09:
  // walk the column without reaching for the mouse); an unchanged value just moves on
  const focusFxpAfter = (gl) => {
    const boxes = [...document.querySelectorAll('input.fxp[data-fxp]')];
    const i = boxes.findIndex((x) => x.dataset.fxp === gl);
    const nx = i >= 0 ? boxes[i + 1] : null;
    if (nx) { nx.focus(); nx.select(); nx.scrollIntoView({ block: 'nearest' }); }
  };
  el.querySelectorAll('input.fxp').forEach((box) => {
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (box.value === box.defaultValue) { focusFxpAfter(box.dataset.fxp); return; }
      S.fxpNext = box.dataset.fxp;
      box.blur();   // fires change → PUT → render → focus the next box
    });
    box.addEventListener('change', async () => {
      const gl = box.dataset.fxp;
      const goNext = S.fxpNext === gl; S.fxpNext = null;
      const line = S.bv.lines.find((l) => l.gl_code === gl);
      const p = paramFor(gl, line, S.bv.budget.inputs || {});
      if (!p || p.multi || p.steps) return;
      if (String(box.value).trim() === '' && p.clear) { pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: p.clear() }); render(); if (goNext) focusFxpAfter(gl); return; }
      const v = parseFloat(String(box.value).replace(/[$,%\s]/g, ''));
      if (!Number.isFinite(v)) return;
      pushUndo();
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: p.patch(v) });
      render();
      if (goNext) focusFxpAfter(gl);
    });
  });
  // annual growth targets: typing saves the target; "tie" applies it
  // tie basis (Troy 2026-11-12): T12 targets in growthTargets, T3 targets in growthTargetsT3; the server turns a
  // T3 target into the same dollar subtotal. Only offered when the budget has a T3 annualized.
  const hasT3 = () => (S.bv.refs || []).some((r) => r.key === 'ann3');
  const tieBasis = () => ((S.bv.budget.inputs || {}).tieBasis === 't3' && hasT3() ? 't3' : 't12');
  const tmapKey = () => (tieBasis() === 't3' ? 'growthTargetsT3' : 'growthTargets');
  const tieGrowth = async (key, pct) => { pushUndo(); S.bv = await POST(`/budgets/${b.id}/tie-growth`, { pcode: key, pct, basis: tieBasis() }); render(); };
  el.querySelectorAll('.tie [data-tbasis]').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (btn.dataset.tbasis === tieBasis()) return;
    try { S.bv = await POST(`/budgets/${b.id}/tie-basis`, { basis: btn.dataset.tbasis }); render(); } catch (err) { alert(err.message); }
  }));
  el.querySelectorAll('.tie [data-gt]').forEach((box) => box.addEventListener('change', async () => {
    const mk = tmapKey();
    const gtNew = { ...((S.bv.budget.inputs || {})[mk] || {}) };
    const v = parseFloat(String(box.value).replace(/[%\s]/g, ''));
    if (Number.isFinite(v)) gtNew[box.dataset.gt] = v / 100; else delete gtNew[box.dataset.gt];
    // saved without recalculating: a target moves nothing until "tie"
    S.bv = await POST(`/budgets/${b.id}/targets`, { [mk]: gtNew }); render();
  }));
  el.querySelectorAll('.tie [data-untie]').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    pushUndo();
    try { S.bv = await POST(`/budgets/${b.id}/tie-growth`, { pcode: btn.dataset.untie, clear: true }); render(); } catch (err) { S.undo.stack.pop(); alert(err.message); }
  }));
  el.querySelectorAll('.tie [data-tie]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const key = btn.dataset.tie;
    const box = el.querySelector(`.tie [data-gt="${key}"]`);
    const v = box ? parseFloat(String(box.value).replace(/[%\s]/g, '')) : NaN;
    // a typed number wins; an empty box ties to the guidance number the button carries
    const pct = Number.isFinite(v) ? v / 100 : btn.dataset.pct != null && btn.dataset.pct !== '' ? Number(btn.dataset.pct) : null;
    if (key === 'rental' || key === 'income') {
      // the income totals: Troy picks what moves (never chosen for him)
      const last = ((S.bv.budget.inputs || {}).tieLevers || {})[key];
      popMenu(btn, `<div class="rm-head">Move which lever?</div>
        <button data-lv="vacancy" title="Scale the monthly vacancy % (shape kept); rental income moves almost dollar for dollar">Vacancy %${last === 'vacancy' ? ' (last used)' : ''}</button>
        <button data-lv="gpr" title="Solve the market-rent steps. Loss to lease follows GPR, so most of a market-rent change lands there and the target may be out of reach">GPR (market rent)${last === 'gpr' ? ' (last used)' : ''}</button>`, (menu) => {
        menu.querySelectorAll('[data-lv]').forEach((b2) => b2.addEventListener('click', async () => {
          pushUndo();
          try { S.bv = await POST(`/budgets/${b.id}/tie-growth`, { pcode: key, pct, lever: b2.dataset.lv, basis: tieBasis() }); render(); } catch (err) { S.undo.stack.pop(); alert(err.message); }
        }));
      });
      return;
    }
    tieGrowth(key, pct).catch((err) => alert(err.message));
  }));
  { const fb = el.querySelector('#fill-targets'); if (fb) fb.addEventListener('click', async (e) => {
    e.stopPropagation();
    const fill = guidanceFill(S.bv);
    if (!Object.keys(fill).length) return;
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/targets`, { growthTargets: { ...((S.bv.budget.inputs || {}).growthTargets || {}), ...fill } });
    render();
  }); }
  const tieAll = el.querySelector('#tie-all');
  if (tieAll) tieAll.addEventListener('click', async (e) => {
    e.stopPropagation();
    const basis = tieBasis();
    const gtAll = (S.bv.budget.inputs || {})[tmapKey()] || {};
    // categories, then the income totals (they move GPR), then OpEx, then NOI last
    const late = ['rental', 'income', 'opex', 'noi'];
    const order = [...Object.keys(gtAll).filter((k) => !late.includes(k)), ...late.filter((k) => gtAll[k] != null)];
    pushUndo();
    const lv = (S.bv.budget.inputs || {}).tieLevers || {};
    const skipped = order.filter((k) => (k === 'rental' || k === 'income') && !lv[k]);
    try { for (const k of order) if (gtAll[k] != null && !skipped.includes(k)) S.bv = await POST(`/budgets/${b.id}/tie-growth`, { pcode: k, pct: gtAll[k], basis, ...(lv[k] ? { lever: lv[k] } : {}) }); }
    catch (err) { alert(err.message); }
    if (skipped.length) alert(`Skipped ${skipped.map((k) => (k === 'rental' ? 'Total Rental Income' : 'Total Income')).join(' and ')}: tie it on its own once to pick the lever (vacancy % or GPR).`);
    render();
  });
  el.querySelectorAll('.tie .rb:not(.basis)').forEach((btn) => btn.addEventListener('click', async (e) => {
    if (btn.dataset.tie || btn.id === 'tie-all') return;
    if (btn.dataset.noi) { e.stopPropagation(); return openTieNoiMenu(b, btn); }
    if (btn.dataset.egi) { e.stopPropagation(); return openTieIncomeMenu(b, btn); }
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/rebalance`, { pcode: btn.dataset.p });
    render();
  }));
  el.querySelectorAll('.tie .rb.basis').forEach((btn) => btn.addEventListener('click', async () => {
    pushUndo();
    const p = btn.dataset.b;
    const cur = { ...((S.bv.budget.inputs || {}).catBasis || {}) };
    cur[p] = cur[p] === 'perUnit' ? 'uw' : 'perUnit';
    S.bv = await PUT(`/budgets/${b.id}`, { inputs: { catBasis: cur } });
    render();
  }));
}

function kpiCard(label, val, units) {
  return `<div class="kpi"><div class="lbl">${label}</div><div class="val ${val < 0 ? 'neg' : ''}">${money(val)}</div>
    <div class="sub">${units ? money(val / units) + ' /unit' : ''}</div></div>`;
}

/* client-side rollup for grid total rows (same ranges as shared/domain.ts) */
const RANGE_TOTALS = {
  5004: [4994, 5003], 5029: [5018, 5028], 5049: [5031, 5048], 5190: [5101, 5189],
  6170: [6101, 6169], 6370: [6301, 6369], 6399: [6374, 6398], 6470: [6401, 6469],
  6570: [6501, 6569], 6670: [6601, 6669], 6770: [6701, 6769], 6870: [6801, 6869],
  6970: [6901, 6969], 7070: [7001, 7069], 7315: [7300, 7314], 7500: [7321, 7499],
  8602: [8500, 8601], 8950: [8901, 8949],
};
function clientRollup(linesByGl) {
  const t = new Map();
  const z = () => Array(12).fill(0);
  const add = (a, b) => a.map((v, i) => v + b[i]);
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const sumRange = (lo, hi) => {
    let acc = z();
    for (const [gl, l] of linesByGl) {
      const n = parseInt(gl, 10);
      if (n >= lo && n <= hi) acc = add(acc, l.months);
    }
    return acc;
  };
  for (const [code, [lo, hi]] of Object.entries(RANGE_TOTALS)) t.set(code, sumRange(lo, hi));
  const g = (c) => t.get(String(c)) || z();
  t.set('5070', add(add(g(5004), g(5029)), g(5049)));
  t.set('5500', add(g(5070), g(5190)));
  t.set('7098', add(add(g(6770), g(6870)), add(g(6970), g(7070))));
  t.set('7099', [g(6170), g(6370), g(6399), g(6470), g(6570), g(6670), g(7098)].reduce(add, z()));
  t.set('7279', g(7099));
  t.set('7280', sub(g(5500), g(7279)));
  t.set('8200', sub(sub(g(7280), g(7315)), g(7500)));
  t.set('9000', sub(sub(g(8200), g(8602)), g(8950)));
  return t;
}

/* OVERALL % (Troy 2026-11-13: "I need a column that shows the overall percentage of whatever that line is compared to.
   The input should flow through to items that are not hard coded, but this column should measure overall. For example, I
   should be able to see that Vacancy overall is 2.7%, even though the input says 2%, due to hard codes and manual
   adjustments. For other lines, we want the % the box is tied to - for example, application fees would show a growth %
   instead of % of GPR"). What the line's year actually comes to on the basis its formula uses — every month as it now
   stands, hand-typed cells included. A ratio line shows its % of that basis; every other line its growth over the
   reference (T12, or UW for a plan-run acquisition). */
function overallOf(gl, l, linesByGl, totals, refA) {
  if (!l) return null;
  const Y = (g) => { const x = linesByGl.get(g); return x ? x.months.reduce((a, v) => a + (Number(v) || 0), 0) : 0; };
  const T = (c) => (totals.get(c) || []).reduce((a, v) => a + (Number(v) || 0), 0);
  const d = l.driver || {};
  const y = Y(gl);
  const ratio = (base, what) => (Math.abs(base) > 0.5 ? { v: Math.abs(y) / Math.abs(base), kind: 'ratio', what } : null);
  const coa = S.state.coa;
  const perUnit = (v) => { const u = Number((S.bv.budget.inputs || {}).units) || 0; return u ? { v: v / u, kind: 'unit', what: `${u} units` } : null; };
  const netRental = () => coa.filter((a) => a.kind === 'detail' && (a.pcode === '1' || a.pcode === 'loss' || a.pcode === '2' || ['5031', '5032', '5033', '5034'].includes(a.code))).reduce((x, a) => x + Y(a.code), 0);
  switch (d.method) {
    case 'vacancy': return ratio(Y('4994') + Y('4995') + Y('4996'), 'GPR + HAP');
    case 'ltl': return ratio(Y('4994'), 'GPR');
    case 'pctGpr': return d.of === 'net' ? ratio(netRental(), 'net rental') : d.of === 'netgpr' ? ratio(Y('4994') + Y('4995') + Y('4996') + Y('5003'), 'GPR less LTL') : ratio(Y('4994'), 'GPR');
    case 'collections': {
      const dq = (linesByGl.get('5035') || {}).months || Array(12).fill(0);
      return ratio(Math.abs(Number(d.startDq) || 0) + dq.slice(0, 11).reduce((a, v) => a + Math.abs(Number(v) || 0), 0), "the prior month's delinquency");
    }
    case 'badDebtRecovery': {
      const dq = (linesByGl.get('5035') || {}).months || Array(12).fill(0), pp = (linesByGl.get('5036') || {}).months || Array(12).fill(0);
      const D = (i) => (i < 0 ? Math.abs(Number(d.startDq) || 0) : Math.abs(Number(dq[i]) || 0)), P = (i) => (i < 0 ? Math.abs(Number(d.lastPpc) || 0) : Math.abs(Number(pp[i]) || 0));
      let u = 0; for (let i = 0; i < 12; i++) u += Math.max(0, D(i - 2) - P(i - 1));
      return ratio(u, 'what is still uncollected 60 days on');
    }
    case 'collectionFee': return ratio(Y('5110'), 'bad debt recovery');
    case 'mgmtPct': return ratio(T('5500'), 'total income');
    case 'burdenRatio': return ratio(BUDGET_WAGE_GLS.reduce((a, g) => a + Y(g), 0), 'wages');
    case 'recovery': {
      const src = coa.filter((a) => a.kind === 'detail' && a.pcode === '12').reduce((x, a) => x + Y(a.code), 0);
      return ratio(src, 'utility expense');
    }
    // per unit (Troy 2026-11-13: "per unit for others"): insurance and the corporate per-unit rates
    case 'corpRate': case 'perUnit': case 'perUnitComp': return perUnit(y);
    default: {
      if (gl === '6108') return perUnit(y);
      // RE taxes on the current accrual: growth over that year (Troy 2026-11-13)
      if (d.reTax && d.reTax.a) return { v: y / (d.reTax.a / 1.03) - 1, kind: 'growth', what: `the year-before bill estimate ($${money(d.reTax.a / 1.03)})` };
      if (d.accrual) return { v: y / (d.taxYear || d.accrual * 12) - 1, kind: 'growth', what: `this year's tax cost ($${money(d.taxYear || d.accrual * 12)})` };
      const ref = refA ? (refA.byGl[gl] || 0) : 0;
      if (!ref) return Math.abs(y) > 0.5 ? { v: null, kind: 'new', what: refA ? refA.label : 'the reference' } : null;
      return { v: y / ref - 1, kind: 'growth', what: refA.label, dollars: y - ref };
    }
  }
}
/* a subtotal's dominant comparable (Troy 2026-11-13: "Net DQ should show as % of GPR. Other sub categories and lines
   should take the dominant comparable and compare to that. % Growth for most lines, per unit for others, % of GPR for
   rental loss sub, etc"): concessions and rental loss as % of GPR, rehab / replacements per unit, every other subtotal
   as growth over the reference */
const OVERALL_TOTAL_GPR = new Set(['5029', '5049']);
const OVERALL_TOTAL_UNIT = new Set(['7070']);
function overallTotalOf(code, linesByGl, totals, refA) {
  const T = (c) => (totals.get(c) || []).reduce((a, v) => a + (Number(v) || 0), 0);
  const gpr = ((linesByGl.get('4994') || {}).months || []).reduce((a, v) => a + (Number(v) || 0), 0);
  const t = T(code);
  if (OVERALL_TOTAL_GPR.has(code)) return Math.abs(gpr) > 0.5 ? { v: Math.abs(t) / gpr, kind: 'ratio', what: 'GPR' } : null;
  if (OVERALL_TOTAL_UNIT.has(code)) { const u = Number((S.bv.budget.inputs || {}).units) || 0; return u ? { v: t / u, kind: 'unit', what: `${u} units` } : null; }
  const ref = refA ? (refA.totals[code] || 0) : 0;
  return ref ? { v: t / ref - 1, kind: 'growth', what: refA.label, dollars: t - ref } : null;
}
/* asDollars (Troy 2026-12-02: "when overall is showing the same % as a T12 change, have it show the dollar amount
   instead"): a growth over the same T12 the Δ% T12 column shows reads as the dollar change, the % in its title */
function overallCellHtml(o, l, asDollars) {
  if (!o) return '<td class="ref overall"></td>';
  if (o.kind === 'unit') return `<td class="ref overall ratio" title="$${money(o.v)} per unit for the year (${esc(o.what)})">$${money(o.v)}/u</td>`;
  const hard = l && l.override ? ' — hand-typed cells included' : '';
  if (o.kind === 'new') return `<td class="ref overall muted" title="Nothing in ${esc(o.what)} to grow from">new</td>`;
  if (o.kind === 'growth' && asDollars && o.dollars != null) return `<td class="ref overall${o.dollars < 0 ? ' neg' : ''}" title="${esc(`${o.dollars >= 0 ? '+' : '-'}$${money(Math.abs(o.dollars))} over ${o.what} (${o.v >= 0 ? '+' : ''}${(o.v * 100).toFixed(1)}%, as in Δ% T12)${hard}`)}">${o.dollars >= 0 ? '+' : '-'}$${money(Math.abs(o.dollars))}</td>`;
  if (o.kind === 'growth') return `<td class="ref overall${o.v < 0 ? ' neg' : ''}" title="Growth over ${esc(o.what)}: the year as it stands${hard}">${o.v >= 0 ? '+' : ''}${(o.v * 100).toFixed(1)}%</td>`;
  return `<td class="ref overall ratio" title="${(o.v * 100).toFixed(2)}% of ${esc(o.what)} over the year as it stands${hard}">${(o.v * 100).toFixed(2)}%</td>`;
}
function gridHtml(bv, totals) {
  const coa = S.state.coa;
  const linesByGl = new Map(bv.lines.map((l) => [l.gl_code, l]));
  const labels = bv.monthLabels || MONTHS;
  const hide = S.hiddenCols;
  const showM = (i) => !hide.has('m' + i);
  const monthIdx = Array.from({ length: 12 }, (_, i) => i).filter(showM);
  // annual: reference columns (T12 actuals, CY budget) beside the year total
  // a new acquisition (its year runs off the acquisition plan): the reference column is UW for the year, and no T3 —
  // a couple of months annualized "means nothing" there (Troy 2026-11-12)
  const acqOn = !!(bv.annual && bv.y1Plan && bv.y1Plan.on && (bv.refs || []).some((r) => r.key === 'uw'));
  const refA = bv.annual ? (bv.refs || []).find((r) => r.key === (acqOn ? 'uw' : 'actual')) : null;
  const refB = bv.annual ? (bv.refs || []).find((r) => r.key === 'budget') : null;
  const refT3 = bv.annual && !acqOn ? (bv.refs || []).find((r) => r.key === 'ann3') : null;   // last 3 actual months × 4, right after the T12
  const cols = { fx: !hide.has('fx'), annual: !hide.has('annual'), refpct: !!refA && !hide.has('refpct'), ref1: !!refA && !hide.has('ref1'), ref3: !!refT3 && !hide.has('ref3'), ref2: !!refB && !hide.has('ref2'), punit: !hide.has('punit'), note: !hide.has('note') };
  cols.overall = !hide.has('overall');
  /* TWO T12 GROWTH COLUMNS while the lines are split across two T12s (Troy 2026-12-02: "The 1st T12 column should be Nov
     T12, and the second should be Oct T12. The basis is now Nov T12 in the comparison, so it is the one that matters. Oct
     T12 is a reference point"): Δ% <shown> T12 first, then every line against the prior T12, whichever one it is on */
  const tb = bv.t12Basis || {};
  cols.refbasis = !!refA && !acqOn && !!tb.calc && !!tb.priorByGl && !hide.has('refbasis');
  const t12Mo = (ym) => { const m = String(ym || '').match(/^\d{4}-(\d{2})$/); return m ? MONTHS[Number(m[1]) - 1] : ''; };
  const shownT12 = cols.refbasis ? `${t12Mo(tb.used)} T12` : 'T12', priorT12 = `${t12Mo(tb.calc)} T12`;
  const basisTot = cols.refbasis ? clientRollup(new Map(Object.entries(tb.priorByGl).map(([g, v]) => [g, { gl_code: g, months: [Number(v) || 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }]))) : null;
  const nRef = (cols.overall ? 1 : 0) + (cols.refpct ? 1 : 0) + (cols.refbasis ? 1 : 0) + (cols.ref1 ? 1 : 0) + (cols.ref3 ? 1 : 0) + (cols.ref2 ? 1 : 0);
  const refBlank = '<td></td>'.repeat(nRef);   // the reference columns on rows that have no reference figure
  const span = 2 + (cols.fx ? 1 : 0) + monthIdx.length + (cols.annual ? 1 : 0) + nRef + (cols.punit ? 1 : 0) + (cols.note ? 1 : 0);
  const actIdx = new Set((bv.actualMonths || []).filter((a) => a.index >= 0).map((a) => a.index));   // months locked to posted actuals (declared BEFORE the header row uses it)
  // % OF GPR under the reference figure on loss to lease, concessions and rental-loss lines (Kara 2026-11-23: "Concessions
  // need to be able to see % of Net GPR for budget compared to T12 and 2026 budget" / "DQ, PPC, and Net DQ ... as a % of
  // GPR vs T12"): the line as a share of 4994 in that column, so the budget's own share (the Overall column) compares
  const coaPcode = new Map(coa.map((a) => [a.code, a.pcode]));
  const GPR_SHARE_PCODES = new Set(['loss', '2', '3']);
  const gprShare = (v, g, hap) => (Math.abs(g) > 0.5 && v ? `<span class="sumsub" title="% of ${hap ? 'GPR + HAP (4994 + 4995 + 4996, the vacancy base)' : 'GPR (4994)'} in this column">${(Math.abs(v) / Math.abs(g) * 100).toFixed(2)}%</span>` : '');
  // vacancy (5031) reads on GPR + HAP, its own base (Troy 2026-11-25); the other contra lines on 4994
  const gprOf = (byGl, code) => (byGl['4994'] || 0) + (code === '5031' ? (byGl['4995'] || 0) + (byGl['4996'] || 0) : 0);
  const refCell = (ref, code, kind) => {
    if (!ref) return '';
    const v = kind === 'total' ? ref.totals[code] : ref.byGl[code];
    const sub = kind === 'detail' && GPR_SHARE_PCODES.has(coaPcode.get(code)) ? gprShare(v, gprOf(ref.byGl, code), code === '5031') : '';
    return `<td class="ref ${v < 0 ? 'neg' : ''}">${v ? money(v) : ''}${sub}</td>`;
  };
  const budGpr = sumM(((linesByGl.get('4994') || {}).months) || []);
  const budGprHap = budGpr + sumM(((linesByGl.get('4995') || {}).months) || []) + sumM(((linesByGl.get('4996') || {}).months) || []);
  // blended increase over the T12 (Troy 2026-11-09): the line's year total vs its trailing-12,
  // right beside the total — so a hand-typed line shows what % it comes out to. The cell carries
  // its T12 so it can update live while a row is being typed (see the month / total handlers).
  const pctCell = (code, kind, ann, manual) => {
    const v = (kind === 'total' ? refA.totals[code] : refA.byGl[code]) || 0;
    return `<td class="ref t12pct${manual ? ' man' : ''}" ${kind === 'total' ? '' : `data-t12pct="${code}"`} data-t12="${v}" title="${kind === 'total' ? 'Subtotal' : 'Line'} total vs its trailing-12 actual of ${money(v)}${manual ? ' — this line is hand-adjusted' : ''}">${t12PctText(ann, v)}</td>`;
  };
  const basisCell = (code, kind, ann) => {
    const v = kind === 'total' ? ((basisTot.get(code) || [])[0] || 0) : (tb.priorByGl[code] || 0);
    return `<td class="ref t12pct" ${kind === 'total' ? '' : `data-basispct="${code}"`} data-t12="${v}" title="${esc(`${kind === 'total' ? 'Subtotal' : 'Line'} total vs the ${priorT12} (${tb.calcPeriod || ymLabel(tb.calc)}) of ${money(v)}: a reference point`)}">${t12PctText(ann, v)}</td>`;
  };
  const refCells = (code, kind, ann, manual) => `${cols.overall ? (kind === 'total' ? overallCellHtml(overallTotalOf(code, linesByGl, totals, refA), null, cols.refpct) : overallCellHtml(overallOf(code, linesByGl.get(code), linesByGl, totals, refA), linesByGl.get(code), cols.refpct)) : ''}${cols.refpct ? pctCell(code, kind, ann, manual) : ''}${cols.refbasis ? basisCell(code, kind, ann) : ''}${cols.ref1 ? refCell(refA, code, kind) : ''}${cols.ref3 ? refCell(refT3, code, kind) : ''}${cols.ref2 ? refCell(refB, code, kind) : ''}`;
  // per-GL history (Troy 2026-11-04): the prior trailing-12 and the current-year budget by
  // month, unfolded under a GL on click — reference rows, never part of the budget
  if (!S.histOpenSet) S.histOpenSet = new Set(JSON.parse(localStorage.getItem('bt-hist') || '[]'));
  const histFor = (code) => {
    const h = bv.hist; if (!h) return [];
    const out = [];
    for (const src of [h.t12, h.budget]) { if (src && src.cal[code] && src.cal[code].some((v) => v)) out.push({ label: src.label, period: src.period, months: src.cal[code] }); }
    // Seth's payroll template: shown on every payroll GL it carries, zeros included (a zero there is a statement too)
    if (h.payroll && h.payroll.cal[code]) out.push({ label: h.payroll.label, period: h.payroll.period, months: h.payroll.cal[code], tpl: true });
    return out;
  };
  // payroll tie-out: the tool's payroll lines vs the template sheet, by month and in total
  const payTie = (() => {
    const p = bv.hist && bv.hist.payroll; if (!p) return null;
    const tplM = Array(12).fill(0);
    for (const m of Object.values(p.cal)) for (let i = 0; i < 12; i++) tplM[i] += m[i] || 0;
    const budM = totals.get('6470') || Array(12).fill(0);
    return { tplM, budM, deltaM: budM.map((v, i) => v - tplM[i]), tpl: sumM(tplM), bud: sumM(budM) };
  })();
  const histOpen = (code) => S.histAll || S.histOpenSet.has(code);
  const rows = [];
  rows.push(`<tr><th class="l">GL</th><th class="l acct">Account</th>${cols.fx ? '<th>Fx</th>' : ''}${monthIdx.map((i) => `<th${actIdx.has(i) ? ' class="actcol" title="Locked to posted actuals — an edit here corrects the posted figure"' : ''}>${labels[i]}${actIdx.has(i) ? ' ✓' : ''}</th>`).join('')}${cols.annual ? `<th>${bv.annual ? bv.budget.year : 'Year 1'}</th>` : ''}${cols.overall ? `<th title="What each line comes to over the year as it stands, hand-typed cells included: a ratio line as its % of what its formula is tied to (vacancy of GPR, delinquency of net rental, collections of the prior month's delinquency, the fee of income, burden of wages…), every other line as its growth over ${acqOn ? 'UW' : 'the T12'}. Hover a cell for its basis.">Overall</th>` : ''}${cols.refpct ? `<th title="Blended increase: the ${bv.budget.year} total vs ${acqOn ? 'UW for the year (' + esc(refA.period) + ')' : 'the trailing-12 actual (' + esc(refA.period) + ')'}">Δ% ${acqOn ? 'UW' : shownT12}</th>` : ''}${cols.refbasis ? `<th title="Each line's total vs the ${priorT12} (${esc(tb.calcPeriod || ymLabel(tb.calc))}), whichever T12 the line is figured from: a reference point. The ${shownT12} is the comparison.">Δ% ${priorT12}</th>` : ''}${cols.ref1 ? `<th title="${esc(refA.period)}">${acqOn ? 'UW' : shownT12}</th>` : ''}${cols.ref3 ? `<th title="T3 annualized — ${esc(refT3.period)}">T3 ann</th>` : ''}${cols.ref2 ? `<th title="${esc(refB.period)}">${esc(refB.label.replace(/^budget /i, 'Bud ').replace(/ budget$/i, ' bud'))}</th>` : ''}${cols.punit ? '<th>$/Unit</th>' : ''}${cols.note ? '<th class="l">Note <button class="rb" id="notes-paste" title="Paste or choose a breakdown by GL (GL, line, amount, what\'s in it; a property column fills every site) to write line notes. Notes only, no amount changes; a line that already has a different note is shown to you first.">⤓ Paste</button></th>' : ''}</tr>`);
  const units = Number(bv.budget.inputs?.units) || 1;
  const GRAND = new Set(['5500', '7279', '7280', '8200', '9000']);
  // condensed (collapsed) sections — locked via localStorage across renders
  if (!S.gridCollapsed) S.gridCollapsed = new Set(JSON.parse(localStorage.getItem('bt-collapse') || '[]'));
  let secCollapsed = false;
  for (const a of coa) {
    if (!a.active) {
      // an inactive GL may only vanish when it carries NOTHING — a hidden row
      // with dollars would inflate totals invisibly (recalc zeroes it)
      const l0 = linesByGl.get(a.code);
      if (!(l0 && l0.months.some((v) => v))) continue;
    }
    // special projects: ALWAYS visible (even at zero — they're entered manually
    // per site) and every cell orange so the section reads as "fill me in"
    const sp = a.section === 'special_projects';
    if (a.kind === 'header') {
      secCollapsed = S.gridCollapsed.has(a.code);
      rows.push(`<tr class="header${sp ? ' sp' : ''}" data-sec="${a.code}" style="cursor:pointer" title="Click to condense / expand this section — stays condensed until you reopen it">
        <td class="code">${a.code}</td><td class="name secname" colspan="${span - 1}"><div class="secstick">${secCollapsed ? '▸' : '▾'} ${esc(a.name)}${secCollapsed ? ' <span class="badge">condensed — totals still shown</span>' : ''}${secPctBoxHtml(bv, a, linesByGl)}${secT12Html(bv, a, linesByGl)}</div></td></tr>`);
      continue;
    }
    if (a.kind === 'total') {
      const m = totals.get(a.code) || Array(12).fill(0);
      const ann = sumM(m);
      if (!S.showZero && !ann && !m.some((v) => v) && !sp) continue;
      rows.push(`<tr class="total ${GRAND.has(a.code) ? 'grand' : ''}${sp ? ' sp' : ''}"><td class="code">${a.code}</td><td class="name">${esc(a.name)}</td>
        ${cols.fx ? '<td></td>' : ''}
        ${monthIdx.map((i) => `<td class="${m[i] < 0 ? 'neg' : ''}">${money(m[i])}</td>`).join('')}
        ${cols.annual ? `<td class="${ann < 0 ? 'neg' : ''}"><b>${money(ann)}</b></td>` : ''}
        ${refCells(a.code, 'total', ann, false)}
        ${cols.punit ? `<td>${money(ann / units)}</td>` : ''}
        ${cols.note ? '<td></td>' : ''}</tr>`);
      /* RETURNS UNDER NOI (Troy 2026-11-13: "Under NOI line, I need to be able to see what returns we are making per
         quarter or month (Annualized accordingly). Line should be distinct"): cash-on-cash, annualized — each month
         (NOI − interest − principal) × 12 ÷ capital, each quarter × 4, the year as is. Live with every edit. */
      // under TOTAL INTEREST EXPENSE (Troy 2026-11-13: "move cash on cash to below interest expense / total interest
      // expense"); under NOI when the budget carries no interest (that subtotal row is not drawn)
      const intAny = (totals.get('7315') || []).some((v) => v);
      if (a.code === '7315' || (a.code === '7280' && !intAny)) {
        const cap = Number(bv.returnsCapital && bv.returnsCapital.capital) || 0;
        const intM = totals.get('7315') || Array(12).fill(0);
        const m = totals.get('7280') || Array(12).fill(0);   // NOI, whichever row this sits under
        const prinM = Array(12).fill(0);
        for (const l of bv.lines || []) { const n = Number(l.gl_code); if (n >= 3080 && n <= 3091) l.months.forEach((v, i) => { prinM[i] += Math.abs(v || 0); }); }
        // a companion's NOI counted in cash on cash (TPNDC on TPND), a twelfth a month
        const coNoi = Number((bv.companionNoi || {}).amount) || 0;
        const cf = m.map((v, i) => (v || 0) - (intM[i] || 0) - prinM[i] + coNoi / 12);
        const cfY = sumM(cf);
        const pct = (v) => `${(v * 100).toFixed(2)}%`;
        const byQ = S.cocView === 'q';
        const toggle = `<span class="cocview">${['m', 'q'].map((k) => `<button class="rb${(byQ ? 'q' : 'm') === k ? ' on' : ''}" data-cocview="${k}" title="${k === 'm' ? 'By month: each month × 12' : 'By quarter: each quarter × 4'}">${k === 'm' ? 'mo' : 'qtr'}</button>`).join('')}</span>`;
        const capTxt = cap ? `$${money(cap)} capital${bv.returnsCapital.from === 'uw' ? ' (UW capital to close)' : ''}${coNoi ? `; includes ${String(bv.companionNoi.to || 'companion').toUpperCase()} NOI $${money(coNoi)}/yr${bv.companionNoi.from === 't12' ? ' (its T12)' : ''}` : ''}` : '';
        const cells = !cap ? `<td colspan="${monthIdx.length}" class="l muted">no capital on file — set Capital under Assumptions</td>`
          : byQ ? [0, 1, 2, 3].map((q) => {
            const vis = monthIdx.filter((i) => Math.floor(i / 3) === q).length;
            if (!vis) return '';
            const qcf = cf[q * 3] + cf[q * 3 + 1] + cf[q * 3 + 2];
            return `<td colspan="${vis}" class="${qcf < 0 ? 'neg' : ''}" title="Q${q + 1}: cash flow $${money(qcf)} × 4 ÷ ${capTxt}">${pct((qcf * 4) / cap)}</td>`;
          }).join('')
          : monthIdx.map((i) => `<td class="${cf[i] < 0 ? 'neg' : ''}" title="${labels[i]}: NOI $${money(m[i])} − interest $${money(intM[i] || 0)} − principal $${money(prinM[i])} = $${money(cf[i])} × 12 ÷ ${capTxt}">${pct((cf[i] * 12) / cap)}</td>`).join('');
        rows.push(`<tr class="returns" title="Cash-on-cash return, annualized: (NOI − interest − principal) ÷ capital. Months × 12, quarters × 4; the year column is the year itself.${cap ? ' ' + capTxt + '.' : ''}">
          <td class="code">CoC</td><td class="name" title="Cash-on-cash return, annualized">CASH-ON-CASH (annualized)${cols.fx ? '' : ' ' + toggle}</td>${cols.fx ? `<td>${toggle}</td>` : ''}
          ${cells}
          ${cols.annual ? `<td class="${cfY < 0 ? 'neg' : ''}"><b>${cap ? pct(cfY / cap) : ''}</b></td>` : ''}${refBlank}${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
        /* PRIOR-YEAR DISTRIBUTIONS BY QUARTER (Troy 2026-11-19: "add prior year returns distributed per quarter below the
           cash on cash line"): the template's DistHist, the 12 months before the budget starts, each distribution in the
           budget quarter its date falls in, at its annualized % as recorded. Specials are named on hover, not in the quarters. */
        const dh = ((bv.template && bv.template.distHist) || []).filter((x) => x && /^\d{4}-\d{2}/.test(String(x.date)));
        const startAbs = Number(bv.budget.year) * 12 + (((bv.budget.inputs || {}).startMonth || 1) - 1);
        const inWin = dh.map((x) => ({ ...x, idx: Number(String(x.date).slice(0, 4)) * 12 + Number(String(x.date).slice(5, 7)) - 1 - (startAbs - 12) })).filter((x) => x.idx >= 0 && x.idx < 12);
        const qd = inWin.filter((x) => /quarter/i.test(String(x.type)));
        const sp = inWin.filter((x) => !/quarter/i.test(String(x.type)));
        if (qd.length || sp.length) {
          const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          const when = (x) => `${MON[Number(String(x.date).slice(5, 7)) - 1]} ${String(x.date).slice(0, 4)}`;
          const q4 = [0, 1, 2, 3].map((q) => qd.filter((x) => Math.floor(x.idx / 3) === q));
          const dCells = [0, 1, 2, 3].map((q) => {
            const vis = monthIdx.filter((i) => Math.floor(i / 3) === q).length;
            if (!vis) return '';
            const xs = q4[q];
            if (!xs.length) return `<td colspan="${vis}" class="muted" title="No quarterly distribution dated in this quarter a year earlier">—</td>`;
            const p = xs.reduce((a, x) => a + (Number(x.pct) || 0), 0), amt = xs.reduce((a, x) => a + (Number(x.amount) || 0), 0);
            return `<td colspan="${vis}" title="${esc(xs.map((x) => `${when(x)}: $${money(x.amount)} (${pct(Number(x.pct) || 0)} annualized)`).join(' · '))}${xs.length > 1 ? ` · together $${money(amt)}` : ''}">${pct(p)}</td>`;
          }).join('');
          const totQ = qd.reduce((a, x) => a + (Number(x.amount) || 0), 0);
          const spTxt = sp.length ? `Special distributions (not in the quarters): ${sp.map((x) => `${when(x)} $${money(x.amount)}`).join(', ')}` : '';
          const yr = cap ? totQ / cap : null;
          rows.push(`<tr class="returns dist" title="Distributions paid in the 12 months before the budget starts (the Yardi template's distribution history), each in the quarter it was paid, at its annualized %.${spTxt ? ' ' + spTxt + '.' : ''}">
            <td class="code"></td><td class="name" title="Prior-year distributions by quarter, annualized">${((bv.budget.inputs || {}).startMonth || 1) > 1 ? 'PY' : Number(bv.budget.year) - 1} DISTRIBUTIONS${sp.length ? ` <span class="muted" title="${esc(spTxt)}">+ ${sp.length} special</span>` : ''}</td>${cols.fx ? '<td></td>' : ''}
            ${dCells}
            ${cols.annual ? `<td title="${esc(`Quarterly distributions $${money(totQ)}${cap ? ` ÷ $${money(cap)} capital` : ''}${spTxt ? ` · ${spTxt}` : ''}`)}"><b>${yr != null ? pct(yr) : ''}</b></td>` : ''}${refBlank}${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
        }
      }
      // the seller T12 by UW category under the subtotal it belongs to (a new acquisition)
      const sellerAt = SELLER_AT[a.code];
      const sh = bv.hist && bv.hist.seller;
      if (S.sellerRows && sellerAt && sh) {
        const ps = sellerAt.filter((p) => sh.byPcode[p]);
        if (ps.length) {
          const sm = Array(12).fill(0);
          for (const p of ps) for (let i = 0; i < 12; i++) sm[i] += Number(sh.byPcode[p][i]) || 0;
          const st = sumM(sm);
          rows.push(`<tr class="hist seller" title="${esc(sh.label)}${sh.period ? ' ' + esc(sh.period) : ''}: the seller's own months for UW ${ps.map((p) => 'cat ' + p + ' ' + (PCODE_NAMES[p] || '')).join(' + ')}, as the seller posted them (before Monarch owned it). Reference only.">
            <td class="code"></td><td class="name"><span class="histtag">seller</span>${esc(sh.label)} · ${ps.map((p) => PCODE_NAMES[p] || 'cat ' + p).join(' + ')} <span class="muted">${esc(sh.period || '')}</span></td>
            ${cols.fx ? '<td></td>' : ''}${monthIdx.map((i) => `<td class="${sm[i] < 0 ? 'neg' : ''}">${money(sm[i])}</td>`).join('')}
            ${cols.annual ? `<td class="${st < 0 ? 'neg' : ''}">${money(st)}</td>` : ''}${refBlank}${cols.punit ? `<td>${money(st / units)}</td>` : ''}${cols.note ? '<td></td>' : ''}</tr>`);
          if (st) rows.push(`<tr class="dist seller"><td class="code"></td><td class="name"><span class="histtag">seller</span>% of the seller's year</td>
            ${cols.fx ? '<td></td>' : ''}${monthIdx.map((i) => `<td>${((sm[i] / st) * 100).toFixed(1)}%</td>`).join('')}
            ${cols.annual ? '<td>100%</td>' : ''}${refBlank}${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
        }
      }
      if (a.code === '6470' && payTie) {
        const d = payTie.bud - payTie.tpl;
        rows.push(`<tr class="hist paytie" title="Seth's Payroll Budget Workbook sheet for this property — reference only, never part of the budget">
          <td class="code"></td><td class="name"><span class="histtag">reference</span>${esc(bv.hist.payroll.label)} <span class="muted">${esc(bv.hist.payroll.period)}</span></td>
          ${cols.fx ? '<td></td>' : ''}${monthIdx.map((i) => `<td>${money(payTie.tplM[i])}</td>`).join('')}
          ${cols.annual ? `<td>${money(payTie.tpl)}</td>` : ''}${refBlank}${cols.punit ? `<td>${money(payTie.tpl / units)}</td>` : ''}${cols.note ? '<td></td>' : ''}</tr>`);
        rows.push(`<tr class="hist paytie delta" title="Budget minus the payroll template, by month">
          <td class="code"></td><td class="name"><span class="histtag">Δ</span>budget − template <span class="muted">${payTie.tpl ? `${d >= 0 ? '+' : ''}${((d / Math.abs(payTie.tpl)) * 100).toFixed(1)}%` : ''}</span></td>
          ${cols.fx ? '<td></td>' : ''}${monthIdx.map((i) => `<td class="${payTie.deltaM[i] < 0 ? 'neg' : ''}">${money(payTie.deltaM[i])}</td>`).join('')}
          ${cols.annual ? `<td class="${d < 0 ? 'neg' : ''}"><b>${money(d)}</b></td>` : ''}${refBlank}${cols.punit ? `<td>${money(d / units)}</td>` : ''}${cols.note ? '<td></td>' : ''}</tr>`);
      }
      if (S.showDist && ann) {
        rows.push(`<tr class="dist"><td class="code"></td><td class="name">% of ${bv.annual ? bv.budget.year : 'Year 1'}</td>
          ${cols.fx ? '<td></td>' : ''}
          ${monthIdx.map((i) => `<td>${((m[i] / ann) * 100).toFixed(1)}%</td>`).join('')}
          ${cols.annual ? '<td>100%</td>' : ''}${refBlank}${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
      }
      // the same share of the year by QUARTER: one cell across each quarter's visible months
      // (the % is always the whole quarter's, hidden months included)
      if (S.showQDist && ann) {
        const calYear = labels === MONTHS || /^Jan/i.test(labels[0]);
        // NOI (annual): each quarter's share is a box — type the share it should carry, then "shift…"
        const noiQ = a.code === '7280' && bv.annual;
        const qsT = noiQ ? (((bv.budget.inputs || {}).qShift || {}).targets || []) : [];
        rows.push(`<tr class="dist qdist${noiQ ? ' qshift' : ''}"><td class="code"></td><td class="name">% of ${bv.annual ? bv.budget.year : 'Year 1'} by quarter${noiQ ? ` <button class="rb" id="qs-open" title="Move NOI share between quarters on the lines you pick; the year's NOI stays the same">${(bv.budget.inputs || {}).qShift ? 'shift ✓…' : 'shift…'}</button>` : ''}</td>
          ${cols.fx ? '<td></td>' : ''}
          ${[0, 1, 2, 3].map((q) => {
            const vis = monthIdx.filter((i) => Math.floor(i / 3) === q).length;
            if (!vis) return '';
            const qs = m[q * 3] + m[q * 3 + 1] + m[q * 3 + 2];
            const nm = calYear ? `Q${q + 1}` : `${labels[q * 3]}–${labels[q * 3 + 2]}`;
            if (noiQ) return `<td colspan="${vis}" class="q" title="${nm}: ${money(qs)} of ${money(ann)}. Type the share of the year's NOI this quarter should carry (blank = absorbs the rest), then shift…">${nm} · <input class="qs-in" data-qs="${q}" value="${qsT[q] != null ? +(qsT[q] * 100).toFixed(2) : ''}" placeholder="${((qs / ann) * 100).toFixed(1)}">%</td>`;
            return `<td colspan="${vis}" class="q" title="${nm}: ${money(qs)} of ${money(ann)}">${nm} · ${((qs / ann) * 100).toFixed(1)}%</td>`;
          }).join('')}
          ${cols.annual ? '<td>100%</td>' : ''}${refBlank}${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
      }
      continue;
    }
    if (secCollapsed) continue;   // condensed section: detail rows hidden, totals stay
    const l = linesByGl.get(a.code);
    const m = l ? l.months : Array(12).fill(0);
    const ann = sumM(m);
    // annual: a GL with history (T12 / CY budget) but no budget stays visible — that's a decision to see
    const hasRef = (refA && refA.byGl[a.code]) || (refB && refB.byGl[a.code]) || (bv.hist && bv.hist.payroll && bv.hist.payroll.cal[a.code]);   // a payroll-template row (even a 0) keeps the GL visible
    const isZero = !ann && !m.some((v) => v) && !(l && l.note) && !hasRef;
    // principal (3080 / 3090) stays visible on an annual budget while interest is budgeted: the Yardi upload carries
    // it, and a $0 row hidden here went to Yardi as $0 unnoticed (Kara 2026-11-24)
    const principalRow = bv.annual && a.section === 'principal' && sumM(((linesByGl.get('7300') || {}).months) || []) !== 0;
    if (isZero && !S.showZero && !sp && !principalRow) continue;
    const isDropped = !!(l && l.driver && (l.driver.method === 'dropped' || l.driver.small));   // a small-T12 pick shows its chip at $0 too
    const dm = drvMeta(l && (ann || l.override || isDropped) ? l : null);
    // hard-coded CELLS: the months typed by hand when the line recorded them; every non-zero month when a tool
    // rewrote the whole line (typed total, Smooth, import) or the line was fixed before cells were recorded
    // (a smoothed line is NOT hard-coded: its formula still drives it, only typed cells on it are marked)
    const hardSet = l && l.override ? (Array.isArray((l.driver || {}).hard) ? new Set(l.driver.hard) : (l.driver || {}).smooth || (l.driver || {}).method === 'smooth' ? new Set() : 'all') : null;
    const isHard = (i) => !!hardSet && (hardSet === 'all' ? !!m[i] : hardSet.has(i));
    const hard = hardSet === 'all';
    const impSet = l && l.override && l.driver && l.driver.imported ? new Set(l.driver.imported.months || []) : null;
    const isImp = (i) => !!impSet && impSet.has(i) && isHard(i) && !actIdx.has(i);
    const impTip = (i) => `Imported: set by ${(l.driver.imported.file) || 'a workbook'}${l.driver.imported.by ? `, accepted by ${l.driver.imported.by}` : ''}${l.driver.imported.at ? ` on ${new Date(l.driver.imported.at).toLocaleDateString()}` : ''}. Type over it to make it your own number; 🔓 in the row tools puts the line back on its formula.`;
    // LOCKED VACANCY MONTHS (Troy 2026-11-25: "notate w formatting & maybe a lock icon for hard coded vacancy amounts"):
    // on 5031 a month typed as a % of GPR (the row under the line: inputs.vacancyMonthPct, the same boxes that row
    // shows bold, so the two rows always agree) or typed as dollars is hard-coded, so the cell carries the hard look plus
    // a lock badge; the hover says which and how to release it
    const vacTyped = a.code === '5031' && l ? (((bv.budget || {}).inputs || {}).vacancyMonthPct || (l.driver && l.driver.vacMonths) || null) : null;
    const vacLock = (i) => a.code === '5031' && !!l && !actIdx.has(i) && ((vacTyped && vacTyped[i] != null) || isHard(i));
    const vacLockTip = (i) => (vacTyped && vacTyped[i] != null
      ? `Locked: vacancy typed at ${(Math.abs(vacTyped[i]) * 100).toFixed(2)}% of GPR for ${labels[i] || MONTHS[i]} (the % row under this line). The formula, the T12 fit and the acquisition plan do not touch it; clear that % box to put the month back on the formula.`
      : 'Locked: this vacancy amount was typed by hand. Formulas do not touch it; 🔓 in the row tools puts the line back on its formula.');
    // cells set by the ND 2027 Budget Review: bold teal, hover = the review row(s) behind the number. A cell typed
    // over later is hand-typed (magenta) instead.
    // a CONTRACT line filed from the review: its contracts carry the row and the months they bill
    const revFromContracts = (d) => {
      const cells = {}, rows = {};
      (d.items || []).forEach((x, k) => {
        // a review contract keeps its row; a contract typed under Contracts & known costs gets one of its own
        const id = x.review ? x.review.rowId : `contract ${k + 1}`;
        rows[id] = x.review || { item: x.vendor || 'contract', action: 'contract', firmness: x.kind || '', byMonth: x.byMonth, contract: true };
        if (x.review && x.byMonth) rows[id] = { ...rows[id], byMonth: x.byMonth };
        for (const i of x.months || []) (cells[i] = cells[i] || []).includes(id) || cells[i].push(id);
      });
      return Object.keys(rows).length ? { cells, rows, pct: d.pct || 0, contracts: true, file: ((d.items || []).find((x) => x.review && x.review.file) || {}).review?.file } : null;
    };
    const rev = l && l.driver && l.driver.method === 'review' ? (l.driver.rev || {}) : l && l.driver && l.driver.method === 'contract' ? revFromContracts(l.driver) : null;
    const revAt = (i) => (rev && rev.cells && rev.cells[i] && !isHard(i) ? rev.cells[i] : null);
    const revTip = (i) => {
      const parts = revAt(i).map((id) => {
        const r = (rev.rows || {})[id] || {};
        const amt = Array.isArray(r.byMonth) && r.byMonth[i] ? ` $${money(r.byMonth[i])}` : '';
        if (r.contract) return `${r.item}${amt}${r.firmness ? ` (${r.firmness})` : ''}`;
        return `${id} · ${r.action || ''} · ${r.item || ''}${amt}\n${r.firmness || ''}${r.basis ? ` — ${r.basis}` : ''}${r.source ? `\nSource: ${r.source}${r.contractsRow ? ` (Contracts row ${r.contractsRow})` : ''}` : ''}`;
      });
      const up = rev.pct ? `\n+ ${(rev.pct * 100).toFixed(2)}% over contract cost` : '';
      const fromRev = Object.values(rev.rows || {}).some((r) => !r.contract);
      return parts.join(rev.contracts ? '\n' : '\n\n') + up + (fromRev ? `\n\nND 2027 Budget Review${rev.file ? ` · ${rev.file}` : ''}` : rev.contracts ? '\n\nContracts & known costs' : '');
    };
    const prm = cols.fx && l && !l.override ? paramFor(a.code, l, bv.budget.inputs || {}) : null;
    // seller-derived lines get a non-accrual flag when the billing looks bad
    const smell = sellerDerived(l) ? billingSmell(m) : null;
    const trCls = [sp ? 'sp' : '', smell ? 'badbills' : ''].filter(Boolean).join(' ');
    rows.push(`<tr${trCls ? ` class="${trCls}"` : ''}>
      <td class="code">${a.code}</td>
      <td class="name${histFor(a.code).length ? ' hashist' : ''}" ${histFor(a.code).length ? `data-hist="${a.code}"` : ''} title="${esc(a.name)} ${a.pcode ? '· cat ' + a.pcode : ''}${histFor(a.code).length ? ' — click for the prior T12 / CY budget by month' : ''}">${histFor(a.code).length ? `<span class="hx">${histOpen(a.code) ? '▾' : '▸'}</span>` : ''}${esc(a.name)}${smell ? ` <span class="warnflag" title="Seller billing looks NON-ACCRUAL: ${esc(smell.join('; '))}. Likely bad bills — review, or smooth via WAVG / flat / Minot seasonal.">⚠</span>` : ''}${a.active === false ? ' <span class="badge" title="Deactivated GL still carrying dollars — Recalc zeroes it">inactive — recalc to zero</span>' : ''}${l && l.override ? ` <button class="rb" data-unlock="${a.code}" title="Clear manual override">🔓</button>` : ''}</td>
      ${cols.fx ? `<td style="white-space:nowrap"><button class="drv drv-has ${dm.cls}" data-tools="${a.code}" title="${esc(dm.label)}${S.bv && S.bv.linkedTo ? '' : " — click for this line's formula options"}">${dm.tag}<span class="drv-more" aria-hidden="true">▾</span></button>${drvExtraHtml({ extra: (dm.extra || []).filter((x) => !x.fit) })}${fitChipHtml(a.code, l)}${l && l.round ? `<span class="rnd" title="Standing MROUND to $${l.round} — re-applies on regeneration">≈${l.round}</span>` : ''}${prm ? (prm.steps ? `<button class="fxp fxp-steps" data-steps="${a.code}" title="${esc(prm.label)} — click to place increases in specific months">${esc(prm.value)}</button>` : prm.multi ? `<button class="fxp fxp-steps" data-multi="${a.code}" title="${esc(prm.title || '')} — click to edit every input">${esc(prm.summary)}</button>` : `<input class="fxp" data-fxp="${a.code}" value="${prm.value}" title="${esc(prm.label)} — Enter applies & regenerates">${/%/.test(prm.label) ? '<span class="fxu" title="percent">%</span>' : ''}`) : ''}</td>` : ''}
      ${monthIdx.map((i) => `<td class="m ${actIdx.has(i) ? 'drv-act' : sp ? '' : dm.cls}${(isHard(i) || vacLock(i)) && !actIdx.has(i) ? ' hard' : ''}${isImp(i) ? ' imp' : ''}${vacLock(i) ? ' vlock' : ''}${revAt(i) && !actIdx.has(i) ? ' rev' : ''}"${vacLock(i) ? ` title="${esc(vacLockTip(i))}"` : isImp(i) ? ` title="${esc(impTip(i))}"` : isHard(i) && !actIdx.has(i) ? ' title="Hard-coded: this cell was typed or fixed by hand. 🔓 in the row tools puts the line back on its formula."' : revAt(i) && !actIdx.has(i) ? ` title="${esc(revTip(i))}"` : ''}><input data-gl="${a.code}" data-i="${i}" value="${m[i] ? money(Math.round(m[i]) || 0) : ''}"></td>`).join('')}
      ${cols.annual ? `<td class="ann ${ann < 0 ? 'neg' : ''}${hard && ann ? ' hard' : ''}"><input data-ann="${a.code}" value="${ann ? money(Math.round(ann) || 0) : ''}" title="${bv.annual ? bv.budget.year : 'Year 1'} total — type a new total and the months rescale proportionally (distribution kept)">${bv.annual && GPR_SHARE_PCODES.has(a.pcode) ? (a.code === '5031' ? gprShare(ann, budGprHap, true) : gprShare(ann, budGpr)) : ''}</td>` : ''}
      ${refCells(a.code, 'detail', ann, !!(l && l.override))}
      ${cols.punit ? `<td>${ann ? money(ann / units) : ''}</td>` : ''}
      ${cols.note ? `<td class="note"><textarea data-gl="${a.code}" rows="1" placeholder="note" spellcheck="false">${esc(l ? l.note : '')}</textarea></td>` : ''}
    </tr>`);
    if (histOpen(a.code)) for (const h of histFor(a.code)) {
      const hs = sumM(h.months);
      rows.push(`<tr class="hist" data-histrow="${a.code}" title="Reference only — ${esc(h.label)}${h.period ? ` (${esc(h.period)})` : ''} — not part of the ${bv.budget.year} budget">
        <td class="code"></td><td class="name"><span class="histtag">reference</span>${esc(h.label)}${h.period ? ` <span class="muted">${esc(h.period)}</span>` : ''}</td>
        ${cols.fx ? '<td></td>' : ''}
        ${monthIdx.map((i) => `<td class="${h.months[i] < 0 ? 'neg' : ''}">${h.months[i] ? money(h.months[i]) : ''}</td>`).join('')}
        ${cols.annual ? `<td class="${hs < 0 ? 'neg' : ''}">${money(hs)}</td>` : ''}${refBlank}
        ${cols.punit ? `<td>${money(hs / units)}</td>` : ''}${cols.note ? '<td></td>' : ''}</tr>`);
    }
    // VACANCY % OF GPR, a box per month (Troy 2026-11-16: "I would like an option to input a % for any given month, and
    // have it override the formula"): shows each month's vacancy ÷ GPR; a typed % (bold) overrides the formula for that
    // month only (inputs.vacancyMonthPct); clearing the box puts the month back on the formula
    if (a.code === '5031' && bv.annual && linesByGl.get('5031')) {
      const vm = (linesByGl.get('5031') || {}).months || [];
      const gm = Array(12).fill(0);
      for (const l of bv.lines) { const ac = (S.state.coa || []).find((x) => x.code === l.gl_code); if (ac && ac.pcode === '1') l.months.forEach((v, i) => { gm[i] += Number(v) || 0; }); }
      const typedV = (bv.budget.inputs || {}).vacancyMonthPct || [];
      const pv = (i) => (gm[i] ? Math.abs(vm[i] || 0) / gm[i] : 0);
      const yr = gm.reduce((x, v) => x + v, 0), vy = vm.reduce((x, v) => x + Math.abs(v || 0), 0);
      rows.push(`<tr class="vacpct" title="Vacancy as a % of GPR (4994 + HAP) each month. Type a % in a month to set that month's vacancy to it — it overrides the formula, the T12 fit and the acquisition plan for that month only (bold). Clear the box to put the month back on the formula.">
        <td class="code"></td><td class="name">VACANCY % OF GPR <span class="muted">(type to set a month)</span></td>${cols.fx ? '<td></td>' : ''}
        ${monthIdx.map((i) => `<td${typedV[i] != null ? ' class="vlock"' : ''}><input class="vacm${typedV[i] != null ? ' typed' : ''}" data-vm="${i}" value="${(pv(i) * 100).toFixed(2)}" title="${typedV[i] != null ? `Locked: typed ${(typedV[i] * 100).toFixed(2)}% of GPR for ${labels[i] || MONTHS[i]}; the 5031 month above is held to it. Clear the box to go back to the formula` : 'From the formula — type a % to set this month'}"></td>`).join('')}
        ${cols.annual ? `<td>${yr ? ((vy / yr) * 100).toFixed(2) + '%' : ''}</td>` : ''}${cols.overall ? '<td></td>' : ''}${cols.refpct ? '<td></td>' : ''}${cols.refbasis ? '<td></td>' : ''}${cols.ref1 ? '<td></td>' : ''}${cols.ref3 ? '<td></td>' : ''}${cols.ref2 ? '<td></td>' : ''}
        ${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
    }
    // ECONOMIC VACANCY (Kara 2026-11-23: "Might want to also include models/admin/down, like Curtis' sheet"): vacancy +
    // models + admin + down as a % of GPR each month, with the T12 / CY budget shares beside it. Reference only.
    if (a.code === '5034' && bv.annual && linesByGl.get('5031')) {
      const gls = ['5031', '5032', '5033', '5034'];
      const em = Array(12).fill(0);
      for (const g of gls) ((linesByGl.get(g) || {}).months || []).forEach((v, i) => { em[i] += Number(v) || 0; });
      const gm = Array(12).fill(0);   // GPR + HAP, the vacancy base
      for (const g of ['4994', '4995', '4996']) ((linesByGl.get(g) || {}).months || []).forEach((v, i) => { gm[i] += Number(v) || 0; });
      const et = sumM(em);
      const refSh = (ref) => { if (!ref) return '<td class="ref"></td>'; const g = gprOf(ref.byGl, '5031'), v = gls.reduce((x, c) => x + (ref.byGl[c] || 0), 0); return `<td class="ref">${g ? (Math.abs(v) / Math.abs(g) * 100).toFixed(2) + '%' : ''}</td>`; };
      rows.push(`<tr class="vacpct econ" title="Economic vacancy: vacancy + models + admin + down units (5031–5034) as a % of GPR + HAP (4994 + 4995 + 4996, the vacancy base) each month. Reference only.">
        <td class="code"></td><td class="name">VACANCY + MODELS / ADMIN / DOWN % OF GPR <span class="muted">(reference)</span></td>${cols.fx ? '<td></td>' : ''}
        ${monthIdx.map((i) => `<td class="muted">${gm[i] ? (Math.abs(em[i]) / Math.abs(gm[i]) * 100).toFixed(2) + '%' : ''}</td>`).join('')}
        ${cols.annual ? `<td>${budGprHap ? (Math.abs(et) / Math.abs(budGprHap) * 100).toFixed(2) + '%' : ''}</td>` : ''}${cols.overall ? '<td></td>' : ''}${cols.refpct ? '<td></td>' : ''}${cols.refbasis ? '<td></td>' : ''}${cols.ref1 ? refSh(refA) : ''}${cols.ref3 ? refSh(refT3) : ''}${cols.ref2 ? refSh(refB) : ''}
        ${cols.punit ? '<td></td>' : ''}${cols.note ? '<td></td>' : ''}</tr>`);
    }
    // NET DELINQUENCY (Troy 2026-11-12: "Need subtotal line for combined Current DQ and Prior Period Collections"):
    // 5035 + 5036, right under prior period collections — what is still uncollected each month
    if (a.code === '5036' && (linesByGl.get('5035') || linesByGl.get('5036'))) {
      const dqm = (linesByGl.get('5035') || {}).months || Array(12).fill(0), ppm = (linesByGl.get('5036') || {}).months || Array(12).fill(0);
      const nm = dqm.map((v, i) => (v || 0) + (ppm[i] || 0)), nt = sumM(nm);
      const refSum = (ref) => (ref ? (ref.byGl['5035'] || 0) + (ref.byGl['5036'] || 0) : 0);
      const rc = (ref) => { const v = refSum(ref); return `<td class="ref ${v < 0 ? 'neg' : ''}">${v ? money(v) : ''}${ref ? gprShare(v, ref.byGl['4994'] || 0) : ''}</td>`; };
      const r1 = refSum(refA);
      rows.push(`<tr class="total netdq" title="Current delinquency (5035) + prior period collections (5036): what is still uncollected each month. Prior period collections follow the previous month's delinquency whatever formula 5035 is on; bad debt recovery (5110) works off what is still uncollected 60 days on, and collection fees (6309) are 50% of the recovery.">
        <td class="code"></td><td class="name">NET DELINQUENCY (5035 + 5036)</td>${cols.fx ? '<td></td>' : ''}
        ${monthIdx.map((i) => `<td class="${nm[i] < 0 ? 'neg' : ''}">${money(nm[i])}</td>`).join('')}
        ${cols.annual ? `<td class="${nt < 0 ? 'neg' : ''}"><b>${money(nt)}</b>${gprShare(nt, budGpr)}</td>` : ''}
        ${cols.overall ? (() => { const g = ((linesByGl.get('4994') || {}).months || []).reduce((a, v) => a + (Number(v) || 0), 0); return overallCellHtml(Math.abs(g) > 0.5 ? { v: Math.abs(nt) / g, kind: 'ratio', what: 'GPR' } : null, null); })() : ''}${cols.refpct ? `<td class="ref">${r1 ? `${((nt - r1) / Math.abs(r1) * 100 >= 0 ? '+' : '')}${((nt - r1) / Math.abs(r1) * 100).toFixed(1)}%` : ''}</td>` : ''}${cols.refbasis ? '<td></td>' : ''}${cols.ref1 ? rc(refA) : ''}${cols.ref3 ? rc(refT3) : ''}${cols.ref2 ? rc(refB) : ''}
        ${cols.punit ? `<td>${money(nt / units)}</td>` : ''}${cols.note ? '<td></td>' : ''}</tr>`);
    }
  }
  return `<table class="grid">${rows.join('')}</table>`;
}

/* Inline SVG chart of monthly Income / Expense / NOI. Legend chips TOGGLE the
   series, and the y-axis is fitted tight to the visible values (not anchored
   at zero) so monthly variation is actually readable. */
function trendSeriesSel() {
  if (!S.trendSeries) S.trendSeries = new Set(JSON.parse(localStorage.getItem('bt-trend') || '["NOI"]'));
  return S.trendSeries;
}
function trendSvg(bv) {
  const mo = (bv.kpis && bv.kpis.monthly) || {};
  const ref = bv.refMonthly || null;
  const ALL = [
    { name: 'Income', vals: mo.income || [], ref: ref && ref.income, color: 'var(--good)' },
    { name: 'Expense', vals: mo.expense || [], ref: ref && ref.expense, color: 'var(--bad)' },
    { name: 'NOI', vals: mo.noi || [], ref: ref && ref.noi, color: 'var(--accent)' },
  ].filter((s) => s.vals.length === 12);
  if (!ALL.length) return '<p class="muted">No data.</p>';
  const sel = trendSeriesSel();
  const series = ALL.filter((s) => sel.has(s.name));
  const labels = bv.monthLabels || MONTHS;
  const W = 396, H = 150, padL = 44, padR = 8, padT = 10, padB = 20;
  let body = '';
  if (series.length) {
    // the axis is fitted to the plotted values on round gridlines — it does NOT start at
    // zero (Troy 2026-11-09), so month-to-month movement fills the chart. The labelled
    // gridlines carry the level; the reference months (dashed) sit on the same scale.
    // prior-year T12s (dropped in on the Data page): dotted NOI lines, one colour each (Troy 2026-11-11)
    // …and now for every selected series, not just NOI (Troy 2026-11-12: "all years … whatever items are selected")
    const all = series.flatMap((s) => [...s.vals, ...((s.ref && s.ref.length === 12) ? s.ref : []), ...trendPriorFor(bv, s).flatMap((p) => p.vals)]);
    const lo = Math.min(...all), hi = Math.max(...all);
    const rough = Math.max(hi - lo, Math.abs(hi) * 0.02, 1) / 4;       // a flat line still gets a sensible band
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= rough);
    let min = Math.floor(lo / step) * step, max = Math.ceil(hi / step) * step;
    if (max === min) max = min + step;
    if (lo - min < step * 0.1) min -= step / 2;                        // keep the lines off the frame
    if (max - hi < step * 0.1) max += step / 2;
    const gridY = [];
    for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-6; v += step) gridY.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    const x = (i) => padL + (i * (W - padL - padR)) / 11;
    const y = (v) => padT + (H - padT - padB) * (1 - (v - min) / (max - min));
    const poly = (vals, color, dashed) => `<polyline fill="none" stroke="${color}" stroke-width="${dashed ? 1.2 : 2}" ${dashed ? 'stroke-dasharray="3 3" opacity=".6"' : ''} points="${vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`;
    const lines = series.map((s) =>
      (s.ref && s.ref.length === 12 ? poly(s.ref, s.color, true) + s.ref.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="1.6" fill="${s.color}" opacity=".6"><title>${s.name} ${ref.label} ${labels[i]}: ${money(v)}</title></circle>`).join('') : '') +
      poly(s.vals, s.color, false) +
      s.vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.4" fill="${s.color}"><title>${s.name} ${labels[i]}: ${money(v)}${s.ref && s.ref.length === 12 ? ` (${ref.label} ${money(s.ref[i])}, Δ ${money(v - s.ref[i])})` : ''}</title></circle>`).join('')
    ).join('') + series.flatMap((s) => trendPriorFor(bv, s).map((p) => `<polyline fill="none" stroke="${p.color}" stroke-width="1.4" stroke-dasharray="1.5 3" stroke-linecap="round" points="${p.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`
      + p.vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="1.5" fill="${p.color}"><title>${s.name} ${p.label} ${labels[i]}: ${money(v)}</title></circle>`).join(''))).join('');
    // labels carry just enough precision to tell neighbouring gridlines apart
    const top = Math.max(Math.abs(min), Math.abs(max));
    const fmtAxis = (v) => {
      if (top >= 1e6) return (v / 1e6).toFixed(step >= 1e5 ? 1 : step >= 1e4 ? 2 : 3) + 'M';
      if (top >= 1000) return (v / 1000).toFixed(step >= 1000 ? 0 : step >= 100 ? 1 : 2) + 'k';
      return String(Math.round(v));
    };
    const axis = gridY.map((v) =>
      `<line x1="${padL}" y1="${y(v)}" x2="${W - padR}" y2="${y(v)}" stroke="var(--line)" ${v === 0 ? '' : 'stroke-dasharray="2 4"'}/>` +
      `<text x="${padL - 4}" y="${y(v) + 3}" font-size="9" fill="var(--dim)" text-anchor="end">${fmtAxis(v)}</text>`).join('');
    const ticks = [0, 3, 6, 9, 11].map((i) => `<text x="${x(i)}" y="${H - 5}" font-size="9" fill="var(--dim)" text-anchor="middle">${labels[i]}</text>`).join('');
    body = `${axis}${lines}${ticks}`;
  } else {
    body = `<text x="${W / 2}" y="${H / 2}" font-size="11" fill="var(--dim)" text-anchor="middle">pick a series below</text>`;
  }
  const legend = ALL.map((s) => `
    <button class="trend-chip ${sel.has(s.name) ? 'on' : ''}" data-trend="${s.name}" style="--c:${s.color}">
      <span style="display:inline-block;width:10px;height:3px;background:${s.color};vertical-align:3px;margin-right:4px"></span>${s.name}</button>`).join('')
    + (ref ? `<span class="muted" style="font-size:10.5px">dashed = ${esc(ref.label)} by month</span>` : '')
    + (series.length ? trendPriors(bv).map((p) => ` <span style="font-size:10.5px; color:${p.color}">⋯ ${esc(p.label)}</span>`).join('') : '');
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%; display:block">${body}</svg><div style="margin-top:5px">${legend}</div>${trendQuarterHtml(bv, series, labels)}`;
}
/* prior-year trailing-12s (Data page drops), one colour each; `trendPriorFor` = one series' months from each */
const PRIOR_COLORS = ['#8e44ad', '#e67e22', '#16a085'];
const trendPriors = (bv) => ((bv.summary && bv.summary.priorT12) || []).slice(0, 3).map((p, k) => ({ ...p, color: PRIOR_COLORS[k] }));
const trendPriorFor = (bv, s) => trendPriors(bv).map((p) => ({ label: p.label, color: p.color, vals: p[s.name.toLowerCase()] || [] })).filter((p) => p.vals.length === 12);
/* QUARTERLY BREAKDOWN under the chart (Troy 2026-11-12): every year on the chart — this budget, the reference
   (T12 / CY budget) and the prior-year T12s — for each series picked in the legend. Each cell is the quarter's
   dollars and its share of that year; quarters follow the budget's own months (Q1 = its first three). */
function trendQuarterHtml(bv, series, labels) {
  if (!series.length) return '';
  const ref = bv.refMonthly || null;
  const q = (m) => [0, 1, 2, 3].map((k) => (m[k * 3] || 0) + (m[k * 3 + 1] || 0) + (m[k * 3 + 2] || 0));
  const k$ = (v) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${(v / 1e3).toFixed(1)}k`);
  const yr = bv.annual ? `${bv.budget.year} budget` : 'Budget';
  const row = (label, color, m, dashed) => {
    const Q = q(m); const Y = Q.reduce((a, b) => a + b, 0);
    return `<tr><td class="ql"><span class="qsw" style="border-top:2px ${dashed ? 'dashed' : 'solid'} ${color}"></span>${esc(label)}</td>${Q.map((v, i) => `<td title="${esc(label)} Q${i + 1}: ${money(v)}${Y ? ` · ${(v / Y * 100).toFixed(1)}% of the year` : ''}">${k$(v)}<div class="qp">${Y ? (v / Y * 100).toFixed(1) + '%' : '—'}</div></td>`).join('')}<td class="qy">${k$(Y)}</td></tr>`;
  };
  const qh = [0, 1, 2, 3].map((k) => `<th title="${esc(labels[k * 3] || '')}–${esc(labels[k * 3 + 2] || '')}">Q${k + 1}</th>`).join('');
  return `<table class="qtrend"><tr><th></th>${qh}<th>Year</th></tr>${series.map((s) => `<tr class="qs"><td colspan="6" style="color:${s.color}">${s.name}</td></tr>`
    + row(yr, s.color, s.vals, false)
    + (s.ref && s.ref.length === 12 ? row(ref.label, s.color, s.ref, true) : '')
    + trendPriorFor(bv, s).map((p) => row(p.label, p.color, p.vals, true)).join('')).join('')}</table>`;
}

/* ---- GPR increases in SPECIFIC months (Troy 2026-11-03: "not blanketed") ----
   growthPct[i] is the % change applied IN calendar month i (compounding), so a
   3% raise in March and 2% in September is [0,0,.03,0,0,0,0,0,.02,0,0,0]. */
const GPR_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function gprStepsSummary(steps) {
  if (!steps || !steps.some((v) => v)) return 'no increases';
  const nz = steps.map((v, i) => [v, i]).filter(([v]) => v);
  if (nz.length === 12 && nz.every(([v]) => Math.abs(v - nz[0][0]) < 1e-9)) return `${(nz[0][0] * 100).toFixed(2)}% every month`;
  return nz.map(([v, i]) => `${GPR_MON[i]} ${v > 0 ? '+' : ''}${(v * 100).toFixed(2).replace(/\.?0+$/, '')}%`).join(', ');
}
function gprStepsGrid(steps, cls) {
  const s = steps || [];
  let cum = 1;
  return `<div class="msteps">${GPR_MON.map((m, i) => { cum *= 1 + (s[i] || 0); return `<div class="ms"><label>${m}</label><input class="${cls}" data-i="${i}" value="${s[i] ? +(s[i] * 100).toFixed(3) : ''}" placeholder="–"><span class="cum" data-cum="${i}" title="cumulative vs the base">${((cum - 1) * 100).toFixed(1)}%</span></div>`; }).join('')}</div>`;
}
function readGprSteps(root, cls, fallback) {
  const boxes = [...root.querySelectorAll(`.${cls}`)];
  if (!boxes.length) return fallback || Array(12).fill(0);
  const out = Array(12).fill(0);
  boxes.forEach((x) => { const v = parseFloat(String(x.value).replace(/[%,\s]/g, '')); if (Number.isFinite(v)) out[+x.dataset.i] = v / 100; });
  return out;
}
function wireGprCum(root, cls) {
  const upd = () => { const s = readGprSteps(root, cls, []); let cum = 1; s.forEach((v, i) => { cum *= 1 + v; const c = root.querySelector(`[data-cum="${i}"]`); if (c) c.textContent = `${((cum - 1) * 100).toFixed(1)}%`; }); };
  root.querySelectorAll(`.${cls}`).forEach((x) => x.addEventListener('input', upd));
}
/* the 4994 row's popover: the same grid, applied on Save */
/* WHEN IT LANDS (Troy 2026-11-25: "Make it easier to adjust the checklist for rebates and other things"): one popover on
   the 1X chip / the row menu — the month for THIS budget (or its own months, or the region default), and the region's
   checklist month for the GL (every budget in the region on its next recalc; any signed-in user, logged). */
/* the payroll source chip's menu: this line, or every payroll line, on the UW plan or the Payroll tab (offPlan) */
function openPaySrcChip(b, gl, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const inp = S.bv.budget.inputs || {};
  const acc = (S.state.coa || []).find((a) => a.code === gl) || {};
  const gls = payrollGls();
  const off = new Set((inp.offPlan || []).map(String));
  const mine = off.has(gl), all = gls.every((g) => off.has(g)), none = gls.every((g) => !off.has(g));
  const tab = inp.wageSource === 'manual' ? 'own history' : 'Payroll tab';
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = `<div class="rm-head">${esc(gl)} ${esc(acc.name || '')} — payroll source</div>
    <button data-ps="line-uw" ${mine ? '' : 'disabled'}>${mine ? '' : '✓ '}This line: UW plan</button>
    <button data-ps="line-pay" ${mine ? 'disabled' : ''}>${mine ? '✓ ' : ''}This line: ${esc(tab)}</button>
    <button data-ps="all-uw" ${none ? 'disabled' : ''}>${none ? '✓ ' : ''}All ${gls.length} payroll lines: UW plan</button>
    <button data-ps="all-pay" ${all ? 'disabled' : ''}>${all ? '✓ ' : ''}All ${gls.length} payroll lines: ${esc(tab)}</button>
    <div class="muted" style="font-size:11px; padding:4px 8px">Wages off the plan come from the roster + raises (Assumptions → Wages from picks own history instead); the other payroll lines are % of wages.</div>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 360))}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelectorAll('button[data-ps]').forEach((btn) => btn.addEventListener('click', async () => {
    const [who, to] = btn.dataset.ps.split('-');
    const next = new Set(off);
    for (const g of who === 'all' ? gls : [gl]) { if (to === 'pay') next.add(g); else next.delete(g); }
    menu.remove();
    try { await saveInputs(b, { offPlan: [...next].sort() }); } catch (e2) { alert(e2.message); }
  }));
}
async function openTimingChip(b, gl, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  if (!S.revRules) { try { S.revRules = await GET('/review-rules'); } catch (_) { S.revRules = { rules: [] }; } }
  const inp = S.bv.budget.inputs || {};
  const acc = (S.state.coa || []).find((a) => a.code === gl) || {};
  const line = (S.bv.lines || []).find((l) => l.gl_code === gl);
  const typed = (inp.timing || {})[gl];
  const rule = (S.revRules.rules || []).find((r) => r.gl === gl && r.kind === 'peak') || null;
  const regionMonth = rule && rule.month ? rule.month : null;
  const cur = line && line.driver && line.driver.timing && line.driver.timing.kind === 'once' ? line.driver.timing.month : null;
  const mine = typed === null ? 'own' : typed && typed.kind === 'once' ? String(typed.month) : 'region';
  const region = REGIONS_UI[S.region] || String(S.region || "nd").toUpperCase();
  const menu = document.createElement('div');
  menu.className = 'rowmenu gpr multi';
  const monOpts = (sel) => MONTHS.map((m, j) => `<option value="${j + 1}" ${String(j + 1) === String(sel) ? 'selected' : ''}>${m}</option>`).join('');
  menu.innerHTML = `
    <div class="rm-head">${esc(gl)} ${esc(acc.name || '')} — when the one-time part lands${cur ? ` (now ${MONTHS[cur - 1]})` : ''}</div>
    <div class="mfields">
      <div class="mf"><label>This budget</label>
        <span class="mfin"><select id="tm-mine"><option value="region" ${mine === 'region' ? 'selected' : ''}>the region default${regionMonth ? ` (${MONTHS[regionMonth - 1]})` : ' (none: its own months)'}</option><option value="own" ${mine === 'own' ? 'selected' : ''}>its own months (no move)</option>${MONTHS.map((m, j) => `<option value="${j + 1}" ${mine === String(j + 1) ? 'selected' : ''}>${m}</option>`).join('')}</select></span>
        <span class="hint">Only this budget. The largest spike in the history moves to the month; the other months keep their pattern.</span></div>
      <div class="mf"><label>${esc(region)} checklist month</label>
        <span class="mfin"><select id="tm-region"><option value="" ${regionMonth ? '' : 'selected'}>${rule ? 'no month' : 'no check for this GL'}</option>${monOpts(regionMonth)}</select></span>
        <span class="hint">${rule ? esc(rule.label) : 'Adds a "high in a month" check for this GL'} — the default for every ${esc(region)} budget (on its next recalc) and the Review view's check. Logged.</span></div>
    </div>
    <div class="rm-foot"><span class="muted">Settings → Budget review checklist has the full list.</span>
      <span><button class="inline" data-act="x">Cancel</button> <button class="primary" data-act="save">Save</button></span></div>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 560))}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  const close = () => menu.remove();
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  menu.querySelector('[data-act="x"]').addEventListener('click', close);
  menu.querySelector('[data-act="save"]').addEventListener('click', async () => {
    const mv = menu.querySelector('#tm-mine').value, rv = menu.querySelector('#tm-region').value;
    close();
    try {
      let regionChanged = false;
      if (rv && String(rv) !== String(regionMonth || '')) {
        S.revRules = await POST('/review-rules/month', { gl, id: rule ? rule.id : undefined, month: Number(rv) });
        S.sum = null; regionChanged = true;
      }
      const t = { ...(inp.timing || {}) };
      if (mv === 'region') delete t[gl]; else if (mv === 'own') t[gl] = null; else t[gl] = { kind: 'once', month: Number(mv) };
      const sameMine = JSON.stringify(t[gl] === undefined ? null : t[gl]) === JSON.stringify(typed === undefined ? null : typed) && (mv !== 'region' || typed === undefined);
      if (!sameMine) await saveInputs(b, { timing: t });
      else if (regionChanged) { pushUndo(); S.bv = await POST(`/budgets/${b.id}/recalc`); render(); }
      if (regionChanged) toastMsg(`${region} checklist: ${gl} lands in ${MONTHS[Number(rv) - 1]} (other budgets on their next recalc)`);
    } catch (err) { alert(err.message); }
  });
}
function openGprSteps(b, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const inp = S.bv.budget.inputs || {};
  const g = inp.gpr || {};
  const menu = document.createElement('div');
  menu.className = 'rowmenu gpr';
  menu.innerHTML = `
    <div class="rm-head">4994 GPR — % increase applied IN each month (compounds). Leave a month blank for no change.</div>
    ${gprStepsGrid(g.growthPct || [], 'pop-gprstep')}
    <div class="mfields" style="margin:4px 0"><div class="mf"><label>${esc((S.bv.monthLabels || MONTHS)[0])} GPR $</label>
      <span class="mfin"><input id="pop-gprm0" value="${g.month0 != null && g.month0 > 0 ? g.month0 : ''}" placeholder="UAD"><span class="unit">$</span><button class="inline mf-reset" id="pop-gprm0-x" title="Empty the box: the first month is the UAD's market total again">↺ UAD</button></span>
      <span class="hint">The first month's GPR, typed; the % steps run on from it (the UAD's level is replaced, HAP stays). Blank = the UAD.</span></div></div>
    <div class="rm-foot"><span class="muted" id="pop-gprsum">${esc(gprStepsSummary(g.growthPct))}</span>
      <span><button class="inline" data-act="clear">Clear</button> <button class="primary" data-act="save">Save &amp; regenerate</button></span></div>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 700))}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  const close = () => menu.remove();
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  wireGprCum(menu, 'pop-gprstep');
  menu.querySelectorAll('.pop-gprstep').forEach((x) => x.addEventListener('input', () => { menu.querySelector('#pop-gprsum').textContent = gprStepsSummary(readGprSteps(menu, 'pop-gprstep', [])); }));
  menu.querySelector('[data-act="clear"]').addEventListener('click', () => { menu.querySelectorAll('.pop-gprstep').forEach((x) => { x.value = ''; }); wireGprCum(menu, 'pop-gprstep'); menu.querySelectorAll('.pop-gprstep')[0].dispatchEvent(new Event('input')); });
  menu.querySelector('#pop-gprm0-x').addEventListener('click', () => { menu.querySelector('#pop-gprm0').value = ''; });
  let saving = false;
  const save = async () => {
    if (saving) return;
    saving = true;
    const steps = readGprSteps(menu, 'pop-gprstep', []);
    const m0 = parseFloat(String(menu.querySelector('#pop-gprm0').value).replace(/[$,\s]/g, ''));
    pushUndo();
    try {
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { gpr: { ...g, growthPct: steps, month0: Number.isFinite(m0) && m0 > 0 ? m0 : null } } });
    } catch (err) { saving = false; alert(err.message); return; }
    close(); render();
  };
  menu.querySelector('[data-act="save"]').addEventListener('click', save);
  // Enter in any box = Save & regenerate (Troy 2026-11-25)
  menu.querySelectorAll('.pop-gprstep, #pop-gprm0').forEach((x) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }));
}

/* A formula with several inputs (LTL renewal % + burnoffs, corporate rate,
   interest) gets the GPR treatment: the chip shows a summary, clicking it
   opens a popover with one labelled box per input and Save & regenerate.
   Only boxes that were changed are saved, so untouched inputs keep whatever
   the budget already had (incl. "unset → engine default"). */
function openMultiParams(b, gl, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const inputs = S.bv.budget.inputs || {};
  const line = S.bv.lines.find((l) => l.gl_code === gl);
  const prm = paramFor(gl, line, inputs);
  if (!prm || !prm.multi) return;
  const menu = document.createElement('div');
  menu.className = 'rowmenu gpr multi';
  menu.innerHTML = `
    <div class="rm-head">${esc(prm.title || '')}</div>
    <div class="mfields">${prm.multi.map((p) => `<div class="mf"><label>${esc(p.short)}</label>
      <span class="mfin">${p.options ? `<select class="pop-multi" data-k="${p.k}">${p.options.map(([v, l]) => `<option value="${esc(String(v))}" ${String(v) === String(p.value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : `<input class="pop-multi" data-k="${p.k}" value="${p.value}"${p.blank ? ' placeholder="default"' : ''}><span class="unit">${esc(p.unit || '')}</span>`}${p.reset ? `<button class="inline mf-reset" data-reset="${p.k}" title="Empty this box so the line goes back to the ${esc(p.reset)}">↺ ${esc(p.reset)}</button>` : ''}</span>
      <span class="hint">${esc(p.label)}</span></div>`).join('')}</div>
    <div class="rm-foot"><span class="muted">${esc(prm.summary)}</span>
      <span><button class="inline" data-act="x">Cancel</button> <button class="primary" data-act="save">Save &amp; regenerate</button></span></div>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 560))}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  const close = () => menu.remove();
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  const first = menu.querySelector('.pop-multi');
  if (first) { first.focus(); first.select(); }
  menu.querySelectorAll('button[data-reset]').forEach((rb) => rb.addEventListener('click', () => {
    const box = menu.querySelector(`input.pop-multi[data-k="${rb.dataset.reset}"]`);
    if (box) { box.value = ''; box.focus(); }
  }));
  const save = async () => {
    // fold the changed boxes into one patch: each patch is built against the
    // inputs as updated so far, so the last one carries every change
    let cur = inputs, patch = {};
    for (const box of menu.querySelectorAll('.pop-multi')) {
      const p0 = prm.multi.find((x) => x.k === box.dataset.k);
      const v = parseFloat(String(box.value).replace(/[$,%\s]/g, ''));
      const raw = String(box.value).trim();
      // a box that may be blank (the fee's quarterly returns): emptying it clears that input
      const cleared = !!(p0 && p0.blank) && raw === '';
      if (!p0 || raw === String(p0.value) || (!cleared && !Number.isFinite(v))) continue;
      const p = paramFor(gl, line, cur).multi.find((x) => x.k === box.dataset.k);
      const d = p.patch(cleared ? null : v);
      patch = { ...patch, ...d };
      cur = { ...cur, ...d };
    }
    if (!Object.keys(patch).length) { close(); return; }
    pushUndo();
    S.bv = await PUT(`/budgets/${b.id}`, { inputs: patch });
    close(); render();
  };
  menu.querySelector('[data-act="x"]').addEventListener('click', close);
  menu.querySelector('[data-act="save"]').addEventListener('click', () => save().catch((err) => alert(err.message)));
  menu.querySelectorAll('input.pop-multi').forEach((x) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save().catch((err) => alert(err.message)); } if (e.key === 'Escape') close(); }));
}

/* the budget's quarters as month ranges ("Jan–Mar"), in budget order */
function quarterLabels() {
  const lab = (S.bv && S.bv.monthLabels) || MONTHS;
  return [0, 1, 2, 3].map((q) => `${String(lab[q * 3]).split(/[-\s]/)[0]}–${String(lab[q * 3 + 2]).split(/[-\s]/)[0]}`);
}
/* THE FEE PICKED BY QUARTER (Troy 2026-12-02: "The whole point is that I should be able to select it for each quarter"):
   a dropdown per quarter. Auto = what the fee % / first-year rate / a typed return gives that quarter; a picked % bills
   that quarter's own three months and wins over all of them. */
function feeQuarterChoices(inp, line) {
  const d = (line && line.driver) || {};
  const auto = Array.isArray(d.autoRates) && d.autoRates.length === 12 ? d.autoRates : Array.isArray(d.rates) && d.rates.length === 12 && !d.picked ? d.rates : null;
  const mx = (S.bv && S.bv.template && S.bv.template.mgmtFee && S.bv.template.mgmtFee.matrix) || {};
  const fyp = (inp.mgmtFirstYear && inp.mgmtFirstYear.pct) || ((S.bv && S.bv.acquisition) || {}).firstYearPct;
  const set = new Set([0.03, inp.mgmtPct || 0, fyp || 0, ...Object.values(mx).map(Number), ...((inp.mgmtQuarterPct || []).filter((v) => v != null))].filter((v) => v > 0).map((v) => Math.round(v * 10000) / 10000));
  const fmt = (v) => `${+(v * 100).toFixed(2)}%`;
  const opts = [...set].sort((a, b) => a - b).map((v) => [+(v * 100).toFixed(2), `${fmt(v)}${fyp && Math.abs(v - fyp) < 1e-9 ? ' (first year)' : Math.abs(v - (inp.mgmtPct || 0)) < 1e-9 ? ' (fee %)' : ''}`]);
  return (q) => {
    const r = auto ? [auto[q * 3], auto[q * 3 + 1], auto[q * 3 + 2]] : [inp.mgmtPct || 0, inp.mgmtPct || 0, inp.mgmtPct || 0];
    const autoTxt = r.every((x) => Math.abs(x - r[0]) < 1e-9) ? fmt(r[0]) : r.map(fmt).join(' / ');
    return [['', `Auto · ${autoTxt}`], ...opts];
  };
}
/* each quarter's cash-on-cash as the budget stands, annualized: (NOI − interest − principal) × 4 ÷ capital */
function budgetQuarterReturns() {
  const cap = Number(((S.bv && S.bv.budget && S.bv.budget.inputs) || {}).capital) || 0;
  const cf = S.bv && S.bv.kpis && S.bv.kpis.monthly && S.bv.kpis.monthly.cashFlow;
  if (!cap || !Array.isArray(cf)) return null;
  return [0, 1, 2, 3].map((q) => ((cf[q * 3] || 0) + (cf[q * 3 + 1] || 0) + (cf[q * 3 + 2] || 0)) * 4 / cap);
}
/* The template's Q4 actual fee %, said plainly. With 6112 split to a companion it is the posted fee ÷ this property's
   OWN income, but that fee billed on both books, so it reads about double: the default is the matrix's base rate, and a
   saved fee % equal to the actual is flagged (Troy 2026-12-08, TPND at 8.44%). Nothing is changed for him. */
function mgmtActualHint(inp, tpl) {
  const a = tpl && tpl.mgmtFee && tpl.mgmtFee.actualPct;
  if (!a) return '';
  const al = S.bv && (S.bv.allocOut || S.bv.allocOutSite);
  if (!(al && (al.gls || []).includes('6112'))) return ` Q4 actual ${(a * 100).toFixed(2)}%.`;
  const base = Object.values(tpl.mgmtFee.matrix || {}).map(Number).filter((v) => v > 0);
  const b = base.length ? Math.min(...base) : null;
  const to = String(al.to || 'companion').toUpperCase(), me = String((S.bv.budget || {}).property_code || '').toUpperCase();
  const same = Math.abs((inp.mgmtPct || 0) - Math.round(a * 10000) / 10000) < 1e-6;
  return ` Q4 actual ${(a * 100).toFixed(2)}% is ${me}'s posted fee ÷ ${me}'s own income, but that fee billed on ${me} + ${to} income, so it reads about double.${b ? ` The fee matrix's base rate is ${+(b * 100).toFixed(2)}%.` : ''}${same ? ' ⚠ This budget saved the Q4 actual as its fee %.' : ''}`;
}
/* the template's fee matrix in words, its thresholds read the template's way: "4% · 5% over 12% · 6% over 16%" */
function feeMatrixText() {
  const mx = (S.bv && S.bv.template && S.bv.template.mgmtFee && S.bv.template.mgmtFee.matrix) || {};
  const cols = Object.entries(mx).map(([k, v]) => [parseFloat(k), Number(v)]).filter(([h, v]) => Number.isFinite(h) && v > 0).sort((a, b) => a[0] - b[0]);
  if (!cols.length) return '';
  const out = [`${+(cols[0][1] * 100).toFixed(2)}%`];
  for (let i = 1; i < cols.length; i++) if (cols[i][1] !== cols[i - 1][1]) out.push(`${+(cols[i][1] * 100).toFixed(2)}% over ${cols[i][0] - 1}%`);
  return out.join(' · ');
}

/* Inline formula parameter for a row: shown next to the Fx chip so e.g.
   vacancy % is adjustable without opening Assumptions. Returns null when the
   row's formula has no single adjustable number. */
/* POSITION VACANCY on the wage rows (Troy 2026-12-02: "add to the wages line via an input box for 'Position Vacancy'"):
   inputs.positionVacancy[gl], the share of that GL's wages left unpaid while seats sit open. A wage row with no other box
   gets this one; a row that already has one (the March raise %, an increase %) gets both in its popup. Not on a row that
   follows the UW plan (the plan sets its months). */
const WAGE_GLS_C = ['6402', '6404', '6405', '6407'];
function paramFor(gl, line, inp) {
  const base = paramForBase(gl, line, inp);
  if (!WAGE_GLS_C.includes(gl) || !line || line.override || (line.driver && line.driver.acq)) return base;
  const pvNow = (inp.positionVacancy || {})[gl] || 0;
  const pv = (cur) => (v) => { const { [gl]: _x, ...rest } = cur.positionVacancy || {}; return { positionVacancy: v ? { ...rest, [gl]: Math.min(Math.max(v, 0), 100) / 100 } : rest }; };
  const gross = line.driver && line.driver.posVac ? line.driver.posVac.gross : null;
  const pvLabel = `position vacancy % — wages left unpaid while seats sit open; taken off every month of this row${gross ? ` (full staff ${money(gross)} for the year)` : ''}; taxes and benefits follow`;
  const pvBox = { k: 'posVac', short: 'Position vacancy', unit: '%', label: pvLabel, value: +(pvNow * 100).toFixed(2), patch: pv(inp) };
  if (!base) return { label: pvLabel, value: pvBox.value, patch: pv(inp) };
  if (base.multi || base.steps) return { ...base, multi: base.multi ? [...base.multi, pvBox] : base.multi };
  return { title: `${gl} — ${base.label} and position vacancy`, summary: `${base.value}% · vac ${pvBox.value}%`, multi: [
    { k: 'base', short: base.label.replace(/^./, (c) => c.toUpperCase()), unit: /%/.test(base.label) ? '%' : '', label: base.label, value: base.value, patch: base.patch },
    pvBox,
  ] };
}
function paramForBase(gl, line, inp) {
  const m = line && line.driver ? line.driver.method : null;
  const pct = (v) => (v == null ? '' : +(v * 100).toFixed(2));
  /* ---- annual (template) rules ---- */
  if (m === 'baseline') {
    const bl = inp.baseline || {};
    return { label: 'increase factor %', value: pct(line.driver.pct || 0), patch: (v) => ({ baseline: { ...bl, glGrowth: { ...(bl.glGrowth || {}), [gl]: v / 100 } } }) };
  }
  if (gl === '5035' && m === 'pctGpr' && acqRuns()) {
    const { ['5035']: _drop, ...restPg } = inp.pctGpr || {};
    return { label: line.driver.basis === 'posted' ? '% of net rent (posted) — type a % of GPR' : `% of GPR${line.driver.basis === 'uw' ? ' (UW vacancy + DQ less vacancy; type to override)' : ' (typed; clear for the UW default)'}`,
      value: +(Math.abs(line.driver.pct || 0) * 100).toFixed(3), patch: (v) => ({ pctGpr: { ...(inp.pctGpr || {}), '5035': Math.abs(v) / 100 } }), clear: () => ({ pctGpr: restPg }) };
  }
  if (m === 'pctGpr' || m === 'recapture') {
    return { label: m === 'recapture' ? 'recapture %' : `% of ${line.driver.of === 'net' ? 'net rent' : line.driver.of === 'netgpr' ? 'net GPR' : 'GPR'}`, value: +((line.driver.pct || 0) * 100).toFixed(3), patch: (v) => ({ pctGpr: { ...(inp.pctGpr || {}), [gl]: v / 100 } }) };
  }
  if (m === 'perTurn') {
    return { label: line.driver.admin ? 'setup fee $ per move-in' : '$ per move-in', value: line.driver.amount || 0, patch: (v) => ({ turnFees: { ...(inp.turnFees || {}), [gl]: v } }) };
  }
  if (m === 'contract') {
    // % increase over the contract cost, month by month (Troy 2026-11-18); 0 = the contracts as they stand
    return { label: '% increase over contract cost (same months)', value: pct((inp.contractPct || {})[gl] || 0), patch: (v) => ({ contractPct: { ...(inp.contractPct || {}), [gl]: v / 100 } }) };
  }
  if (m === 'corpRate') {
    const cur = { perUnitYr: line.driver.perUnitYr || 0, flatMo: line.driver.flatMo || 0 };
    const rate = (k) => (v) => ({ corpRates: { ...(inp.corpRates || {}), [gl]: { ...cur, [k]: v } } });
    return { title: `${gl} — corporate rate: $ per unit per year ÷ 12, plus a flat $ per month.`, summary: `${money(cur.perUnitYr)}/unit/yr + ${money(cur.flatMo)}/mo`, multi: [
      { k: 'perUnitYr', short: '$ per unit per year', unit: '$', label: 'Spread evenly over the 12 months', value: cur.perUnitYr, patch: rate('perUnitYr') },
      { k: 'flatMo', short: 'Flat $ per month', unit: '$', label: 'Added on top every month', value: cur.flatMo, patch: rate('flatMo') },
    ] };
  }
  if (gl === '4994' && m === 'gpr') {
    const g = (inp.gpr || {}).growthPct || [];
    return { label: 'GPR % increases by month', value: gprStepsSummary(g), steps: true };
  }
  if (gl === '5003' && m === 'ltl') {
    // every LTL input on the row (Troy 2026-11-09: no trip to Assumptions when a formula has several)
    const lt = inp.ltl || {};
    const ltlPatch = (k, scale) => (v) => ({ ltl: { ...lt, [k]: scale ? v / scale : v } });
    const m0Box = { k: 'month0', short: 'Month 1 $', unit: '$', blank: true, reset: 'formula start',
      label: 'Loss to lease in the first month (negative). The formula runs on from it. Blank = the formula\'s own start',
      value: lt.month0 ?? '', patch: (v) => ({ ltl: { ...lt, month0: v ? -Math.abs(v) : null } }) };
    if (lt.mode === 'pct') return { title: '5003 Loss to lease — a share of each month\'s GPR (moves with every GPR change).', summary: `${lt.pct != null ? pct(Math.abs(lt.pct)) + '%' : 'T12 ratio'} of GPR`, multi: [
      { k: 'pct', short: '% of GPR', unit: '%', blank: true, reset: 'T12 ratio', label: 'Loss to lease as a % of GPR every month. Blank = the trailing-12\'s own ratio', value: lt.pct != null ? pct(Math.abs(lt.pct)) : '', patch: (v) => ({ ltl: { ...lt, pct: v == null ? null : Math.abs(v) / 100 } }) },
    ] };
    if (lt.mode === 'flat') return { title: '5003 Loss to lease — held flat all year.', summary: `flat ${money(lt.startMonthly ?? 0)}/mo`, multi: [
      { k: 'startMonthly', short: 'Start $/mo', unit: '$', label: 'Monthly loss to lease, negative (0 = UAD gap / last actual month)', value: lt.startMonthly ?? 0, patch: ltlPatch('startMonthly') },
      m0Box,
    ] };
    if (lt.mode === 'ramp') return { title: '5003 Loss to lease — ramps from a start $ toward a target % of GPR.', summary: `ramp ${money(lt.startMonthly ?? 0)} → ${pct(lt.targetPct ?? 0)}% over ${lt.rampMonths ?? 12} mo`, multi: [
      { k: 'startMonthly', short: 'Start $/mo', unit: '$', label: 'Ramp start, negative', value: lt.startMonthly ?? 0, patch: ltlPatch('startMonthly') },
      { k: 'targetPct', short: 'Target % of GPR', unit: '%', label: 'Where the ramp ends', value: pct(lt.targetPct ?? 0), patch: ltlPatch('targetPct', 100) },
      { k: 'rampMonths', short: 'Ramp months', unit: 'mo', label: 'Months from start to target', value: lt.rampMonths ?? 12, patch: ltlPatch('rampMonths') },
      m0Box,
    ] };
    const annual = S.bv && S.bv.annual;
    const rp = lt.renewalPct ?? (annual ? 0.65 : 0.7), br = lt.burnoffRenew ?? (annual ? 0.75 : 0.5), bn = lt.burnoffNew ?? 1;
    return {
      title: '5003 Loss to lease — each expiring lease either renews (renewal %) or turns; the gap to market burns off by the matching % and deepens with GPR growth.',
      summary: `renew ${pct(rp)}% · burnoff ${pct(br)}% / ${pct(bn)}%${lt.month0 != null ? ` · starts ${money(lt.month0)}` : ''}`,
      multi: [
        { k: 'renewalPct', short: 'Renewal %', unit: '%', label: 'Share of expiring leases that renew (the rest turn over)', value: pct(rp), patch: ltlPatch('renewalPct', 100) },
        { k: 'burnoffRenew', short: 'LTL burnoff — renewal', unit: '%', label: '% of that lease\'s gap to market closed at renewal', value: pct(br), patch: ltlPatch('burnoffRenew', 100) },
        { k: 'burnoffNew', short: 'LTL burnoff — move-in', unit: '%', label: '% of the gap closed when the unit turns to a new resident', value: pct(bn), patch: ltlPatch('burnoffNew', 100) },
        m0Box,
      ] };
  }
  if (m === 'flatFee') {
    const bl = inp.baseline || {};
    return { label: 'fee increase % (on the last actual month)', value: pct(line.driver.pct || 0), patch: (v) => ({ baseline: { ...bl, glGrowth: { ...(bl.glGrowth || {}), [gl]: v / 100 } } }) };
  }
  // the delinquency chain's other two rates (they always existed in the engine; a box to type them)
  if (gl === '5110' && m === 'badDebtRecovery') {
    return { label: 'recovery rate on what is still uncollected 60 days on', value: +(((line.driver.pct || 0) * 100).toFixed(2)), patch: (v) => ({ recoveryPct: Math.max(0, v) / 100 }) };
  }
  if (gl === '6309' && m === 'collectionFee') {
    return { label: '% of bad debt recovery', value: +(((line.driver.pct || 0) * 100).toFixed(2)), patch: (v) => ({ collectionFeePct: Math.min(100, Math.max(0, v)) / 100 }) };
  }
  if (gl === '5036' && m === 'collections') {
    return { label: "% of the previous month's delinquency collected", value: +(((line.driver.pct || 0) * 100).toFixed(2)), patch: (v) => ({ collectPct: Math.min(100, Math.max(0, v)) / 100 }) };
  }
  if (gl === '5031' && m === 'vacancy') {
    const vac = inp.vacancyPct || [];
    // the box is the ANNUAL AVERAGE; the months follow lease expirations (engine: vacancyByMonth)
    const d = line.driver || {};
    return { label: d.shaped === 'expirations' ? 'average vacancy % for the year — the months follow move-outs and carry-over from the last actual month' : 'vacancy % (annual average)', value: pct(d.avg != null ? d.avg : (vac[0] || 0)), patch: (v) => ({ vacancyPct: Array(12).fill(v / 100) }) };
  }
  if (gl === '6112' && m === 'mgmtPct') {
    // the fee % and the four quarterly returns on the row (Troy 2026-11-19: "tie the Quarterly return inputs into the GL,
    // similar to LTL"); the same inputs as Assumptions
    const mr = Array.isArray(inp.mgmtReturns) ? inp.mgmtReturns : [];
    const ql = quarterLabels(), proj = budgetQuarterReturns();
    const mx = feeMatrixText();
    const retPatch = (q) => (v) => ({ mgmtReturns: [0, 1, 2, 3].map((j) => (j === q ? (v == null ? null : v / 100) : (mr[j] ?? null))) });
    const mq = Array.isArray(inp.mgmtQuarterPct) ? inp.mgmtQuarterPct : [];
    const qPatch = (q) => (v) => { const nx = [0, 1, 2, 3].map((j) => (j === q ? (v == null ? null : v / 100) : (mq[j] ?? null))); return { mgmtQuarterPct: nx.some((x) => x != null) ? nx : null }; };
    const choices = feeQuarterChoices(inp, line);
    return {
      title: `6112 Management fee — % of the prior month's income. Pick a quarter's fee to set it outright for that quarter's months. Or type a quarter's return (annualized): the fee moves to that return's tier on the template's fee matrix${mx ? ` (${mx})` : ' (none on the linked template)'} the month after the quarter ends (Q2's return sets the fee from its 7th month). The first three months stay at the fee %; a Q4 return is next year's. Blank = the fee %.`,
      summary: `${pct(inp.mgmtPct || 0)}%${mq.some((v) => v != null) ? ` · by quarter ${[0, 1, 2, 3].map((q) => (mq[q] == null ? 'auto' : `${+(mq[q] * 100).toFixed(2)}%`)).join(' / ')}` : ''}${mr.some((v) => v != null) ? ` · returns ${[0, 1, 2, 3].map((q) => (mr[q] == null ? '—' : `${+(mr[q] * 100).toFixed(1)}%`)).join(' / ')}` : ' · returns'}`,
      multi: [
        { k: 'mgmtPct', short: 'Fee %', unit: '%', label: 'Of the prior month\'s income; any quarter left on Auto', value: pct(inp.mgmtPct || 0), patch: (v) => ({ mgmtPct: v / 100 }) },
        ...[0, 1, 2, 3].map((q) => ({ k: `qfee${q}`, short: `${ql[q]} fee`, blank: true, options: choices(q),
          label: `The fee billed in ${ql[q]}. Auto = the fee %, the first-year rate or a return's tier below; a picked % wins over all of them`,
          value: mq[q] == null ? '' : +(mq[q] * 100).toFixed(2), patch: qPatch(q) })),
        ...[0, 1, 2, 3].map((q) => ({ k: `ret${q}`, short: `${ql[q]} return`, unit: '%', blank: true,
          label: `Annualized. Blank = the fee %${proj && proj[q] != null ? `. The budget projects ${(proj[q] * 100).toFixed(1)}%` : ''}`,
          value: mr[q] == null ? '' : +(mr[q] * 100).toFixed(2), patch: retPatch(q) })),
      ] };
  }
  if (m === 'sellerUtil') {
    return { label: 'growth %', value: pct((inp.utilities || {}).growthPct ?? 0.03), patch: (v) => ({ utilities: { ...(inp.utilities || {}), growthPct: v / 100 } }) };
  }
  if (m === 'payrollModel') {
    if (inp.wagesFromRoster || line.driver.roster) return null;   // roster wages carry their own raises (Payroll tab)
    return { label: 'March raise %', value: pct(inp.payrollRaisePct ?? 0.035), patch: (v) => ({ payrollRaisePct: v / 100 }) };
  }
  if (m === 'recovery') {
    return { label: 'recovery %', value: pct(line.driver.pct || 0), patch: (v) => ({ utilities: { ...(inp.utilities || {}), recoveryPct: v / 100 } }) };
  }
  if (m === 'catShare' && line.driver.pcode === '2') {
    return { label: 'concessions % of GPR', value: pct(inp.concessionPct || 0), patch: (v) => ({ concessionPct: v / 100 }) };
  }
  if (m === 'catShare' && line.driver.pcode === '3') {
    return { label: 'rental loss % of GPR (total)', value: pct(inp.rentalLossPct || 0), patch: (v) => ({ rentalLossPct: v / 100 }) };
  }
  if (m === 'interest') {
    return { title: `${gl} — interest = loan × rate ÷ 360 × days in the month.`, summary: `${money(inp.loan || 0)} @ ${pct(inp.rate || 0)}%`, multi: [
      { k: 'loan', short: 'Loan balance', unit: '$', label: 'Principal the interest accrues on', value: inp.loan || 0, patch: (v) => ({ loan: v }) },
      { k: 'rate', short: 'Interest rate', unit: '%', label: 'Annual rate, actual/360', value: pct(inp.rate || 0), patch: (v) => ({ rate: v / 100 }) },
    ] };
  }
  return null;
}

function openColsMenu(anchorBtn, labels) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  const item = (key, label) => `<label><input type="checkbox" data-col="${key}" ${S.hiddenCols.has(key) ? '' : 'checked'}> ${esc(label)}</label>`;
  menu.innerHTML = `
    <div class="rm-head">Show / hide columns</div>
    ${item('fx', 'Fx (formula chip)')}
    ${labels.map((lb, i) => item('m' + i, lb)).join('')}
    ${item('annual', S.bv && S.bv.annual ? `${S.bv.budget.year} total` : 'Year 1 total')}
    ${item('overall', 'Overall % (what each line comes to)')}
    ${S.bv && S.bv.annual ? item('refpct', 'Δ% vs T12') + (S.bv.t12Basis && S.bv.t12Basis.calc ? item('refbasis', 'Δ% vs the prior T12 (reference)') : '') + item('ref1', 'T12 actuals') + item('ref3', 'T3 annualized') + item('ref2', 'CY budget') : ''}
    ${item('punit', '$/Unit')}
    ${item('note', 'Note')}
    <button data-all="1" style="color:var(--accent)">Show all</button>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${r.left + window.scrollX}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  const save = () => { localStorage.setItem('bt-hidecols', JSON.stringify([...S.hiddenCols])); render(); };
  menu.querySelectorAll('[data-col]').forEach((cb) => cb.addEventListener('change', () => {
    if (cb.checked) S.hiddenCols.delete(cb.dataset.col); else S.hiddenCols.add(cb.dataset.col);
    save();
  }));
  menu.querySelector('[data-all]').addEventListener('click', () => { S.hiddenCols.clear(); save(); });
}


/* ============================================================================
   REVIEWABILITY (Troy 2026-11-09, devil's advocate day-one fixes): say what a
   chip means, show lines the template dropped, flag a budget calculated on older
   formulas, list the defaults a budget is running on, and check before export.
   ========================================================================== */
const TAG_KEY = [
  ['UAD', 'Gross potential rent from the UAD market rents (every unit), with the month steps typed on the row.'],
  ['LTL', 'Loss to lease: each lease keeps its rent until it resets; a reset burns the burnoff % of its gap.'],
  ['VAC·EXP', 'Vacancy: an annual average. It starts at the last actual month, move-outs land a month after expirations, and empty units fill gradually.'],
  ['%GPR', 'A % of gross potential rent (the trailing-12 ratio unless typed).'],
  ['%NET RENT', 'A % of net rental income (GPR less loss to lease, concessions and vacancy).'],
  ['%NET GPR', 'A % of net GPR (GPR, HAP and loss to lease).'],
  ['RECAP', 'Concession recapture: a % of the other concession lines.'],
  ['%PRIOR DQ', "Prior-period collections: a % of the PREVIOUS month's delinquency."],
  ['SAME MO', 'The same calendar month of the trailing-12 × the increase factor.'],
  ['WAVG', '1-2-1 weighted average of the month before, the month and the month after × the factor.'],
  ['FLATLINE', 'The same amount every month: the trailing-12 total ÷ 12 × the factor, or a $ per month / $ per year you type.'],
  ['LAST', 'The last actual month, the same every month. ⚠LAST = that month is far off the average.'],
  ['TURNS', 'The trailing-12 total placed on lease expirations, one month later.'],
  ['T12·TURNS', "Last year's dollars placed on the months with projected move-ins; the year total stays at the T12."],
  ['<$1K', 'NOT budgeted: the trailing-12 was at or under $1,000 and the template drops it. Click to budget it.'],
  ['CHG', 'Rent-roll charges (pet, garage, storage…) × 12.'],
  ['FLAT FEE', 'Flat utility fee per occupied unit: last actual month × budgeted occupancy.'],
  ['CORP', "Corporate budget suggestion from the Yardi template."],
  ['$/UNIT', 'Corporate rate: $ per unit per year ÷ 12, plus a flat $ per month.'],
  ['%INC', "Management fee: % of the prior month's total income."],
  ['PAY', 'Wages from the Payroll tab roster (or a payroll model). PAY·prelim = raise entries are not finalized.'],
  ['%WAGES', "A payroll line as a % of that month's budgeted wages (same-month historical ratio)."],
  ['DEBT', 'Interest / principal from the Yardi amortization schedule.'],
  ['ZERO', 'Zeroed on purpose.'],
  ['ZERO·SMALL', 'A small trailing-12 line zeroed out (More → Small T12 lines).'],
  ['MOVED→gl', "A small trailing-12 line whose history was moved onto another GL; that GL's formula budgets it."],
  ['+n MOVED', 'A second chip: this GL took the history of n small T12 lines before its formula read it.'],
  ['SMOOTHED', "A second chip: the line's trailing-12 was smoothed before its formula read it. A catch-up bill gives its excess back to the missed months before it, credits are netted, and a month still at nothing is brought up to the months around it, with the T12 total kept. On by default for the utility bills; turn it off or on from the row menu."],

  ['+ SMOOTH', 'A second chip: missed-bill smoothing applied on top of the line formula (months fixed, rounded to $5).'],
  ['MAN', 'Typed by hand; formulas do not touch it until it is unlocked.'],
  ['VAC n%', "A second chip on a wage row: n% position vacancy taken off its wages (the row's box); taxes and benefits follow."],
  ['IMPORT·n MO', 'A second chip: n months set by an accepted workbook import (the cells in blue, dotted underline). Typing over a month makes it your own.'],
  ['TOTAL', 'A year total typed by hand, spread on the previous shape.'],
  ['—', 'No formula and no dollars.'],
  ['tag*', 'A formula line whose cells were then revised by hand.'],
];
function openTagKey() {
  let dlg = document.getElementById('tagkey-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'tagkey-dlg'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<h2>Chip key</h2>
    <table class="list" style="font-size:12.5px">${TAG_KEY.map(([t, d]) => `<tr><td style="white-space:nowrap"><span class="drv" style="background:var(--soft)">${esc(t)}</span></td><td>${esc(d)}</td></tr>`).join('')}</table>
    <p style="font-size:12.5px; margin:10px 0 0"><span class="hardkey">1,234</span> — a cell in bold in this colour is <b>hard-coded</b>: typed by hand. When a whole line was fixed at once (a typed total, an import) every month of it is marked. A smoothed line is not marked: its formula still drives it.</p>
    <p style="font-size:12.5px; margin:6px 0 0"><span class="hardkey">🔒 1,234</span> — a vacancy (5031) month with the lock is <b>held</b>: typed as a % of GPR in the row under the line, or typed as dollars. Hover the cell for which; clear the % box (or 🔓 the line) to release it.</p>
    <p style="font-size:12.5px; margin:6px 0 0"><span class="revkey">1,234</span> — bold in this colour, on a <b>REVIEW</b> line: set by the ND 2027 Budget Review workbook (a contract, a KB rule, a floor). Hover the number for the review row behind it — item, action, firmness, basis and source.</p>
    <div class="row" style="justify-content:flex-end; margin-top:10px"><button class="btn" id="tagkey-x">Close</button></div>`;
  dlg.querySelector('#tagkey-x').addEventListener('click', () => dlg.close());
  dlg.showModal();
}


/* ---- saved formula sets (Troy 2026-11-09): a named recipe saved from a budget and PICKED
   when another is started — never a silent default ---- */
function formulaSetOptions(cur) {
  const sets = (S.state && S.state.formulaSets) || [];
  const opt = (v, label) => `<option value="${esc(String(v))}" ${String(cur || '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  return `<option value="">— pick a formula set —</option>`
    + sets.map((x) => opt(x.id, `${x.name} · ${x.rules} lines · from ${x.source || '?'} · ${new Date(x.created_at).toLocaleDateString()}`)).join('')
    + `<option disabled>──────────</option>`
    + opt('template', 'Template defaults only (no saved set)')
    + opt('grks', 'GRKS 2026 draft (the old default)');
}
/* a deliberate zero-out ("Zero out row" saves it as an edited line) — it travels in saved sets and section copies */
const zeroedLine = (l) => !!l && !!l.driver && l.driver.method === 'zero' && !l.driver.revised && (l.months || []).every((v) => !Number(v));
async function saveFormulaSet(b) {
  const lines = (S.bv.lines || []).filter((l) => (!l.override && l.driver && l.driver.method === 'baseline') || zeroedLine(l));
  const hard = (S.bv.lines || []).filter((l) => l.override && !zeroedLine(l)).length;
  const name = (prompt(`Save this budget's formulas under a name.\n\nSaved: ${lines.length} line formulas (shape, increase factor, rounding, zero-outs) and the formula settings (category factors, cost drift, loss-to-lease renewal / burnoff, vacancy curve, payroll basis).\nNOT saved: ${hard} hand-typed line${hard === 1 ? '' : 's'}, any dollar amount, GPR steps, the vacancy average, expirations.\n\nName:`, `${b.property_code.toUpperCase()} ${b.year}`) || '').trim();
  if (!name) return;
  try {
    let r;
    try { r = await POST('/formula-sets', { name, budgetId: b.id }); }
    catch (e) {
      if (!/already exists/.test(e.message) || !confirm(`${e.message}. Replace it with this budget's formulas?`)) throw e;
      r = await POST('/formula-sets', { name, budgetId: b.id, overwrite: true });
    }
    await refreshState();
    alert(`Saved "${r.name}" — ${r.rules} line formulas. It is now a choice when a budget is started, and under More → Apply a saved formula set….`);
  } catch (e) { alert(e.message); }
}
function openApplyFormulaSet(b) {
  let dlg = document.getElementById('fset-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'fset-dlg'; document.body.appendChild(dlg); }
  const cur = (S.bv.budget.inputs || {}).rulesFrom || null;
  const sets = (S.state && S.state.formulaSets) || [];
  dlg.innerHTML = `<h2>Apply a saved formula set</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">This budget is on: <b>${cur ? esc(cur.name) : 'no chosen set (the old GRKS default)'}</b>. Applying a set gives this budget the set's line formulas, fits, increase %s, seasonality picks and formula settings, rebuilds the lines a row tool made on the source (WAVG, T3, seller line, Minot $/unit, T12 curve, links to another GL) on <b>this</b> property's own data, smooths the lines the source smoothed, and re-ties the compare-card categories the source tied to this budget's own UW. <b>Kept:</b> hand-typed lines and dollars, GPR, expirations. One Undo reverses it.</p>
    <select id="fs-pick" style="width:100%">${formulaSetOptions('')}</select>
    <label style="display:block; margin-top:8px; font-size:12.5px" title="Vacancy % (average and single months), the % of GPR lines (DQ, concessions…), prior-period collections, bad debt recovery, collection fee, utility recovery, the acquisition-plan fit and the compare-card targets, as the source had them"><input type="checkbox" id="fs-assume" checked> Also the assumption %s: vacancy, DQ, collections, recovery, fee, plan fit, targets</label>
    <div id="fs-out" style="margin-top:8px"></div>
    ${S.auth && S.auth.isAdmin && sets.length ? `<div style="margin-top:8px; font-size:12px" class="muted">Saved sets: ${sets.map((x) => `${esc(x.name)} <button class="rb" data-fsdel="${x.id}" title="Delete this saved set — budgets already on it keep their copy">🗑</button>`).join(' · ')}</div>` : ''}
    <div class="err" id="fs-err"></div>
    <div class="row" style="justify-content:flex-end; margin-top:10px"><button class="btn sub" id="fs-x">Cancel</button> <button class="btn" id="fs-go">Apply &amp; recalculate</button></div>`;
  dlg.querySelector('#fs-x').addEventListener('click', () => dlg.close());
  dlg.querySelectorAll('[data-fsdel]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm('Delete this saved formula set? Budgets already on it keep their own copy.')) return;
    await DEL(`/formula-sets/${btn.dataset.fsdel}`); await refreshState(); dlg.close(); openApplyFormulaSet(b);
  }));
  dlg.querySelector('#fs-go').addEventListener('click', async () => {
    const v = dlg.querySelector('#fs-pick').value;
    if (!v) { dlg.querySelector('#fs-err').textContent = 'Pick a formula set.'; return; }
    const go = dlg.querySelector('#fs-go');
    go.disabled = true; go.textContent = 'Applying…';
    try {
      pushUndo();
      const r = await POST(`/budgets/${b.id}/formula-set`, { formulaSet: v, assume: dlg.querySelector('#fs-assume').checked });
      const rp = r.setReplay; delete r.setReplay; S.bv = r;
      go.textContent = 'Rebuilding lines…';
      const out = await replayFormulaSet(b, rp);
      render();
      dlg.querySelector('#fs-out').innerHTML = replayReportHtml(rp, out);
      go.remove(); dlg.querySelector('#fs-x').textContent = 'Close';
      dlg.querySelector('#fs-pick').disabled = true; dlg.querySelector('#fs-assume').disabled = true;
    } catch (e) { dlg.querySelector('#fs-err').textContent = e.message; go.disabled = false; go.textContent = 'Apply & recalculate'; }
  });
  dlg.showModal();
}

/* ---- section increase % (Troy 2026-11-10): one box on a section header sets the increase for
   every history-based line under it. A row with its own % and any hand-typed line keep theirs. ---- */
const SEC_PCT_SECTIONS = new Set(['other_income', 'fixed_admin', 'admin', 'corporate_events', 'marketing', 'utilities', 'in_house_maint', 'exterior_cam', 'contract_services', 'rehab_replacement']);
function secPctBoxHtml(bv, hdr, linesByGl) {
  if (!bv.annual || !SEC_PCT_SECTIONS.has(hdr.section)) return '';
  const bl = (bv.budget.inputs || {}).baseline || {};
  const own = bl.glGrowth || {}, shaped = bl.glShape || {};
  let follow = 0, keep = 0; const shapesNow = new Set();
  for (const a of S.state.coa) {
    if (a.kind !== 'detail' || a.section !== hdr.section) continue;
    const l = linesByGl.get(a.code);
    if (!l || !l.driver) continue;
    if (l.override) { if (l.months.some((v) => v)) keep++; continue; }
    if (l.driver.method !== 'baseline') { if (l.months.some((v) => v)) keep++; continue; }   // corporate rate, fee, suggestion… their own formula
    if (own[a.code] != null) keep++; else follow++;
    shapesNow.add(l.driver.shape || '');
  }
  if (!follow && !keep) return '';
  const cur = (bl.secGrowth || {})[hdr.section];
  return ` <span class="secpct" title="Increase % for every history-based line in ${esc(hdr.name)}: ${follow} line${follow === 1 ? '' : 's'} follow it${keep ? `; ${keep} keep their own (a % typed on the row, a hand-typed line, or a line with its own formula)` : ''}. Blank = each line's usual factor. Enter applies and recalculates.">increase <input class="secpct-in" data-secpct="${esc(hdr.section)}" value="${cur != null ? +(cur * 100).toFixed(2) : ''}" placeholder="—"> % <span class="muted">· ${follow} line${follow === 1 ? '' : 's'}${keep ? `, ${keep} keep their own` : ''}</span>${secShapeHtml(hdr, shapesNow)}${secFitHtml(hdr)}</span>`;
}

/* ---- section formula (Troy 2026-11-10): one pick on a section header sets how every history-based
   line under it is built (e.g. Contractor off "T12 / 12"). Hand-typed lines and lines with their own
   formula (corporate rate, fee, suggestion) are not touched. ---- */
/* ONE flat option (Troy 2026-11-11: "way too many options for flatlining, please cut all but main one"):
   "Average of active months" and "Last actual month, flat" are no longer offered anywhere. Lines already on
   them keep working and are labelled "(retired)" so nothing moves unasked. */
const SEC_SHAPES = [['actual', 'Same month last year'], ['wavg', '1-2-1 weighted months'], ['flat', 'T12 ÷ 12, flat'], ['last', 'Most recent month, flat (e.g. MTM)'], ['curve', 'T12 on the seasonal curve'], ['turns', 'Turnover curve (lease expirations + 1 month)']];
const RETIRED_SHAPES = [['avgnz', 'Average of active months (retired)']];
const shapeLabel = (k) => ([...SEC_SHAPES, ...RETIRED_SHAPES].find((x) => x[0] === k) || [k, k])[1];
function secShapeHtml(hdr, shapesNow) {
  const now = [...shapesNow].filter(Boolean);
  if (!now.length) return '';
  const one = now.length === 1 ? now[0] : null;
  return `<select class="secshape-in" data-secshape="${esc(hdr.section)}" title="How every history-based line in ${esc(hdr.name)} is built. Picking one sets it on all of them and recalculates; hand-typed lines and lines with their own formula keep theirs. Then More → Copy section formulas to other budgets… to give the same change to other properties.">
    <option value="" selected>${one ? `formula: ${SHAPE_CHIP[one] ? SHAPE_CHIP[one][1] + ' · ' : ''}` + esc(shapeLabel(one)) : 'formula: mixed'}</option>
    ${SEC_SHAPES.filter((x) => x[0] !== one).map(([k, t]) => shapeOpt(k, `set all to: ${t}`)).join('')}
    <option value="__clear">clear row choices (back to the default)</option>
    <option value="__defaults">change the DEFAULT for every budget…</option></select>`;
}
/* FIT TO T12 (Troy 2026-11-11): lines on a curve (turnover / seasonal) can lean toward their own T12 months.
   One box on the section header sets it for every curve line under it; 0 / blank = the pure curve, 100 = the
   T12 months themselves. The year total does not change, only where it lands. */
const FIT_SHAPES = new Set(['turns', 'curve']);
/* fit works on ANY line with its own T12 (Troy 2026-11-11) — not contracts, debt, zero / dropped / typed lines */
const FIT_SKIP = new Set(['manual', 'zero', 'dropped', 'contract', 'debtService', 'interest']);
const hasT12 = (gl) => { const h = S.bv && S.bv.hist && S.bv.hist.t12; return !!(h && h.cal[gl] && h.cal[gl].some((v) => v)); };
const fitOfLine = (l) => (l && l.driver ? (l.driver.fit || l.driver.fitT12 || 0) : 0);
/* A FIT chip on every line that can lean toward its own T12 (Troy 2026-11-11: "I need a chip to individually fit
   a line to T12 curve"). Faint "FIT" = off; "FIT n%" = set. Click → 0 / 25 / 50 / 75 / 100 or a typed %. Same
   setting as the row menu's "Fit to T12 %…" and the section box (baseline.glFit); the year total never moves. */
const fitEligible = (gl, l) => !!(l && hasT12(gl) && !(l.driver && FIT_SKIP.has(l.driver.method) && !l.override));
const fitPctOf = (gl, l) => Math.round((((((S.bv && S.bv.budget && S.bv.budget.inputs) || {}).baseline || {}).glFit || {})[gl] ?? fitOfLine(l)) * 100);
function fitChipHtml(gl, l) {
  // an import that took the line over is not refit (the engine skips a hand-set line), so no FIT there (Troy 2026-12-04)
  if (!fitEligible(gl, l) || importShapeFor(l)) return '';
  const p = fitPctOf(gl, l);
  return `<button class="drv drv-t12 fitchip${p ? '' : ' off'}" data-fitgl="${esc(gl)}" style="margin-left:3px" title="Fit to T12: lean this line's months ${p ? `${p}% ` : ''}toward its own trailing-12 months — the year total does not change. Click to set.">${p ? `FIT ${p}%` : 'FIT'}</button>`;
}
async function setLineFit(b, gl, pct, to) {
  const bl = ((S.bv.budget.inputs || {}).baseline) || {};
  const line = S.bv.lines.find((x) => x.gl_code === gl);
  pushUndo();
  if (line && line.override) S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
  const glFitTo = { ...(bl.glFitTo || {}) };
  if (to === 'flat') glFitTo[gl] = 'flat'; else if (to) delete glFitTo[gl];
  S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glFit: { ...(bl.glFit || {}), [gl]: pct / 100 }, glFitTo } } });
  render();
}
function openFitChip(b, gl, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const line = S.bv.lines.find((x) => x.gl_code === gl);
  const acc = (S.state.coa || []).find((a) => a.code === gl) || {};
  const cur = fitPctOf(gl, line);
  // toward the T12 months (default) or a flat month (Kara 2026-11-23: "a FIT feature option be a % of flat vs turns")
  let to = ((((S.bv.budget.inputs || {}).baseline || {}).glFitTo || {})[gl]) === 'flat' ? 'flat' : 't12';
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = `<div class="rm-head">${esc(gl)} ${esc(acc.name || '')} — fit</div>
    <div class="muted" style="font-size:11px; padding:0 8px 4px; max-width:260px">How far the months lean away from the formula's own shape. 0 = the formula's months, 100 = all the way. The year total does not change.</div>
    <div class="fitrow" style="display:flex; gap:4px; padding:2px 8px 6px; align-items:center"><span class="muted" style="font-size:11px">toward</span><button data-fto="t12"${to === 't12' ? ' class="on"' : ''} title="This GL's own trailing-12 months">T12 months</button><button data-fto="flat"${to === 'flat' ? ' class="on"' : ''} title="The same amount every month (50% = half the formula's curve, half flat)">flat</button></div>
    <div class="fitrow" style="display:flex; gap:4px; padding:2px 8px 6px; flex-wrap:wrap">${[0, 25, 50, 75, 100].map((v) => `<button data-fv="${v}"${v === cur ? ' class="on"' : ''}>${v}%</button>`).join('')}</div>
    <div class="fitrow" style="display:flex; gap:4px; align-items:center; padding:0 8px 6px"><input data-fin value="${cur}" style="width:54px; text-align:right"> % <button class="primary" data-fapply>Apply</button></div>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.left + window.scrollX - 40)}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  const go = (v) => { if (!(Number.isFinite(v) && v >= 0 && v <= 100)) { alert('Fit is a % from 0 to 100.'); return; } menu.remove(); setLineFit(b, gl, v, to).catch((err) => alert(err.message)); };
  menu.querySelectorAll('[data-fto]').forEach((x) => x.addEventListener('click', () => { to = x.dataset.fto; menu.querySelectorAll('[data-fto]').forEach((y) => y.classList.toggle('on', y === x)); }));
  menu.querySelectorAll('[data-fv]').forEach((x) => x.addEventListener('click', () => go(Number(x.dataset.fv))));
  const inp = menu.querySelector('[data-fin]');
  menu.querySelector('[data-fapply]').addEventListener('click', () => go(parseFloat(String(inp.value).replace(/[%,]/g, ''))));
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(parseFloat(String(inp.value).replace(/[%,]/g, ''))); });
  inp.focus(); inp.select();
}
function secFitLines(section) {
  const lines = new Map((S.bv.lines || []).map((l) => [l.gl_code, l]));
  return S.state.coa.filter((a) => a.kind === 'detail' && a.section === section).map((a) => lines.get(a.code))
    .filter((l) => l && !l.override && l.driver && !FIT_SKIP.has(l.driver.method) && hasT12(l.gl_code));
}
function secFitHtml(hdr) {
  const ls = secFitLines(hdr.section);
  if (!ls.length) return '';
  const vals = new Set(ls.map((l) => Math.round(fitOfLine(l) * 100)));
  const cur = vals.size === 1 ? [...vals][0] : null;
  return ` <span class="secfit" title="Fit to T12: how far the ${ls.length} line${ls.length === 1 ? '' : 's'} in ${esc(hdr.name)} lean toward their OWN trailing-12 months, whatever formula builds them. 0 = the formula's own months, 50 = half and half, 100 = the T12 months themselves. Each line's year total stays the same; only the months move. Enter applies.">fit to T12 <input class="secfit-in" data-secfit="${esc(hdr.section)}" value="${cur == null ? '' : cur || ''}" placeholder="${cur == null ? 'mixed' : '0'}" style="width:42px; text-align:right; border:1px solid var(--line); border-radius:5px; padding:1px 4px; font-size:11.5px"> %</span>`;
}
async function setFit(b, gls, pctVal) {
  const bl = (S.bv.budget.inputs || {}).baseline || {};
  const glFit = { ...(bl.glFit || {}) };
  for (const gl of gls) { if (pctVal > 0) glFit[gl] = Math.min(1, pctVal / 100); else glFit[gl] = 0; }
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glFit } } });
  render();
}
async function setSectionShape(b, section, shape) {
  if (shape === '__defaults') { render(); return openDefaultFormulas(section); }
  const inp = S.bv.budget.inputs || {}, bl = inp.baseline || {};
  const lines = new Map((S.bv.lines || []).map((l) => [l.gl_code, l]));
  const glShape = { ...(bl.glShape || {}) }; let n = 0, skipped = 0;
  for (const a of S.state.coa) {
    if (a.kind !== 'detail' || a.section !== section) continue;
    const l = lines.get(a.code);
    if (!l || l.override || !l.driver || !['baseline', 'dropped'].includes(l.driver.method)) { if (l && l.months.some((v) => v)) skipped++; continue; }
    if (shape === '__clear') { if (glShape[a.code] != null) { delete glShape[a.code]; n++; } } else { glShape[a.code] = shape; n++; }
  }
  // never a silent nothing: say why no line took it
  if (!n) { alert(shape === '__clear' ? 'No line in this section has a formula picked on this budget.' : `No line in this section could take that formula: ${skipped} line${skipped === 1 ? ' is' : 's are'} hand-typed or built by their own formula (corporate rate, fee, suggestion). Release a hand-typed line first (row menu: Reset to engine formula).`); render(); return; }
  if (shape === 'turns' && !budgetHasExpirations()) alert('This budget has no lease expirations yet (UAD, typed expirations or the Yardi template). The turnover curve has nothing to follow, so these lines stay flat until expirations are loaded.');
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glShape } } });
  render();
  toastMsg(`${n} line${n === 1 ? '' : 's'} set${skipped ? `, ${skipped} hand-typed / own-formula left alone` : ''}`);
}
function budgetHasExpirations() {
  return (S.bv.lines || []).some((l) => l.driver && l.driver.shape === 'turns' && l.driver.turns > 0) || ((S.bv.budget.inputs || {}).expirations || []).some((v) => v) || (S.bv.leaseCount || 0) > 0 || ((S.bv.template || {}).leaseExpirations || []).some((v) => v);
}
function toastMsg(text) {
  let t = document.getElementById('toast-msg');
  if (!t) { t = document.createElement('div'); t.id = 'toast-msg'; t.style.cssText = 'position:fixed; bottom:18px; left:50%; transform:translateX(-50%); background:#1f2937; color:#fff; padding:8px 14px; border-radius:8px; font-size:13px; z-index:9999; box-shadow:0 4px 14px rgba(0,0,0,.25)'; document.body.appendChild(t); }
  t.textContent = text; t.style.display = 'block';
  clearTimeout(toastMsg.h); toastMsg.h = setTimeout(() => { t.style.display = 'none'; }, 4000);
}

/* ---- DEFAULT FORMULAS (Troy 2026-11-11: "If I am able to change default curves used, it is entirely too
   difficult to find... those changes should flow through into anyone using default templates as well").
   One screen, opened from the dashboard, the budget toolbar, the More menu and every section's formula
   pick. Per GL: the default formula and the seasonal curve; one pick per section sets them all. Saved for
   everyone; budgets not on a named saved set take it at their next recalculation (offered right after). ---- */
async function openDefaultFormulas(focusSection) {
  let dlg = document.getElementById('dform-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'dform-dlg'; dlg.style.width = 'min(980px, 96vw)'; document.body.appendChild(dlg); }
  dlg.innerHTML = '<h2>Default formulas</h2><span class="muted">Loading…</span>'; dlg.showModal();
  let d;
  try { d = await GET('/default-formulas'); } catch (e) { dlg.innerHTML = `<h2>Default formulas</h2><div class="err">${esc(e.message)}</div><div class="foot"><button class="btn sub" id="df-x">Close</button></div>`; dlg.querySelector('#df-x').addEventListener('click', () => dlg.close()); return; }
  const admin = !!(S.auth && S.auth.isAdmin);
  const label = shapeLabel;
  const secs = [];
  for (const r of d.rows) { let s = secs.find((x) => x.key === r.section); if (!s) { s = { key: r.section, name: r.sectionName, rows: [] }; secs.push(s); } s.rows.push(r); }
  const dis = admin ? '' : 'disabled';
  const codes = (list) => list.map((x) => `${esc(String(x.code).toUpperCase())} ${x.year}`).join(', ');
  dlg.innerHTML = `<h2>Default formulas <span class="muted" style="font-weight:400; font-size:13px">— how each line is built when nobody picked otherwise</span></h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">Shared by everyone. <b>Applies to ${d.follow.length} budget${d.follow.length === 1 ? '' : 's'}</b> on the defaults${d.follow.length ? ` (${codes(d.follow)})` : ''} and to every budget started on them later. A formula picked on a budget itself (row, section or Formula for lines) still wins there, and hand-typed lines never move.${d.named.length ? ` <b>Not touched:</b> ${d.named.length} budget${d.named.length === 1 ? '' : 's'} on a named saved set (${d.named.map((x) => `${esc(String(x.code).toUpperCase())} ${x.year}`).join(', ')}).` : ''} ${admin ? 'Saving shows each budget\'s NOI before and after; nothing recalculates until you confirm.' : 'Only an admin can change these.'}</p>
    <div class="row" style="margin-bottom:6px"><input id="df-q" placeholder="find a line or section…" style="flex:1; border:1px solid var(--line); border-radius:6px; padding:5px 8px">
      <span class="muted" style="font-size:12px">Seasonal curve is used by “T12 on the seasonal curve”.</span></div>
    <div id="df-body" style="max-height:56vh; overflow:auto; border:1px solid var(--line); border-radius:8px; padding:4px 10px">
      ${secs.map((s) => `<div class="df-sec" data-sec="${esc(s.key)}">
        <div style="display:flex; align-items:center; gap:8px; margin:10px 0 4px; position:sticky; top:0; background:var(--card, #fff); padding:3px 0"><b style="text-transform:uppercase; font-size:12px; color:var(--dim)">${esc(s.name)}</b> <span class="muted" style="font-size:11.5px">${s.rows.length} lines</span>
          <select data-secset="${esc(s.key)}" ${dis} style="margin-left:auto"><option value="">set the whole section to…</option>${SEC_SHAPES.map(([k, t]) => shapeOpt(k, t)).join('')}<option value="__none">not set (built-in)</option></select></div>
        <table class="list" style="margin:0">${s.rows.map((r) => `<tr data-row="${r.gl}" data-find="${esc((r.gl + ' ' + r.name + ' ' + s.name).toLowerCase())}"><td style="width:46%">${r.gl} ${esc(r.name)}</td>
          <td><select data-df="${r.gl}" data-was="${r.shape || ''}" ${dis}><option value="" ${r.shape ? '' : 'selected'}>not set — built-in: ${label(r.builtin)}${r.grks && r.grks !== r.builtin ? ` (old GRKS budgets: ${label(r.grks)})` : ''}</option>${[...SEC_SHAPES, ...RETIRED_SHAPES.filter((x) => x[0] === r.shape)].map(([k, t]) => shapeOpt(k, t, r.shape === k ? 'selected' : '')).join('')}</select></td>
          <td style="width:130px"><select data-cv="${r.gl}" data-was="${esc(r.curve)}" ${dis} title="The seasonal curve of this GL">${d.curves.map((c) => `<option value="${c}" ${r.curve === c ? 'selected' : ''}>${c} curve</option>`).join('')}</select></td></tr>`).join('')}</table></div>`).join('')}
    </div>
    <div class="err" id="df-err"></div>
    <div class="foot"><span class="muted" id="df-n" style="margin-right:auto; font-size:12px"></span><button class="btn sub" id="df-x">Close</button>${admin ? ' <button class="btn" id="df-go">Save defaults</button>' : ''}</div>`;
  const q = (s) => dlg.querySelector(s);
  const changed = () => ({
    shapes: Object.fromEntries([...dlg.querySelectorAll('[data-df]')].filter((x) => x.value !== x.dataset.was).map((x) => [x.dataset.df, x.value])),
    curves: Object.fromEntries([...dlg.querySelectorAll('[data-cv]')].filter((x) => x.value !== x.dataset.was).map((x) => [x.dataset.cv, x.value])),
  });
  const count = () => { const c = changed(); const n = Object.keys(c.shapes).length + Object.keys(c.curves).length; q('#df-n').textContent = n ? `${n} change${n === 1 ? '' : 's'} not saved yet` : ''; dlg.querySelectorAll('[data-df],[data-cv]').forEach((x) => { x.style.fontWeight = x.value !== x.dataset.was ? '700' : ''; }); };
  dlg.querySelectorAll('[data-df],[data-cv]').forEach((x) => x.addEventListener('change', count));
  dlg.querySelectorAll('[data-secset]').forEach((sel) => sel.addEventListener('change', () => {
    const v = sel.value; if (!v) return;
    dlg.querySelectorAll(`.df-sec[data-sec="${sel.dataset.secset}"] [data-df]`).forEach((x) => { if (x.closest('tr').style.display !== 'none') x.value = v === '__none' ? '' : v; });
    sel.value = ''; count();
  }));
  q('#df-q').addEventListener('input', (e) => {
    const w = e.target.value.trim().toLowerCase();
    dlg.querySelectorAll('[data-row]').forEach((tr) => { tr.style.display = !w || tr.dataset.find.includes(w) ? '' : 'none'; });
    dlg.querySelectorAll('.df-sec').forEach((sec) => { sec.style.display = [...sec.querySelectorAll('[data-row]')].some((tr) => tr.style.display !== 'none') ? '' : 'none'; });
  });
  q('#df-x').addEventListener('click', () => dlg.close());
  if (focusSection) { const t = dlg.querySelector(`.df-sec[data-sec="${focusSection}"]`); if (t) t.scrollIntoView({ block: 'start' }); }
  const go = q('#df-go');
  if (go) go.addEventListener('click', async () => {
    const c = changed();
    if (!Object.keys(c.shapes).length && !Object.keys(c.curves).length) { q('#df-err').textContent = 'Nothing changed.'; return; }
    go.disabled = true;
    try {
      const r = await PUT('/default-formulas', c);
      await refreshState();
      dlg.close();
      const ids = (r.follow || []).map((x) => x.id);
      const h = holdFinal(ids);
      if (h.ids.length) openRecalcMany(h.ids, h.held);
      else alert(h.held.length ? `Saved. The budgets on the defaults are all Submitted, Approved or Posted (${h.held.map((x) => x.label).join(', ')}): none is recalculated. Tick one on the dashboard and Recalculate… to bring it onto the new defaults.` : 'Saved. No budget is on the defaults right now; budgets started on them later will use this.');
    } catch (e) { q('#df-err').textContent = e.message; go.disabled = false; }
  });
}

/* ---- several edited Budget Drafts at once (Troy 2026-11-30: "a way to drop in / import multiple budgets at the same
   time … like draft workbooks"). Pick or drop the files (or the drafts zip); each site is matched to its budget (change
   it in the list), then held on that budget's import review — the same GL-by-GL accept / flag / deny as one import. ---- */
const irWaiting = (b) => Number(b && b.dash && b.dash.importWaiting) || 0;
function openImportDrafts() {
  const dlg = ensureDlg('impd-dlg');
  dlg.style.width = 'min(980px, 95vw)';
  let files = [];
  const pickHtml = `<label class="impd-drop" id="impd-drop"><input type="file" id="impd-f" accept=".xlsx,.zip" multiple hidden>
      <b>Drop Budget Draft workbooks here</b> or click to pick them<div class="muted" style="font-size:11.5px">Several .xlsx at once, or the zip the Export menu gives</div></label>`;
  const foot = (btns) => `<div class="err" id="impd-err"></div><div class="row" style="justify-content:space-between; align-items:center; margin-top:10px"><span class="muted" id="impd-n"></span><span>${btns}</span></div>`;
  const start = () => {
    dlg.innerHTML = `<h2>Import edited Budget Drafts</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">Each workbook goes to its budget's import review: the GLs it changed, compared with what it was exported with. Nothing changes on a budget until you accept GLs there.</p>
      ${pickHtml}${foot('<button class="btn sub" id="impd-x">Close</button>')}`;
    dlg.querySelector('#impd-x').addEventListener('click', () => dlg.close());
    const drop = dlg.querySelector('#impd-drop');
    dlg.querySelector('#impd-f').addEventListener('change', (e) => { if (e.target.files.length) preview([...e.target.files]); });
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('on'); }));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('on'); }));
    drop.addEventListener('drop', (e) => { const fs = [...(e.dataTransfer.files || [])]; if (fs.length) preview(fs); });
  };
  const send = (assign, dryRun) => {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    if (dryRun) fd.append('dryRun', '1');
    if (assign) fd.append('assign', JSON.stringify(assign));
    return POST('/import-drafts', fd);
  };
  const where = (x) => `${esc(x.file)}${x.sheet ? ` <span class="muted">· ${esc(x.sheet)}</span>` : ''}`;
  const skippedHtml = (r) => (r.skipped || []).map((s) => `<tr class="muted"><td></td><td>${esc(s.file)}</td><td colspan="2">${esc(s.error)}</td></tr>`).join('');
  async function preview(fs) {
    files = fs;
    dlg.querySelector('#impd-n').textContent = `Reading ${fs.length} file${fs.length === 1 ? '' : 's'}…`;
    let r;
    try { r = await send(null, true); } catch (e) { dlg.querySelector('#impd-err').textContent = e.message; dlg.querySelector('#impd-n').textContent = ''; return; }
    const what = (p) => !p ? '' : !p.gls && !p.capital && !p.small ? '<span class="muted">nothing differs from the export</span>'
      : `${p.gls} GL${p.gls === 1 ? '' : 's'} to review · ${p.cells} month${p.cells === 1 ? '' : 's'}${p.notes ? ` · ${p.notes} note${p.notes === 1 ? '' : 's'}` : ''}${p.capital ? ` · capital ${money(p.capital.from)} → ${money(p.capital.to)}` : ''}${p.small ? ` · ${p.small} GL${p.small === 1 ? '' : 's'} of $1,000 or less go in by default` : ''}
         <div class="muted" style="font-size:11px">compared with ${esc(p.base)}${p.waiting ? ` · ${p.waiting} GL${p.waiting === 1 ? '' : 's'} already waiting there (the same GLs are replaced)` : ''}</div>`;
    const rows = r.items.map((x) => `<tr data-k="${esc(x.key)}">
        <td><input type="checkbox" data-ik="${esc(x.key)}" ${x.error || !x.match ? '' : 'checked'} ${x.error ? 'disabled' : ''}></td>
        <td>${where(x)}</td>
        <td>${x.error ? '' : `<select data-to="${esc(x.key)}"><option value="0">— pick a budget —</option>${x.options.map((o) => `<option value="${o.id}" ${o.id === x.match ? 'selected' : ''}>${esc(o.code)} ${o.year} ${o.type === 'annual' ? 'annual' : 'acquisition'}${o.label ? ` · ${esc(o.label)}` : ''}</option>`).join('')}</select>`}</td>
        <td>${x.error ? `<span class="gout">${esc(x.error)}</span>` : `${x.warn ? `<div class="gout" style="font-size:11.5px">${esc(x.warn)}</div>` : ''}<span data-what="${esc(x.key)}">${what(x.preview)}</span>`}</td></tr>`).join('');
    dlg.innerHTML = `<h2>Import edited Budget Drafts</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">Check which budget each workbook goes to. The ticked ones are held on that budget's import review, where you accept, flag or deny each GL the workbook changed by more than $1,000; changes of $1,000 or less go in by default (a save point first).</p>
      <div style="max-height:56vh; overflow:auto"><table class="rftbl"><tr><th></th><th>Workbook</th><th>Goes to</th><th>What it changed</th></tr>${rows}${skippedHtml(r)}</table></div>
      ${foot('<button class="btn sub" id="impd-back">Pick other files</button> <button class="btn sub" id="impd-x">Cancel</button> <button class="btn" id="impd-go">Hold for review</button>')}`;
    const keyed = (k) => r.items.find((x) => x.key === k);
    const count = () => {
      const n = [...dlg.querySelectorAll('input[data-ik]:checked')].filter((c) => Number(dlg.querySelector(`select[data-to="${c.dataset.ik}"]`)?.value)).length;
      dlg.querySelector('#impd-n').textContent = `${n} of ${r.items.filter((x) => !x.error).length} ticked`;
      const go = dlg.querySelector('#impd-go'); go.disabled = !n; go.textContent = `Hold ${n} for review`;
    };
    dlg.querySelectorAll('select[data-to]').forEach((s) => s.addEventListener('change', () => {
      const k = s.dataset.to, x = keyed(k);
      const box = dlg.querySelector(`input[data-ik="${k}"]`); box.checked = Number(s.value) > 0;
      // the counts were worked out against the matched budget
      const w = dlg.querySelector(`[data-what="${k}"]`); if (w) w.innerHTML = Number(s.value) === x.match ? what(x.preview) : '<span class="muted">worked out when held</span>';
      count();
    }));
    dlg.querySelectorAll('input[data-ik]').forEach((c) => c.addEventListener('change', count));
    count();
    dlg.querySelector('#impd-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#impd-back').addEventListener('click', start);
    dlg.querySelector('#impd-go').addEventListener('click', async () => {
      const assign = {};
      for (const x of r.items) {
        const on = dlg.querySelector(`input[data-ik="${x.key}"]`);
        assign[x.key] = on && on.checked ? Number(dlg.querySelector(`select[data-to="${x.key}"]`)?.value) || 0 : 0;
      }
      const go = dlg.querySelector('#impd-go'); go.disabled = true; go.textContent = 'Holding…';
      try { done(await send(assign, false)); await refreshState(); render(); }
      catch (e) { dlg.querySelector('#impd-err').textContent = e.message; count(); }
    });
  }
  function done(r) {
    const held = r.items.filter((x) => x.held);
    const rows = r.items.map((x) => `<tr>
        <td>${where(x)}</td>
        <td>${x.held ? `<b>${esc((x.options.find((o) => o.id === x.budgetId) || {}).code || '')} ${(x.options.find((o) => o.id === x.budgetId) || {}).year || ''}</b>` : ''}</td>
        <td>${x.error ? `<span class="gout">${esc(x.error)}</span>` : x.held ? (x.held.gls || x.held.capital || x.held.small ? `${x.held.gls} GL${x.held.gls === 1 ? '' : 's'} · ${x.held.cells} month${x.held.cells === 1 ? '' : 's'}${x.held.capital ? ' · capital' : ''} <span class="muted">(${x.held.held} waiting in all)</span>${x.held.small ? `<div class="muted" style="font-size:11px">${x.held.small} GL${x.held.small === 1 ? '' : 's'} of $1,000 or less went in by default</div>` : ''}` : '<span class="muted">nothing differs from the export</span>') : '<span class="muted">left out</span>'}</td>
        <td>${x.held && (x.held.held || x.held.capital) ? `<button class="btn sm" data-openb="${x.budgetId}">Review →</button>` : ''}</td></tr>`).join('');
    dlg.innerHTML = `<h2>Held for review</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">${held.length} workbook${held.length === 1 ? '' : 's'} held. Open each budget to accept, flag or deny its GLs (the dashboard shows "GLs to review" on each one until it is done).</p>
      <div style="max-height:56vh; overflow:auto"><table class="rftbl"><tr><th>Workbook</th><th>Budget</th><th>Held</th><th></th></tr>${rows}${skippedHtml(r)}</table></div>
      ${foot('<button class="btn sub" id="impd-x">Close</button>')}`;
    dlg.querySelector('#impd-x').addEventListener('click', () => dlg.close());
    dlg.querySelectorAll('[data-openb]').forEach((b) => b.addEventListener('click', async () => { dlg.close(); await openBudget(Number(b.dataset.openb)); }));
  }
  start();
  dlg.showModal();
}

/* ---- the Recalc review (Troy 2026-11-30: "I need a good way to review what all changes are being made before a recalc").
   One table, used by the budget's ↻ Recalc and by Recalculate many: every line that moves, its year before → after,
   and a click opens its twelve months before → after. Nothing is saved until the button under the table. ---- */
/* THE GL DROPDOWN FOR THE REVIEW SCREENS (Troy 2026-11-30: "For reviewing changes from recalc or import, I would like to
   have the option of the same dropdown as in the budget, where I can see what the distribution and amounts looked like
   prior as well as on T12"): the grid's reference rows under a GL (prior T12, current-year budget), each month's amount
   with its share of the year under it, used by the Recalc review, Recalculate many and the import review. */
/** the reference series for a GL out of a budget's `hist` (budgetView, or /budgets-recalc `refs`) — as the grid's histFor */
const glRefSeries = (gl, hist) => [hist && hist.t12, hist && hist.budget].filter((s) => s && s.cal && s.cal[gl] && s.cal[gl].some((v) => v))
  .map((s) => ({ label: s.label, period: s.period, months: s.cal[gl].map((v) => Number(v) || 0), ref: true }));
/** one month's amount with its share of the year under it (pctOnly: the share alone) */
function distCell(months, i, { pctOnly = false, cls = '' } = {}) {
  const tot = sumM(months), v = Number(months[i]) || 0;
  const share = tot && Math.abs(tot) >= 0.5 ? `${((v / tot) * 100).toFixed(1)}%` : '';
  return `<td class="r ${cls}${v < 0 ? ' neg' : ''}">${pctOnly ? `<span class="dpc">${share}</span>` : `${v ? money(v) : '<span class="muted">0</span>'}<div class="dpc">${share}</div>`}</td>`;
}
/** a dropdown row: label, then the twelve months (amount + share) and the year. `lead` = cells before the months */
function distRowHtml(s, n, { lead = '', tail = '', attrs = '' } = {}) {
  const yr = sumM(s.months);
  return `<tr class="refrow${s.ref ? ' isref' : ''}" ${attrs}>${lead.replace('{label}', `${s.ref ? '<span class="histtag">reference</span>' : ''}${esc(s.label)}${s.period ? ` <span class="muted">${esc(s.period)}</span>` : ''}`)}
    ${Array.from({ length: n }, (_, i) => distCell(s.months, i, { pctOnly: !!s.pctOnly, cls: (s.hit || []).includes(i) ? 'rc-hit' : '' })).join('')}
    ${s.yearCell === false ? '' : `<td class="r${yr < 0 ? ' neg' : ''}"><b>${s.pctOnly ? '' : money(yr)}</b></td>`}${tail}</tr>`;
}
const rcUsd = (v) => `${v < 0 ? '−' : ''}$${money(Math.abs(Math.round(v)))}`;
const rcDelta = (v) => (Math.abs(v) < 0.5 ? '—' : `${v > 0 ? '+' : '−'}$${money(Math.abs(Math.round(v)))}`);
/** rows: [{gl, before, after, methodBefore, methodAfter, override, driverBefore?, driverAfter?}]; labels: 12 month headers;
    chips: show the formula chip (the budget's own page only: chips read the open budget); hist: the budget's reference
    months ({ t12, budget }) for the dropdown */
/* lines only re-rounded (the old $50-$300 MROUND moving to $10: Troy 2026-11-30, "carrying the old mrounds. That shows as
   a 'change'") fold into their own group under the real changes */
const rcReal = (rows) => (rows || []).filter((x) => !x.rounding);
const rcRounding = (rows) => (rows || []).filter((x) => x.rounding);
function recalcRowsHtml(rows, labels, chips, hist) {
  const real = rcReal(rows), rnd = rcRounding(rows);
  if (!real.length && !rnd.length) return '<p class="muted" style="margin:6px 0">No line moves.</p>';
  const yrs = rnd.reduce((a, x) => a + Math.abs(sumM(x.after) - sumM(x.before)), 0);
  return `${real.length ? recalcRowsTable(real, labels, chips, hist, 0) : '<p class="muted" style="margin:6px 0">No formula change moves a line.</p>'}
    ${rnd.length ? `<details class="rc-round"><summary><b>Rounding only: ${rnd.length} line${rnd.length === 1 ? '' : 's'}</b> <span class="muted">— same formula, the old MROUND multiple now $10; each month moves by less than the old multiple (${rcUsd(yrs)} across their years)</span></summary>${recalcRowsTable(rnd, labels, chips, hist, real.length)}</details>` : ''}`;
}
function recalcRowsTable(rows, labels, chips, hist, k0) {
  const chip = (x, side) => {
    if (!chips) return '';
    try {
      const m = drvMeta({ gl_code: x.gl, months: x[side], driver: x[side === 'before' ? 'driverBefore' : 'driverAfter'] || {}, override: x.override });
      return `<span class="drv ${m.cls}" title="${esc(m.label)}">${esc(m.tag)}</span>`;
    } catch { return ''; }
  };
  const body = rows.map((x, ki) => {
    const k = k0 + ki;
    const yb = sumM(x.before), ya = sumM(x.after);
    const moved = x.before.filter((v, i) => Math.abs(v - x.after[i]) >= 0.5).length;
    const fx = x.methodBefore !== x.methodAfter
      ? (chips ? `${chip(x, 'before')} → ${chip(x, 'after')}` : '<span class="muted" title="Open the budget and use its ↻ Recalc… to see the formula chips">formula changes</span>')
      : chip(x, 'after');
    // the dropdown: now and after recalc (amounts + share of the year), the change, then the GL's T12 / CY budget
    const hit = labels.map((l, i) => i).filter((i) => Math.abs(x.after[i] - x.before[i]) >= 0.5);
    const lead = '<th class="l rc-lbl">{label}</th>';
    const mo = [
      distRowHtml({ label: 'Now', months: x.before }, labels.length, { lead }),
      distRowHtml({ label: 'After recalc', months: x.after, hit }, labels.length, { lead }),
      `<tr class="refrow"><th class="l rc-lbl">Change</th>${labels.map((l, i) => `<td class="r muted">${rcDelta(x.after[i] - x.before[i])}</td>`).join('')}<td class="r"><b>${rcDelta(ya - yb)}</b></td></tr>`,
      ...glRefSeries(x.gl, hist).map((s) => distRowHtml(s, labels.length, { lead })),
    ].join('');
    return `<tr class="rc-row" data-rck="${k}" title="Click for the twelve months">
        <td><span class="rc-tw">▸</span> <b>${esc(x.gl)}</b> ${esc(glName(x.gl))}${x.override ? ' <span class="muted" title="Hand-typed: its months stay as typed unless the line follows another one">(typed)</span>' : ''}</td>
        <td>${fx}</td><td class="r">${rcUsd(yb)}</td><td class="r">${rcUsd(ya)}</td><td class="r"><b>${rcDelta(ya - yb)}</b></td><td class="r muted">${moved}</td></tr>
      <tr class="rc-mo" data-rcm="${k}" hidden><td colspan="6"><div style="overflow-x:auto"><table class="rc-months"><tr><th></th>${labels.map((l) => `<th class="r">${esc(l)}</th>`).join('')}<th class="r">Year</th></tr>
        ${mo}</table></div></td></tr>`;
  }).join('');
  return `<table class="rctbl"><tr><th>Line</th><th>Formula</th><th class="r">Year now</th><th class="r">After recalc</th><th class="r">Change</th><th class="r" title="Months that move">Mo</th></tr>${body}</table>`;
}
function wireRecalcRows(root) {
  root.querySelectorAll('tr.rc-row').forEach((tr) => tr.addEventListener('click', () => {
    const m = tr.parentElement.querySelector(`tr.rc-mo[data-rcm="${tr.dataset.rck}"]`);
    if (!m) return;
    m.hidden = !m.hidden;
    tr.querySelector('.rc-tw').textContent = m.hidden ? '▸' : '▾';
  }));
}
const rcTotals = (r) => [['Income', r.income], ['Expense', r.expense], ['NOI', r.noi]].filter(([, p]) => p)
  .map(([k, p]) => { const dv = p.after - p.before; const cls = k !== 'NOI' ? 'muted' : dv > 0.5 ? 'good' : dv < -0.5 ? 'bad' : 'muted';
    return `<span class="rc-tot"><span class="muted">${k}</span> ${rcUsd(p.before)} → <b>${rcUsd(p.after)}</b> <span class="${cls}">(${rcDelta(dv)})</span></span>`; }).join('');

/* the budget's own ↻ Recalc (and the "older formulas" bar): review first, then save */
async function openRecalcReview(b) {
  const dlg = ensureDlg('rcrev-dlg');
  dlg.style.width = 'min(1100px, 95vw)'; dlg.style.maxWidth = 'none';
  const name = `${esc(String(b.property_code).toUpperCase())} ${esc(String(b.year))}`;
  dlg.innerHTML = `<h2>Recalculate ${name}</h2><p class="muted">Working out what a recalculation would change…</p>`;
  dlg.showModal();
  let r;
  try { r = await POST(`/budgets/${b.id}/recalc`, { dryRun: true }); }
  catch (e) { dlg.innerHTML = `<h2>Recalculate ${name}</h2><p class="err">${esc(e.message || String(e))}</p><div class="row" style="justify-content:flex-end"><button class="btn sub" id="rr-x">Close</button></div>`; dlg.querySelector('#rr-x').addEventListener('click', () => dlg.close()); return; }
  const stale = r.calcVersion !== r.engineVersion;
  const ch = r.changes || { list: [], older: false };
  const why = !stale
    ? `<p class="muted" style="font-size:12px; margin:4px 0 8px">On today's formulas (${esc(r.engineVersion)}): anything below moves because an input, a default, a contract or an upload changed since it was last calculated${r.calcAt ? ` (${esc(new Date(r.calcAt).toLocaleString())})` : ''}.</p>`
    : `<details class="rc-why" ${ch.list.length <= 4 ? 'open' : ''}><summary><b>Formula updates since this budget was built</b> <span class="muted">(${ch.list.length}${ch.older ? '+' : ''}; built on ${esc(r.calcVersion || 'an untracked version')}, now ${esc(r.engineVersion)}. Changed inputs, defaults and contracts can move lines too.)</span></summary>
        <ul>${ch.list.map((c) => `<li><span class="muted">${esc(c.v)}</span> ${esc(c.what)}</li>`).join('')}${ch.older ? '<li class="muted">… and earlier changes, from before notes were kept</li>' : ''}</ul></details>`;
  const n = rcReal(r.rows).length, nr = rcRounding(r.rows).length;
  dlg.innerHTML = `<h2>Recalculate ${name} — review</h2>
    <p class="muted" style="font-size:12px; margin:0 0 6px">Nothing is saved yet. Every formula re-runs on today's defaults and inputs; hand-typed months stay. Click a line for its twelve months.</p>
    ${why}
    <div class="rc-sum"><b>${n} line${n === 1 ? '' : 's'} move${n === 1 ? 's' : ''}</b>${nr ? ` <span class="muted">+ ${nr} rounding only</span>` : ''}${rcTotals(r)}</div>
    <div style="max-height:56vh; overflow:auto; margin-top:6px">${recalcRowsHtml(r.rows, S.bv.monthLabels || MONTHS, true, S.bv.hist)}</div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <span class="muted" style="font-size:11.5px">${n || nr ? 'One Undo puts every line back.' : stale ? 'Saving only records that it is on today\'s formulas.' : ''}</span>
      <span><button class="btn sub" id="rr-x">${n || nr || stale ? 'Cancel' : 'Close'}</button>${n || nr || stale ? ` <button class="btn" id="rr-go">${n || nr ? 'Recalculate &amp; save' : 'Mark as on today\'s formulas'}</button>` : ''}</span>
    </div>`;
  wireRecalcRows(dlg);
  dlg.querySelector('#rr-x').addEventListener('click', () => dlg.close());
  const go = dlg.querySelector('#rr-go');
  if (go) go.addEventListener('click', async () => {
    const label = go.textContent;
    go.disabled = true; go.textContent = 'Recalculating…';
    try {
      pushUndo();
      S.bv = await POST(`/budgets/${b.id}/recalc`);
      dlg.close(); render();
      if (n || nr) toastMsg(`Recalculated: ${n} line${n === 1 ? '' : 's'} moved${nr ? `, ${nr} re-rounded to $10` : ''}. Undo puts them back.`);
    } catch (e) { go.disabled = false; go.textContent = label; alert(e.message || String(e)); }
  });
}

/* ---- line notes from a pasted breakdown by GL (Troy 2026-12-04: "make sure you have a solid way to inject those notes
   in for when I send the breakdown by GL"; then the ND file, "Make sure it works w this"). Paste rows or choose a file
   (Excel, a markdown table, a CSV like "2027 SP notes by GL - ND.csv", or GL + text): the server reads them
   (parseNoteBreakdown) and sends a row with a property code to that property's budget of this year and type. No
   preview (Troy: "it should just be notes. Only review should be if it is overriding an existing note"): one click
   writes every note on a line with no note (or whose note differs only by the "Line $X vs items $Y" check, added when
   the line's year differs from the amount); lines that already carry a different note are listed after, and only the
   ones ticked are replaced. Only notes are written: no amount, formula or lock moves. ---- */
function openNotesPaste(opts = {}) {
  // opts.global: dropped on the Data page (no budget open): every row goes to its property's annual budget of opts.year
  const b = opts.global ? null : S.bv && S.bv.budget;
  if (!b && !opts.global) return;
  const url = b ? `/budgets/${b.id}/notes` : '/notes';
  const extra = b ? {} : { year: opts.year || null };
  const yearOf = () => (b ? b.year : (prev && prev.year) || opts.year || '');
  let dlg = document.getElementById('notes-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'notes-dlg'; dlg.className = 'assump'; document.body.appendChild(dlg); }
  dlg.style.width = 'min(1100px, 96vw)'; dlg.style.maxWidth = 'none';
  // Troy 2026-12-04: "don't need it previewed - it should just be notes. Only review should be if it is overriding an
  // existing note". So: read the text, write every note that lands on an empty line (or only refreshes the
  // "Line $X vs items $Y" check), and stop only for the lines that already carry a different note.
  let text = opts.text || '', fileName = opts.fileName || '', prev = null, err = '', busy = false, timer = null, wrote = null;
  const choice = new Map();                                   // "budgetId:gl" → 'replace' | 'combine' (unset = keep)
  const NP_ACTS = [['keep', 'Keep'], ['replace', 'Replace'], ['combine', 'Combine']];
  const keyOf = (g, r) => `${g.budgetId}:${r.gl}`;
  const all = () => ((prev && prev.groups) || []).flatMap((g) => g.rows.map((r) => ({ g, r })));
  const fresh = () => all().filter(({ g, r }) => g.budgetId != null && !r.error && !r.same && !r.replaces);
  const clashes = () => all().filter(({ g, r }) => g.budgetId != null && !r.error && !r.same && r.replaces);
  const noBudget = () => ((prev && prev.groups) || []).filter((g) => g.budgetId == null).map((g) => String(g.property).toUpperCase());
  const notFound = () => all().filter(({ g, r }) => g.budgetId != null && r.error);
  const props = (list) => new Set(list.map(({ g }) => g.budgetId)).size;
  const repLabel = () => {
    const nr = [...choice.values()].filter((v) => v === 'replace').length, nc = choice.size - nr;
    return choice.size ? `Save ${[nr ? `${nr} replaced` : '', nc ? `${nc} combined` : ''].filter(Boolean).join(', ')}` : 'Save';
  };
  const paint = () => {
    const f = fresh(), c = clashes(), nb = noBudget(), nf = notFound();
    const same = all().filter(({ r }) => r.same).length;
    const review = wrote != null && c.length;
    dlg.innerHTML = `<h2>Line notes · ${b ? `${esc(String(b.property_code).toUpperCase())} ${b.year}` : `${yearOf()} budgets, every site`}</h2>
      ${review ? '' : `<p class="muted" style="font-size:12px; margin:0 0 6px">One row per GL: the GL, then the line's name, the amount and what's in it (Excel, a table, a CSV, or <code>7341  Patio deck replacements</code>). A property code before the GL (<code>clnd,7324,…</code>) sends the row to that property's ${yearOf()} budget, so one file covers every site. Notes only: no amount changes. When a line's year differs from the amount, its note adds "Line $X vs items $Y". A line that already has a different note is shown to you before it is replaced.</p>
      <div class="row" style="gap:8px; align-items:center; margin-bottom:4px"><label class="btn sub sm" style="cursor:pointer">Choose a file…<input type="file" id="np-file" accept=".csv,.tsv,.txt" hidden></label>${fileName ? `<span class="muted" style="font-size:12px">${esc(fileName)}</span>` : '<span class="muted" style="font-size:12px">or paste below</span>'}</div>
      <textarea id="np-text" rows="6" style="width:100%; font:12px/1.35 ui-monospace, Consolas, monospace" placeholder="7341&#9;SP Wood Replacement&#9;$50,000&#9;Patio deck replacements">${esc(text)}</textarea>`}
      ${err ? `<div class="err">${esc(err)}</div>` : ''}
      ${prev && !review ? `<p style="font-size:12.5px; margin:8px 0 0">${f.length ? `<b>${f.length} note${f.length === 1 ? '' : 's'}</b> to write${props(f) > 1 ? ` on ${props(f)} budgets` : ''}.` : 'No new notes to write.'}${c.length ? ` <b>${c.length}</b> would replace an existing note: you'll see ${c.length === 1 ? 'it' : 'them'} next.` : ''}${same ? ` <span class="muted">${same} already ${same === 1 ? 'has' : 'have'} this note.</span>` : ''}</p>
        ${nb.length || nf.length || (prev.skipped || []).length ? `<p class="muted" style="font-size:11.5px; margin:4px 0 0">Not written: ${[nb.length ? `no ${yearOf()} budget for ${nb.join(', ')}` : '', nf.length ? `${nf.length} GL${nf.length === 1 ? '' : 's'} not on the budget (${nf.slice(0, 8).map(({ g, r }) => `${String(g.property).toUpperCase()} ${r.gl}`).join(', ')}${nf.length > 8 ? '…' : ''})` : '', (prev.skipped || []).length ? `<span title="${esc(prev.skipped.join(String.fromCharCode(10)))}">${prev.skipped.length} row${prev.skipped.length === 1 ? '' : 's'} with no GL or note (hover)</span>` : ''].filter(Boolean).join(' · ')}.</p>` : ''}` : ''}
      ${review ? `<p style="font-size:12.5px; margin:0 0 6px">${wrote ? `${wrote} note${wrote === 1 ? '' : 's'} written. ` : ''}<b>${c.length} line${c.length === 1 ? '' : 's'} already ${c.length === 1 ? 'has a' : 'have a'} different note.</b> For each, keep the note it has, replace it, or combine both (the note now, then the new one).</p>
        <div class="row" style="gap:6px; align-items:center; margin:0 0 6px; font-size:12px"><span class="muted">All:</span>${NP_ACTS.map(([a, l]) => `<button class="btn sub sm" data-npall="${a}">${l} all</button>`).join('')}</div>
        <div style="max-height:52vh; overflow:auto"><table class="list np-tbl">
        <tr><th class="l">Keep / replace / combine</th>${props(c) > 1 || c.some(({ g }) => !g.here) ? '<th class="l">Site</th>' : ''}<th class="l">GL</th><th class="l">Account</th><th class="l">Note now</th><th class="l">Note it gets</th></tr>
        ${c.map(({ g, r }) => {
          const k = keyOf(g, r), a = choice.get(k) || 'keep';
          const gets = a === 'replace' ? r.next : a === 'combine' ? (r.combined || r.next) : r.was;
          return `<tr><td style="white-space:nowrap"><span class="np-seg">${NP_ACTS.map(([v, l]) => `<button class="${a === v ? 'on' : ''}" data-npc="${k}" data-v="${v}">${l}</button>`).join('')}</span></td>${props(c) > 1 || c.some(({ g: x }) => !x.here) ? `<td>${esc(String(g.property).toUpperCase())}</td>` : ''}<td>${esc(r.gl)}</td><td class="l">${esc(r.account || '')}</td><td class="l np-note">${esc(r.was)}</td><td class="l np-note${a === 'keep' ? ' muted' : ''}">${esc(gets)}</td></tr>`;
        }).join('')}
        </table></div>` : ''}
      <div class="row" style="justify-content:flex-end; margin-top:10px; gap:6px">
        <button class="btn sub" id="np-x">${review ? 'Keep the rest' : 'Close'}</button>
        ${review ? `<button class="btn" id="np-rep" ${choice.size && !busy ? '' : 'disabled'}>${busy ? 'Writing…' : repLabel()}</button>`
          : `<button class="btn" id="np-go" ${prev && (f.length || c.length) && !busy ? '' : 'disabled'}>${busy ? 'Writing…' : f.length ? `Write ${f.length} note${f.length === 1 ? '' : 's'}` : 'Review replacements'}</button>`}</div>`;
    const ta = dlg.querySelector('#np-text');
    if (ta) ta.addEventListener('input', () => { text = ta.value; fileName = ''; clearTimeout(timer); timer = setTimeout(load, 350); });
    const fi = dlg.querySelector('#np-file');
    if (fi) fi.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      text = await file.text(); fileName = file.name;
      load();
    });
    const keepScroll = (fn) => { const sc = (dlg.querySelector('.np-tbl') || {}).parentElement; const top = sc ? sc.scrollTop : 0; fn(); const s2 = (dlg.querySelector('.np-tbl') || {}).parentElement; if (s2) s2.scrollTop = top; };
    dlg.querySelectorAll('[data-npc]').forEach((bt) => bt.addEventListener('click', () => {
      if (bt.dataset.v === 'keep') choice.delete(bt.dataset.npc); else choice.set(bt.dataset.npc, bt.dataset.v);
      keepScroll(paint);
    }));
    dlg.querySelectorAll('[data-npall]').forEach((bt) => bt.addEventListener('click', () => {
      choice.clear();
      if (bt.dataset.npall !== 'keep') for (const { g, r } of c) choice.set(keyOf(g, r), bt.dataset.npall);
      keepScroll(paint);
    }));
    dlg.querySelector('#np-x').addEventListener('click', () => { dlg.close(); if (wrote) done(wrote, 0); });
    const go = dlg.querySelector('#np-go'); if (go) go.addEventListener('click', writeFresh);
    const rp = dlg.querySelector('#np-rep'); if (rp) rp.addEventListener('click', replace);
  };
  const keepCaret = (fn) => {
    const ta = dlg.querySelector('#np-text');
    const at = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
    fn();
    if (at) { const t2 = dlg.querySelector('#np-text'); if (t2) { t2.focus(); t2.setSelectionRange(at[0], at[1]); } }
  };
  async function load() {
    err = ''; wrote = null; choice.clear();
    if (!text.trim()) { prev = null; keepCaret(paint); return; }
    try { prev = await POST(url, { text, ...extra }); } catch (e) { err = e.message || String(e); prev = null; }
    keepCaret(paint);
  }
  const write = async (picks, combine = []) => {
    const r = await POST(url, { text, ...extra, apply: true, picks, combine });
    const w = r.notesWritten || [];
    delete r.notesWritten;
    if (b) S.bv = r;
    return w;
  };
  function done(n, replaced) {
    render();
    toastMsg(`${n} note${n === 1 ? '' : 's'} written${replaced ? ` (${replaced} replaced or combined)` : ''}. No amount changed; each budget has a save point "Before pasting line notes".`);
  }
  async function writeFresh() {
    const f = fresh(), c = clashes();
    busy = true; paint();
    try {
      pushUndo();
      if (f.length) await write(f.map(({ g, r }) => keyOf(g, r)));
      busy = false;
      wrote = f.length;
      if (!c.length) { dlg.close(); done(wrote, 0); return; }
      paint();                                                // the lines that already have a note: Troy picks
    } catch (e) { busy = false; err = e.message || String(e); paint(); }
  }
  async function replace() {
    busy = true; paint();
    try {
      const n = choice.size;
      await write([...choice.keys()], [...choice].filter(([, v]) => v === 'combine').map(([k]) => k));
      dlg.close(); done((wrote || 0) + n, n);
    } catch (e) { busy = false; err = e.message || String(e); paint(); }
  }
  paint();
  dlg.showModal();
  if (text) load();                                           // a dropped file reads straight away
  const ta = dlg.querySelector('#np-text'); if (ta) ta.focus();
}

/* SUBMITTED AND APPROVED ARE HELD (Troy 2026-12-07: "I do not want to apply any recalculations to anything in
   'Submitted', or 'approved' yet"): a recalculation nobody aimed at one budget (the dashboard's Recalculate… with
   nothing ticked, the follow-up to a default-formula change) leaves them out and names them; ticking one includes it. */
const FINAL_STATUSES = ['submitted', 'approved', 'posted'];   // Posted (2026-12-08) is past Approved, so held too
function holdFinal(ids) {
  const byId = new Map(((S.state && S.state.budgets) || []).map((b) => [Number(b.id), b]));
  const held = [], keep = [];
  for (const id of ids.map(Number)) {
    const b = byId.get(id);
    if (b && FINAL_STATUSES.includes(b.status)) held.push({ id, label: `${String(b.property_code || b.code || '').toUpperCase()} ${b.year} (${bstLabel(b.status)})` });
    else keep.push(id);
  }
  return { ids: keep, held };
}
/* ---- recalculate many budgets at once (dashboard): the same review per budget (click a budget for every line it
   moves, then a line for its months), then apply ---- */
async function openRecalcMany(ids, held = []) {
  let dlg = document.getElementById('recalc-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'recalc-dlg'; document.body.appendChild(dlg); }
  dlg.style.width = 'min(1100px, 95vw)'; dlg.style.maxWidth = 'none';
  let preview = null;
  const paint = (r, done) => {
    // after saving, the save's own result has no line lists: keep the preview's
    const byId = new Map(((preview && preview.budgets) || []).map((x) => [x.id, x]));
    dlg.innerHTML = `<h2>Recalculate ${ids.length} budget${ids.length === 1 ? '' : 's'}</h2>
      ${held.length ? `<p class="muted" style="font-size:12px; margin:0 0 6px" title="Tick a budget on the dashboard to recalculate it whatever its status">Left out, Submitted, Approved or Posted: ${esc(held.map((x) => x.label).join(', '))}.</p>` : ''}
      <p class="muted" style="font-size:12px; margin:0 0 8px">${done ? 'Done. Each budget that changed has a save point named "Before recalculating all".' : 'Preview: nothing is saved yet. Every formula is re-run on the current defaults and inputs; hand-typed lines stay as they are. Click a budget for every line it moves, then a line for its months.'}</p>
      ${r ? `<div style="max-height:60vh; overflow:auto"><table class="list rc-many"><tr><th>Budget</th><th>Lines that move</th><th>NOI before</th><th>NOI after</th><th>Change</th><th>Biggest moves</th></tr>
        ${r.budgets.map((x) => {
          const p = byId.get(x.id) || x;
          const open = (p.rows || []).length > 0;
          return `<tr class="${open ? 'rc-bud' : ''}" data-rcb="${x.id}" ${open ? 'title="Click for every line that moves"' : ''}><td>${open ? '<span class="rc-tw">▸</span> ' : ''}${esc(x.code)} ${x.year}${x.type === 'annual' ? '' : ' <span class="muted">Y1</span>'}${p.stale ? ' <span class="muted" title="Built on older formulas">· older formulas</span>' : ''}</td><td>${x.lines}${x.rounding ? ` <span class="muted" title="Same formula, re-rounded from the old MROUND to $10">+ ${x.rounding} rounding</span>` : ''}</td><td>${money(x.noiBefore)}</td><td>${money(x.noiAfter)}</td><td style="white-space:nowrap">${rcDelta(x.noiAfter - x.noiBefore)}</td><td class="muted" style="font-size:11.5px">${x.top.map((t) => `${t.gl} ${esc(glName(t.gl).slice(0, 18))} ${rcDelta(t.d)}`).join(' · ')}</td></tr>
            ${open ? `<tr class="rc-budlines" data-rcbl="${x.id}" hidden><td colspan="6"><div class="rc-sum" style="margin:2px 0 6px">${rcTotals({ income: p.income, expense: p.expense, noi: { before: p.noiBefore, after: p.noiAfter } })}</div>${recalcRowsHtml(p.rows, p.monthLabels || MONTHS, false, p.refs)}</td></tr>` : ''}`;
        }).join('')}</table></div>` : '<span class="muted">Working…</span>'}
      <div class="err" id="rc-err"></div>
      <div class="row" style="justify-content:flex-end; margin-top:10px"><button class="btn sub" id="rc-x">Close</button>${r && !done ? ' <button class="btn" id="rc-go">Recalculate &amp; save</button>' : ''}</div>`;
    dlg.querySelectorAll('tr.rc-bud').forEach((tr) => tr.addEventListener('click', () => {
      const d = dlg.querySelector(`tr.rc-budlines[data-rcbl="${tr.dataset.rcb}"]`);
      if (!d) return;
      d.hidden = !d.hidden;
      tr.querySelector('.rc-tw').textContent = d.hidden ? '▸' : '▾';
    }));
    wireRecalcRows(dlg);
    dlg.querySelector('#rc-x').addEventListener('click', () => dlg.close());
    const go = dlg.querySelector('#rc-go');
    if (go) go.addEventListener('click', async () => {
      go.disabled = true;
      try { const res = await POST('/budgets-recalc', { ids }); await refreshState(); render(); paint(res, true); }
      catch (e) { dlg.querySelector('#rc-err').textContent = e.message; go.disabled = false; }
    });
  };
  paint(null, false); dlg.showModal();
  try { preview = await POST('/budgets-recalc', { ids, dryRun: true }); paint(preview, false); }
  catch (e) { paint(null, false); dlg.querySelector('#rc-err').textContent = e.message; }
}

/* ---- one formula for many lines at once (Troy 2026-11-10: "I also can't apply a turn curve in bulk") ----
   Pick the formula, tick the lines (any sections). Writes baseline.glShape for each; hand-typed lines are not offered. */
const TURN_GLS = new Set(['6702', '6704', '6706', '6726', '6728', '6905', '6908', '6912', '6926', '7002', '7006', '7010', '7015']);
function openBulkFormula(b) {
  let dlg = document.getElementById('bshape-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'bshape-dlg'; dlg.style.width = 'min(860px, 94vw)'; document.body.appendChild(dlg); }
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const bl = (S.bv.budget.inputs || {}).baseline || {};
  // a line a formula set zeroed is listed too: a formula picked here wins over the set's zero (Kara 2026-11-23)
  const cands = S.bv.lines
    .filter((l) => !l.override && l.driver && (l.driver.method === 'baseline' || l.driver.method === 'dropped' || (l.driver.method === 'zero' && !l.driver.small && hasT12(l.gl_code)) || (bl.glShape || {})[l.gl_code]) && Number(l.gl_code) >= 5100)
    .map((l) => { const a = coaByCode.get(l.gl_code) || {}; return { gl: l.gl_code, name: a.name || '', section: a.section || '', pcode: a.pcode || '', annual: sumM(l.months), tag: drvMeta(l).tag, turn: TURN_GLS.has(l.gl_code), shape: l.driver.shape || '' }; })
    .sort((x, y) => Number(x.gl) - Number(y.gl));
  const bySection = {};
  for (const c of cands) (bySection[c.section] = bySection[c.section] || []).push(c);
  const hasExp = (S.bv.lines || []).some((l) => l.driver && l.driver.shape === 'turns') || ((S.bv.budget.inputs || {}).expirations || []).some((v) => v) || (S.bv.leaseCount || 0) > 0 || ((S.bv.template || {}).leaseExpirations || []).some((v) => v);
  dlg.innerHTML = `
    <h2>Formula for lines</h2>
    <p class="muted" style="margin:0 0 8px; font-size:12px">Sets how the ticked lines are built from their own history, then recalculates — several rows in one go (Riley 2026-11-24: "take 4 rows and flatline +3% at once"). Each line keeps its increase % unless you type one here. Hand-typed lines are not listed. One Undo reverses it.</p>
    <div class="row">
      <div class="fld"><label>Formula</label><select id="bs-shape">${SEC_SHAPES.map(([k, t]) => shapeOpt(k, t, k === 'turns' ? 'selected' : '')).join('')}<option value="__clear">clear row choices (back to the formula set)</option></select></div>
      <div class="fld"><label title="The increase over the trailing-12 for every ticked line (the row's own %). Blank = each line keeps the % it has.">% over T12</label><input id="bs-pct" value="" placeholder="keep" style="width:70px"></div>
      <div class="fld"><label title="How far the ticked lines lean toward their own trailing-12 months, with any formula. 0 = the formula's own months, 100 = the T12 months. Year totals do not change.">Fit to T12 %</label><input id="bs-fit" value="" placeholder="0" style="width:70px"></div>
      <span class="spacer" style="flex:1"></span>
      <button class="btn sub" id="bs-oth" title="Riley 2026-11-24: the other income and utility reimbursement lines at T12 ÷ 12 + 3% (bad debt recovery, cable, convenience, insurance non-compliance, misc, clubhouse, lease terms, legal, NSF, pest, parking, flat-fee utilities…)">Other income: flat + 3%</button>
      <button class="btn sub" id="bs-turn" title="The turn-cost lines: cleaning, painting, carpet, make-ready, appliance and flooring replacement">Turn lines</button>
      <button class="btn sub" id="bs-all">All</button>
      <button class="btn sub" id="bs-none">None</button>
    </div>
    ${hasExp ? '' : '<div class="err" style="margin-top:6px">No lease expirations on this budget yet (UAD, typed expirations or the Yardi template): the turn curve has nothing to follow and those lines would fall back to flat.</div>'}
    <div style="max-height:46vh; overflow:auto; margin-top:10px; border:1px solid var(--line); border-radius:8px; padding:6px 10px">
      ${Object.entries(bySection).map(([sec, list]) => `
        <div style="margin:6px 0 2px"><label style="font-weight:650; font-size:12px; color:var(--dim); text-transform:uppercase"><input type="checkbox" data-sec="${esc(sec)}"> ${esc(sec.replace(/_/g, ' '))}</label></div>
        ${list.map((c) => `<label style="display:inline-block; width:49%; font-size:12.3px; padding:1px 0"><input type="checkbox" data-bs="${c.gl}" data-secof="${esc(c.section)}" data-turn="${c.turn ? 1 : 0}" data-pcode="${esc(c.pcode)}"> ${c.gl} ${esc(c.name.slice(0, 24))} <span class="muted">${money(c.annual)} · ${c.tag}</span></label>`).join('')}`).join('') || '<span class="muted">No history-based lines.</span>'}
    </div>
    <div class="err" id="bs-err"></div>
    <div class="foot"><button class="btn sub" id="bs-x">Cancel</button> <button class="btn" id="bs-go">Apply &amp; recalculate</button></div>`;
  const boxes = () => [...dlg.querySelectorAll('[data-bs]')];
  dlg.querySelector('#bs-turn').addEventListener('click', () => boxes().forEach((c) => { c.checked = c.dataset.turn === '1'; }));
  dlg.querySelector('#bs-oth').addEventListener('click', () => {
    boxes().forEach((c) => { c.checked = c.dataset.pcode === '5' || (c.dataset.pcode === '4' && !['5169', '5158'].includes(c.dataset.bs)); });
    dlg.querySelector('#bs-shape').value = 'flat'; dlg.querySelector('#bs-pct').value = '3';
  });
  dlg.querySelector('#bs-all').addEventListener('click', () => boxes().forEach((c) => { c.checked = true; }));
  dlg.querySelector('#bs-none').addEventListener('click', () => boxes().forEach((c) => { c.checked = false; }));
  dlg.querySelectorAll('[data-sec]').forEach((s) => s.addEventListener('change', () => boxes().filter((c) => c.dataset.secof === s.dataset.sec).forEach((c) => { c.checked = s.checked; })));
  dlg.querySelector('#bs-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#bs-go').addEventListener('click', async () => {
    const shape = dlg.querySelector('#bs-shape').value;
    const gls = boxes().filter((c) => c.checked).map((c) => c.dataset.bs);
    if (!gls.length) { dlg.querySelector('#bs-err').textContent = 'Tick at least one line.'; return; }
    const cur = (S.bv.budget.inputs || {}).baseline || {};
    const glShape = { ...(cur.glShape || {}) };
    const fitRaw = String(dlg.querySelector('#bs-fit').value || '').trim();
    const fitV = fitRaw === '' ? null : parseFloat(fitRaw.replace(/[%,]/g, ''));
    if (fitV != null && (!Number.isFinite(fitV) || fitV < 0 || fitV > 100)) { dlg.querySelector('#bs-err').textContent = 'Fit to T12 is a % from 0 to 100.'; return; }
    const glFit = { ...(cur.glFit || {}) };
    const pctRaw = String(dlg.querySelector('#bs-pct').value || '').trim();
    const pctV = pctRaw === '' ? null : parseFloat(pctRaw.replace(/[%,]/g, ''));
    if (pctV != null && !Number.isFinite(pctV)) { dlg.querySelector('#bs-err').textContent = '% over T12 is a number (e.g. 3), or blank to keep each line\'s own.'; return; }
    const glGrowth = { ...(cur.glGrowth || {}) };
    for (const gl of gls) { if (shape === '__clear') { delete glShape[gl]; delete glFit[gl]; delete glGrowth[gl]; } else { glShape[gl] = shape; if (fitV != null) glFit[gl] = fitV / 100; if (pctV != null) glGrowth[gl] = pctV / 100; } }
    try { pushUndo(); S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...cur, glShape, glFit, glGrowth } } }); dlg.close(); render(); }
    catch (e) { dlg.querySelector('#bs-err').textContent = e.message; }
  });
  dlg.showModal();
}

/* ---- copy the formulas of whole sections to other budgets / saved formula sets ---- */
function openCopyFormulasOut(b) {
  let dlg = document.getElementById('fpush-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'fpush-dlg'; document.body.appendChild(dlg); }
  const bv = S.bv, coa = S.state.coa, lines = new Map((bv.lines || []).map((l) => [l.gl_code, l]));
  const secs = [];
  for (const a of coa) {
    if (a.kind !== 'detail') continue;
    const l = lines.get(a.code);
    if (!l || !l.driver || !(zeroedLine(l) || (!l.override && ['baseline', 'zero'].includes(l.driver.method)))) continue;
    let s = secs.find((x) => x.key === a.section);
    if (!s) { const h = coa.find((x) => x.kind === 'header' && x.section === a.section); s = { key: a.section, name: h ? h.name : String(a.section).replace(/_/g, ' '), n: 0, shapes: new Set() }; secs.push(s); }
    s.n++; if (l.driver.shape) s.shapes.add(l.driver.shape);
  }
  const shapeTxt = (s) => [...s.shapes].map(shapeLabel).join(', ');
  const others = ((S.state && S.state.budgets) || []).filter((x) => x.budget_type === 'annual' && x.id !== b.id).sort((x, y) => (y.year - x.year) || String(x.property_code).localeCompare(String(y.property_code)));
  const sets = (S.state && S.state.formulaSets) || [];
  dlg.innerHTML = `<h2>Copy section formulas to other budgets</h2>
    <p class="muted" style="font-size:12px; margin:0 0 10px">Gives the way <b>${esc(String(b.property_code).toUpperCase())} ${b.year}</b> builds the lines in the sections you tick to the budgets you tick, then recalculates each one on its own history. <b>Only those sections move.</b> Hand-typed lines, dollars and everything else on the other budgets stay. Each budget gets a save point first.</p>
    <div class="cols">
      <div><h4>Sections from this budget</h4><div class="pick" id="fp-secs">${secs.map((s) => `<label title="${esc(shapeTxt(s))}"><input type="checkbox" value="${esc(s.key)}"> ${esc(s.name)} <span class="muted">· ${s.n} line${s.n === 1 ? '' : 's'}${s.shapes.size === 1 ? ' · ' + esc(shapeTxt(s)) : s.shapes.size > 1 ? ' · mixed' : ''}</span></label>`).join('') || '<span class="muted">No formula-driven lines.</span>'}</div>
        <label style="display:block; margin-top:8px; font-size:12.5px" title="Off: each line keeps the increase % it already has on the other budget. On: the % from this budget comes along, including a % typed on these section headers."><input type="checkbox" id="fp-pct"> Also copy the increase %</label></div>
      <div><h4>To these budgets <span class="muted" style="font-weight:400">— <a href="#" id="fp-all">all ${b.year}</a> · <a href="#" id="fp-none">none</a></span></h4><div class="pick" id="fp-buds">${others.map((x) => `<label><input type="checkbox" value="${x.id}" data-year="${x.year}"> ${esc(String(x.property_code).toUpperCase())} ${x.year}${x.label ? ' <span class="muted">· ' + esc(x.label) + '</span>' : ''}</label>`).join('') || '<span class="muted">No other annual budgets.</span>'}</div>
        ${sets.length ? `<h4 style="margin-top:8px">And these saved formula sets <span class="muted" style="font-weight:400">— for budgets started later</span></h4><div class="pick" id="fp-sets" style="max-height:90px">${sets.map((x) => `<label><input type="checkbox" value="${x.id}"> ${esc(x.name)}</label>`).join('')}</div>` : ''}</div>
    </div>
    <div id="fp-out" style="margin-top:10px; font-size:12.5px"></div>
    <div class="err" id="fp-err"></div>
    <div class="row" style="justify-content:flex-end; margin-top:10px"><span class="muted" id="fp-note" style="margin-right:auto; align-self:center; font-size:11.5px">Preview first: nothing changes until you apply what it shows.</span><button class="btn sub" id="fp-x">Close</button> <button class="btn" id="fp-prev">Preview changes</button> <button class="btn" id="fp-go" hidden>Apply &amp; recalculate</button></div>`;
  dlg.style.width = 'min(1100px, 95vw)'; dlg.style.maxWidth = 'none';
  const q = (s) => dlg.querySelector(s), vals = (s) => [...dlg.querySelectorAll(s + ' input:checked')].map((i) => i.value);
  const setAll = (on, year) => dlg.querySelectorAll('#fp-buds input').forEach((i) => { i.checked = on && (!year || Number(i.dataset.year) === Number(year)); });
  /* PREVIEW, THEN APPLY (Troy 2026-11-30: "it should preview before I apply it. Right now, it shows the preview after it
     has been applied"): Apply shows only once a preview of the CURRENT ticks is on screen; changing a tick takes it away */
  let previewed = null;
  const bodyOf = () => ({ sections: vals('#fp-secs'), budgetIds: vals('#fp-buds').map(Number), setIds: sets.length ? vals('#fp-sets').map(Number) : [], pct: q('#fp-pct').checked });
  const stale = () => {
    if (!previewed) return;
    previewed = null; q('#fp-go').hidden = true; q('#fp-prev').hidden = false;
    q('#fp-out').innerHTML = '<span class="muted">The ticks changed: preview again to see what they would do.</span>';
    q('#fp-note').textContent = 'Preview first: nothing changes until you apply what it shows.';
  };
  dlg.querySelectorAll('input').forEach((i) => i.addEventListener('change', stale));
  q('#fp-all').addEventListener('click', (e) => { e.preventDefault(); setAll(true, b.year); stale(); });
  q('#fp-none').addEventListener('click', (e) => { e.preventDefault(); setAll(false); stale(); });
  q('#fp-x').addEventListener('click', () => dlg.close());
  const table = (r, done) => {
    const d = (v) => (Math.abs(v) < 0.5 ? '—' : (v > 0 ? '+' : '−') + money(Math.abs(v)));
    const byId = new Map(((previewed && previewed.budgets) || []).map((x) => [x.id, x]));
    return `<b>${done ? 'Applied' : 'Preview: nothing saved yet'}</b> · ${r.gls} line formulas from ${esc(r.from)}${done ? ' · each budget that changed has a save point named "Before formulas copied from …"' : ' · click a budget for every line it moves, then a line for its months'}
      ${r.budgets.length ? `<div style="max-height:52vh; overflow:auto; margin-top:6px"><table class="list rc-many"><tr><th>Budget</th><th>Formulas changed</th><th>Lines that move</th><th>NOI before</th><th>NOI after</th><th>Change</th><th></th></tr>
        ${r.budgets.map((x) => {
          if (x.skipped) return `<tr><td>${esc(x.code)} ${x.year}</td><td colspan="6" class="muted">skipped — ${esc(x.skipped)}</td></tr>`;
          const p = byId.get(x.id) || x;
          const open = (p.rows || []).length > 0;
          return `<tr class="${open ? 'rc-bud' : ''}" data-rcb="${x.id}" ${open ? 'title="Click for every line that moves"' : ''}><td>${open ? '<span class="rc-tw">▸</span> ' : ''}${esc(x.code)} ${x.year}</td><td>${x.formulas}</td><td>${x.lines}${x.rounding ? ` <span class="muted" title="Same formula, re-rounded from the old MROUND to $10">+ ${x.rounding} rounding</span>` : ''}</td><td>${money(x.noiBefore)}</td><td>${money(x.noiAfter)}</td><td>${d(x.noiAfter - x.noiBefore)}</td><td class="muted">${[x.locked ? `${x.locked} hand-typed line${x.locked === 1 ? '' : 's'} left alone` : '', x.stale ? 'was due a recalculation, so the change includes that' : ''].filter(Boolean).join('; ')}</td></tr>
            ${open ? `<tr class="rc-budlines" data-rcbl="${x.id}" hidden><td colspan="7"><div class="rc-sum" style="margin:2px 0 6px">${rcTotals({ income: p.income, expense: p.expense, noi: { before: p.noiBefore, after: p.noiAfter } })}</div>${recalcRowsHtml(p.rows, p.monthLabels || MONTHS, false, p.refs)}</td></tr>` : ''}`;
        }).join('')}</table></div>` : ''}
      ${r.sets.length ? `<div style="margin-top:6px">Saved sets: ${r.sets.map((x) => `${esc(x.name)} (${x.formulas} formula${x.formulas === 1 ? '' : 's'})`).join(' · ')}</div>` : ''}`;
  };
  const wire = () => {
    dlg.querySelectorAll('tr.rc-bud').forEach((tr) => tr.addEventListener('click', () => {
      const dd = dlg.querySelector(`tr.rc-budlines[data-rcbl="${tr.dataset.rcb}"]`);
      if (!dd) return;
      dd.hidden = !dd.hidden; tr.querySelector('.rc-tw').textContent = dd.hidden ? '▸' : '▾';
    }));
    wireRecalcRows(q('#fp-out'));
  };
  const check = (body) => {
    if (!body.sections.length) { q('#fp-err').textContent = 'Tick at least one section.'; return false; }
    if (!body.budgetIds.length && !body.setIds.length) { q('#fp-err').textContent = 'Tick at least one budget or saved formula set.'; return false; }
    return true;
  };
  q('#fp-prev').addEventListener('click', async () => {
    q('#fp-err').textContent = '';
    const body = bodyOf();
    if (!check(body)) return;
    q('#fp-out').innerHTML = '<span class="muted">Working out what would change…</span>';
    try {
      const r = await POST(`/budgets/${b.id}/copy-formulas`, { ...body, dryRun: true });
      previewed = { ...r, body: JSON.stringify(body) };
      q('#fp-out').innerHTML = table(r, false); wire();
      const n = r.budgets.filter((x) => !x.skipped && (x.formulas || x.lines)).length + r.sets.filter((x) => x.formulas).length;
      q('#fp-go').hidden = !n; q('#fp-prev').hidden = !!n;
      q('#fp-note').textContent = n ? 'Applying saves exactly what is shown here. Changing a tick clears this preview.' : 'Nothing would change.';
    } catch (e) { q('#fp-out').innerHTML = ''; q('#fp-err').textContent = e.message; }
  });
  q('#fp-go').addEventListener('click', async () => {
    const body = bodyOf();
    if (!previewed || previewed.body !== JSON.stringify(body)) { stale(); return; }
    const go = q('#fp-go'); go.disabled = true; go.textContent = 'Applying…';
    try {
      const r = await POST(`/budgets/${b.id}/copy-formulas`, { ...body, dryRun: false });
      q('#fp-out').innerHTML = table(r, true); wire();
      go.hidden = true; q('#fp-prev').hidden = true; q('#fp-note').textContent = '';
      await refreshState();
    } catch (e) { q('#fp-err').textContent = e.message; go.disabled = false; go.textContent = 'Apply & recalculate'; }
  });
  dlg.showModal();
}

/* the trailing-12 total on file for a GL (annual budgets) */
/* A WHOLE SECTION ON THE NEW T12 (Troy 2026-12-02: "I need to be able to quickly apply New T12 to entire sections"):
   while the lines are built on an earlier T12 than the one shown, each section header carries New T12 / Prior T12 for
   its lines whose own trailing-12 moved between the two (and any already on the new one). A fee or % line follows. */
function secT12Gls(bv, section, linesByGl) {
  const tb = bv.t12Basis || {};
  if (!bv.annual || !tb.calc || !tb.used || !tb.priorByGl) return [];
  const thr = (bv.budget.inputs || {}).t12GlThrough || {};
  return S.state.coa.filter((a) => a.kind === 'detail' && a.section === section && linesByGl.get(a.code))
    .map((a) => a.code).filter((gl) => thr[gl] || t12OnPrior(gl) || Math.abs((tb.priorByGl[gl] || 0) - rowT12(gl)) >= 0.5);
}
function secT12Html(bv, hdr, linesByGl) {
  // once per section, on its own header (INCOME / RENTAL INCOME share the section of the header right under them)
  const own = S.state.coa.filter((a) => a.kind === 'header' && a.section === hdr.section).pop();
  if (!own || own.code !== hdr.code) return '';
  const gls = secT12Gls(bv, hdr.section, linesByGl);
  if (!gls.length) return '';
  const tb = bv.t12Basis;
  const nNew = gls.filter((g) => !t12OnPrior(g)).length;
  const btn = (v, text, on, tip) => `<button class="${on ? 'on' : ''}" data-sect12="${esc(hdr.section)}" data-v="${v}" title="${esc(tip)}">${text}</button>`;
  return ` <span class="sect12" title="${esc(`${gls.length} line${gls.length === 1 ? '' : 's'} in ${hdr.name} whose own trailing-12 moved between the T12 to ${ymLabel(tb.calc)} and the T12 to ${ymLabel(tb.used)}: ${nNew} on the new T12, ${gls.length - nNew} on the prior one. One click puts the whole section on one or the other (a save point first); each line can still be switched from its row menu (Calculated on).`)}">T12 <span class="edseg sect12-seg">${btn('new', `New <span class="sect12-p">to ${esc(ymLabel(tb.used))}</span>`, nNew === gls.length, `Every one of these ${gls.length} lines figured from the T12 to ${ymLabel(tb.used)}`)}${btn('prior', `Prior <span class="sect12-p">to ${esc(ymLabel(tb.calc))}</span>`, nNew === 0, `Every one of these ${gls.length} lines figured from the T12 to ${ymLabel(tb.calc)}, as the rest of the budget`)}</span><span class="muted">${nNew && nNew < gls.length ? ` ${nNew}/${gls.length} new` : ''}</span></span>`;
}
async function setSecT12Basis(b, section, basis) {
  const linesByGl = new Map((S.bv.lines || []).map((l) => [l.gl_code, l]));
  const gls = secT12Gls(S.bv, section, linesByGl);
  if (!gls.length) return;
  const name = ((S.state.coa || []).find((a) => a.kind === 'header' && a.section === section) || {}).name || section;
  try {
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/t12-gl`, { gls, basis, section });
    const r = S.bv.t12GlResult || {};
    const mv = r.alsoMoved || [];
    render();
    toastMsg(`${name}: ${gls.length} line${gls.length === 1 ? '' : 's'} on the ${basis} T12${r.changed != null ? ` (${r.changed} changed)` : ''}${mv.length ? ` · also moved, figured from them: ${mv.map((x) => x.gl).join(', ')}` : ''}`);
  } catch (err) { alert(err.message); }
}
/* one GL onto the prior or the new T12 (the row menu's Calculated on, and the PRIOR / NEW T12 chip) */
async function setGlT12Basis(b, gl, basis) {
  try {
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/t12-gl`, { gl, basis });
    const mv = (S.bv.t12GlResult || {}).alsoMoved || [];
    render();
    if (mv.length) alert(`${gl} is on the ${basis} T12. Also moved, figured from it: ${mv.map((x) => `${x.gl} ${x.name}`).join(', ')}.`);
  } catch (err) { alert(err.message); }
}
function rowT12(gl) { return ((((S.bv || {}).refs || []).find((r) => r.key === 'actual') || {}).byGl || {})[gl] || 0; }

/* ---- lines the template dropped (T12 at or under $1,000) ---- */
function droppedLines(bv) { return (bv.lines || []).filter((l) => !l.override && l.driver && l.driver.method === 'dropped'); }
function droppedChipHtml(bv) {
  const dr = droppedLines(bv);
  if (!dr.length) return '';
  const tot = dr.reduce((a, l) => a + Math.abs(l.driver.t12 || 0), 0);
  return `<button class="chip dropped-chip" id="dropped-open" title="Lines with trailing-12 history at or under $1,000 — the template's rule budgets them at ZERO. Click to see them and budget the ones you want.">${dr.length} lines dropped under $1K · $${money(tot)} of T12</button>`;
}
async function budgetDroppedLines(b, gls) {
  const inp = S.bv.budget.inputs || {};
  const bl = inp.baseline || {};
  const glShape = { ...(bl.glShape || {}) };
  for (const gl of gls) glShape[gl] = 'flat';
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glShape } } });
  render();
}
function openDroppedDialog(b) {
  const dr = droppedLines(S.bv);
  const name = (gl) => ((S.state.coa.find((a) => a.code === gl) || {}).name || '');
  let dlg = document.getElementById('dropped-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'dropped-dlg'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<h2>Lines dropped under $1,000</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">Monarch's template only budgets a "T12 ÷ 12" line when its trailing-12 is over $1,000. These had history under that, so they are at <b>zero</b>. Tick the ones to budget at their trailing-12 ÷ 12 (with the line's usual increase factor). Nothing changes unless you tick it.</p>
    <div style="max-height:340px; overflow:auto"><table class="list" style="font-size:12.5px">
      <tr><th></th><th>GL</th><th>Account</th><th style="text-align:right">T12</th></tr>
      ${dr.map((l) => `<tr><td><input type="checkbox" data-dgl="${l.gl_code}"></td><td>${l.gl_code}</td><td>${esc(name(l.gl_code))}</td><td style="text-align:right">${money(l.driver.t12 || 0)}</td></tr>`).join('')}
    </table></div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <label><input type="checkbox" id="dr-all"> all ${dr.length}</label>
      <span><button class="btn sub" id="dr-x">Close</button> <button class="btn" id="dr-go">Budget the ticked lines</button></span>
    </div>`;
  dlg.querySelector('#dr-all').addEventListener('change', (e) => dlg.querySelectorAll('[data-dgl]').forEach((c) => { c.checked = e.target.checked; }));
  dlg.querySelector('#dr-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#dr-go').addEventListener('click', async () => {
    const gls = [...dlg.querySelectorAll('[data-dgl]:checked')].map((c) => c.dataset.dgl);
    dlg.close();
    if (gls.length) await budgetDroppedLines(b, gls);
  });
  dlg.showModal();
}

/* ---- IMPORT REVIEW (Troy 2026-11-19: "When I import/upload a Excel file, I would like for it to go through a GL by GL
   review covering all changes made. I want to be able to see notes, T12 revised, prior T12, Current Model T12, with
   columns in red where changes were made on excel. Should be able to accept, flag for review, or deny changes"). An
   imported draft is held on the budget (bv.importReview) until each GL is decided: Accept applies it (typed cells, as
   the import always did), Flag keeps it held for later, Deny drops it. A GL left undecided stays held too.
   A flagged GL's months are boxes (Troy 2026-11-24: "if flagged, I would like for user to be able to make manual
   adjustments within those boxes for the GL in each month before accepting/applying"): a typed month is saved to the
   held review at once and goes in on Accept; blue = typed here, over the file's number. ---- */
const irEditable = (r) => r.status === 'flagged' || (S.irDec && S.irDec.d[r.gl] === 'flag');
function irMonthCell(ir, r, i) {
  const v = r.months[i];
  const typed = (r.typed || []).includes(i), edited = (r.edited || []).includes(i);
  const fileV = r.fileMonths ? r.fileMonths[i] : v;
  const tip = `${ir.months[i]}: model ${money(r.model[i] || 0)} → file ${money(fileV || 0)}${edited ? ` → yours ${money(v || 0)}` : ''}${r.t12 ? ` · T12 ${money(r.t12[i] || 0)}` : ''}`;
  const cls = `${typed ? 'irchg' : 'muted'}${edited ? ' iredit' : ''}`;
  if (!irEditable(r) || (ir.closed || []).includes(i)) return `<td class="${cls}" title="${esc(tip)}">${money(v || 0)}</td>`;
  return `<td class="${cls} ircell" title="${esc(tip + ' · type to adjust')}"><input class="irin" inputmode="decimal" data-irgl="${esc(r.gl)}" data-iri="${i}" value="${money(v || 0)}"></td>`;
}
// the budget's own subtotals in the import review (Troy 2026-12-01: "Subtotals should mirror the budget. I should be able to
// see change to income, expenses, NOI"): the chart's total rows (clientRollup, as the grid) over the whole budget, now and
// with every listed change in. Shown where the import moves them, and always Total income, Total expenses and NOI.
const IR_ALWAYS = new Set(['5500', '7279', '7280']);
function irTotalsCalc(bv, ir) {
  const now = new Map((bv.lines || []).map((l) => [l.gl_code, l]));
  const rev = new Map(now);
  for (const r of ir.rows) rev.set(r.gl, { gl_code: r.gl, months: r.months.map((v) => Number(v) || 0) });
  const t12 = ((bv.refs || []).find((x) => x.key === 'actual') || {}).totals || null;
  return { model: clientRollup(now), rev: clientRollup(rev), t12 };
}
const irTotShown = (code, c) => {
  const m = c.model.get(code), v = c.rev.get(code);
  if (!m || !v) return false;
  return IR_ALWAYS.has(code) || v.some((x, i) => Math.abs(x - m[i]) >= 0.5);
};
function irTotCells(a, c) {
  const m = c.model.get(a.code) || Array(12).fill(0), v = c.rev.get(a.code) || Array(12).fill(0);
  const my = sumM(m), vy = sumM(v), d = vy - my, t = c.t12 ? c.t12[a.code] : null;
  const changed = (i) => Math.abs(v[i] - m[i]) >= 0.5;
  return `<td class="l stick" colspan="2">${esc(a.name)}</td>
    <td>${t == null ? '<span class="muted">—</span>' : money(t)}</td><td>${money(my)}</td><td class="${Math.abs(d) >= 1 ? 'irchg' : ''}">${money(vy)}</td>
    <td class="${d < 0 ? 'neg' : ''}">${Math.abs(d) < 1 ? '<span class="muted">—</span>' : `${d > 0 ? '+' : ''}${money(d)}`}</td>
    ${v.map((x, i) => `<td class="${changed(i) ? 'irchg' : 'muted'}" title="${esc(`${a.name}: model ${money(m[i])} → revised ${money(x)}`)}">${money(x)}</td>`).join('')}<td></td>`;
}
function importReviewHtml(bv) {
  const ir = bv.importReview;
  if (!ir) return '';
  if (!S.irDec || S.irDec.file !== ir.file || S.irDec.at !== ir.at) S.irDec = { file: ir.file, at: ir.at, d: {}, cap: '' };
  const D = S.irDec.d;
  const flagged = ir.rows.filter((r) => r.status === 'flagged').length;
  const segBtn = (gl, v, label, tip) => `<button class="${D[gl] === v ? 'on' : ''}" data-irdec="${esc(gl)}" data-v="${v}" title="${esc(tip)}">${label}</button>`;
  const seg = (gl) => `<span class="edseg irseg">${segBtn(gl, 'accept', 'Accept', 'Apply the changed months (and note) to the budget')}${segBtn(gl, 'flag', 'Flag', 'Hold it for review: not applied, kept here to decide later')}${segBtn(gl, 'deny', 'Deny', 'Drop the change; the line stays as it is')}</span>`;
  const delta = (a, b) => (a == null || b == null ? '' : a - b);
  const rows = ir.rows.map((r) => {
    const typed = new Set(r.typed || []);
    const d = delta(r.fileYear, r.modelYear);
    const noteCell = r.note != null
      ? `<td class="l irnote irchg" title="${esc(`Note from the file${r.curNote ? `; the line's note now: ${r.curNote}` : ''}`)}">${r.note ? esc(r.note) : '<i>(note cleared)</i>'}</td>`
      : `<td class="l irnote muted" title="The line's note now (not changed in the file)">${esc(r.curNote || '')}</td>`;
    const months = r.months.map((v, i) => irMonthCell(ir, r, i)).join('');
    // the GL dropdown (as the budget grid's): current model, the revised share of the year, prior T12, CY budget
    const open = S.irAll || (S.irOpen && S.irOpen.has(r.gl));
    const lead = '<td class="l stick irref">{label}</td><td colspan="5"></td>';
    const drop = open ? [
      { label: 'Current model', months: r.model.map((v) => Number(v) || 0) },
      { label: 'Revised (Excel) — share of the year', months: r.months.map((v) => Number(v) || 0), pctOnly: true },
      ...(r.t12 ? [{ label: (S.bv.hist && S.bv.hist.t12 && S.bv.hist.t12.label) || 'Prior T12', period: (S.bv.hist && S.bv.hist.t12 && S.bv.hist.t12.period) || '', months: r.t12.map((v) => Number(v) || 0), ref: true }] : []),
      ...glRefSeries(r.gl, { budget: S.bv.hist && S.bv.hist.budget }),
    ].map((s) => distRowHtml({ ...s, yearCell: false }, 12, { lead, tail: '<td></td>' })).join('') : '';
    return `<tr class="${r.status === 'flagged' ? 'irflag' : ''}">
      <td class="l stick"><span class="ir-tw" data-irtw="${esc(r.gl)}" title="Show the current model, the prior T12 and the CY budget for this GL by month, with each month's share of the year">${open ? '▾' : '▸'}</span> <b>${esc(r.gl)}</b> ${esc(r.name)}${r.status === 'flagged' ? ' <span class="badge irflagb">flagged</span>' : ''}${r.file && r.file !== ir.file ? `<div class="muted" style="font-size:10.5px">from ${esc(r.file)}</div>` : ''}</td>
      ${noteCell}
      <td>${r.t12Year == null ? '<span class="muted">—</span>' : money(r.t12Year)}</td>
      <td>${money(r.modelYear || 0)}</td>
      <td class="${r.typed && r.typed.length ? 'irchg' : ''} ircell" data-iryr="${esc(r.gl)}"><input class="irin irsum" data-irsum="${esc(r.gl)}" inputmode="decimal" value="${money(r.fileYear || 0)}" title="Type a new total for the year, or a % such as 5% (every month up 5%) — spread over the months in the same shape"></td>
      <td class="${d < 0 ? 'neg' : ''}" data-irdelta="${esc(r.gl)}">${d === '' || Math.abs(d) < 1 ? '<span class="muted">—</span>' : money(d)}</td>
      ${months}
      <td>${seg(r.gl)}</td></tr>${drop}`;
  }).join('\u0001');
  const capRow = ir.capital ? `<tr><td class="l stick"><b>Capital</b> (Summary D27)</td><td class="l irnote muted">Cash on cash divides by it</td><td></td><td>${money(ir.capital.from)}</td><td class="irchg"><b>${money(ir.capital.to)}</b></td><td>${money(ir.capital.to - ir.capital.from)}</td><td colspan="12"></td>
      <td><span class="edseg irseg"><button class="${S.irDec.cap === 'accept' ? 'on' : ''}" data-ircap="accept">Accept</button><button class="${S.irDec.cap === '' ? 'on' : ''}" data-ircap="" title="Hold it">Flag</button><button class="${S.irDec.cap === 'deny' ? 'on' : ''}" data-ircap="deny">Deny</button></span></td></tr>` : '';
  const nDec = Object.values(D).filter(Boolean).length + (S.irDec.cap ? 1 : 0);
  // rows grouped by the chart's section, each group with its own Accept / Flag / Deny (Kara 2026-11-23: an imported
  // workbook hard-coded every expense line; "It would be nice if I could apply the template to only expense section")
  const coaBy = new Map((S.state.coa || []).map((a) => [a.code, a]));
  const secOf = (gl) => (coaBy.get(gl) || {}).section || 'other';
  const ordered = ir.rows.map((r, i) => ({ r, i, sec: secOf(r.gl), ord: (S.state.coa || []).findIndex((a) => a.code === r.gl) })).sort((x, y) => (x.ord < 0 ? 1e9 : x.ord) - (y.ord < 0 ? 1e9 : y.ord));
  // one block per GL (its row and any dropdown rows under it)
  const rowHtml = rows.split('\u0001');
  const grouped = (() => {
    const out = []; let last = null;
    const secs = {};
    ordered.forEach(({ sec }) => { secs[sec] = (secs[sec] || 0) + 1; });
    const coa = S.state.coa || [];
    const tc = irTotalsCalc(bv, ir);
    const totRow = (a) => `<tr class="irsub${IR_ALWAYS.has(a.code) ? ' irgrand' : ''}" data-irtot="${esc(a.code)}">${irTotCells(a, tc)}</tr>`;
    // the chart's total rows go in after the last listed GL before them (a total with nothing listed above it waits)
    const tots = coa.map((a, k) => ({ a, k })).filter((x) => x.a.kind === 'total' && irTotShown(x.a.code, tc));
    let tk = 0;
    const flushTo = (ord) => { while (tk < tots.length && tots[tk].k < ord) out.push(totRow(tots[tk++].a)); };
    for (const { i, sec, ord } of ordered) {
      flushTo(ord < 0 ? 1e9 : ord);
      if (sec !== last) {
        last = sec;
        out.push(`<tr class="irsec"><td class="l stick" colspan="6"><b>${esc(sec.replace(/_/g, ' '))}</b> <span class="muted">${secs[sec]} GL${secs[sec] === 1 ? '' : 's'}</span></td><td colspan="12"></td>
          <td><span class="edseg irseg">${['accept', 'flag', 'deny'].map((v) => `<button data-irsec="${esc(sec)}" data-v="${v}" title="${v === 'accept' ? 'Accept' : v === 'flag' ? 'Flag' : 'Deny'} every GL in this section">${v === 'accept' ? 'Accept' : v === 'flag' ? 'Flag' : 'Deny'} section</button>`).join('')}</span></td></tr>`);
      }
      out.push(rowHtml[i]);
    }
    flushTo(1e9);
    return out.join('');
  })();
  return `<div class="card irwrap">
    <div class="row" style="justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px">
      <div><b>Import review</b> <span class="badge">${ir.rows.length} GL${ir.rows.length === 1 ? '' : 's'}${flagged ? ` · ${flagged} flagged` : ''}</span>
        <span class="muted" style="font-size:11.5px"> · ${esc(ir.file)} · ${ir.by ? `${esc(ir.by)}, ` : ''}${new Date(ir.at).toLocaleString()} · changes vs ${esc(ir.base)}</span></div>
      <div class="row" style="gap:6px; align-items:center">
        <button class="chip hist-all${S.irAll ? ' on' : ''}" id="ir-refall" title="Unfold under every GL: the current model, the revised share of the year, the prior T12 and the CY budget by month (click a GL's ▸ for one)">${S.irAll ? '▾' : '▸'} Model &amp; T12 under every GL</button>
        <button class="btn sub sm" data-irall="accept">Accept all</button><button class="btn sub sm" data-irall="flag">Flag all</button><button class="btn sub sm" data-irall="deny">Deny all</button>
        <button class="btn sm" id="ir-apply" ${nDec ? '' : 'disabled'} title="Apply the accepted GLs, drop the denied ones; flagged and undecided GLs stay here">Apply decisions${nDec ? ` (${nDec})` : ''}</button>
      </div>
    </div>
    <div class="sumwrap"><table class="sumtbl irtbl">
      <tr><th class="l stick">GL</th><th class="l">Notes</th><th title="The property's trailing-12 actuals for the GL">Prior T12</th><th title="The GL's budget year in the tool now">Current model</th><th title="The year as revised in the Excel file (with any months typed here on a flagged GL)">Revised (Excel)</th><th title="Revised minus current model">Δ vs model</th>
        ${ir.months.map((m) => `<th>${esc(m)}</th>`).join('')}<th>Decision</th></tr>
      ${grouped}${capRow}
    </table></div>
    <p class="muted" style="font-size:11.5px; margin:6px 0 0">Listed: each GL the Excel file changed by more than $${money(ir.min || 1000)} over the year (vs what it was exported with). <span class="irchg-key">Red</span> = a month the file changed; every other month shows the budget as it is now. Hover a month for the model and T12. Type a new total in Revised (Excel), or a % such as 5%, and it spreads over the months in the same shape.${(() => {
      const sm = ir.smallApplied || [];
      return sm.length ? ` <b>${sm.length} GL${sm.length === 1 ? '' : 's'} changed by $${money(ir.min || 1000)} or less went in by default</b> (a save point was taken first; each shows the IMPORT chip in the grid). <span class="link" title="${esc(sm.map((x) => `${x.gl} ${x.name}: ${x.change > 0 ? '+' : ''}${money(x.change)}${x.note ? ' + note' : ''}`).join(String.fromCharCode(10)))}">Hover for the list</span>.` : '';
    })()} Accepted months come in as typed cells (bold in the grid); the line keeps its formula elsewhere. A save point is taken before anything is applied. Flagged or undecided GLs stay here, not applied. On a flagged GL, type over any month to adjust it before you accept (<span class="iredit-key">blue</span> = your number; typing the model's number back takes that month out of the change). The shaded rows are the budget's own subtotals over every line, now and with every listed change in: Total income, Total expenses and NOI always, any other subtotal where the import moves it.</p>
  </div>`;
}
function wireImportReview(el, b) {
  const ir = S.bv && S.bv.importReview;
  if (!ir) return;
  el.querySelectorAll('[data-irtw]').forEach((x) => x.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!S.irOpen) S.irOpen = new Set();
    const g = x.dataset.irtw;
    if (S.irAll) { S.irAll = false; S.irOpen = new Set(ir.rows.map((r) => r.gl).filter((c) => c !== g)); }
    else if (S.irOpen.has(g)) S.irOpen.delete(g); else S.irOpen.add(g);
    render();
  }));
  { const ra = el.querySelector('#ir-refall'); if (ra) ra.addEventListener('click', () => { S.irAll = !S.irAll; if (!S.irAll) S.irOpen = new Set(); render(); }); }
  el.querySelectorAll('[data-irdec]').forEach((x) => x.addEventListener('click', () => { const g = x.dataset.irdec; S.irDec.d[g] = S.irDec.d[g] === x.dataset.v ? '' : x.dataset.v; render(); }));
  el.querySelectorAll('[data-irall]').forEach((x) => x.addEventListener('click', () => { for (const r of ir.rows) S.irDec.d[r.gl] = x.dataset.irall; if (ir.capital) S.irDec.cap = x.dataset.irall === 'flag' ? '' : x.dataset.irall; render(); }));
  el.querySelectorAll('[data-irsec]').forEach((x) => x.addEventListener('click', () => {
    const coaBy = new Map((S.state.coa || []).map((a) => [a.code, a]));
    for (const r of ir.rows) if (((coaBy.get(r.gl) || {}).section || 'other') === x.dataset.irsec) S.irDec.d[r.gl] = x.dataset.v;
    render();
  }));
  el.querySelectorAll('[data-ircap]').forEach((x) => x.addEventListener('click', () => { S.irDec.cap = x.dataset.ircap; render(); }));
  // flagged GLs: a typed month is saved to the held review straight away (saves run one after another)
  const ins = [...el.querySelectorAll('input.irin:not(.irsum)')];
  ins.forEach((x, k) => {
    x.addEventListener('focus', () => x.select());
    x.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); (ins[k + 1] || x).focus(); if (!ins[k + 1]) x.blur(); }
      if (e.key === 'Escape') { const r = ir.rows.find((q) => q.gl === x.dataset.irgl); x.value = money(r.months[+x.dataset.iri] || 0); x.blur(); }
    });
    x.addEventListener('change', () => {
      const gl = x.dataset.irgl, i = +x.dataset.iri;
      const r = ir.rows.find((q) => q.gl === gl);
      const txt = String(x.value).replace(/[$,\s]/g, '');
      const v = txt === '' ? 0 : Math.round(Number(txt) * 100) / 100;
      if (!Number.isFinite(v)) { alert(`"${x.value}" is not a number`); x.value = money(r.months[i] || 0); return; }
      // mirror the server so the row reads right before the save comes back
      if (!r.fileMonths) r.fileMonths = [...r.months];
      r.months = [...r.months]; r.months[i] = v;
      const flip = (arr, on) => { const s2 = new Set(arr || []); if (on) s2.add(i); else s2.delete(i); return [...s2].sort((a, c) => a - c); };
      r.typed = flip(r.typed, Math.abs(v - (r.model[i] || 0)) >= 0.5);
      r.edited = flip(r.edited, Math.abs(v - (r.fileMonths[i] || 0)) >= 0.5);
      if (!r.edited.length) delete r.fileMonths;
      r.fileYear = Math.round(r.months.reduce((a, c) => a + (Number(c) || 0), 0) * 100) / 100;
      x.value = money(v);
      const td = x.parentElement;
      td.className = `${r.typed.includes(i) ? 'irchg' : 'muted'}${r.edited.includes(i) ? ' iredit' : ''} ircell`;
      const yr = el.querySelector(`[data-iryr="${CSS.escape(gl)}"]`);
      if (yr) { yr.className = `${r.typed.length ? 'irchg' : ''} ircell`; const ti = yr.querySelector('input'); if (ti) ti.value = money(r.fileYear); }
      const dl = el.querySelector(`[data-irdelta="${CSS.escape(gl)}"]`);
      if (dl) { const d = r.fileYear - (r.modelYear || 0); dl.className = d < 0 ? 'neg' : ''; dl.innerHTML = Math.abs(d) < 1 ? '<span class="muted">—</span>' : money(d); }
      { const tc = irTotalsCalc(S.bv, ir); el.querySelectorAll('tr[data-irtot]').forEach((tr) => { const a = (S.state.coa || []).find((x) => x.code === tr.dataset.irtot); if (a) tr.innerHTML = irTotCells(a, tc); }); }
      S.irSaving = (S.irSaving || Promise.resolve()).then(() => PUT(`/budgets/${b.id}/import-review/cell`, { gl, i, value: v }))
        .then((got) => { if (got && got.gl === gl) { r.months = got.months; r.typed = got.typed; r.edited = got.edited; if (got.fileMonths) r.fileMonths = got.fileMonths; else delete r.fileMonths; } })
        .catch((e) => { alert(`Could not save ${gl} ${ir.months[i]}: ${e.message}`); });
    });
  });
  // a GL's total (or a %): spread over its months in the same shape, on the server (Troy 2026-12-03)
  el.querySelectorAll('input[data-irsum]').forEach((x) => {
    x.addEventListener('focus', () => x.select());
    x.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); x.blur(); } if (e.key === 'Escape') { x.value = x.defaultValue; x.blur(); } });
    x.addEventListener('change', async () => {
      const gl = x.dataset.irsum, raw = String(x.value).trim();
      const pm = raw.match(/^([+-]?\d+(?:\.\d+)?)\s*%$/);
      const body = { gl };
      if (pm) body.pct = Number(pm[1]) / 100;
      else {
        const t = Number(raw.replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
        if (raw === '' || !Number.isFinite(t)) { alert(`"${raw}" is not a total or a % (e.g. 12,000 or 5%)`); x.value = x.defaultValue; return; }
        body.total = t;
      }
      try { if (S.irSaving) await S.irSaving; S.bv = await PUT(`/budgets/${b.id}/import-review/row`, body); render(); }
      catch (e) { alert(`Could not set ${gl}: ${e.message}`); x.value = x.defaultValue; }
    });
  });
  const ap = el.querySelector('#ir-apply');
  if (ap) ap.addEventListener('click', async () => {
    if (S.irSaving) await S.irSaving;
    const d = Object.fromEntries(Object.entries(S.irDec.d).filter(([, v]) => v));
    const n = (v) => Object.values(d).filter((x) => x === v).length;
    if (!confirm(`Apply the import decisions?\n\nAccept ${n('accept')} · flag ${n('flag')} · deny ${n('deny')}${ir.capital && S.irDec.cap ? ` · capital: ${S.irDec.cap}` : ''}\n\nA save point is taken first. Flagged and undecided GLs stay held.`)) return;
    try {
      pushUndo();
      S.bv = await POST(`/budgets/${b.id}/import-review`, { decisions: d, capital: S.irDec.cap || undefined });
      S.irDec = null;
      render();
    } catch (e) { alert('Could not apply: ' + e.message); }
  });
}

/* ---- THE T12 REVIEW (Troy 2026-12-02: "review similar to the import function honestly, where it flags each line in the
   budget that changes for review and apply. Maybe use different shading"). Held on the budget when its lines are built
   on an earlier T12 than the one it shows (a month imported, or dropped in with Apply). Each line the newer T12 changes,
   GL by GL: Accept = the line is built on the T12 shown from now on (still its own formula, nothing typed); Flag = held;
   Deny = it stays on the T12 it has. Teal = a month the new T12 moves; grey rows follow (fees, % lines, chains) and
   move with what is accepted. Protected lines (hard codes, flat fees, corporate rates …) are listed as kept. ---- */
function t12ReviewHtml(bv) {
  const tr = bv.t12Review;
  if (!tr) return '';
  if (!S.trDec || S.trDec.at !== tr.at) S.trDec = { at: tr.at, d: {} };
  const D = S.trDec.d;
  const own = tr.rows.filter((r) => !r.follows);
  const flagged = own.filter((r) => r.status === 'flagged').length;
  const yr = (m) => (m || []).reduce((a, v) => a + (Number(v) || 0), 0);
  const fromL = `${ymLabel(tr.from)}${tr.fromPeriod ? ` (${tr.fromPeriod})` : ''}`, toL = `${ymLabel(tr.to)}${tr.toPeriod ? ` (${tr.toPeriod})` : ''}`;
  const seg = (gl) => `<span class="edseg irseg">${[['accept', 'New T12', 'Build this line on the new T12 from now on (its own formula — nothing is typed); switch back any time from the row menu'], ['flag', 'Flag', 'Hold it here to decide later'], ['deny', 'Prior T12', 'Keep the line on the T12 it has; switch any time from the row menu']]
    .map(([v, l, t]) => `<button class="${D[gl] === v ? 'on' : ''}" data-trdec="${esc(gl)}" data-v="${v}" title="${esc(t)}">${l}</button>`).join('')}</span>`;
  /* THE LINE'S DROPDOWN (Troy 2026-12-02: "dropdowns that compare to what is currently in there, and showcase changes in
     T12s"): the budget now and on the new T12, and the GL's prior and new trailing-12 under the same month columns
     (each budget month over the same calendar month of each T12; hover for the month and year). */
  if (!S.trOpen) S.trOpen = new Set();
  const start = Number(tr.start) || 1;
  const calOf = (i) => (start - 1 + i) % 12;
  const winYr = (ym, c) => { const m = String(ym || '').match(/^(\d{4})-(\d{2})$/); if (!m) return ''; const y = Number(m[1]), e = Number(m[2]); return String(c + 1 <= e ? y : y - 1).slice(2); };
  const dropHtml = (r) => {
    const tf = r.t12FromM || Array(12).fill(0), tt = r.t12ToM || Array(12).fill(0);
    const dl = (v) => (Math.abs(v) < 0.5 ? '<span class="muted">—</span>' : `<span class="${v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${money(v)}</span>`);
    const sub = (label, tot, cells, cls = '') => `<tr class="trsub ${cls}"><td class="l stick">${label}</td><td colspan="4" class="trsub-tot">${tot}</td>${cells.join('')}<td></td></tr>`;
    const bNow = r.from.map((v) => `<td>${money(v || 0)}</td>`);
    const bNew = r.to.map((v, i) => `<td class="${Math.abs(v - (r.from[i] || 0)) >= 0.5 ? 'tchg' : ''}">${money(v)}</td>`);
    const bD = r.to.map((v, i) => `<td>${dl(v - (r.from[i] || 0))}</td>`);
    const tCell = (arr, ym, other) => tr.months.map((_, i) => { const c = calOf(i), v = arr[c] || 0; const ch = other && Math.abs(v - (other[c] || 0)) >= 0.5; return `<td class="${ch ? 'tchg' : ''}" title="${esc(`${MONTHS[c]} ${winYr(ym, c)}`)}">${money(v)}</td>`; });
    const tD = tr.months.map((_, i) => { const c = calOf(i); return `<td>${dl((tt[c] || 0) - (tf[c] || 0))}</td>`; });
    const f = yr(r.from), t = yr(r.to);
    return [
      sub('In the budget now', money(f), bNow),
      sub('Built on the new T12', `<b>${money(t)}</b>`, bNew),
      sub('Budget change', dl(t - f), bD, 'trsub-d'),
      sub(`${esc(r.gl)} T12 ${esc(tr.fromPeriod || ymLabel(tr.from))}`, money(r.t12From), tCell(tf, tr.from), 'trsub-t'),
      sub(`${esc(r.gl)} T12 ${esc(tr.toPeriod || ymLabel(tr.to))}`, `<b>${money(r.t12To)}</b>`, tCell(tt, tr.to, tf), 'trsub-t'),
      sub('T12 change', dl(r.t12To - r.t12From), tD, 'trsub-d trsub-end'),
    ].join('');
  };
  const rowHtml = (r) => {
    const f = yr(r.from), t = yr(r.to), d = t - f;
    const sh = r.follows ? 'tfol' : 'tchg';
    const months = r.to.map((v, i) => {
      const ch = Math.abs(v - (Number(r.from[i]) || 0)) >= 0.5;
      return `<td class="${ch ? sh : 'muted'}" title="${esc(`${r.gl} ${tr.months[i]}: now ${money(r.from[i] || 0)} → on the T12 to ${ymLabel(tr.to)} ${money(v)}`)}">${money(v)}</td>`;
    }).join('');
    const open = S.trOpen.has(r.gl);
    return `<tr class="${r.follows ? 'tfollow' : r.status === 'flagged' ? 'irflag' : ''}">
      <td class="l stick"><span class="trtog" data-trtog="${esc(r.gl)}" title="${open ? 'Hide' : 'Show'} the budget now vs on the new T12, and the GL's two T12s month by month">${open ? '▾' : '▸'}</span> <b>${esc(r.gl)}</b> ${esc(r.name)}${r.status === 'flagged' ? ' <span class="badge irflagb">flagged</span>' : ''}</td>
      <td title="${esc(r.follows ? 'Its own GL\'s trailing-12 did not move: it follows the lines it is figured from' : `${r.gl}'s trailing-12: ${fromL} → ${toL}`)}">${r.follows ? '<span class="muted">—</span>' : `${money(r.t12From)} → ${money(r.t12To)}`}</td>
      <td>${money(f)}</td><td class="${Math.abs(d) >= 1 ? sh : ''}"><b>${money(t)}</b></td>
      <td class="${d < 0 ? 'neg' : ''}">${Math.abs(d) < 1 ? '<span class="muted">—</span>' : `${d > 0 ? '+' : ''}${money(d)}`}</td>
      ${months}<td>${r.follows ? '<span class="muted" title="A fee, % line or chain: it moves with the lines accepted">follows</span>' : seg(r.gl)}</td></tr>${open ? dropHtml(r) : ''}`;
  };
  // the budget's own total rows: now, and with every listed line accepted
  const now = new Map((bv.lines || []).map((l) => [l.gl_code, l]));
  const rev = new Map(now);
  for (const r of tr.rows) rev.set(r.gl, { gl_code: r.gl, months: r.to.map((v) => Number(v) || 0) });
  const tc = { model: clientRollup(now), rev: clientRollup(rev) };
  const totRow = (a) => {
    const m = tc.model.get(a.code) || Array(12).fill(0), v = tc.rev.get(a.code) || Array(12).fill(0);
    const d = sumM(v) - sumM(m);
    return `<tr class="irsub${IR_ALWAYS.has(a.code) ? ' irgrand' : ''}"><td class="l stick">${esc(a.name)}</td><td></td><td>${money(sumM(m))}</td><td>${money(sumM(v))}</td>
      <td class="${d < 0 ? 'neg' : ''}">${Math.abs(d) < 1 ? '<span class="muted">—</span>' : `${d > 0 ? '+' : ''}${money(d)}`}</td>
      ${v.map((x, i) => `<td class="${Math.abs(x - m[i]) >= 0.5 ? 'tchg' : 'muted'}" title="${esc(`${a.name} ${tr.months[i]}: now ${money(m[i])} → with every line accepted ${money(x)}`)}">${money(x)}</td>`).join('')}<td></td></tr>`;
  };
  const coa = S.state.coa || [];
  const ordOf = (gl) => { const k = coa.findIndex((a) => a.code === gl); return k < 0 ? 1e9 : k; };
  const secOf = (gl) => ((coa.find((a) => a.code === gl) || {}).section || 'other');
  const rows = tr.rows.slice().sort((x, y) => ordOf(x.gl) - ordOf(y.gl));
  const tots = coa.map((a, k) => ({ a, k })).filter((x) => x.a.kind === 'total' && (IR_ALWAYS.has(x.a.code) || (tc.rev.get(x.a.code) || []).some((v, i) => Math.abs(v - ((tc.model.get(x.a.code) || [])[i] || 0)) >= 0.5)));
  const out = []; let last = null, tk = 0;
  const flushTo = (ord) => { while (tk < tots.length && tots[tk].k < ord) out.push(totRow(tots[tk++].a)); };
  for (const r of rows) {
    flushTo(ordOf(r.gl));
    const sec = secOf(r.gl);
    if (sec !== last) {
      last = sec;
      const n = rows.filter((x) => secOf(x.gl) === sec && !x.follows).length;
      out.push(`<tr class="irsec"><td class="l stick" colspan="5"><b>${esc(sec.replace(/_/g, ' '))}</b> <span class="muted">${n} line${n === 1 ? '' : 's'} to decide</span></td><td colspan="12"></td>
        <td>${n ? `<span class="edseg irseg">${[['accept', 'Section on new T12'], ['flag', 'Flag section'], ['deny', 'Section on prior T12']].map(([v, t]) => `<button data-trsec="${esc(sec)}" data-v="${v}">${t}</button>`).join('')}</span>` : ''}</td></tr>`);
    }
    out.push(rowHtml(r));
  }
  flushTo(1e9);
  const nDec = Object.values(D).filter(Boolean).length;
  const kept = tr.kept || [];
  return `<div class="card irwrap t12wrap">
    <div class="row" style="justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px">
      <div><b>T12 review</b> <span class="badge">${own.length} line${own.length === 1 ? '' : 's'}${flagged ? ` · ${flagged} flagged` : ''}</span>
        <span class="muted" style="font-size:11.5px"> · ${esc(tr.label || '')} · lines built on the T12 to ${esc(fromL)}; the budget shows the T12 to ${esc(toL)} · ${tr.by ? `${esc(tr.by)}, ` : ''}${new Date(tr.at).toLocaleString()}</span></div>
      <div class="row" style="gap:6px; align-items:center">
        <button class="btn sub sm" id="tr-allnew" title="Put every line on the new T12 — the listed ones, the small ones left on the prior T12, all of it (a save point first). Hard codes, flat fees and corporate rates keep their numbers">All on new T12</button><button class="btn sub sm" data-trall="flag">Flag all</button><button class="btn sub sm" data-trall="deny">All on prior T12</button>
        <button class="btn sub sm" id="tr-openall" title="Open or close every line's dropdown">${S.trOpen.size ? 'Close all ▾' : 'Open all ▸'}</button>
        <button class="btn sub sm" id="tr-refresh" title="Work the lines out again against the budget as it is now (flags and denials kept)">Refresh</button>
        <button class="btn sub sm" id="tr-away" title="Put the review away: every line stays on the T12 it has (bring it back from Data sources → T12 ends)">Put away</button>
        <button class="btn sm" id="tr-apply" ${nDec ? '' : 'disabled'} title="Lines set to New T12 are figured from it; Prior T12 ones stay; flagged and undecided lines stay here. Each line can be switched later from its row menu (Calculated on)">Apply decisions${nDec ? ` (${nDec})` : ''}</button>
      </div>
    </div>
    <div class="sumwrap"><table class="sumtbl irtbl t12tbl">
      <tr><th class="l stick">GL</th><th title="The GL's trailing-12: the T12 its line is built on now → the T12 shown">T12 (GL)</th><th title="The line's year in the budget now">Now</th><th title="The line's year built on the T12 shown">New T12</th><th title="New minus now">Δ</th>
        ${tr.months.map((m) => `<th>${esc(m)}</th>`).join('')}<th>Decision</th></tr>
      ${out.join('')}
    </table></div>
    <p class="muted" style="font-size:11.5px; margin:6px 0 0"><span class="tchg-key">Teal</span> = a month the new T12 moves; <span class="tfol-key">grey rows</span> follow the lines they are figured from (fees, % lines, chains) and move with what you accept. Hover a month for now → new. Accepted lines keep their formula; a save point is taken first.
    ${kept.length ? `<br><b>${kept.length} protected line${kept.length === 1 ? '' : 's'} kept as ${kept.length === 1 ? 'it is' : 'they are'}</b> (the GL's T12 moved, the line does not follow it): <span title="${esc(kept.map((k) => `${k.gl} ${k.name}: ${k.reason}`).join('\n'))}">${esc(kept.slice(0, 6).map((k) => `${k.gl} ${k.name} (${k.reason})`).join(' · '))}${kept.length > 6 ? ` · +${kept.length - 6} more` : ''}</span>` : ''}
    ${(() => {
      /* the small lines went to the new T12 by themselves (Troy 2026-12-02); one put back on the prior T12 by hand stays */
      const sm = tr.smallMoved || [], left = (tr.small || []).filter((x) => !x.follows && t12OnPrior(x.gl) && !sm.some((y) => y.gl === x.gl));
      const nm = (gl) => (S.state.coa.find((a) => a.code === gl) || {}).name || '';
      const list = (xs) => esc(xs.map((x) => `${x.gl} ${nm(x.gl)}: ${x.change > 0 ? '+' : ''}${money(x.change)}`).join(String.fromCharCode(10)));
      const lim = `$${(tr.min || 1000).toLocaleString('en-US')}`;
      return `${sm.length ? `<br><b>${sm.length} line${sm.length === 1 ? '' : 's'} changing by ${lim} or less moved to the new T12</b> by default (a save point was taken first; any one can go back from its row menu, Calculated on). <span class="link" title="${list(sm)}">Hover for the list</span>` : ''}${left.length ? `<br>${left.length} line${left.length === 1 ? '' : 's'} changing by ${lim} or less stay${left.length === 1 ? 's' : ''} on the prior T12, put there by hand. <span class="link" title="${list(left)}">Hover for the list</span>` : ''}`;
    })()}</p>
  </div>`;
}
function wireT12Review(el, b) {
  const tr = S.bv && S.bv.t12Review;
  if (!tr) return;
  const own = tr.rows.filter((r) => !r.follows);
  el.querySelectorAll('[data-trdec]').forEach((x) => x.addEventListener('click', () => { const g = x.dataset.trdec; S.trDec.d[g] = S.trDec.d[g] === x.dataset.v ? '' : x.dataset.v; render(); }));
  el.querySelectorAll('[data-trall]').forEach((x) => x.addEventListener('click', () => { for (const r of own) S.trDec.d[r.gl] = x.dataset.trall; render(); }));
  el.querySelectorAll('[data-trsec]').forEach((x) => x.addEventListener('click', () => {
    const coaBy = new Map((S.state.coa || []).map((a) => [a.code, a]));
    for (const r of own) if (((coaBy.get(r.gl) || {}).section || 'other') === x.dataset.trsec) S.trDec.d[r.gl] = x.dataset.v;
    render();
  }));
  const go = async (fn) => { try { pushUndo(); S.bv = await fn(); S.trDec = null; render(); } catch (e) { alert(e.message); } };
  { const x = el.querySelector('#tr-refresh'); if (x) x.addEventListener('click', () => go(() => POST(`/budgets/${b.id}/t12-review/build`, {}))); }
  el.querySelectorAll('[data-trtog]').forEach((x) => x.addEventListener('click', () => { const g = x.dataset.trtog; if (S.trOpen.has(g)) S.trOpen.delete(g); else S.trOpen.add(g); render(); }));
  { const x = el.querySelector('#tr-openall'); if (x) x.addEventListener('click', () => { if (S.trOpen.size) S.trOpen.clear(); else for (const r of tr.rows) S.trOpen.add(r.gl); render(); }); }
  { const x = el.querySelector('#tr-allnew'); if (x) x.addEventListener('click', () => {
    if (!confirm(`Put EVERY line on the T12 to ${ymLabel(tr.to)}?\n\nListed or not — lines left on the prior T12 included. Hard codes, flat fees and corporate rates keep their numbers. A save point is taken first; the T12 review closes.`)) return;
    go(() => POST(`/budgets/${b.id}/t12-review/all-new`, {}));
  }); }
  { const x = el.querySelector('#tr-away'); if (x) x.addEventListener('click', () => { if (confirm('Put the T12 review away? Every line stays on the T12 it has; you can bring it back from Data sources → T12 ends.')) go(() => api(`/budgets/${b.id}/t12-review`, { method: 'DELETE' })); }); }
  { const x = el.querySelector('#tr-apply'); if (x) x.addEventListener('click', () => {
    const d = Object.fromEntries(Object.entries(S.trDec.d).filter(([, v]) => v));
    const n = (v) => Object.values(d).filter((q) => q === v).length;
    if (!confirm(`Apply the T12 decisions?\n\nAccept ${n('accept')} · flag ${n('flag')} · deny ${n('deny')}\n\nAccepted lines are built on the T12 to ${ymLabel(tr.to)} from now on (a save point is taken first). Flagged and undecided lines stay here.`)) return;
    go(async () => {
      const v = await POST(`/budgets/${b.id}/t12-review`, { decisions: d });
      const am = (v.t12ReviewResult && v.t12ReviewResult.alsoMoved) || [];
      if (am.length) setTimeout(() => alert(`Moved with the accepted lines (formulas figured from them — a fee, a % line or a chain):\n${am.map((x) => `${x.gl} ${x.name}`).join('\n')}`), 50);
      return v;
    });
  }); }
}

/* ---- CHANGE LOG (Troy 2026-11-24: "keep a log of changes under more, with notes about who made them, and if they came
   from an import ... Admin only insight"). Newest first, 100 at a time; each entry: when, who, what, where it came from
   (an imported file or the tool), and the lines it moved (open the row). ---- */
const CLOG_SKIP = new Set(['id', 'ids', 'budgets', 'lines', 'linesTotal', 'changes', 'file', 'filename', 'via', 'inputs', 'qShift', 'from', 'sets']);
const CLOG_NAMES = { gl: 'GL', key: 'month', name: 'name', pcode: 'category', pct: '%', target: 'target', accepted: 'accepted', denied: 'denied', flagged: 'flagged', pending: 'pending', cells: 'cells', gls: 'GLs', notes: 'notes', month: 'month', value: '$', capital: 'capital', multiple: 'MROUND', sid: 'save point', annual: 'year $' };
function clogWhat(e) {
  const d = e.detail || {};
  const bits = [];
  for (const [k, v] of Object.entries(d)) {
    if (CLOG_SKIP.has(k) || v == null || v === '' || typeof v === 'object') continue;
    let txt = typeof v === 'number' ? (Math.abs(v) >= 1000 ? money(v) : String(Math.round(v * 10000) / 10000)) : String(v);
    if (k === 'gl') txt = `${v} ${glName(String(v))}`;
    if (k === 'month' && typeof v === 'number' && S.bv && S.bv.monthLabels) txt = S.bv.monthLabels[v] || txt;
    if (txt.length > 60) txt = txt.slice(0, 57) + '…';
    bits.push(`${CLOG_NAMES[k] || k} ${txt}`);
  }
  const act = String(e.action || '');
  return `<b>${esc(act.charAt(0).toUpperCase() + act.slice(1))}</b>${d.via ? ' <span class="muted">(lines saved by it)</span>' : ''}${bits.length ? `<div class="muted" style="font-size:11px">${esc(bits.join(' · '))}</div>` : ''}`;
}
function clogLines(e) {
  const ls = (e.detail || {}).lines || [];
  if (!ls.length) return '<span class="muted">—</span>';
  const total = (e.detail || {}).linesTotal || ls.length;
  const net = ls.reduce((a, x) => a + ((x.to || 0) - (x.from || 0)), 0);
  const meth = (m) => m || 'none';
  const rows = ls.map((x) => {
    const other = [x.n ? `${x.n} mo` : '', x.m ? `formula ${meth(x.m[0])} → ${meth(x.m[1])}` : '', x.lock === true ? 'locked' : x.lock === false ? 'unlocked' : '', x.note != null ? `note: ${x.note ? `"${x.note.slice(0, 80)}"` : '(cleared)'}` : ''].filter(Boolean).join(' · ');
    const dlt = (x.to || 0) - (x.from || 0);
    return `<tr><td>${esc(x.gl)}</td><td class="l">${esc(glName(x.gl))}</td><td>${money(x.from || 0)}</td><td>${money(x.to || 0)}</td><td class="${dlt < 0 ? 'neg' : ''}">${dlt ? money(dlt) : '—'}</td><td class="l muted">${esc(other)}</td></tr>`;
  }).join('');
  return `<details><summary>${total} line${total === 1 ? '' : 's'}${Math.abs(net) >= 1 ? ` · ${net > 0 ? '+' : '−'}$${money(Math.abs(net))}` : ''}</summary>
    <table class="list clogl"><tr><th>GL</th><th class="l">Account</th><th>Before</th><th>After</th><th>Δ</th><th class="l"></th></tr>${rows}</table>
    ${total > ls.length ? `<div class="muted" style="font-size:11px">+ ${total - ls.length} more line${total - ls.length === 1 ? '' : 's'} not listed</div>` : ''}</details>`;
}
async function openChangeLog(b) {
  let dlg = document.getElementById('clog-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'clog-dlg'; dlg.className = 'clogdlg'; document.body.appendChild(dlg); }
  const st = { entries: [], more: false, only: false, who: '', busy: false };
  const site = S.bv && S.bv.budget ? `${String(S.bv.budget.property_code || '').toUpperCase()} ${S.bv.budget.year || ''}` : '';
  const draw = () => {
    const users = [...new Set(st.entries.map((e) => e.username).filter(Boolean))].sort();
    const shown = st.entries.filter((e) => (!st.only || e.source === 'import') && (!st.who || e.username === st.who));
    const body = shown.map((e) => {
      const d = e.detail || {};
      const file = d.file || d.filename || '';
      const src = e.source === 'import' ? `<span class="badge clogimp">Import</span>${file ? `<div class="muted" style="font-size:10.5px">${esc(String(file))}</div>` : ''}` : '<span class="muted">In the tool</span>';
      return `<tr><td class="muted" style="white-space:nowrap">${new Date(e.at).toLocaleString()}</td><td style="white-space:nowrap">${esc(e.username || '—')}</td><td class="l">${clogWhat(e)}</td><td class="l">${src}</td><td class="l">${clogLines(e)}</td></tr>`;
    }).join('');
    dlg.innerHTML = `<h2 style="margin:0 0 4px">Change log${site ? ` · ${esc(site)}` : ''}</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">Who changed this budget, when, whether it came from an imported file, and the lines each change moved (open a row). Admins only. Newest first.</p>
      <div class="row" style="gap:12px; align-items:center; margin-bottom:6px">
        <label><input type="checkbox" id="clog-imp" ${st.only ? 'checked' : ''}> Imports only</label>
        <label>Who <select id="clog-who"><option value="">everyone</option>${users.map((u) => `<option ${u === st.who ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
        <span class="muted" style="font-size:11.5px">${st.entries.length} loaded${shown.length !== st.entries.length ? `, ${shown.length} shown` : ''}</span>
      </div>
      <div style="max-height:62vh; overflow:auto"><table class="list clogt">
        <tr><th>When</th><th>Who</th><th class="l">What</th><th class="l">From</th><th class="l">Lines moved</th></tr>
        ${body || `<tr><td colspan="5" class="muted">${st.busy ? 'Loading…' : 'Nothing logged for this budget yet.'}</td></tr>`}
      </table></div>
      <div class="row" style="justify-content:space-between; margin-top:10px">
        <span>${st.more ? `<button class="btn sub" id="clog-more" ${st.busy ? 'disabled' : ''}>Load older (100 more)</button>` : ''}</span>
        <button class="btn" id="clog-x">Close</button>
      </div>`;
    dlg.querySelector('#clog-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#clog-imp').addEventListener('change', (ev) => { st.only = ev.target.checked; draw(); });
    dlg.querySelector('#clog-who').addEventListener('change', (ev) => { st.who = ev.target.value; draw(); });
    const mo = dlg.querySelector('#clog-more'); if (mo) mo.addEventListener('click', () => load());
  };
  const load = async () => {
    st.busy = true; draw();
    try {
      const last = st.entries[st.entries.length - 1];
      const r = await GET(`/budgets/${b.id}/changes?limit=100${last ? `&before=${last.id}` : ''}`);
      st.entries.push(...(r.entries || []));
      st.more = !!r.more;
    } catch (e) { alert('Could not load the change log: ' + e.message); }
    st.busy = false; draw();
  };
  draw();
  if (!dlg.open) dlg.showModal();
  await load();
}

/* ---- calculated on older formulas? ---- */
function staleCalc(bv) { return !!bv.engineVersion && bv.budget.calc_version !== bv.engineVersion; }
/* a Submitted, Approved or Posted budget says nothing about older formulas (Troy 2026-12-07: "I dont want it to show in a banner for
   approved or submitted ... I dont want the summary to show a caution symbol either"): no bar, no export nag, no Summary ⚠ */
const staleShown = (bv) => staleCalc(bv) && !FINAL_STATUSES.includes(bv.budget.status);
function staleBannerHtml(bv) {
  if (!staleShown(bv)) return '';
  const when = bv.budget.calc_at ? `last calculated ${new Date(bv.budget.calc_at).toLocaleString()}` : 'calculated before formula versions were tracked';
  return `<div class="stalebar" title="Stored lines only move when a budget is recalculated. Formulas or defaults have changed since this one was built, so some lines would come out different today.">
    ⚠ This budget was ${when}, on older formulas. Overrides are kept. <button class="btn sm" id="stale-recalc">↻ Review &amp; recalc</button></div>`;
}

/* ---- the defaults this budget is running on ---- */
function defaultsInUse(bv) {
  if (!bv.annual) return [];
  const inp = bv.budget.inputs || {};
  const tpl = bv.template || {};
  const lines = new Map((bv.lines || []).map((l) => [l.gl_code, l]));
  const t12 = ((bv.refs || []).find((r) => r.key === 'actual') || {}).byGl || {};
  const tot = (gl) => sumM((lines.get(gl) || {}).months || []);
  const pc = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
  const out = [];
  const add = (key, label, value, isDefault, warn) => out.push({ key, label, value, isDefault, warn: warn || '' });
  // growth
  const gp = (inp.baseline || {}).growthPct || {};
  const typed = [...Object.entries(gp).filter(([, v]) => v != null), ...Object.entries((inp.baseline || {}).secGrowth || {}).map(([k, v]) => [k.replace(/_/g, ' '), v])];
  const rf = inp.rulesFrom || null;
  add('fset', 'Formula set', rf ? `${rf.name}${rf.at ? ` · given ${new Date(rf.at).toLocaleDateString()}` : ''}` : 'none picked — running on the 2026 GRKS draft rules, the old silent default (More → Apply a saved formula set…)', !rf || rf.id === 'grks', !rf ? 'no formula set was chosen for this property' : '');
  add('growth', 'Increase factors', typed.length ? `typed: ${typed.map(([k, v]) => `cat ${k} ${pc(v, 1)}`).join(', ')}; the rest per GL from the formula set` : rf && rf.id !== 'grks' ? `per GL, from "${rf.name}"` : rf && rf.id == null ? 'template defaults: admin +5%, R&M +5%, rehab +5%, trash +7%, the rest 0%' : 'per GL, from the 2026 GRKS draft: admin +5%, supplies & contractors +10%, rehab +15%, utilities +5%, trash +7%, other income 0%', !typed.length && (!rf || rf.id === 'grks' || rf.id == null));
  const sellerT12 = /seller/i.test((((bv.refs || []).find((r) => r.key === 'actual')) || {}).label || '');
  if ((bv.t12Dead || []).length || (bv.t12Startup || []).length) add('startup', 'New-acquisition history', sellerT12 ? `${bv.t12Live} month${bv.t12Live === 1 ? '' : 's'} posted since closing; the months before closing${(bv.t12Startup || []).length ? ' and the start-up month' : ''} are the seller's actuals (the seller T12 saved with the 2026 acquisition budget), split over our GLs by that budget's mix` : `${bv.t12Live} month${bv.t12Live === 1 ? '' : 's'} of operations annualized${(bv.t12Startup || []).length ? `; ${bv.t12Startup.join(', ')} left out as start-up` : '; no start-up month left out'}`, inp.startupExclude == null, (bv.t12Early || []).length ? `${bv.t12Early.join(' and ')} (month 2-3 of operations) are in the history — review` : '');
  if (bv.y1Plan) {
    const y = bv.y1Plan, span = y.months.length ? `${MONTHS[y.months[0]]}–${MONTHS[y.months[y.months.length - 1]]}` : '';
    const a = y.acq, after = a && a.afterIdx.length ? `${MONTHS[a.afterIdx[0]]}–${MONTHS[a.afterIdx[a.afterIdx.length - 1]]}` : '';
    add('y1plan', 'Year-1 plan', y.on
      ? `the whole year from the Year-1 budget, weighted by months: ${span} = ${y.months.length}/12 of Year 1${after ? `, ${after} = ${a.afterIdx.length}/12 of Year 1 × the UW Year-2 trend${a.trendFrom === 'uw' ? '' : ' (no Year-2 column in the UW book: held flat)'}` : ''} by category; months shaped by ${acqShapedTxt(a)}; levels and rows fitted ${Math.round((a ? a.fit : 0) * 100)}% toward ${a ? (a.liveMonths ?? a.postedMonths) : 0} posted month${a && (a.liveMonths ?? a.postedMonths) === 1 ? '' : 's'} since closing${acqPaceTxt(a)}, turn lines on the turn curve. Year 1 NOI ${money(y.y1Noi)}${y.actualMonths ? ` (${y.actualMonths} month${y.actualMonths === 1 ? '' : 's'} posted ${money(y.actualNoi)} vs plan ${money(y.planForActual)})` : ''} vs ${y.uwNoi != null ? 'UW ' + money(y.uwNoi) : 'plan ' + money(y.planNoi)} (${Math.abs(y.variance) < 1 ? 'ties' : (y.variance > 0 ? '+' : '−') + money(Math.abs(y.variance))})${y.locked.length ? `; ${y.locked.length} locked line${y.locked.length === 1 ? '' : 's'} differ from the plan` : ''}`
      : `off — ${span} run on this budget's own formulas. Year 1 NOI would be ${money(y.y1Noi)} vs ${y.uwNoi != null ? 'UW ' + money(y.uwNoi) : 'plan ' + money(y.planNoi)} (${(y.variance > 0 ? '+' : '−') + money(Math.abs(y.variance))})`,
      inp.y1Plan == null, !y.on || Math.abs(y.variance) >= 1 ? 'Year 1 does not land on the underwriting NOI' : '');
  }
  const drift = (inp.baseline || {}).costDrift;
  add('drift', 'Cost drift in the year', (drift ?? 0.03) ? `${pc(drift ?? 0.03, 1)} January to December on history-based expense lines; year totals unchanged` : 'off', drift == null);
  // LTL
  const l = inp.ltl || {};
  const dR = tpl.renewalPct ?? 0.65, dBR = 0.75, dBN = 1;
  const ltlDefault = Math.abs((l.renewalPct ?? dR) - dR) < 1e-9 && Math.abs((l.burnoffRenew ?? dBR) - dBR) < 1e-9 && Math.abs((l.burnoffNew ?? dBN) - dBN) < 1e-9;
  add('ltl', 'Loss to lease', l.mode === 'flat' ? 'held flat' : l.mode === 'ramp' ? 'ramp' : `renew ${pc(l.renewalPct ?? dR, 0)}, burnoff ${pc(l.burnoffRenew ?? dBR, 0)} on renewal / ${pc(l.burnoffNew ?? dBN, 0)} on move-in`, ltlDefault && (l.mode || 'leases') === 'leases');
  if (t12['5003']) out[out.length - 1].value += ` — year ${money(tot('5003'))} vs T12 ${money(t12['5003'])}`;
  // vacancy
  const vl = lines.get('5031') || {};
  const vAvg = (inp.vacancyPct || [])[0] || 0;
  const t12GprHap = (t12['4994'] || 0) + (t12['4995'] || 0) + (t12['4996'] || 0);   // the vacancy base: GPR + HAP
  const t12Vac = t12GprHap ? Math.abs(t12['5031'] || 0) / t12GprHap : null;
  add('vac', 'Vacancy', vl.override ? `typed by hand on the row (${money(tot('5031'))}); the average and the expirations shape are off` : `${pc(vAvg, 2)} annual average${t12Vac != null ? ` (T12 was ${pc(t12Vac, 2)})` : ''}, ${Math.round((inp.vacancyExpWeight ?? 1) * 100)}% on the move-out / carry-over curve${inp.vacancyStart === 'steady' ? ', not anchored on the last actual month' : ', starting from the last actual month'}`, !vl.override && t12Vac != null && Math.abs(vAvg - t12Vac) < 0.0006 && inp.vacancyExpWeight == null && !inp.vacancyStart);
  { const ur = Object.entries(inp.utilRecovery || {}).filter(([, v]) => v != null); if (ur.length) add('utilrec', 'Utility recovery targets', ur.map(([k, v]) => `${k} ${pc(v, 1)} of the expense`).join(', '), false); }
  // GPR base vs last posted
  const lastM = (bv.lastMonth || 10) - 1;
  const lastGpr = ((((bv.hist || {}).t12 || {}).cal || {})['4994'] || [])[lastM] || 0;
  const jan = ((lines.get('4994') || {}).months || [])[0] || 0;
  if (jan && lastGpr) add('gpr', 'GPR starting point', `${money(jan)} in ${(bv.monthLabels || MONTHS)[0]} vs ${money(lastGpr)} posted in the last actual month (${jan >= lastGpr ? '+' : ''}${pc(jan / lastGpr - 1, 1)})`, true, Math.abs(jan / lastGpr - 1) > 0.015 ? 'starts more than 1.5% away from what last posted' : '');
  // wages
  const w = lines.get('6402') || lines.get('6404') || {};
  const wd = w.driver || {};
  const pvTxt = Object.entries(inp.positionVacancy || {}).filter(([, v]) => v).map(([g, v]) => `${g} ${+(v * 100).toFixed(2)}%`).join(', ');
  add('wages', 'Wages', wd.live ? `Payroll tab roster, ${pvTxt ? `less position vacancy (${pvTxt})` : 'every seat filled all year'}${wd.draft ? ' · raise entries NOT final' : ''}; half the raise in Feb, all from Mar` : inp.wageSource === 'manual' ? `own history × ${pc(inp.payrollRaisePct ?? 0.035, 1)}` : `no roster for this year: trailing-12 × ${pc(inp.payrollRaisePct ?? 0.035, 1)}`, !inp.wageSource, wd.draft ? 'raise entries are not finalized' : '');
  if (inp.burdenFrom && String(inp.burdenFrom).toLowerCase() !== String(bv.budget.property_code).toLowerCase()) add('burdenfrom', 'Payroll ratios', `non-wage payroll lines take their % of wages and monthly shape from ${String(inp.burdenFrom).toUpperCase()}${bv.burdenSrc && bv.burdenSrc.period ? ` (${bv.burdenSrc.period})` : ''}`, false, bv.burdenSrc && !bv.burdenSrc.found ? `no statements on file for ${String(inp.burdenFrom).toUpperCase()} — using this property's own` : '');
  // management fee + tier check
  const fee = inp.mgmtPct || 0;
  let tierWarn = '';
  const mx = (tpl.mgmtFee || {}).matrix || {};
  const coc = (bv.kpis || {}).coc;
  if (coc != null && Object.keys(mx).length) {
    const steps = Object.entries(mx).map(([k, v]) => [parseFloat(k) / 100, v]).filter(([k]) => Number.isFinite(k)).sort((a, c) => a[0] - c[0]);
    let tier = null; for (const [k, v] of steps) if (coc + 1e-9 >= k) tier = v;
    if (tier != null && Math.abs(tier - fee) > 0.0005) tierWarn = `the template's tier table reads ${pc(tier, 0)} at ${pc(coc, 1)} cash-on-cash — verify`;
  }
  const fy = ((lines.get('6112') || {}).driver || {}).firstYear;
  const fdr = (lines.get('6112') || {}).driver || {};
  const qPick = Array.isArray(fdr.picked) && fdr.picked.some((v) => v != null) && Array.isArray(fdr.rates) ? quarterLabels().map((ql, q) => `${ql} ${pc(fdr.rates[q * 3], 2)}${fdr.picked[q] != null ? '' : ' (auto)'}`).join(', ') : '';
  add('fee', 'Management fee', qPick ? `set by quarter: ${qPick} — on prior-month income` : fy ? `${pc(fy.pct, 2)} for the first 12 months of ownership (income through ${fy.through}), then ${pc(fee, 2)} — on prior-month income` : `${pc(fee, 2)} of prior-month income, flat all year`, !(inp.mgmtFirstYear) && !qPick, tierWarn);
  // corporate rates
  const cd = corpDefaults(bv.budget.year), cr = inp.corpRates || {};
  add('corp', 'Corporate rates', `insurance $${(cr[6108] || cd[6108]).perUnitYr}/unit · 6310 $${(cr[6310] || cd[6310]).perUnitYr}/unit + $${(cr[6310] || cd[6310]).flatMo}/mo · legal $${(cr[6320] || cd[6320]).perUnitYr} · marketing $${(cr[6560] || cd[6560]).perUnitYr}`, !Object.keys(cr).length,
    t12['6310'] && tot('6310') > 1.25 * t12['6310'] ? `6310 budgets ${money(tot('6310'))} vs ${money(t12['6310'])} posted` : '');
  // taxes
  if (t12['6116']) add('tax', 'Real estate taxes', `${money(tot('6116'))} (T12 ${money(t12['6116'])}, ${t12['6116'] ? pc(tot('6116') / t12['6116'] - 1, 1) : ''})`, Math.abs(tot('6116') - t12['6116']) < 1);
  // dropped
  const dr = droppedLines(bv);
  if (dr.length) add('dropped', 'Lines dropped under $1,000', `${dr.length} lines, $${money(dr.reduce((a, x) => a + Math.abs(x.driver.t12 || 0), 0))} of T12 budgeted at zero`, true);
  // special projects
  const spT12 = Object.entries(t12).filter(([c]) => +c > 7315 && +c < 7500).reduce((a, [, v]) => a + v, 0);
  const sp = (bv.kpis || {}).sp || 0;
  // required lines (Settings → Required budget lines): a zero one is flagged here and before export
  for (const r of missingRequired(bv)) add('req' + r.gl, `Required: ${r.gl} ${r.name}`, 'nothing budgeted', false, r.why || 'required on every budget');
  const ncon = (inp.contracts || []).length, nadj = (inp.t12Adjust || []).length;
  if (ncon) add('contracts', 'Known contracts', `${ncon} on ${new Set(inp.contracts.map((c) => c.gl)).size} GLs, $${money(inp.contracts.reduce((a, c) => a + contractAnnual(c, bv), 0))} a year`, false);
  { const st = Object.entries(inp.smallT12 || {}); if (st.length) { const mv = st.filter(([, v]) => v !== 'zero'); add('smallt12', 'Small T12 lines', `${st.length - mv.length} zeroed, ${mv.length} moved onto ${new Set(mv.map(([, v]) => v)).size} GL${new Set(mv.map(([, v]) => v)).size === 1 ? '' : 's'} (under $${money(Number(inp.smallT12Limit) || 200)} of T12)`, false); } }
  { const sm = bv.lines.filter((l) => l.driver && l.driver.billSmooth); if (sm.length) { add('billsmooth', 'T12 billing smoothed', `${sm.length} line${sm.length === 1 ? '' : 's'} (${sm.map((l) => l.gl_code).sort().join(', ')}): catch-up bills spread back to the months they cover, credits netted, empty months brought up; T12 totals kept`, !Object.keys(inp.gapFill || {}).length); } }
  if (nadj) add('onetime', 'One-time items out of the T12', `${nadj} items, $${money(inp.t12Adjust.reduce((a, x) => a + (Number(x.amount) || 0), 0))} removed`, false);
  if (bv.allocOut) add('alloc', 'Journal split', `${Math.round(bv.allocOut.pct * 10000) / 100}% of ${bv.allocOut.gls.join(', ')} to ${String(bv.allocOut.to).toUpperCase()} (engine-built lines; history lines already post net)`, inp.allocOut === undefined);
  add('sp', 'Special projects', `${money(sp)} budgeted${spT12 ? ` (T12 posted ${money(spT12)})` : ''} — cash flow and cash-on-cash are before special projects${(bv.kpis || {}).principal ? '' : ' and principal'}`, !sp, !sp && Math.abs(spT12) > 1000 ? 'none entered' : '');
  return out;
}
/* the GLs whose T12 billing is smoothed by default (shared/annual.ts GAP_FILL_GLS) */
const BILL_SMOOTH_GLS = new Set(['6604', '6608', '6614', '6620', '6622']);
const defaultsHash = (items) => items.map((x) => `${x.key}=${x.value}`).join('|');
/* One quiet chip on the legend row; the list itself opens in a dialog on click. */
function defaultsChipHtml(bv) {
  const items = defaultsInUse(bv);
  if (!items.length) return '';
  const nWarn = items.filter((x) => x.warn).length;
  const ack = (bv.budget.inputs || {}).defaultsAck || null;
  const current = !!ack && ack.hash === defaultsHash(items);
  return `<button class="chip${nWarn ? ' dropped-chip' : ''}" id="defaults-open" title="What decided the numbers where nobody typed one — formula set, increase factors, loss to lease, vacancy, wages, fee, corporate rates. Click to see the list${current ? ' (reviewed)' : ''}.">defaults${nWarn ? ` · ${nWarn} to check` : ''}${current ? ' ✓' : ''}</button>`;
}
function openDefaultsDialog(b) {
  let dlg = document.getElementById('defaults-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'defaults-dlg'; document.body.appendChild(dlg); }
  const draw = () => {
    dlg.innerHTML = `${defaultsCardHtml(S.bv)}<div class="row" style="justify-content:flex-end; margin-top:8px"><button class="btn sub" id="dfl-x">Close</button></div>`;
    dlg.querySelector('#dfl-x').addEventListener('click', () => dlg.close());
    const ak = dlg.querySelector('#ack-defaults');
    if (ak) ak.addEventListener('click', async () => { S.bv = await POST(`/budgets/${b.id}/ack-defaults`, { hash: defaultsHash(defaultsInUse(S.bv)) }); draw(); render(); });
  };
  draw();
  dlg.showModal();
}
function defaultsCardHtml(bv) {
  const items = defaultsInUse(bv);
  if (!items.length) return '';
  const ack = (bv.budget.inputs || {}).defaultsAck || null;
  const current = !!ack && ack.hash === defaultsHash(items);
  const nDef = items.filter((x) => x.isDefault).length, nWarn = items.filter((x) => x.warn).length;
  return `<div class="card defaults">
    <h2>Defaults in use <span class="badge">${nDef} not set for this property</span>${nWarn ? ` <span class="pill miss">${nWarn} to check</span>` : ''}</h2>
    <p class="muted" style="margin:0 0 6px; font-size:11.5px">What decided the numbers where nobody typed one. <span class="dflt">default</span> = nobody chose it for this property.</p>
    <table class="dfl">${items.map((x) => `<tr><td class="k">${esc(x.label)} ${x.isDefault ? '<span class="dflt">default</span>' : '<span class="set">set</span>'}</td><td>${esc(x.value)}${x.warn ? `<div class="warn">⚠ ${esc(x.warn)}</div>` : ''}</td></tr>`).join('')}</table>
    <div class="row" style="margin-top:8px; justify-content:space-between; align-items:center">
      <span class="muted" style="font-size:11.5px">${current ? `✓ reviewed by ${esc(ack.by)} · ${new Date(ack.at).toLocaleDateString()}` : ack ? `⚠ changed since ${esc(ack.by)} reviewed them on ${new Date(ack.at).toLocaleDateString()}` : 'not reviewed yet'}</span>
      ${current ? '' : '<button class="btn sm" id="ack-defaults" title="Record that you have looked at these and accept them for this property. Nothing is recalculated.">I have reviewed these</button>'}
    </div></div>`;
}

/* ---- 2027 notes pass (Troy 2026-11-11): required lines, contracts, one-time items, fee schedule ---- */
function missingRequired(bv) {
  if (!bv || !bv.annual) return [];
  const req = (S.state && S.state.requiredLines) || [];
  const coa = new Map(((S.state && S.state.coa) || []).map((a) => [a.code, a]));
  return req.filter((r) => { const l = (bv.lines || []).find((x) => x.gl_code === r.gl); return !l || !l.months.some((v) => Math.abs(v) >= 0.5); })
    .map((r) => ({ ...r, name: (coa.get(r.gl) || {}).name || '' }));
}
/* mirrors contractMonths() in shared/annual.ts (calendar-year view), keep in step */
function contractCal(c, units) {
  const billed = (c.months && c.months.length ? c.months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map(Number);
  const amt = Number(c.amount) || 0;
  return Array.from({ length: 12 }, (_, i) => {
    const cal = i + 1;
    let v = 0;
    if (c.kind === 'annual') v = cal === Number(c.billMonth || 1) ? amt : 0;
    else if (!billed.includes(cal)) v = 0;
    else if (c.kind === 'perUnit') v = (amt * (units || 0)) / billed.length;
    else v = c.per === 'total' ? amt / billed.length : amt;
    return v * (c.stepMonth && c.stepPct && cal >= Number(c.stepMonth) ? 1 + Number(c.stepPct) : 1);
  });
}
const contractAnnual = (c, bv) => sumM(contractCal(c, Number(((bv || S.bv).budget.inputs || {}).units) || 0));
function glDatalist() {
  return `<datalist id="gl-dl">${((S.state && S.state.coa) || []).filter((a) => a.kind === 'detail').map((a) => `<option value="${a.code}">${esc(a.name)}</option>`).join('')}</datalist>`;
}
const glName = (gl) => (((S.state && S.state.coa) || []).find((a) => a.code === gl) || {}).name || '';
/* ---- ND 2027 Budget Review -> Apply (Troy 2026-11-12: "Upload + preview + apply"). Pick the review workbook; the
   server plans its Apply tab on each site's latest annual budget (POST /review-apply/preview). Per site: each GL
   that would change, old -> new, the review rows, and flags (> 25% vs the T12, nothing in the T12, replaces a
   hand-typed line, history notes); rows not pushed (push = N, check, payroll, income) are listed with why. Tick
   what goes in (a change that replaces a hand-typed line starts unticked); Apply takes a save point per budget and
   writes the lines as REVIEW (locked, months marked). ---- */
function openReviewApply() {
  const dlg = ensureDlg('revapply-dlg');
  let P = null, busy = 'Planning the saved workbook on each site…', err = '', done = null;
  const year = Number(S.dashYear) || new Date().getFullYear() + 1;
  const pick = {};   // budgetId -> Set(gl)
  const tot = (m) => m.reduce((a, v) => a + (v || 0), 0);
  const draw = () => {
    const sites = P ? P.sites : [];
    const ready = sites.filter((x) => x.budgetId && x.plan.changes.length);
    dlg.innerHTML = `<h2>Apply the ND 2027 Budget Review</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">The review workbook's <b>Apply</b> tab, under its Apply Rules: set, floor (at least, by compare pool), add, reclass (into 5170), rate (the fee). Only push = Y rows; never payroll or income lines (reclass excepted). Each site's latest ${year} annual budget. Nothing changes until you press Apply; each budget gets a save point first, and the lines it writes carry the <span class="drv drv-rev" style="font-size:10px">REVIEW</span> chip with the months bold in <span class="revkey">teal</span> — hover one for the row behind it.</p>
      ${busy ? `<p class="muted">${esc(busy)}</p>` : ''}${err ? `<p class="err">${esc(err)}</p>` : ''}
      ${done ? `<div class="card" style="margin:8px 0"><b>Applied.</b> ${done.map((d) => `<div style="font-size:12px; margin-top:4px"><b>${esc(String(d.site).toUpperCase())}</b>: ${d.changes.map((c) => `${c.gl} ${money(c.old)} → ${money(c.new)} [${c.rows.join(', ')}]`).join(' · ')}</div>`).join('')}<p class="muted" style="font-size:11.5px">Each budget has a save point "Before ND review apply" to go back to.</p></div>` : ''}
      ${P && !done ? `<p class="muted" style="font-size:12px">${esc(P.filename)}: ${P.nRows} rows, ${P.nPush} to push. ${sites.filter((x) => !x.budgetId).length ? `No ${year} budget: ${sites.filter((x) => !x.budgetId).map((x) => x.site.toUpperCase()).join(', ')}.` : ''}</p>
        <div style="max-height:58vh; overflow:auto">${sites.filter((x) => x.budgetId).map((x) => {
          const sel = pick[x.budgetId];
          const ch = x.plan.changes;
          const after = x.noiBefore + ch.filter((c) => sel.has(c.gl)).reduce((a, c) => a + (c.gl < '6000' ? 1 : -1) * (tot(c.newMonths) - tot(c.oldMonths)), 0);
          return `<div class="card" style="margin:8px 0; padding:8px 10px">
            <div class="row" style="justify-content:space-between; align-items:center"><label style="font-weight:700"><input type="checkbox" data-rasite="${x.budgetId}" ${ch.length && ch.every((c) => sel.has(c.gl)) ? 'checked' : ''} ${ch.length ? '' : 'disabled'}> ${esc(x.label)}</label>${(P.applied || {})[x.budgetId] ? `<span class="ok" style="margin:0; font-size:11.5px">applied ${new Date(P.applied[x.budgetId].at).toLocaleDateString()}${P.applied[x.budgetId].by ? ` by ${esc(P.applied[x.budgetId].by)}` : ''}</span>` : ''}
              <span class="muted" style="font-size:12px">NOI ${money(x.noiBefore)} → <b>${money(after)}</b> (${after - x.noiBefore >= 0 ? '+' : ''}${money(after - x.noiBefore)})</span></div>
            ${x.startMonth !== 1 ? '<p class="err" style="font-size:12px">This budget does not start in January: the workbook months are laid on its calendar months.</p>' : ''}
            ${ch.length ? `<table class="list" style="font-size:12px; margin-top:4px"><tr><th></th><th>GL</th><th>Was</th><th>Becomes</th><th>Δ</th><th>Rows</th><th>Flags</th></tr>
              ${ch.map((c) => `<tr title="${esc(c.notes.join('\n'))}"><td><input type="checkbox" data-ragl="${x.budgetId}|${c.gl}" ${sel.has(c.gl) ? 'checked' : ''}></td><td><b>${c.gl}</b></td><td>${money(tot(c.oldMonths))}</td><td><b>${money(tot(c.newMonths))}</b></td><td class="${tot(c.newMonths) - tot(c.oldMonths) < 0 ? 'neg' : ''}">${money(tot(c.newMonths) - tot(c.oldMonths))}</td><td>${esc(c.rowIds.join(', '))} <span class="muted">${esc(c.kinds.join(' / '))}</span></td><td class="${c.flags.length ? 'err' : 'muted'}" style="font-size:11px">${esc(c.flags.join('; ')) || '—'}</td></tr>`).join('')}</table>` : '<p class="muted" style="font-size:12px">Nothing to change.</p>'}
            ${x.plan.floorsMet.length ? `<p class="muted" style="font-size:11.5px; margin:4px 0 0">Floors already met: ${x.plan.floorsMet.map((f) => `${f.pool} ${money(f.budget)} ≥ ${money(f.floor)}`).join(' · ')}</p>` : ''}
            ${x.plan.skipped.length ? `<details style="margin-top:4px"><summary class="muted" style="font-size:11.5px">${x.plan.skipped.length} row${x.plan.skipped.length === 1 ? '' : 's'} not pushed</summary><div style="font-size:11.5px">${x.plan.skipped.map((k) => `<div title="${esc(k.basis)}"><b>${esc(k.rowId)}</b> ${esc(k.gl)} ${esc(k.item)}${k.total ? ` (${money(k.total)})` : ''} — <span class="muted">${esc(k.why)}</span></div>`).join('')}</div></details>` : ''}
          </div>`; }).join('')}</div>
        <div class="row" style="justify-content:flex-end; gap:8px; margin-top:8px"><button class="btn sub" id="ra-x">Cancel</button><button class="btn" id="ra-apply" ${ready.some((x) => pick[x.budgetId].size) ? '' : 'disabled'}>Apply ${ready.reduce((a, x) => a + pick[x.budgetId].size, 0)} change${ready.reduce((a, x) => a + pick[x.budgetId].size, 0) === 1 ? '' : 's'}</button></div>` : ''}
      ${!P || done ? '<div class="row" style="justify-content:flex-end; margin-top:8px"><button class="btn sub" id="ra-x">Close</button></div>' : ''}`;
    if (P && !done && P.filename) { const h = dlg.querySelector('h2'); if (h) h.insertAdjacentHTML('afterend', `<p class="muted" style="font-size:11.5px; margin:-4px 0 6px">From the workbook saved on the Data page.</p>`); }
    dlg.querySelectorAll('#ra-x').forEach((b) => b.addEventListener('click', () => { dlg.close(); if (done) { refreshState().then(render); } else render(); }));
    dlg.querySelectorAll('[data-rasite]').forEach((cb) => cb.addEventListener('change', () => {
      const x = P.sites.find((y) => String(y.budgetId) === cb.dataset.rasite);
      pick[x.budgetId] = cb.checked ? new Set(x.plan.changes.map((c) => c.gl)) : new Set(); draw();
    }));
    dlg.querySelectorAll('[data-ragl]').forEach((cb) => cb.addEventListener('change', () => {
      const [id, gl] = cb.dataset.ragl.split('|');
      if (cb.checked) pick[id].add(gl); else pick[id].delete(gl); draw();
    }));
    const ap = dlg.querySelector('#ra-apply');
    if (ap) ap.addEventListener('click', async () => {
      const picks = Object.entries(pick).filter(([, s]) => s.size).map(([budgetId, s]) => ({ budgetId: Number(budgetId), gls: [...s] }));
      const n = picks.reduce((a, p) => a + p.gls.length, 0);
      if (!confirm(`Write ${n} change${n === 1 ? '' : 's'} into ${picks.length} budget${picks.length === 1 ? '' : 's'}? Each gets a save point first.`)) return;
      busy = 'Applying…'; draw();
      try { const r = await POST('/review-apply/apply', { year, uploadId: P.uploadId, picks }); done = r.log; S.revStored = undefined; } catch (e) { err = e.message; }
      busy = ''; draw();
    });
  };
  draw();
  if (!dlg.open) dlg.showModal();
  // plan the saved workbook straight away (no file to pick: it lives on the Data page)
  POST('/review-apply/preview', { year }).then((r) => {
    P = r;
    for (const x of P.sites) if (x.budgetId) pick[x.budgetId] = new Set(x.plan.changes.filter((c) => !c.locked).map((c) => c.gl));
  }).catch((e) => { err = e.message; }).finally(() => { busy = ''; draw(); });
}
/* wage GLs (mirrors WAGE_GLS in shared/domain.ts): a payroll line that is not one of these is a % of wages */
const BUDGET_WAGE_GLS = ['6402', '6404', '6405', '6407'];
/* One payroll line's % of wages from other properties (Troy 2026-11-12: "take the ratio from Minot or BCND/ECND to
   calculate the FHND pre-acquisition months for 401K contributions, as sites like Minot will have annual spikes
   reflected, whereas FHND wont"). Properties grouped by region; ticking a region ticks all of its properties.
   Several = pooled (their wages and this GL added month by month). Saves inputs.burdenFromGl[gl] and recalculates;
   a shape picked on the row for this GL is dropped so the ratio governs. */
function openBurdenFrom(b, gl, acc) {
  const dlg = ensureDlg('bfrom-dlg');
  const inp = S.bv.budget.inputs || {};
  const own = String(b.property_code).toLowerCase();
  const cur = new Set(((inp.burdenFromGl || {})[gl] || []).map((c) => String(c).toLowerCase()));
  const withStmt = new Set((S.state.stmtSnapshots || []).filter((x) => x.kind === 'actual').map((x) => String(x.property_code).toLowerCase()));
  const props = (S.state.properties || []).filter((p) => String(p.code).toLowerCase() !== own);
  const regions = [...new Set(props.map((p) => p.market || 'Other'))].sort();
  const src = (S.bv.burdenGlSrc || {})[gl];
  dlg.innerHTML = `<h2>${esc(gl)} ${esc(acc.name || '')}: % of wages from other properties</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">This line = the picked properties' ${esc(gl)} as a % of their wages, month by month (so an annual true-up or a quarterly bonus lands in the same month here), × this property's own budgeted wages. Several properties are pooled. Only this line changes; the other payroll lines keep their own ratios. Properties with no actual statement on file can't be used.</p>
    ${src && src.missing && src.missing.length ? `<p class="err" style="font-size:12px">No statements on file for ${esc(src.missing.join(', ').toUpperCase())} — left out of the pool.</p>` : ''}
    <div style="max-height:52vh; overflow:auto; border:1px solid var(--line); border-radius:6px; padding:6px 10px">
      ${regions.map((rg) => {
        const ps = props.filter((p) => (p.market || 'Other') === rg);
        const usable = ps.filter((p) => withStmt.has(String(p.code).toLowerCase()));
        return `<div style="margin:6px 0">
          <label style="font-weight:700"><input type="checkbox" data-bfreg="${esc(rg)}" ${usable.length && usable.every((p) => cur.has(String(p.code).toLowerCase())) ? 'checked' : ''} ${usable.length ? '' : 'disabled'}> ${esc(rg)} <span class="muted" style="font-weight:400">(all ${usable.length})</span></label>
          <div style="display:flex; flex-wrap:wrap; gap:4px 14px; margin:3px 0 0 22px">${ps.map((p) => { const c = String(p.code).toLowerCase(), ok = withStmt.has(c); return `<label title="${ok ? '' : 'no actual statement on file'}" class="${ok ? '' : 'muted'}"><input type="checkbox" data-bfp="${esc(c)}" data-bfr="${esc(rg)}" ${cur.has(c) ? 'checked' : ''} ${ok ? '' : 'disabled'}> ${esc(c.toUpperCase())}${p.name && p.name.toLowerCase() !== c ? ` · ${esc(p.name)}` : ''}</label>`; }).join('')}</div>
        </div>`;
      }).join('')}
    </div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <span>${cur.size ? '<button class="btn sub" id="bf-own">Use this property\'s own history</button>' : ''}</span>
      <span><button class="btn sub" id="bf-x">Cancel</button> <button class="btn" id="bf-save">Save &amp; recalculate</button></span>
    </div>`;
  dlg.querySelectorAll('[data-bfreg]').forEach((rb) => rb.addEventListener('change', () => {
    dlg.querySelectorAll(`[data-bfr="${CSS.escape(rb.dataset.bfreg)}"]:not(:disabled)`).forEach((c) => { c.checked = rb.checked; });
  }));
  dlg.querySelectorAll('[data-bfp]').forEach((c) => c.addEventListener('change', () => {
    const rb = dlg.querySelector(`[data-bfreg="${CSS.escape(c.dataset.bfr)}"]`);
    const all = [...dlg.querySelectorAll(`[data-bfr="${CSS.escape(c.dataset.bfr)}"]:not(:disabled)`)];
    if (rb) rb.checked = all.length > 0 && all.every((x) => x.checked);
  }));
  const save = async (codes) => {
    const map = { ...(inp.burdenFromGl || {}) };
    if (codes.length) map[gl] = codes; else delete map[gl];
    const bl = inp.baseline || {};
    const glShape = { ...(bl.glShape || {}) }; delete glShape[gl];   // the ratio governs this line, not a row shape
    dlg.close();
    try { await saveInputs(b, { burdenFromGl: map, baseline: { ...bl, glShape } }); } catch (e) { alert(e.message); }
  };
  dlg.querySelector('#bf-x').addEventListener('click', () => dlg.close());
  { const o = dlg.querySelector('#bf-own'); if (o) o.addEventListener('click', () => save([])); }
  dlg.querySelector('#bf-save').addEventListener('click', () => {
    const codes = [...dlg.querySelectorAll('[data-bfp]:checked')].map((c) => c.dataset.bfp);
    if (!codes.length) { alert('Tick at least one property, or use this property\'s own history.'); return; }
    save(codes);
  });
  dlg.showModal();
}
/* MONTHLY SHAPE FROM ANOTHER PROPERTY (change spec 2026-11-13 §4, Troy: "ECND curve is generally safe. Please note i said curve,
   not value"): the line keeps its own year total; its months follow the picked properties' trailing-12 curve for this GL. */
/* MONTHLY SHAPE FROM ANOTHER PROPERTY (change spec §4; Troy 2026-11-17: "I need to be able to apply the curve from other
   properties more quickly"): for this line, every line in its section, or every seasonal line in the budget in one step.
   Seasonal lines = other income, concessions, utility income and every expense category but insurance, the fee, taxes and
   payroll; contracts, review lines, zero-outs and the delinquency chain are left out (their months are their own). */
const SHAPE_PCODES = new Set(['2', '4', '5', '9', '11', '12', '13', '14']);
// corporate formulas never take another property's curve (Troy 2026-11-18); mirrors SHAPE_SKIP in shared/annual.ts
const SHAPE_SKIP_M = new Set(['contract', 'zero', 'dropped', 'review', 'collections', 'badDebtRecovery', 'collectionFee', 'mgmtPct', 'debtService', 'interest', 'corpRate', 'suggested']);
function shapeEligible(scope, section) {
  const coa = new Map((S.state.coa || []).map((a) => [a.code, a]));
  return S.bv.lines.filter((l) => {
    const a = coa.get(l.gl_code);
    if (!a || a.kind !== 'detail' || !SHAPE_PCODES.has(String(a.pcode)) || !l.months.some((v) => v)) return false;
    if (SHAPE_SKIP_M.has((l.driver || {}).method)) return false;
    return scope === 'budget' || (scope === 'section' && a.section === section);
  }).map((l) => l.gl_code);
}
function openShapeFrom(b, gl, acc) {
  const dlg = ensureDlg('sfrom-dlg');
  const inp = S.bv.budget.inputs || {};
  const own = String(b.property_code).toLowerCase();
  const sec = acc ? acc.section : null;
  const secLabel = sec ? String(sec).replace(/_/g, ' ') : '';
  const cur = new Set(((gl ? (inp.shapeFromGl || {})[gl] : Object.values(inp.shapeFromGl || {})[0]) || []).map((c) => String(c).toLowerCase()));
  // the usual pick (Troy: "ECND curve is generally safe") when nothing is set yet
  if (!cur.size && !gl) cur.add('ecnd');
  const withStmt = new Set((S.state.stmtSnapshots || []).filter((x) => x.kind === 'actual').map((x) => String(x.property_code).toLowerCase()));
  const props = (S.state.properties || []).filter((p) => String(p.code).toLowerCase() !== own);
  const regions = [...new Set(props.map((p) => regionGroup(p.market)))].sort(regionSort);
  const src = gl ? (S.bv.shapeGlSrc || {})[gl] : null;
  const nSec = sec ? shapeEligible('section', sec).length : 0, nAll = shapeEligible('budget').length;
  const nSet = Object.keys(inp.shapeFromGl || {}).length;
  dlg.innerHTML = `<h2>${gl ? `${esc(gl)} ${esc(acc.name || '')}: monthly shape from another property` : 'Seasonality from another property'}</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">Each line's year total stays what its own formula makes. Only the months move: each month = the total × the picked properties' share of their trailing-12 on the same GL in that calendar month (several are pooled; a property with nothing on that GL is left out). Typed months on a locked line stay as typed; contracts, review lines and the delinquency chain are never re-spread.</p>
    ${src && src.missing && src.missing.length ? `<p class="err" style="font-size:12px">No ${esc(gl)} history on file for ${esc(src.missing.join(', ').toUpperCase())} — left out.</p>` : ''}
    <div class="row" style="gap:14px; margin:0 0 8px; font-size:12.5px">
      ${gl ? `<label><input type="radio" name="sf-scope" value="line" checked> this line</label>` : ''}
      ${gl && sec ? `<label><input type="radio" name="sf-scope" value="section"> every line in ${esc(secLabel)} (${nSec})</label>` : ''}
      <label><input type="radio" name="sf-scope" value="budget" ${gl ? '' : 'checked'}> every seasonal line in the budget (${nAll})</label>
    </div>
    <div style="max-height:46vh; overflow:auto; border:1px solid var(--line); border-radius:6px; padding:6px 10px">
      ${regions.map((rg) => {
        const ps = props.filter((p) => regionGroup(p.market) === rg);
        return `<div style="margin:6px 0"><div style="font-weight:700">${esc(rg)}</div>
          <div style="display:flex; flex-wrap:wrap; gap:4px 14px; margin:3px 0 0 22px">${ps.map((p) => { const c = String(p.code).toLowerCase(), ok = withStmt.has(c); return `<label title="${ok ? '' : 'no actual statement on file'}" class="${ok ? '' : 'muted'}"><input type="checkbox" data-sfp="${esc(c)}" ${cur.has(c) && ok ? 'checked' : ''} ${ok ? '' : 'disabled'}> ${esc(c.toUpperCase())}${p.name && p.name.toLowerCase() !== c ? ` · ${esc(p.name)}` : ''}</label>`; }).join('')}</div></div>`;
      }).join('')}
    </div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <span>${gl && (inp.shapeFromGl || {})[gl] ? '<button class="btn sub" id="sf-own">Back to its own months</button>' : ''}${nSet ? ` <button class="btn sub" id="sf-own-scope" title="Clear the borrowed curve on every line in the chosen scope">Clear for the scope</button>` : ''}</span>
      <span><button class="btn sub" id="sf-x">Cancel</button> <button class="btn" id="sf-save">Save &amp; recalculate</button></span>
    </div>`;
  const scopeGls = () => {
    const sc = (dlg.querySelector('input[name="sf-scope"]:checked') || {}).value || 'line';
    return sc === 'line' ? [gl] : shapeEligible(sc, sec);
  };
  const save = async (codes, gls) => {
    const map = { ...(inp.shapeFromGl || {}) };
    for (const g of gls) { if (codes.length) map[g] = codes; else delete map[g]; }
    dlg.close();
    try { await saveInputs(b, { shapeFromGl: map }); } catch (e) { alert(e.message); }
  };
  dlg.querySelector('#sf-x').addEventListener('click', () => dlg.close());
  { const o = dlg.querySelector('#sf-own'); if (o) o.addEventListener('click', () => save([], [gl])); }
  { const o = dlg.querySelector('#sf-own-scope'); if (o) o.addEventListener('click', () => { const gls = scopeGls(); if (confirm(`Put ${gls.length} line(s) back on their own months?`)) save([], gls); }); }
  dlg.querySelector('#sf-save').addEventListener('click', () => {
    const codes = [...dlg.querySelectorAll('[data-sfp]:checked')].map((c) => c.dataset.sfp);
    if (!codes.length) { alert('Tick at least one property, or go back to its own months.'); return; }
    const gls = scopeGls();
    if (!gls.length) { alert('No seasonal lines in that scope.'); return; }
    save(codes, gls);
  });
  dlg.showModal();
}
function ensureDlg(id) {
  let dlg = document.getElementById(id);
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = id; document.body.appendChild(dlg); }
  return dlg;
}
async function saveInputs(b, patch) {
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs: patch });
  render();
}

/* Contracts & known costs: each row sets (or adds to) one GL. */
function openContracts(b) {
  const dlg = ensureDlg('contracts-dlg');
  const units = Number((S.bv.budget.inputs || {}).units) || 0;
  let rows = JSON.parse(JSON.stringify((S.bv.budget.inputs || {}).contracts || []));
  const blank = () => ({ id: String(Date.now()), vendor: '', gl: '', kind: 'monthly', amount: 0, per: 'month', months: [], billMonth: 12, stepMonth: null, stepPct: null, mode: 'replace', source: '' });
  const monthsBox = (r, i) => `<span class="mbox">${MONTHS.map((m, k) => `<label title="${m}"><input type="checkbox" data-mo="${i}:${k + 1}" ${(r.months || []).includes(k + 1) ? 'checked' : ''}>${m[0]}</label>`).join('')}</span>`;
  const draw = () => {
    dlg.innerHTML = `<h2>Contracts & known costs <span class="muted" style="font-size:13px; font-weight:400">· ${esc(b.property_code.toUpperCase())} ${b.year} — the same list as the Contracts page</span></h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">A GL with a contract takes the contract amounts instead of its history (<b>replace</b>), or the contract on top of its formula (<b>add</b>). Amounts are positive for income and expense. No months ticked = every month. Snow: <b>monthly</b>, <b>season total</b>, Nov–Apr ticked. Months still inside an acquisition's Year 1 keep the Year-1 plan.</p>
      ${glDatalist()}
      <div style="max-height:60vh; overflow:auto"><table class="list contracts">
        <tr><th>Vendor</th><th>GL</th><th>How it bills</th><th>Amount</th><th>Months billed / invoice month</th><th>Step from · %</th><th>Line</th><th>Source</th><th>Year</th><th></th></tr>
        ${rows.map((r, i) => `<tr>
          <td><input data-f="vendor" data-i="${i}" value="${esc(r.vendor)}" style="width:110px"></td>
          <td><input data-f="gl" data-i="${i}" value="${esc(r.gl)}" list="gl-dl" style="width:58px" title="${esc(glName(r.gl))}"><div class="muted" style="font-size:10.5px; max-width:110px">${esc(glName(r.gl))}</div></td>
          <td><select data-f="kind" data-i="${i}"><option value="monthly" ${r.kind === 'monthly' ? 'selected' : ''}>monthly</option><option value="annual" ${r.kind === 'annual' ? 'selected' : ''}>annual invoice</option><option value="perUnit" ${r.kind === 'perUnit' ? 'selected' : ''}>$/unit/yr</option></select>
            ${r.kind === 'monthly' ? `<select data-f="per" data-i="${i}"><option value="month" ${r.per !== 'total' ? 'selected' : ''}>per month</option><option value="total" ${r.per === 'total' ? 'selected' : ''}>season total</option></select>` : ''}</td>
          <td><input data-f="amount" data-i="${i}" value="${r.amount || ''}" style="width:84px; text-align:right"></td>
          <td>${r.kind === 'annual' ? `<select data-f="billMonth" data-i="${i}">${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(r.billMonth) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>` : monthsBox(r, i)}</td>
          <td><select data-f="stepMonth" data-i="${i}"><option value="">—</option>${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(r.stepMonth) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>
            <input data-f="stepPct" data-i="${i}" value="${r.stepPct != null && r.stepPct !== '' ? +(r.stepPct * 100).toFixed(3) : ''}" placeholder="%" style="width:40px"></td>
          <td><select data-f="mode" data-i="${i}"><option value="replace" ${r.mode !== 'add' ? 'selected' : ''}>replace</option><option value="add" ${r.mode === 'add' ? 'selected' : ''}>add</option></select></td>
          <td><input data-f="source" data-i="${i}" value="${esc(r.source || '')}" placeholder="file / note" style="width:130px"></td>
          <td class="num">${money(sumM(contractCal(r, units)))}</td>
          <td><button class="btn sub sm" data-del="${i}" title="Remove">✕</button></td></tr>`).join('')}
      </table></div>
      <div class="row" style="justify-content:space-between; margin-top:8px">
        <button class="btn sub" id="ct-add">+ Contract</button>
        <span><button class="btn sub" id="ct-x">Cancel</button> <button class="btn" id="ct-save">Save & recalculate</button></span>
      </div>`;
    dlg.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('change', () => {
      const r = rows[Number(el.dataset.i)], f = el.dataset.f;
      if (f === 'amount') r.amount = Number(String(el.value).replace(/[$,]/g, '')) || 0;
      else if (f === 'stepPct') r.stepPct = el.value === '' ? null : (Number(el.value) || 0) / 100;
      else if (f === 'stepMonth' || f === 'billMonth') r[f] = el.value === '' ? null : Number(el.value);
      else r[f] = el.value.trim();
      draw();
    }));
    dlg.querySelectorAll('[data-mo]').forEach((el) => el.addEventListener('change', () => {
      const [i, m] = el.dataset.mo.split(':').map(Number);
      const set = new Set(rows[i].months || []);
      if (el.checked) set.add(m); else set.delete(m);
      rows[i].months = [...set].sort((a, c) => a - c);
      draw();
    }));
    dlg.querySelectorAll('[data-del]').forEach((el) => el.addEventListener('click', () => { rows.splice(Number(el.dataset.del), 1); draw(); }));
    dlg.querySelector('#ct-add').addEventListener('click', () => { rows.push(blank()); draw(); });
    dlg.querySelector('#ct-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#ct-save').addEventListener('click', async () => {
      const bad = rows.filter((r) => !glName(r.gl) || !(Number(r.amount) > 0));
      if (bad.length && !confirm(`${bad.length} row(s) have no valid GL or amount and will be ignored. Save anyway?`)) return;
      dlg.close();
      await saveInputs(b, { contracts: rows });
    });
  };
  draw();
  dlg.showModal();
}

/* ---------------- Contracts page (Troy 2026-11-17: "I need a significantly better way to alter contract expenses per year
   that you can push data directly into, as can I without doing a whole upload and overwrite") ----------------
   The contracts register for a budget year, every property: one row per contract, changed in place — each change saves
   that row alone and recalculates the budgets of that property and year. Rows can also come from the repo file
   data/contracts/<region>/<year>.csv (loaded on deploy) and from the review workbook; a row changed here keeps this
   version. "Download CSV" gives the year in the repo file's columns. */
async function loadContracts(year) {
  S.ct = { ...(S.ct || {}), year, loading: true, err: null };
  render();
  try { S.ct.data = await GET(`/contracts?year=${year}`); } catch (e) { S.ct.err = e.message; }
  S.ct.loading = false;
  render();
}
function renderContracts(el) {
  const year0 = (S.ct && S.ct.year) || S.dashYear || new Date().getFullYear() + 1;
  if (!S.ct || (!S.ct.data && !S.ct.loading && !S.ct.err) || S.ct.year !== year0) { loadContracts(year0); el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>'; return; }
  if (S.ct.loading && !S.ct.data) { el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>'; return; }
  if (S.ct.err) { el.innerHTML = `<div class="card"><p class="err">${esc(S.ct.err)}</p></div>`; return; }
  const d = S.ct.data;
  const props = d.properties || [];
  const propOf = new Map(props.map((p) => [p.code, p]));
  const flt = S.ct.prop || '';
  const q = String(S.ct.q || '').toLowerCase();
  const drafts = S.ct.drafts || (S.ct.drafts = []);
  const match = (r) => (!flt || r.property === flt) && (!q || `${r.property} ${r.gl} ${r.glName} ${r.contract.vendor} ${r.contract.note || ''}`.toLowerCase().includes(q));
  const rows = d.rows.filter(match);
  const origin = { ui: 'page', repo: 'repo file', review: 'review workbook', migrated: 'from the budget' };
  const mo = (m) => MONTHS[m - 1] || '';
  const monthsCell = (r, key) => {
    const c = r.contract;
    if (c.kind === 'annual') return `<select data-ct="${key}" data-f="billMonth">${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(c.billMonth) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>${isGutter(r) ? '<div class="muted" style="font-size:10.5px">gutters bill in Mar · Nov</div>' : ''}`;
    return `<span class="mbox">${MONTHS.map((m, k) => `<label title="${m}"><input type="checkbox" data-ct="${key}" data-mo="${k + 1}" ${(c.months || []).includes(k + 1) ? 'checked' : ''}>${m[0]}</label>`).join('')}</span>${isGutter(r) ? '<div class="muted" style="font-size:10.5px">gutters bill in Mar · Nov</div>' : ''}`;
  };
  function isGutter(r) { return String(r.contract.gl) === '6808' || /gutter/i.test(String(r.contract.vendor || '')); }
  const row = (r, key, isDraft) => {
    const c = r.contract;
    const p = propOf.get(r.property) || {};
    return `<tr data-row="${esc(key)}" class="${isDraft ? 'draft' : ''}">
      <td>${isDraft ? `<select data-ct="${key}" data-f="property"><option value="">property…</option>${props.map((x) => `<option value="${esc(x.code)}" ${x.code === r.property ? 'selected' : ''}>${esc(x.code.toUpperCase())}</option>`).join('')}</select>` : `<b>${esc(r.property.toUpperCase())}</b>`}</td>
      <td><input data-ct="${key}" data-f="gl" value="${esc(c.gl || '')}" list="gl-dl" style="width:58px"><div class="muted" style="font-size:10.5px; max-width:130px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">${esc(glName(c.gl) || r.glName || '')}</div></td>
      <td><input data-ct="${key}" data-f="vendor" value="${esc(c.vendor || '')}" style="width:150px"></td>
      <td><select data-ct="${key}" data-f="kind"><option value="monthly" ${c.kind === 'monthly' ? 'selected' : ''}>monthly</option><option value="annual" ${c.kind === 'annual' ? 'selected' : ''}>annual invoice</option><option value="perUnit" ${c.kind === 'perUnit' ? 'selected' : ''}>per unit</option></select>
        ${c.kind === 'monthly' ? `<select data-ct="${key}" data-f="per"><option value="month" ${c.per !== 'total' ? 'selected' : ''}>per month</option><option value="total" ${c.per === 'total' ? 'selected' : ''}>season total</option></select>` : ''}</td>
      <td><input data-ct="${key}" data-f="amount" value="${c.amount || ''}" style="width:84px; text-align:right"></td>
      <td>${monthsCell(r, key)}</td>
      <td><select data-ct="${key}" data-f="stepMonth"><option value="">—</option>${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(c.stepMonth) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <input data-ct="${key}" data-f="stepPct" value="${c.stepPct != null && c.stepPct !== '' ? +(c.stepPct * 100).toFixed(3) : ''}" placeholder="%" style="width:40px"></td>
      <td><select data-ct="${key}" data-f="mode"><option value="replace" ${c.mode !== 'add' ? 'selected' : ''}>replace</option><option value="add" ${c.mode === 'add' ? 'selected' : ''}>add</option></select></td>
      <td><input data-ct="${key}" data-f="note" value="${esc(c.note || '')}" placeholder="note" style="width:140px"></td>
      <td class="num" title="${isDraft ? '' : esc((r.months || []).map((v, i) => (v ? `${mo(i + 1)} ${money(v)}` : '')).filter(Boolean).join(' · '))}">${isDraft ? '' : `<b>${money(r.annual)}</b>`}</td>
      <td class="muted" style="font-size:11px" title="${isDraft ? '' : esc(`${r.updatedBy || ''} ${r.updatedAt ? new Date(r.updatedAt).toLocaleString() : ''}`)}">${isDraft ? 'new' : `${esc(origin[r.origin] || r.origin)}${r.uiEdited && r.origin !== 'ui' ? ' · edited' : ''}`}${c.review ? ` <span class="pill rec" title="${esc(`${c.review.rowId} · ${c.review.item || ''}`)}">${esc(c.review.rowId)}</span>` : ''}</td>
      <td>${isDraft ? `<button class="btn sm" data-ct-add="${key}">Add</button> ` : ''}<button class="btn sub sm" data-ct-del="${key}" title="${isDraft ? 'Discard' : 'Remove this contract'}">✕</button></td></tr>`;
  };
  // by region, then property (Troy's order), with each property's total
  const byProp = new Map();
  for (const r of rows) { if (!byProp.has(r.property)) byProp.set(r.property, []); byProp.get(r.property).push(r); }
  const order = [...byProp.keys()].sort((a, b) => regionSort(regionGroup((propOf.get(a) || {}).market), regionGroup((propOf.get(b) || {}).market)) || a.localeCompare(b));
  let lastRg = null;
  const body = order.map((code) => {
    const p = propOf.get(code) || {};
    const rg = regionGroup(p.market);
    const head = rg !== lastRg ? `<tr class="rgnhead"><td colspan="12">${esc(rg)}</td></tr>` : '';
    lastRg = rg;
    const list = byProp.get(code);
    const tot = list.reduce((a, r) => a + (r.annual || 0), 0);
    return `${head}<tr class="ctprop"><td colspan="9"><b>${esc(code.toUpperCase())}</b> · ${esc(p.name || '')} <span class="muted">${p.units ? `${p.units} units` : ''}${p.budgeted ? '' : ` · no ${d.year} budget yet (it picks these up when made)`}</span></td><td class="num"><b>${money(tot)}</b></td><td colspan="2"></td></tr>`
      + list.map((r) => row(r, r.id, false)).join('');
  }).join('');
  const nAll = d.rows.length;
  el.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; flex-wrap:wrap">
        <h2 style="margin:0">Contracts <span class="badge">${nAll} for ${d.year}</span></h2>
        <div class="row" style="align-items:center; gap:8px; flex-wrap:wrap">
          <input id="ct-q" value="${esc(S.ct.q || '')}" placeholder="search vendor, GL, note" style="width:180px">
          <select id="ct-prop"><option value="">all properties</option>${props.filter((p) => p.budgeted || d.rows.some((r) => r.property === p.code)).map((p) => `<option value="${esc(p.code)}" ${p.code === flt ? 'selected' : ''}>${esc(p.code.toUpperCase())} · ${esc(p.name || '')}</option>`).join('')}</select>
          <label class="muted" style="font-size:12px">Budget year</label><select id="ct-year">${d.years.map((y) => `<option value="${y}" ${y === d.year ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <button class="btn sub" id="ct-xlsx" title="Every ${d.year} contract in this region as Excel: each row's fields, its months and year total, a total per property and overall (search and the property filter don't narrow it). Raw Data sheet = the register as stored.">⬇ Excel</button>
          <button class="btn sub" id="ct-csv" title="This year's contracts in the repo file's columns (data/contracts/&lt;region&gt;/${d.year}.csv)">⬇ CSV</button>
          <button class="btn" id="ct-new">+ Contract</button>
        </div>
      </div>
      <p class="muted" style="font-size:12px; margin:0 0 8px">One row per contract. A change saves that row only and recalculates that property's ${d.year} budget. A GL with a contract takes the contract amounts instead of its formula (<b>replace</b>) or the contract on top of it (<b>add</b>). Rows also come from the review workbook and from the repo file (<code>data/contracts/…/${d.year}.csv</code>, loaded on each deploy); a row changed here keeps this version. Gutter contracts always bill in March and November.</p>
      ${glDatalist()}
      <div style="overflow:auto"><table class="list contracts ctreg">
        <tr><th>Property</th><th>GL</th><th>Vendor</th><th>How it bills</th><th>Amount</th><th>Months billed / invoice month</th><th>Step from · %</th><th>Line</th><th>Note</th><th class="num">${d.year}</th><th>From</th><th></th></tr>
        ${drafts.map((r, i) => row(r, `draft-${i}`, true)).join('')}
        ${body || (drafts.length ? '' : `<tr><td colspan="12" class="muted">No contracts${flt || q ? ' match' : ` for ${d.year} yet`}.</td></tr>`)}
      </table></div>
    </div>`;
  const findRow = (key) => (key.startsWith('draft-') ? drafts[Number(key.slice(6))] : d.rows.find((r) => r.id === key));
  const busy = (on) => el.querySelectorAll('input, select, button').forEach((x) => { x.disabled = on; });
  const saveRow = async (key) => {
    const r = findRow(key);
    if (!r || key.startsWith('draft-')) return;
    busy(true);
    try { S.ct.data = await PUT(`/contracts/${encodeURIComponent(r.id)}`, { property: r.property, year: d.year, contract: r.contract }); }
    catch (e) { alert(e.message); }
    render();
  };
  el.querySelectorAll('[data-ct][data-f]').forEach((x) => x.addEventListener('change', () => {
    const key = x.dataset.ct, f = x.dataset.f, r = findRow(key);
    if (!r) return;
    const c = r.contract;
    if (f === 'property') r.property = x.value;
    else if (f === 'amount') c.amount = Number(String(x.value).replace(/[$,]/g, '')) || 0;
    else if (f === 'stepPct') c.stepPct = x.value === '' ? null : (Number(x.value) || 0) / 100;
    else if (f === 'stepMonth' || f === 'billMonth') c[f] = x.value === '' ? null : Number(x.value);
    else if (f === 'kind') { c.kind = x.value; if (c.kind === 'annual' && !c.billMonth) c.billMonth = 12; }
    else c[f] = String(x.value).trim();
    if (key.startsWith('draft-')) { render(); return; }
    saveRow(key);
  }));
  el.querySelectorAll('[data-ct][data-mo]').forEach((x) => x.addEventListener('change', () => {
    const key = x.dataset.ct, r = findRow(key);
    if (!r) return;
    const set = new Set(r.contract.months || []);
    const m = Number(x.dataset.mo);
    if (x.checked) set.add(m); else set.delete(m);
    r.contract.months = [...set].sort((a, b) => a - b);
    if (key.startsWith('draft-')) { render(); return; }
    saveRow(key);
  }));
  el.querySelectorAll('[data-ct-add]').forEach((b) => b.addEventListener('click', async () => {
    const i = Number(b.dataset.ctAdd.slice(6)), r = drafts[i];
    if (!r.property) { alert('Pick the property'); return; }
    if (!glName(r.contract.gl)) { alert('Pick a GL on the chart'); return; }
    if (!(Number(r.contract.amount) > 0)) { alert('Type an amount above zero'); return; }
    busy(true);
    try { S.ct.data = await POST('/contracts', { property: r.property, year: d.year, contract: r.contract }); drafts.splice(i, 1); }
    catch (e) { alert(e.message); }
    render();
  }));
  el.querySelectorAll('[data-ct-del]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.ctDel;
    if (key.startsWith('draft-')) { drafts.splice(Number(key.slice(6)), 1); render(); return; }
    const r = findRow(key);
    if (!r || !confirm(`Remove ${r.property.toUpperCase()} ${r.gl} ${r.contract.vendor || 'contract'} (${money(r.annual)} in ${d.year})? Its budget is recalculated.`)) return;
    busy(true);
    try { S.ct.data = await DEL(`/contracts/${encodeURIComponent(r.id)}`); } catch (e) { alert(e.message); }
    render();
  }));
  el.querySelector('#ct-new').addEventListener('click', () => {
    drafts.unshift({ property: flt || '', contract: { vendor: '', gl: '', kind: 'monthly', per: 'month', amount: 0, months: [], billMonth: 12, stepMonth: null, stepPct: null, mode: 'replace', note: '' } });
    render();
  });
  el.querySelector('#ct-year').addEventListener('change', (e) => { S.ct.drafts = []; loadContracts(Number(e.target.value)); });
  el.querySelector('#ct-prop').addEventListener('change', (e) => { S.ct.prop = e.target.value; render(); });
  { const qb = el.querySelector('#ct-q'); qb.addEventListener('change', () => { S.ct.q = qb.value; render(); }); qb.addEventListener('keydown', (e) => { if (e.key === 'Enter') { S.ct.q = qb.value; render(); } }); }
  el.querySelector('#ct-xlsx').addEventListener('click', () => window.open(rUrl(`/api/contracts/export.xlsx?year=${d.year}`), '_blank'));
  el.querySelector('#ct-csv').addEventListener('click', () => {
    const cell = (v) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = ['property,gl,vendor,kind,amount,per,months,bill_month,step_month,step_pct,mode,note'];
    for (const r of d.rows) {
      const c = r.contract;
      lines.push([r.property, c.gl, c.vendor, c.kind, c.amount, c.kind === 'monthly' ? (c.per || 'month') : '', c.kind === 'annual' ? '' : (c.months || []).join(';'), c.kind === 'annual' ? c.billMonth : '', c.stepMonth || '', c.stepPct != null && c.stepPct !== '' ? +(c.stepPct * 100).toFixed(4) : '', c.mode || 'replace', c.note || ''].map(cell).join(','));
    }
    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `contracts ${d.year}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
}

/* One-time items out of the trailing-12: GL, calendar month, amount removed, note. */
function openOneTime(b) {
  const dlg = ensureDlg('onetime-dlg');
  const start = Number((S.bv.budget.inputs || {}).startMonth) || 1;
  const t12 = (S.bv.hist && S.bv.hist.t12 && S.bv.hist.t12.cal) || {};
  const posted = (gl, cal) => { const m = t12[gl]; return m ? m[(cal - start + 12) % 12] : null; };   // hist is in budget-month order
  let rows = JSON.parse(JSON.stringify((S.bv.budget.inputs || {}).t12Adjust || []));
  const draw = () => {
    dlg.innerHTML = `<h2>One-time items out of the T12</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">Each row takes the amount OFF that month's posted figure before any formula reads the history (shapes, growth, % of GPR / wages). The grid's T12 column still shows what posted; the line gets a −1X chip. Use the posted sign: an expense one-timer is positive.</p>
      ${glDatalist()}
      <table class="list">
        <tr><th>GL</th><th>Month</th><th class="num">Posted</th><th class="num">Remove</th><th class="num">Left</th><th>Why</th><th></th></tr>
        ${rows.map((r, i) => { const p = posted(r.gl, Number(r.month)); return `<tr>
          <td><input data-f="gl" data-i="${i}" value="${esc(r.gl)}" list="gl-dl" style="width:58px"><div class="muted" style="font-size:10.5px">${esc(glName(r.gl))}</div></td>
          <td><select data-f="month" data-i="${i}">${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(r.month) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></td>
          <td class="num">${p == null ? '—' : money(p)}</td>
          <td><input data-f="amount" data-i="${i}" value="${r.amount || ''}" style="width:84px; text-align:right"></td>
          <td class="num">${p == null ? '' : money(p - (Number(r.amount) || 0))}</td>
          <td><input data-f="note" data-i="${i}" value="${esc(r.note || '')}" placeholder="e.g. CS utility finals" style="width:220px"></td>
          <td><button class="btn sub sm" data-del="${i}">✕</button></td></tr>`; }).join('')}
      </table>
      <div class="row" style="justify-content:space-between; margin-top:8px">
        <button class="btn sub" id="ot-add">+ Item</button>
        <span><button class="btn sub" id="ot-x">Cancel</button> <button class="btn" id="ot-save">Save & recalculate</button></span>
      </div>`;
    dlg.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('change', () => {
      const r = rows[Number(el.dataset.i)], f = el.dataset.f;
      r[f] = f === 'amount' ? Number(String(el.value).replace(/[$,]/g, '')) || 0 : f === 'month' ? Number(el.value) : el.value.trim();
      draw();
    }));
    dlg.querySelectorAll('[data-del]').forEach((el) => el.addEventListener('click', () => { rows.splice(Number(el.dataset.del), 1); draw(); }));
    dlg.querySelector('#ot-add').addEventListener('click', () => { rows.push({ gl: '', month: (Number(S.bv.lastMonth) || 10), amount: 0, note: '' }); draw(); });
    dlg.querySelector('#ot-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#ot-save').addEventListener('click', async () => {
      dlg.close();
      await saveInputs(b, { t12Adjust: rows.filter((r) => glName(r.gl) && Number(r.amount)) });
    });
  };
  draw();
  dlg.showModal();
}

/* SMALL T12 LINES (Troy 2026-11-23: "Add a button to each property that allows for me to either zero out any T12 item
   under $200 in total, or move all of those balances into another GL (or multiple)"). Lists every operating line whose
   trailing-12 (as posted) is under the limit; each row is left as is, zeroed, or moved onto a GL of the same side
   (income onto income, expense onto expense). "Zero all" / "Move all to" set every row at once; any row can then be
   changed, so the balances can go to several GLs. Saved as inputs.smallT12 (applySmallT12 in shared/annual.ts); a row
   set back to "leave" goes back to its own formula. */
const SMALL_T12_INCOME = new Set(['1', 'loss', '2', '3', '4', '5']);
function openSmallT12(b) {
  const dlg = ensureDlg('smallt12-dlg');
  const inp = S.bv.budget.inputs || {};
  let limit = Number(inp.smallT12Limit) || 200;
  const picks = { ...(inp.smallT12 || {}) };
  const coa = (S.state.coa || []).filter((a) => a.kind === 'detail' && a.pcode != null && a.active !== false);
  const sideOf = (a) => (SMALL_T12_INCOME.has(String(a.pcode)) ? 'inc' : 'exp');
  const byCode = new Map(coa.map((a) => [a.code, a]));
  const lineOf = (gl) => S.bv.lines.find((l) => l.gl_code === gl);
  const conGls = new Set((inp.contracts || []).map((c) => String(c.gl)));
  const yr = (gl) => { const l = lineOf(gl); return l ? sumM(l.months) : 0; };
  const rowsNow = () => coa.filter((a) => {
    if (picks[a.code]) return true;
    const t = rowT12(a.code);
    return t && Math.abs(t) < limit && !conGls.has(a.code);
  });
  const optsFor = (a, sel) => {
    const same = coa.filter((x) => x.code !== a.code && sideOf(x) === sideOf(a));
    const opt = (x) => `<option value="${x.code}" ${sel === x.code ? 'selected' : ''}>→ ${x.code} ${esc(x.name)}</option>`;
    return `<option value="" ${!sel ? 'selected' : ''}>Leave as is</option><option value="zero" ${sel === 'zero' ? 'selected' : ''}>Zero out</option>
      <optgroup label="Move to (same section)">${same.filter((x) => x.section === a.section).map(opt).join('')}</optgroup>
      <optgroup label="Move to (other ${sideOf(a) === 'inc' ? 'income' : 'expense'} GLs)">${same.filter((x) => x.section !== a.section).map(opt).join('')}</optgroup>`;
  };
  const bulkOpts = (side) => `<option value="">pick a GL…</option>${coa.filter((x) => sideOf(x) === side).map((x) => `<option value="${x.code}">${x.code} ${esc(x.name)}</option>`).join('')}`;
  const draw = () => {
    const rows = rowsNow();
    const sides = new Set(rows.map(sideOf));
    const listed = new Set(rows.map((a) => a.code));
    const zeroT = rows.filter((a) => picks[a.code] === 'zero').reduce((t, a) => t + rowT12(a.code), 0);
    const mv = rows.filter((a) => picks[a.code] && picks[a.code] !== 'zero');
    const mvT = mv.reduce((t, a) => t + rowT12(a.code), 0);
    const into = {};
    for (const a of mv) (into[picks[a.code]] = into[picks[a.code]] || []).push(a.code);
    dlg.innerHTML = `<h2>Small T12 lines</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px; max-width:820px">Lines whose trailing-12 (as posted) is under the limit. <b>Zero out</b>: nothing is budgeted; the history stays as it posted. <b>Move to</b>: the line's T12 is added, month by month, to the GL you pick before any formula reads the history, so that GL's own formula budgets it (chip <b>+n MOVED</b>); this line carries nothing (chip <b>MOVED→</b>). Only rows you set change; "Leave as is" puts a row back on its own formula. Lines with a contract are not listed.</p>
      <div class="row" style="gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:8px">
        <label>Under $<input id="st-limit" value="${limit}" style="width:64px; text-align:right"> of T12</label>
        <button class="btn sub sm" id="st-zero">Zero out all ${rows.length}</button>
        ${sides.has('exp') ? `<span>Move all expense lines to <select id="st-mv-exp">${bulkOpts('exp')}</select></span>` : ''}
        ${sides.has('inc') ? `<span>Move all income lines to <select id="st-mv-inc">${bulkOpts('inc')}</select></span>` : ''}
        <button class="btn sub sm" id="st-clear">Leave all as is</button>
      </div>
      <div style="max-height:420px; overflow:auto"><table class="list" style="font-size:12.5px">
        <tr><th>GL</th><th>Account</th><th class="num">T12</th><th class="num">Budget now</th><th>Do</th><th></th></tr>
        ${rows.map((a) => {
          const l = lineOf(a.code), to = picks[a.code] || '';
          const tl = to && to !== 'zero' ? lineOf(to) : null;
          const notes = [];
          if (l && l.override && !inp.smallT12?.[a.code]) notes.push('hand-typed: setting it releases the typed value');
          if (tl && tl.override) notes.push(`${to} is hand-typed, so the moved money will not show there until it is reset`);
          if (to && to !== 'zero' && listed.has(to) && picks[to]) notes.push(`${to} is itself ${picks[to] === 'zero' ? 'zeroed — the money goes nowhere' : `moved on to ${picks[to]}`}`);
          if (picks[a.code] && Math.abs(rowT12(a.code)) >= limit) notes.push('over the limit now — still set');
          return `<tr><td>${a.code}</td><td>${esc(a.name)}</td><td class="num">${money(rowT12(a.code))}</td><td class="num">${money(yr(a.code))}</td>
            <td><select data-st="${a.code}" style="max-width:300px">${optsFor(a, to)}</select></td>
            <td class="muted" style="font-size:11px; max-width:260px">${esc(notes.join('; '))}</td></tr>`;
        }).join('') || `<tr><td colspan="6" class="muted">No operating line has a trailing-12 under $${money(limit)}.</td></tr>`}
      </table></div>
      <p style="font-size:12px; margin:8px 0 0">${rows.filter((a) => picks[a.code] === 'zero').length} zeroed ($${money(zeroT)} of T12) · ${mv.length} moved ($${money(mvT)})${Object.keys(into).length ? `: ${Object.entries(into).map(([to, f]) => `${to} ← ${f.join(', ')}`).join(' · ')}` : ''}</p>
      <div class="row" style="justify-content:flex-end; gap:6px; margin-top:10px">
        <button class="btn sub" id="st-x">Cancel</button> <button class="btn" id="st-save">Save &amp; recalculate</button>
      </div>`;
    dlg.querySelector('#st-limit').addEventListener('change', (e) => { const v = Number(String(e.target.value).replace(/[$,]/g, '')); if (v > 0) limit = v; draw(); });
    dlg.querySelectorAll('[data-st]').forEach((el) => el.addEventListener('change', () => { if (el.value) picks[el.dataset.st] = el.value; else delete picks[el.dataset.st]; draw(); }));
    dlg.querySelector('#st-zero').addEventListener('click', () => { for (const a of rows) picks[a.code] = 'zero'; draw(); });
    dlg.querySelector('#st-clear').addEventListener('click', () => { for (const a of rows) delete picks[a.code]; draw(); });
    for (const side of ['exp', 'inc']) {
      const sel = dlg.querySelector(`#st-mv-${side}`);
      if (sel) sel.addEventListener('change', () => { if (!sel.value) return; for (const a of rows) if (sideOf(a) === side && a.code !== sel.value) picks[a.code] = sel.value; draw(); });
    }
    dlg.querySelector('#st-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#st-save').addEventListener('click', async () => {
      dlg.close();
      // a GL that is no longer an operating line can't be kept
      const clean = Object.fromEntries(Object.entries(picks).filter(([gl, v]) => byCode.has(gl) && (v === 'zero' || byCode.has(v))));
      await saveInputs(b, { smallT12: clean, smallT12Limit: limit });
    });
  };
  draw();
  dlg.showModal();
}

/* Flat-fee package schedule (utilities.feeSchedule). */
function openFeeSchedule(b) {
  const dlg = ensureDlg('feesched-dlg');
  const ut = (S.bv.budget.inputs || {}).utilities || {};
  const sch = JSON.parse(JSON.stringify(ut.feeSchedule || { fees: {}, units: {}, onFlatPct: 0, convertFrom: `${Number(S.bv.budget.year) - 1}-12` }));
  const flatOn = ut.billing ? ut.billing === 'flat' : !!S.bv.flatFeeSite;
  const beds = ['0', '1', '2', '3', '4'];
  dlg.innerHTML = `<h2>Flat-fee package schedule</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">Reimbursement income = package fee × occupied units. Units still on RUBS pay what they paid in the last actual month until their lease expires (from the switch month on), then move to the fee. Split across the reimbursement GLs by the last actual month's mix. ${flatOn ? '' : '<b>This budget is not on flat-fee billing</b> — saving turns it on.'}</p>
    <table class="list"><tr><th>Bedrooms</th><th class="num">Package $/mo</th><th class="num">Units</th></tr>
      ${beds.map((k) => `<tr><td>${k === '0' ? 'Studio' : k + ' BR'}</td><td><input data-fee="${k}" value="${sch.fees[k] || ''}" style="width:70px; text-align:right"></td><td><input data-units="${k}" value="${sch.units[k] || ''}" style="width:60px; text-align:right"></td></tr>`).join('')}
    </table>
    <div class="row" style="gap:14px; margin-top:8px">
      <div class="fld"><label>Share of occupied units already on the fee (last actual month)</label><input id="fs-on" value="${+(Number(sch.onFlatPct || 0) * 100).toFixed(1)}" style="width:60px"> %</div>
      <div class="fld"><label>Leases switch at expiration from</label><input id="fs-from" type="month" value="${esc(sch.convertFrom || '')}"></div>
    </div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <button class="btn sub" id="fs-clear" title="Back to the last-actual-month rule">Remove schedule</button>
      <span><button class="btn sub" id="fs-x">Cancel</button> <button class="btn" id="fs-save">Save & recalculate</button></span>
    </div>`;
  dlg.querySelector('#fs-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#fs-clear').addEventListener('click', async () => { dlg.close(); await saveInputs(b, { utilities: { ...ut, feeSchedule: null } }); });
  dlg.querySelector('#fs-save').addEventListener('click', async () => {
    const fees = {}, units = {};
    dlg.querySelectorAll('[data-fee]').forEach((el) => { const v = Number(el.value) || 0; if (v) fees[el.dataset.fee] = v; });
    dlg.querySelectorAll('[data-units]').forEach((el) => { const v = Number(el.value) || 0; if (v) units[el.dataset.units] = v; });
    const next = { fees, units, onFlatPct: Math.min(1, Math.max(0, (Number(dlg.querySelector('#fs-on').value) || 0) / 100)), convertFrom: dlg.querySelector('#fs-from').value || null };
    dlg.close();
    await saveInputs(b, { utilities: { ...ut, billing: 'flat', feeSchedule: next } });
  });
  dlg.showModal();
}

/* Quarter shift (Troy 2026-11-11): the NOI share each quarter should carry + the lines that carry it. */
function openQShift(b, targets) {
  const dlg = ensureDlg('qshift-dlg');
  const inp = S.bv.budget.inputs || {};
  const cur = inp.qShift || null;
  const coa = new Map(((S.state && S.state.coa) || []).map((a) => [a.code, a]));
  const lineBy = new Map((S.bv.lines || []).map((l) => [l.gl_code, l]));
  // never levers (mirrors qShiftLeverOk, shared/annual.ts): insurance, the fee, RE & PP taxes and payroll follow
  // a schedule; corporate rates / suggestions are corporate's; contracts, debt and typed lines were already out
  const SKIP = new Set(['manual', 'zero', 'dropped', 'contract', 'debtService', 'interest', 'mgmtPct', 'corpRate', 'suggested']);
  const FIXED_P = new Set(['6', '7', '8', '10']);
  // the lines that can carry it: operating expense GLs with dollars whose timing is a choice
  const cands = (S.bv.lines || []).filter((l) => { const n = Number(l.gl_code); return n >= 6101 && n <= 7069 && l.gl_code !== '6112' && !FIXED_P.has(String((coa.get(l.gl_code) || {}).pcode)) && !l.override && l.driver && !SKIP.has(l.driver.method) && sumM(l.months) > 0 && l.months.every((v) => v >= 0); })
    .map((l) => ({ gl: l.gl_code, name: (coa.get(l.gl_code) || {}).name || '', section: (coa.get(l.gl_code) || {}).section || '', annual: sumM(l.months) }))
    .sort((x, y) => Number(x.gl) - Number(y.gl));
  const bySec = {};
  for (const c of cands) (bySec[c.section] = bySec[c.section] || []).push(c);
  const picked = new Set((cur && cur.gls) || []);
  let vac = !!(cur && cur.vacancy);
  let inc = !!(cur && cur.increases);
  const t12 = (S.bv.hist && S.bv.hist.t12 && S.bv.hist.t12.cal) || {};   // budget-month order
  const qOf = (m) => [0, 1, 2, 3].map((q) => (m[q * 3] || 0) + (m[q * 3 + 1] || 0) + (m[q * 3 + 2] || 0));
  // the NOI change each quarter needs (mirrors qShiftTargets in shared/annual.ts)
  const needQ = () => {
    const N = nowQ.reduce((a, b) => a + b, 0); if (!N) return [0, 0, 0, 0];
    const free = [0, 1, 2, 3].filter((q) => t[q] == null);
    const setSum = t.reduce((a, v) => a + (v ?? 0), 0);
    const freeNow = free.reduce((a, q) => a + nowQ[q], 0);
    const sh = t.map((v, q) => (v != null ? v : freeNow ? (1 - setSum) * nowQ[q] / freeNow : (1 - setSum) / (free.length || 1)));
    return sh.map((v, q) => v * N - nowQ[q]);
  };
  /* RECOMMEND (Troy 2026-11-11: "look at expenses that are furthest dollar amounts below and above historical
     data, and recommend shifting those items"): each line's quarters against its own T12 quarters (scaled to
     the line's year); a quarter that needs MORE NOI favours lines budgeted ABOVE their history there, one that
     needs less favours lines BELOW it. Ticks the best until they cover the move one and a half times. */
  const recommend = () => {
    const d = needQ(); const need = d.reduce((a, v) => a + Math.max(0, v), 0);
    if (!need) return 0;
    const scored = cands.map((c) => {
      const l = lineBy.get(c.gl); const h = t12[c.gl]; if (!l || !h || !h.some((v) => v)) return null;
      const B = qOf(l.months), H = qOf(h), A = B.reduce((a, b) => a + b, 0), Ht = H.reduce((a, b) => a + b, 0);
      if (!A || !Ht) return null;
      const dev = B.map((v, q) => v - H[q] * (A / Ht));
      const score = dev.reduce((a, v, q) => a + (d[q] > 0 ? Math.max(0, v) : d[q] < 0 ? Math.max(0, -v) : 0), 0);
      return score > 1 ? { gl: c.gl, score } : null;
    }).filter(Boolean).sort((x, y) => y.score - x.score);
    picked.clear();
    let cov = 0;
    for (const x of scored) { if (cov >= need * 1.5 || picked.size >= 25) break; picked.add(x.gl); cov += x.score; }
    return picked.size;
  };
  // the increase over T12 sitting in Q1 across the history-based expense lines (the phase-in preset)
  const q1Increase = () => cands.reduce((a, c) => { const l = lineBy.get(c.gl), h = t12[c.gl]; if (!l || !h || !l.driver || l.driver.method !== 'baseline') return a; return a + [0, 1, 2].reduce((x, i) => x + Math.max(0, (l.months[i] || 0) - Math.max(0, h[i] || 0)), 0); }, 0);
  let t = [0, 1, 2, 3].map((q) => (targets[q] != null ? targets[q] : null));
  let rep = null, err = '';
  // NOI by quarter as it stands (the editor's own monthly NOI) until a preview comes back
  const nm = ((S.bv.kpis || {}).monthly || {}).noi || [];
  const nowQ = [0, 1, 2, 3].map((q) => (nm[q * 3] || 0) + (nm[q * 3 + 1] || 0) + (nm[q * 3 + 2] || 0));
  const q4 = (arr) => (arr || []).map((v) => money(v));
  const draw = () => {
    const before = rep ? rep.before : nowQ, after = rep ? rep.after : null;
    const tot = (a) => (a || []).reduce((x, y) => x + y, 0);
    dlg.innerHTML = `<h2>Shift NOI between quarters</h2>
      <p class="muted" style="font-size:12px; margin:0 0 8px">Type the share of the year's NOI a quarter should carry (blank quarters absorb the rest). Pick the lines that carry it: their dollars move between quarters, their year totals stay, and the year's NOI does not change. No quarter of a picked line drops below half its formula amount. Kept as a rule, so Recalc keeps the shares.</p>
      <div class="row" style="gap:10px">${[0, 1, 2, 3].map((q) => `<div class="fld"><label>Q${q + 1} share of NOI (%)</label><input data-tq="${q}" value="${t[q] != null ? +(t[q] * 100).toFixed(2) : ''}" placeholder="${before ? ((before[q] / tot(before)) * 100).toFixed(1) : '—'}" style="width:70px; text-align:right"></div>`).join('')}</div>
      <div class="row" style="gap:8px; margin:6px 0">
        <button class="btn sub sm" id="qs-rec" title="Tick the expense lines whose quarters sit furthest above / below their own T12, in the direction this shift needs, then preview">★ Recommend lines</button>
        <button class="btn sub sm" id="qs-phase" title="One click: take half of the Q1 expense increase over T12 and spread it over Q2–Q4 (Q1 NOI up, the year unchanged), then preview">Phase in: half of Q1's increase</button>
      </div>
      <div style="margin:4px 0"><label title="The lever is only each history-based expense line's increase over its own T12 month: Q1 can carry less of the increase, later quarters more. The T12 part never moves; no month goes below its T12"><input type="checkbox" id="qs-inc" ${inc ? 'checked' : ''}> <b>Phase in the expense increases</b> <span class="muted">— move only the increase over T12 between quarters</span></label></div>
      <div style="margin:4px 0 4px"><label title="The same annual vacancy average, landing in other quarters: moves rental income (and the fee with it)"><input type="checkbox" id="qs-vac" ${vac ? 'checked' : ''}> <b>Vacancy timing</b> <span class="muted">— same annual vacancy, more of it in some quarters</span></label></div>
      <div style="max-height:34vh; overflow:auto; border:1px solid var(--line); border-radius:8px; padding:6px 10px">
        ${Object.entries(bySec).map(([sec, list]) => `<div style="margin:6px 0 2px"><label style="font-weight:650; font-size:12px; color:var(--dim); text-transform:uppercase"><input type="checkbox" data-qsec="${esc(sec)}" ${list.every((c) => picked.has(c.gl)) ? 'checked' : ''}> ${esc(sec.replace(/_/g, ' '))}</label></div>
          ${list.map((c) => `<label style="display:flex; gap:6px; font-size:12px; padding-left:16px"><input type="checkbox" data-qgl="${c.gl}" ${picked.has(c.gl) ? 'checked' : ''}> <span style="width:44px">${c.gl}</span> <span style="flex:1">${esc(c.name)}</span> <span class="muted">${money(c.annual)}</span></label>`).join('')}`).join('') || '<p class="muted">No expense lines can carry a shift (typed, contract or empty).</p>'}
      </div>
      ${rep ? `<table class="list" style="margin-top:8px"><tr><th></th>${[0, 1, 2, 3].map((q) => `<th class="num">Q${q + 1}</th>`).join('')}<th class="num">Year</th></tr>
        <tr><td>NOI now</td>${q4(before).map((v, q) => `<td class="num">${v}<div class="muted" style="font-size:10.5px">${((before[q] / tot(before)) * 100).toFixed(1)}%</div></td>`).join('')}<td class="num">${money(tot(before))}</td></tr>
        <tr><td><b>After</b></td>${q4(after).map((v, q) => `<td class="num"><b>${v}</b><div class="muted" style="font-size:10.5px">${((after[q] / tot(after)) * 100).toFixed(1)}%</div></td>`).join('')}<td class="num">${money(tot(after))}</td></tr>
      </table>
      ${rep.capped ? `<div class="err">The picked lines carry only ${Math.round((rep.lam || 0) * 100)}% of this shift before a quarter reaches half its formula amount. Pick more lines (or vacancy timing) or ask for less.</div>` : !rep.landed ? '<div class="err">The shift does not fully land: typed lines or Year-1 plan months hold part of those quarters in place.</div>' : ''}
      ${(rep.moved || []).length ? `<details style="margin-top:4px"><summary class="muted" style="font-size:12px; cursor:pointer">What moves (${rep.moved.length} lines)</summary><table class="list">${rep.moved.map((m) => `<tr><td>${m.gl}</td><td>${esc(m.name)}</td>${m.after.map((v, q) => `<td class="num">${money(v)}<div class="muted" style="font-size:10px">${v - m.before[q] >= 0 ? '+' : ''}${money(v - m.before[q])}</div></td>`).join('')}</tr>`).join('')}</table></details>` : ''}` : ''}
      <div class="err" style="margin-top:6px">${esc(err)}</div>
      <div class="row" style="justify-content:space-between; margin-top:8px">
        <span>${cur ? '<button class="btn sub" id="qs-clear" title="Remove the shift: every line goes back to its own formula months">Remove shift</button>' : ''}</span>
        <span><button class="btn sub" id="qs-x">Close</button> <button class="btn sub" id="qs-prev">Preview</button> <button class="btn" id="qs-apply" ${rep && !rep.capped && rep.landed ? '' : 'disabled title="Preview first"'}>Apply</button></span>
      </div>`;
    dlg.querySelectorAll('[data-tq]').forEach((box) => box.addEventListener('change', () => { const v = parseFloat(String(box.value).replace(/[%\s]/g, '')); t[Number(box.dataset.tq)] = Number.isFinite(v) ? v / 100 : null; rep = null; draw(); }));
    dlg.querySelector('#qs-vac').addEventListener('change', (e) => { vac = e.target.checked; rep = null; draw(); });
    dlg.querySelector('#qs-inc').addEventListener('change', (e) => { inc = e.target.checked; rep = null; draw(); });
    dlg.querySelector('#qs-rec').addEventListener('click', async () => {
      if (!t.some((v) => v != null)) { err = 'Type the share for at least one quarter first (or use the phase-in button).'; draw(); return; }
      const n = recommend(); err = n ? '' : 'No expense line sits above / below its T12 in the direction this shift needs.';
      rep = null; draw(); if (n) await preview();
    });
    dlg.querySelector('#qs-phase').addEventListener('click', async () => {
      const N = nowQ.reduce((a, b) => a + b, 0), i1 = q1Increase();
      if (!N || !i1) { err = 'No expense increase over T12 sits in Q1 to phase in.'; draw(); return; }
      t = [Math.round(((nowQ[0] + i1 / 2) / N) * 1e6) / 1e6, null, null, null];
      inc = true; picked.clear(); err = ''; rep = null; draw(); await preview();
    });
    dlg.querySelectorAll('[data-qgl]').forEach((cb) => cb.addEventListener('change', () => { if (cb.checked) picked.add(cb.dataset.qgl); else picked.delete(cb.dataset.qgl); rep = null; draw(); }));
    dlg.querySelectorAll('[data-qsec]').forEach((cb) => cb.addEventListener('change', () => { for (const c of bySec[cb.dataset.qsec] || []) { if (cb.checked) picked.add(c.gl); else picked.delete(c.gl); } rep = null; draw(); }));
    dlg.querySelector('#qs-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#qs-prev').addEventListener('click', preview);
    dlg.querySelector('#qs-apply').addEventListener('click', async () => {
      try { pushUndo(); const r = await POST(`/budgets/${b.id}/qshift`, { ...body(), apply: true }); S.bv = r.view; dlg.close(); render(); }
      catch (e2) { S.undo.stack.pop(); err = e2.message; draw(); }
    });
    { const c = dlg.querySelector('#qs-clear'); if (c) c.addEventListener('click', async () => { pushUndo(); const r = await POST(`/budgets/${b.id}/qshift`, { clear: true, apply: true }); S.bv = r.view; dlg.close(); render(); }); }
  };
  const body = () => ({ targets: t, gls: [...picked], vacancy: vac, increases: inc });
  async function preview() {
    err = '';
    try { rep = (await POST(`/budgets/${b.id}/qshift`, body())).report; } catch (e2) { err = e2.message; rep = null; }
    draw();
  }
  draw();
  if (!dlg.open) dlg.showModal();
  // shares typed on the NOI row and nothing picked yet: recommend and preview straight away
  if (t.some((v) => v != null) && !picked.size && !vac && !inc && recommend()) { draw(); preview(); }
}

/* Recurring journal split (TPND → TPNDC). Off / site default / custom. */
function openAllocSplit(b) {
  const dlg = ensureDlg('split-dlg');
  const inp = S.bv.budget.inputs || {};
  const cur = S.bv.allocOut || { to: '', pct: 0, gls: [] };
  const fi = cur.feeIncome || {};
  const nv = (v) => (v ? +Number(v).toFixed(2) : '');
  dlg.innerHTML = `<h2>Journal split to another property</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">A share of these GLs moves to a companion property by recurring journal every month (TPND → TPNDC 41.11%: common electric, sewer, trash, water, insurance, management fee, RE tax, landscaping). The split comes off lines the engine builds from scratch (corporate rate, fee, contracts); lines built from this property's own history already post net of the journal. ${S.bv.allocOutSite ? `Site default: ${Math.round(S.bv.allocOutSite.pct * 10000) / 100}% to ${S.bv.allocOutSite.to.toUpperCase()} on ${S.bv.allocOutSite.gls.join(', ')}.` : ''}</p>
    <div class="row" style="gap:12px">
      <div class="fld"><label>To property</label><input id="sp-to" value="${esc(cur.to || '')}" style="width:80px"></div>
      <div class="fld"><label>Share moved %</label><input id="sp-pct" value="${cur.pct ? +(cur.pct * 100).toFixed(4) : ''}" style="width:70px"></div>
      <div class="fld"><label>GLs (comma separated)</label><input id="sp-gls" value="${esc((cur.gls || []).join(', '))}" style="width:300px"></div>
    </div>
    <h3 style="font-size:13px; margin:12px 0 4px">Companion income in the management fee</h3>
    <p class="muted" style="font-size:12px; margin:0 0 8px">When 6112 is split, the fee is the agreement rate on this property's income <b>plus</b> the companion's (TPND: 4% of TPND + TPNDC, then 41.11% of the fee journals to TPNDC). Blank = this property's income only.</p>
    <div class="row" style="gap:12px">
      <div class="fld"><label>Companion income $/mo</label><input id="sp-fi" value="${nv(fi.monthly)}" style="width:110px"></div>
      <div class="fld"><label>Steps in month (1–12)</label><input id="sp-fsm" value="${fi.stepMonth || ''}" style="width:60px"></div>
      <div class="fld"><label>to $/mo</label><input id="sp-fto" value="${nv(fi.stepTo)}" style="width:110px"></div>
      <div class="fld"><label>Fee % (of combined income)</label><input id="sp-fee" value="${((inp.mgmtPct || 0) * 100).toFixed(2)}" style="width:70px"></div>
    </div>
    <h3 style="font-size:13px; margin:12px 0 4px">Companion NOI in cash on cash</h3>
    <p class="muted" style="font-size:12px; margin:0 0 8px">The capital bought both (TPND + TPNDC), so cash on cash counts the companion's NOI for the year on top of this property's cash flow. Blank = this property only.</p>
    <div class="row" style="gap:12px">
      <div class="fld"><label>Companion NOI $/yr</label><input id="sp-coc" value="${nv(cur.cocNoi)}" style="width:120px"></div>
    </div>
    <p class="muted" id="sp-fee-warn" style="font-size:12px; margin:4px 0 0; color:var(--warn, #b45309)"></p>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <span>${inp.allocOut !== undefined ? '<button class="btn sub" id="sp-def" title="Forget this budget\'s own setting">Use site default</button>' : ''} <button class="btn sub" id="sp-off">Turn off</button></span>
      <span><button class="btn sub" id="sp-x">Cancel</button> <button class="btn" id="sp-save">Save & recalculate</button></span>
    </div>`;
  dlg.querySelector('#sp-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#sp-off').addEventListener('click', async () => { dlg.close(); await saveInputs(b, { allocOut: null }); });
  { const d = dlg.querySelector('#sp-def'); if (d) d.addEventListener('click', async () => { dlg.close(); const next = { ...(S.bv.budget.inputs || {}) }; delete next.allocOut; pushUndo(); S.bv = await POST(`/budgets/${b.id}/restore`, { lines: S.bv.planLines || S.bv.lines, inputs: next }); S.bv = await POST(`/budgets/${b.id}/recalc`); render(); }); }
  const num$ = (sel) => Number(String(dlg.querySelector(sel).value).replace(/[$,\s]/g, '')) || 0;
  const warn = () => {   // a stand-in rate (8.44%) on a combined basis would double the fee
    const w = dlg.querySelector('#sp-fee-warn');
    w.textContent = num$('#sp-fi') > 0 && num$('#sp-fee') > 6 ? `With the companion income in the basis the fee % should be the agreement rate (4%), not a stand-in like ${num$('#sp-fee').toFixed(2)}%.` : '';
  };
  ['#sp-fi', '#sp-fee'].forEach((sel) => dlg.querySelector(sel).addEventListener('input', warn)); warn();
  dlg.querySelector('#sp-save').addEventListener('click', async () => {
    const to = dlg.querySelector('#sp-to').value.trim().toLowerCase();
    const pct = (Number(dlg.querySelector('#sp-pct').value) || 0) / 100;
    const gls = dlg.querySelector('#sp-gls').value.split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^\d{4}$/.test(x));
    if (!to || !(pct > 0 && pct < 1) || !gls.length) { alert('Enter a property, a share between 0 and 100%, and at least one GL.'); return; }
    const monthly = num$('#sp-fi'), stepMonth = Math.round(num$('#sp-fsm')), stepTo = num$('#sp-fto');
    if (stepTo && !(stepMonth >= 1 && stepMonth <= 12)) { alert('Enter the month (1–12) the companion income steps up.'); return; }
    const cocNoi = num$('#sp-coc');
    const allocOut = { to, pct, gls, ...(monthly > 0 ? { feeIncome: { monthly, ...(stepTo > 0 ? { stepMonth, stepTo } : {}) } } : {}), ...(cocNoi ? { cocNoi } : {}) };
    const patch = { allocOut };
    const fee = num$('#sp-fee') / 100;
    if (Math.abs(fee - (inp.mgmtPct || 0)) > 1e-7) patch.mgmtPct = fee;   // only when it was changed here
    dlg.close();
    await saveInputs(b, patch);
  });
  dlg.showModal();
}

/* REVIEW FIX PREVIEW (Troy 2026-11-18: "need better insight when hitting fix into what it is changing in what month for
   which properties, with ability to exclude some of the fixes"): what each property's line would do, month by month,
   with the lines it moves along with it (the fee follows income) and NOI before / after; untick a property to leave it
   out, then apply to the ticked ones. */
async function openReviewFix(rule, list, done) {
  const dlg = ensureDlg('rvfix-dlg');
  dlg.innerHTML = `<h2>${esc(rule.gl)} ${esc(rule.label)}</h2><p class="muted">Working out what the fix changes on ${list.length} propert${list.length === 1 ? 'y' : 'ies'}…</p>`;
  dlg.showModal();
  let r;
  try { r = await POST('/review-fix', { ruleId: rule.id, ids: list.map((p) => p.id), dryRun: true }); }
  catch (e) { dlg.innerHTML = `<h2>Fix</h2><p>${esc(e.message || String(e))}</p><div class="row" style="justify-content:flex-end"><button class="btn sub" id="rf-x">Close</button></div>`; dlg.querySelector('#rf-x').addEventListener('click', () => dlg.close()); return; }
  const rows = r.results || [];
  const usd = (v) => `$${money(Math.round(v))}`;
  const monthsTxt = (c) => c.months.map((x) => `<span class="rfm"><b>${esc(x.m)}</b> ${usd(x.before)} → ${usd(x.after)}</span>`).join(' ');
  const body = rows.map((x, k) => {
    if (x.skipped) return `<tr class="muted"><td></td><td><b>${esc(x.code)}</b></td><td colspan="3">${esc(x.skipped)}</td></tr>`;
    const main = (x.changes || []).find((c) => c.main);
    const others = (x.changes || []).filter((c) => !c.main);
    // already the default: the fix itself moves nothing, but saving recalculates a budget built on older formulas
    const already = !(x.changes || []).length && (x.recalcMain || []).length > 0;
    const none = !(x.changes || []).length && !already;
    return `<tr>
      <td><input type="checkbox" data-rfk="${k}" ${none ? '' : 'checked'} ${none ? 'disabled' : ''}></td>
      <td><b>${esc(x.code)}</b><div class="muted" style="font-size:11px">${esc(x.what)}</div></td>
      <td>${already ? `<span class="muted">Already the default — the budget was built on older formulas. Saving recalculates it, which moves ${esc(rule.gl)}:</span><div>${monthsTxt({ months: x.recalcMain })}</div><div class="muted" style="font-size:11px">${esc(rule.gl)} year ${usd(x.savedBefore)} → ${usd((x.recalcMain || []).reduce((a, m) => a + m.after - m.before, x.savedBefore))}</div>`
        : none ? '<span class="muted">nothing changes</span>' : main ? `${monthsTxt(main)}<div class="muted" style="font-size:11px">${esc(rule.gl)} year ${usd(main.before)} → ${usd(main.after)}</div>` : '<span class="muted">this line does not move</span>'}
        ${others.length ? `<div class="rfo">${others.slice(0, 4).map((c) => `<div><span class="muted">also ${esc(c.gl)} ${esc(c.name)}:</span> ${monthsTxt(c)}</div>`).join('')}${others.length > 4 ? `<div class="muted">+ ${others.length - 4} more line${others.length - 4 === 1 ? '' : 's'}</div>` : ''}</div>` : ''}</td>
      <td class="r">${usd(already ? x.noiSaved : x.noiBefore)} → ${usd(x.noiAfter)}</td>
      <td class="muted" style="font-size:11px">${x.stale ? `on older formulas: saving also recalculates ${x.stale} other line${x.stale === 1 ? '' : 's'}` : ''}</td>
    </tr>`;
  }).join('');
  dlg.innerHTML = `<h2>${esc(rule.gl)} ${esc(rule.label)}</h2>
    <p class="muted" style="font-size:12px; margin:0 0 8px">What the fix changes on each property, by month (the line itself, then anything it moves along with it). Untick a property to leave it out. Each one gets a save point first; hand-typed lines are left alone.</p>
    <div style="max-height:60vh; overflow:auto"><table class="rftbl"><tr><th></th><th>Property</th><th>Months that change</th><th class="r">NOI for the year</th><th></th></tr>${body}</table></div>
    <div class="row" style="justify-content:space-between; margin-top:10px">
      <span class="muted" id="rf-n"></span>
      <span><button class="btn sub" id="rf-x">Cancel</button> <button class="btn" id="rf-go">Apply</button></span>
    </div>`;
  const picked = () => [...dlg.querySelectorAll('input[data-rfk]:checked')].map((b) => rows[Number(b.dataset.rfk)]).filter(Boolean);
  const count = () => { const n = picked().length; dlg.querySelector('#rf-n').textContent = `${n} of ${rows.filter((x) => !x.skipped).length} ticked`; dlg.querySelector('#rf-go').textContent = `Apply to ${n}`; dlg.querySelector('#rf-go').disabled = !n; };
  dlg.querySelectorAll('input[data-rfk]').forEach((b) => b.addEventListener('change', count)); count();
  dlg.querySelector('#rf-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#rf-go').addEventListener('click', async () => {
    const ids = picked().map((x) => x.id);
    if (!ids.length) return;
    dlg.querySelector('#rf-go').disabled = true; dlg.querySelector('#rf-go').textContent = 'Applying…';
    await POST('/review-fix', { ruleId: rule.id, ids });
    dlg.close();
    if (done) done();
  });
}

/* ---- before a Yardi export: say what is unfinished ---- */
function exportIssues(bv) {
  const issues = [];
  if (staleShown(bv)) issues.push('It was calculated on older formulas (Recalc first).');
  if ((bv.lines || []).some((l) => l.driver && l.driver.draft)) issues.push('Wages use raise entries that are NOT finalized on the Payroll tab.');
  if (bv.annual && bv.guide) for (const it of bv.guide.items) if (it.must && (it.status === 'bad' || it.status === 'check')) issues.push(`Guidance — ${it.label}: ${it.value} (target ${it.target}).`);
  if (bv.annual) {
    const byGl = new Map((bv.lines || []).map((l) => [l.gl_code, l]));
    const int = sumM(((byGl.get('7300') || {}).months) || []);
    const prin = ['3080', '3090', '3091'].reduce((a, g) => a + sumM(((byGl.get(g) || {}).months) || []), 0);
    if (int && !prin) issues.push('Interest (7300) is budgeted but no mortgage principal (3080 / 3090) is: the Yardi upload will carry $0 principal. Type it on the principal rows if the loan amortizes.');
    const items = defaultsInUse(bv);
    const ack = (bv.budget.inputs || {}).defaultsAck || null;
    if (!ack) issues.push('The defaults in use have not been reviewed.');
    else if (ack.hash !== defaultsHash(items)) issues.push('The defaults in use changed after they were reviewed.');
    for (const x of items) if (x.warn && (x.key === 'fee' || x.key === 'sp' || x.key === 'startup' || x.key.startsWith('req'))) issues.push(`${x.label}: ${x.warn}.`);
  }
  return issues;
}
function okToExport(bv) {
  const issues = exportIssues(bv);
  return !issues.length || confirm(`Before this goes to Yardi:\n\n• ${issues.join('\n• ')}\n\nExport anyway?`);
}

/* ANNUAL tie card: growth targets per subtotal vs the reference. Nothing
   derives from an underwriting — each row shows the implied growth, takes a
   target %, and "tie" shifts that subtotal's growth factors to land there. */
/* the guidance checks that have no row in the tie card (Troy 2026-11-11: guidance goes WHERE THE
   TARGETS ARE, not in a separate pane) — one line each, only the ones that are off or worth seeing */
/* guidance direction (Troy 2026-11-12, the 2027 memo): income targets are floors, expense targets ceilings */
const GUIDE_EPS = 0.0005;   // rounding only: a line that shows as the target counts as on it (mirrors shared/annual.ts)
const GUIDE_INCOME_KEYS = new Set(['rental', 'income', 'egi', '1', 'ngpr', '4', '5', 'oth', 'noi']);
// expense / payroll CEILINGS (the memo's top of range; Settings -> Budget guidance), never under the target number
const expenseCeil = (G) => Math.max(G.expensePct, G.expenseMax ?? G.expensePct);
const payrollCeil = (G) => Math.max(G.payrollPct, G.payrollMax ?? G.payrollPct);
function guideNotesHtml(bv) {
  const g = bv.guide; if (!g) return '';
  const own = new Set(['noi', 'income', 'expense', 'rental', 'tax', 'payroll']);   // shown on their rows
  const icon = { ok: '<span class="gd ok">✓</span>', check: '<span class="gd check">!</span>', bad: '<span class="gd bad">✕</span>', info: '<span class="gd info">·</span>' };
  const items = g.items.filter((it) => !own.has(it.key));
  const q = g.quarters || [];
  return `<div class="gnotes">${items.map((it) => `<div class="gn ${it.status}" title="target ${esc(it.target)}">${icon[it.status] || ''} ${esc(it.label)}: <b>${esc(it.value)}</b> <span class="muted">(${esc(it.target)})</span></div>`).join('')}
    ${q.length === 4 ? `<div class="gn info" title="Rental income by quarter: Q1 should be aggressive; keep Q3 / Q4 achievable (no hockey stick)">${icon.info} Rental income Q1–Q4: ${q.map((v) => money(v)).join(' · ')}${g.q4VsQ1 != null ? ` <span class="muted">(Q4 ${g.q4VsQ1 > 0 ? '+' : ''}${(g.q4VsQ1 * 100).toFixed(1)}% vs Q1)</span>` : ''}</div>` : ''}
  </div>`;
}
/* the guidance numbers for the EMPTY target boxes (mirrors GT in tieGrowthHtml) */
function guidanceFill(bv) {
  const G = bv.guidance, inp = bv.budget.inputs || {};
  if (!G || bv.refKey === 'budget' || bv.refKey === 'uw') return {};
  const gt = inp.growthTargets || {};
  const byP = Object.fromEntries((bv.tieout.rows || []).map((r) => [r.pcode, r]));
  const refByGl = ((bv.refs || []).find((r) => r.key === 'actual') || {}).byGl || {};
  const r6 = (byP['6'] || {}).uw || 0, units = Number(inp.units) || 0;
  const insRate = Math.max(G.insurancePerUnit, Number(bv.uwInsurance) || 0);   // a site's UW rate is never lowered
  const insT = r6 && units ? ((insRate * units) + (r6 - (refByGl['6108'] || 0))) / r6 - 1 : null;
  const GT = { rental: G.incomePct, income: G.incomePct, '4': G.incomePct, '5': G.incomePct, ...(insT != null ? { '6': insT } : {}), '8': G.reTaxPct, '10': G.payrollPct, '9': G.expensePct, '11': G.expensePct, '12': G.expensePct, '13': G.expensePct, '14': G.expensePct, opex: G.expensePct };
  const out = {};
  for (const [k, v] of Object.entries(GT)) if (gt[k] == null && (['rental', 'income', 'opex'].includes(k) || byP[k])) out[k] = Math.round(v * 100000) / 100000;
  return out;
}
function tieGrowthHtml(bv) {
  const inp = bv.budget.inputs || {};
  const refLabel = bv.refLabel || 'T12';
  const t = bv.tieout;
  const refKey = bv.refKey === 'budget' || bv.refKey === 'uw' ? bv.refKey : 'actual';
  const refByGl = ((bv.refs || []).find((r) => r.key === refKey) || {}).byGl || {};
  const SHORT = {
    '1': 'Gross Potential Rent', loss: 'Loss to Lease', '2': 'Concessions', '3': 'Vacancy, Delinq & Other Loss',
    '4': 'Utility Income', '5': 'Other Income', '6': 'Insurance', '7': 'Mgmt Fee', '8': 'RE & PP Taxes',
    '9': 'Admin & Acct', '10': 'Payroll', '11': 'Marketing', '12': 'Utilities', '13': 'R&M', '14': 'Rehab / Reserves',
  };
  const byP = Object.fromEntries(t.rows.map((r) => [r.pcode, r]));
  const t3 = bv.y1Plan && bv.y1Plan.on ? null : ((bv.refs || []).find((r) => r.key === 'ann3') || {}).cat || null;   // not for a new acquisition
  // TIE BASIS (Troy 2026-11-12: "Need an option of which to tie to, T3 or T12. It can be a toggle"): on T3 the
  // Target column is growth over the T3 annualized, with its own saved targets (growthTargetsT3). Guidance is
  // growth over the October T12, so on T3 the boxes carry no guidance numbers (the Δ% T12 colours stay).
  const basisT3 = inp.tieBasis === 't3' && !!t3;
  const gt = (basisT3 ? inp.growthTargetsT3 : inp.growthTargets) || {};
  const agg =(ps, label) => {
    const budget = ps.reduce((a, p) => a + ((byP[p] || {}).budget || 0), 0);
    const uw = ps.reduce((a, p) => a + ((byP[p] || {}).uw || 0), 0);
    return { pcode: label, label, budget, uw, t3: t3 ? ps.reduce((a, p) => a + (t3.y1[p] || 0), 0) : null };
  };
  // T3 annualized (last 3 actual months × 4) beside the reference — display only, ties still use the reference
  const t3ref = (bv.refs || []).find((r) => r.key === 'ann3');
  const t3Of = (r) => (r.t3 !== undefined ? r.t3 : t3 ? (t3.y1[r.pcode] || 0) : null);
  const t3Cell = (r) => {
    if (!t3) return '';
    const v = t3Of(r);
    const g = v ? (r.budget - v) / v : null;
    return `<td class="t3" title="T3 annualized (${esc(t3ref.period)}) — budget is ${g == null ? '—' : `${g > 0 ? '+' : ''}${(g * 100).toFixed(1)}%`} vs it (Δ ${money(r.budget - (v || 0))})">${money(v)}</td>`;
  };
  // Δ% over the T3 annualized (Troy 2026-11-12: "Add column to comparison pane for delta over T3"): growth of the
  // signed T3, like the Δ% beside it. Display only — guidance and ties stay on the T12.
  const t3DeltaCell = (r, cls = '') => {
    if (!t3) return '';
    const v = t3Of(r);
    const g = v ? (r.budget - v) / v : null;
    return `<td class="t3d ${cls}" title="Budget vs T3 annualized (${esc(t3ref.period)}): Δ ${money(r.budget - (v || 0))}">${fmtPct(g)}</td>`;
  };
  // growth of the SIGNED reference: a contra line shrinking 10% reads −10%, like its target
  const pctOf = (r) => (r.uw ? (r.budget - r.uw) / r.uw : null);
  const fmtPct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);
  // the exec team's guidance (Settings → Budget guidance) lives in the target column: an empty box
  // shows the guidance range, and Δ% is coloured against it until a target is typed. Guidance is
  // growth over the October T12, so it only applies while the card compares to the T12.
  const G = bv.guidance || null;
  const useG = !!(G && bv.guide && bv.refKey !== 'budget' && bv.refKey !== 'uw');
  // UW for the calendar year (a new acquisition, Troy 2026-11-12: "making sure targets align to UW"): every row's
  // number is 0% over UW. Income rows green at or above it, expense and loss rows at or below; an empty box ties to it.
  const useU = bv.refKey === 'uw';
  // the Year-1 plan is laid over every unlocked NOI line last, so a tie here could not move anything (the server
  // refuses too): no tie buttons while the plan runs the year
  // a new acquisition ties a category by scaling its plan lines (inputs.acqTie) — Troy 2026-11-13: "or tie any categories to UW"
  const canTie = true;
  const acqTie = acqRuns() ? (inp.acqTie || {}) : {};
  const p1 = (v) => +(v * 100).toFixed(2);
  // ONE number per row (Troy 2026-11-11): what an empty box would be filled with
  const tol = G ? (G.tolerance ?? 0.0025) : 0.0025;
  const insT = (() => {   // insurance: the $/unit rate as a % over the T12 category (other pcode-6 lines held)
    const r6 = (byP['6'] || {}).uw || 0, g6108 = refByGl['6108'] || 0, units = Number(inp.units) || 0;
    // the site's own UW insurance rate when above the guidance rate (Troy 2026-11-12: CWND / RRND carry elevated rates)
    const rate = G ? Math.max(G.insurancePerUnit, Number(bv.uwInsurance) || 0) : 0;
    return useG && r6 && units ? ((rate * units) + (r6 - g6108)) / r6 - 1 : null;
  })();
  const GT = useG ? {
    rental: G.incomePct, income: G.incomePct, '4': G.incomePct, '5': G.incomePct,
    ...(insT != null ? { '6': insT } : {}), '8': G.reTaxPct, '10': G.payrollPct,
    '9': G.expensePct, '11': G.expensePct, '12': G.expensePct, '13': G.expensePct, '14': G.expensePct,
    opex: G.expensePct,
  } : useU ? Object.fromEntries(['rental', 'income', '1', '2', '3', '4', '5', '6', '8', '9', '10', '11', '12', '13', '14', 'opex'].map((k) => [k, 0])) : {};
  // DIRECTION (Troy 2026-11-12, the 2027 memo): an income number is a floor (above it = green), an expense
  // number a ceiling (below it = green). GUIDE_EPS only absorbs rounding.
  const ceilOf = (k, v) => (!useG ? v : k === '10' ? payrollCeil(G) : ['9', '11', '12', '13', '14', 'opex'].includes(k) ? expenseCeil(G) : v);
  const GR = useG || useU ? Object.fromEntries(Object.entries(GT).map(([k, v]) => [k, GUIDE_INCOME_KEYS.has(k) ? [v - GUIDE_EPS, null] : [null, ceilOf(k, v) + GUIDE_EPS]])) : {};
  if (useG) GR.noi = [G.noiPct, null];
  if (useU) GR.noi = [-GUIDE_EPS, null];
  const gText = (k) => (k === 'noi' && useG ? `≥${p1(G.noiPct)}` : k === 'noi' && useU ? '≥0' : GT[k] != null ? `${p1(GT[k])}` : '');
  const gWhy = { income: 'total income', rental: 'rental income, as total income', opex: 'total expenses', noi: 'NOI (most important) — at least', '4': 'as total income', '5': 'as total income', '6': `insurance at $${G ? G.insurancePerUnit : 275}/unit`, '8': 'RE taxes: over actuals unless documented', '10': 'payroll on performing sites, lower where NOI growth is low', '9': 'as total expenses', '11': 'as total expenses', '12': 'as total expenses', '13': 'as total expenses', '14': 'as total expenses' };
  const fillable = basisT3 || !useG ? [] : Object.keys(GT).filter((k) => gt[k] == null && byKeyExists(k));
  const basisName = basisT3 ? 'T3 annualized' : refLabel;
  function byKeyExists(k) { return ['rental', 'income', 'opex'].includes(k) || !!byP[k]; }
  // key: a pcode, 'opex' or 'noi' → takes a target; null → display only
  // rows with no number of their own get the DERIVED guidance the Summary tab uses (sumGuide): GPR / net GPR /
  // other + utility at the income floor, loss to lease / concessions / vacancy no bigger a share of GPR, the fee no
  // faster than income (Troy 2026-11-12: "If there is not a direct category number, you should easily be able to derive one")
  const cardR = { cat: { '1': byP['1'] ? { ref: byP['1'].uw, bud: byP['1'].budget } : null, egi: { ref: t.egi.uw, bud: t.egi.budget } } };
  const row = (r, key, cls, dk) => {
    const g = pctOf(r);
    const v3 = t3 ? t3Of(r) : null;
    const g3 = v3 ? (r.budget - v3) / v3 : null;
    const gB = basisT3 ? g3 : g;   // growth on the basis the target is typed on
    const tgt = key != null && gt[key] != null ? gt[key] : null;
    const off = tgt != null && gB != null ? Math.abs(gB - tgt) : null;
    const offCls = off != null ? (off < 0.0015 ? 'good' : off > 0.01 ? 'bad' : '') : null;
    const gr = key != null ? GR[key] : null;
    const dg = useG && !gr ? sumGuide(G, dk || key, { ref: r.uw, bud: r.budget }, cardR) : null;
    const gIn = gr && g != null ? (gr[0] == null || g >= gr[0] - 1e-9) && (gr[1] == null || g <= gr[1] + 1e-9) : dg ? dg.ok : null;
    // a typed target colours the Δ% of its own basis; the Δ% T12 otherwise shows the guidance
    const vcls = !basisT3 && offCls != null ? offCls : gIn == null ? '' : gIn ? 'good' : 'bad';
    const v3cls = basisT3 && offCls != null ? offCls : '';
    const gBox = gr && !basisT3;   // the guidance number sits in an empty box only on the T12 basis
    const ph = gBox ? gText(key) : '%';
    const tip = `Growth target vs ${basisName} (%)${gBox ? (useU ? ` — empty = 0%, on the underwriting; type a number to use your own` : ` — exec-team guidance ${gText(key)}% (${gWhy[key]}); type a number to use your own`) : ''}`;
    // tie works off the typed target, or — with the box empty — the guidance number already in it (Troy 2026-11-11:
    // "why do I need to enter a target when we already have targets"). Offered only when the row is outside it.
    // NOI guidance is a floor (≥), not a point, so NOI still ties only to a typed number.
    const gPt = !basisT3 && key != null && tgt == null && GT[key] != null && gIn === false ? GT[key] : null;
    const tieTo = !canTie ? null : tgt != null ? (off == null || off >= 0.0015 ? tgt : null) : gPt;
    const tieBtn = (tieTo != null ? `<button class="rb" data-tie="${key}" data-pct="${tieTo}" title="${acqRuns() ? `Scale this subtotal's plan lines so it lands at ${esc(basisName)} ${fmtPct(tieTo)}${tgt == null ? ' (on UW)' : ''}. Lines off the plan, contracts and locked lines are not moved.` : `Shift this subtotal's growth factors so it lands at ${esc(basisName)} ${fmtPct(tieTo)}${tgt == null ? (useU ? ' (on UW)' : ' (the guidance)') : ''}`}">tie</button>` : '')
      + (key != null && acqTie[key] != null ? `<button class="rb" data-untie="${key}" title="Tied: this category's plan lines are scaled ×${Number(acqTie[key]).toFixed(4)}. Untie puts them back on the plan level.">untie</button>` : '');
    const ub = uwBasisParts(bv, dk || key, r, { uwRef: useU, gpr: (byP['1'] || {}).budget || 0, egi: t.egi.budget || 0 });
    // the share of GPR in each column on the contra rows (Kara 2026-11-23: "% of Net GPR for budget compared to T12 and 2026 budget")
    const gp = ['loss', '2', '3'].includes(r.pcode) && byP['1'] ? { ref: byP['1'].uw ? Math.abs(r.uw) / Math.abs(byP['1'].uw) : null, bud: byP['1'].budget ? Math.abs(r.budget) / Math.abs(byP['1'].budget) : null } : null;
    const gpSub = (v) => (gp && v != null ? `<span class="sumsub" title="% of GPR in this column">${(v * 100).toFixed(2)}%</span>` : '');
    return `<tr class="${cls || ''}"><td title="${esc(r.label)}">${esc(SHORT[r.pcode] || r.label)}${ub.label}</td>
      <td>${money(r.uw)}${gpSub(gp && gp.ref)}</td>${t3Cell(r)}<td>${money(r.budget)}${gpSub(gp && gp.bud)}</td>
      <td class="var ${vcls}" title="Δ ${money(r.budget - r.uw)} vs ${esc(refLabel)}${dg ? ` · guidance: ${esc(dg.text)}` : ''}">${fmtPct(g)}</td>${t3DeltaCell(r, v3cls)}${ub.cell}
      <td class="tgt">${key != null ? `<input data-gt="${key}" value="${tgt != null ? (tgt * 100).toFixed(1) : ''}" placeholder="${esc(ph)}" class="${gBox ? 'gph' : ''}" style="width:${gr ? 58 : 48}px; font-size:11px; text-align:right" title="${esc(tip)}">` : ''}${tieBtn}</td></tr>`;
  };
  const cat = (p) => (byP[p] ? row(byP[p], p) : '');
  const nTargets = Object.keys(gt).filter((k) => gt[k] != null).length;
  const refShort = bv.refKey === 'budget' ? 'CY bud' : bv.refKey === 'uw' ? 'UW' : 'T12';
  return `<div class="tiewrap"><table${t3 ? ' class="t3"' : ''}>
    <tr><th>Subtotal</th><th title="${esc(refLabel)}">${refShort}</th>${t3 ? `<th title="T3 annualized — ${esc(t3ref.period)}">T3 ann</th>` : ''}<th>Budget</th><th title="Budget vs ${esc(refLabel)}">Δ%${t3 ? ` ${refShort}` : ''}</th>${t3 ? `<th title="Budget vs T3 annualized — ${esc(t3ref.period)}">Δ% T3</th>` : ''}${bv.uwBasis && bv.uwBasis.posted ? `<th title="${esc(bv.uwBasis.postedLabel)}, annualized — red where it runs worse than the UW target">Posted</th>` : ''}<th title="Growth target over the ${esc(basisName)}">Target${t3 ? ` vs ${basisT3 ? 'T3' : refShort}` : ''}</th></tr>
    ${cat('1')}${byP.loss ? row(byP.loss, null, '', 'loss') : ''}
    ${row(agg(['1', 'loss'], 'Net Gross Potential Rent'), null, 'sub', 'ngpr')}
    ${cat('2')}${cat('3')}
    ${row(agg(['1', 'loss', '2', '3'], 'Total Rental Income'), 'rental', 'sub')}
    ${cat('4')}${cat('5')}
    ${row(agg(['4', '5'], 'Total Other + Utility Inc'), null, 'sub', 'oth')}
    ${row({ ...t.egi, label: 'Total Income (EGI)', t3: t3 ? t3.egi : null }, 'income', 'big')}
    ${['6', '7', '8', '9', '10', '11', '12', '13', '14'].map((p) => (p === '7' ? (byP[p] ? row(byP[p], null, '', '7') : '') : cat(p))).join('')}
    ${row({ ...t.toe, label: 'Total OpEx', t3: t3 ? t3.toe : null }, 'opex', 'big')}
    ${row({ ...t.noi, label: 'NOI', t3: t3 ? t3.noi : null }, 'noi', 'big')}
  </table></div>
  ${useG || (useU && bv.guide && bv.guide.kind === 'uw') ? guideNotesHtml(bv) : ''}
  <div class="row" style="margin-top:6px; justify-content:space-between; align-items:center">
    ${t3 ? `<span class="tbasis" title="What the Target column ties to. ${esc(refShort)}: growth over the ${esc(refLabel)} (the guidance numbers sit in the empty boxes). T3: growth over the last three actual months × 4 (${esc(t3ref.period)}); its targets are kept separately, so switching never changes the other basis's numbers.">Tie to <button data-tbasis="t12" class="${basisT3 ? '' : 'on'}">${esc(refShort)}</button><button data-tbasis="t3" class="${basisT3 ? 'on' : ''}">T3</button></span>` : ''}
    <span class="muted" style="font-size:11px">Δ% = budget vs ${esc(refLabel)}.${basisT3 ? ' <b>Targets are growth over the T3 annualized</b>: a typed target colours the Δ% T3; Δ% T12 keeps the guidance colours.' : ''}${useU && !basisT3 ? ` Δ% is the budget against UW for ${esc(String(bv.budget.year))} (the Year-1 plan, then the UW Year-2 trend): green on or above it for income and NOI, on or under it for expenses and losses; an empty box ties to 0%, on the underwriting. The memo's guidance is growth over the T12 — pick Trailing-12 actuals to see it.` : ''}${useG && !basisT3 ? ` Grey number in an empty box = the guidance; Δ% is green at or above it on income rows, at or below it on expense rows (NOI at least ${p1(G.noiPct)}%), red the wrong side. <b>fill blank</b> puts those numbers in the empty boxes.` : ''} <b>tie</b> lands a row on its target — the number you typed${basisT3 ? '' : ', or the guidance when the box is empty'}.</span>
    ${fillable.length ? `<button class="rb" id="fill-targets" title="Put the guidance number in every EMPTY target box (${fillable.length}): income lines ${p1(G.incomePct)}%, expense categories ${p1(G.expensePct)}%, RE taxes ${p1(G.reTaxPct)}%, payroll ${p1(G.payrollPct)}%, insurance at $${G.insurancePerUnit}/unit. Typed boxes and NOI are left alone. Nothing ties until you press tie.">fill ${fillable.length} blank</button>` : ''}
    ${nTargets && canTie ? `<button class="rb" id="tie-all" title="Apply every target that is set — categories first, then rental income / total income (they move GPR), then OpEx, then NOI">tie all (${nTargets})</button>` : ''}
  </div>
  <p class="muted" style="font-size:11px"><b>Nothing derives from an underwriting.</b> “tie” shifts the trailing-12 × factor lines of that subtotal by one uniform number of points (MROUNDs kept), so the subtotal grows by the target; GPR solves its monthly %; concessions &amp; rental loss scale their % of GPR; loss to lease is set under Assumptions; mgmt fee follows income; <b>Total Rental Income / Total Income</b> move the lever you pick — vacancy % or GPR (other income is held; a target the lever cannot reach is refused, nothing changes); a subtotal with no factor lines left (all overridden) rebalances proportionally. OpEx / NOI targets spread across every expense category but the fee.</p>`;
}

/* UW basis vs actuals on the compare card (Troy 2026-11-12, the 06.30.2026 UW books): under each category, how the
   UW built it ("UW $1,900/u → +3%", "3.25% GPR", "3% EGI → 4% EGI", "Ryan est. → +5.4%"), and a "Posted" column =
   what has posted since closing, annualized, coloured against the UW target on that row (expense above it / income
   below it by more than 2% = red). The hover shows the same measure for UW, budget and posted ($/unit, % of GPR,
   % of EGI). Only for a new acquisition's budgets with a UW basis on file (bv.uwBasis). */
const UWB_SUM = { ngpr: ['1', 'loss'], rental: ['1', 'loss', '2', '3'], oth: ['4', '5'], income: ['1', 'loss', '2', '3', '4', '5'], opex: ['6', '7', '8', '9', '10', '11', '12', '13', '14'] };
function uwBasisParts(bv, key, r, opts = {}) {
  const U = bv.uwBasis;
  if (!U || !key) return { label: '', cell: U && U.posted ? '<td class="muted">—</td>' : '' };
  const B = (U.basis || {})[key];
  const p1 = (v) => `${+(v * 100).toFixed(2)}%`;
  const fmt = (b, y2) => !b ? '' : b.kind === 'estimate' ? 'Ryan est.' : b.kind === 'perUnit' ? `$${money(b.value)}/u` : b.kind === 'pctGpr' ? `${p1(b.value)} GPR` : b.kind === 'pctEgi' ? `${p1(b.value)} EGI` : `${b.value >= 0 ? '+' : ''}${p1(b.value)}${y2 ? '' : ' on T12'}`;
  const y1t = B ? fmt(B.y1, false) : '', y2t = B && U.yearSplit && U.yearSplit.y1 < 12 ? fmt(B.y2, true) : '';
  // blended for the budget year by the months in each UW year (Troy 2026-11-16: "Targets should be blended based on how many months covered")
  const n1 = U.yearSplit ? U.yearSplit.y1 : 12;
  const bl = B && B.y1 && B.y2 && y2t && B.y1.kind === B.y2.kind && ['pctGpr', 'pctEgi', 'perUnit'].includes(B.y1.kind) ? (n1 * B.y1.value + (12 - n1) * B.y2.value) / 12 : null;
  const blT = bl == null ? '' : B.y1.kind === 'perUnit' ? `$${money(bl)}/u` : `${p1(bl)} ${B.y1.kind === 'pctGpr' ? 'GPR' : 'EGI'}`;
  const label = y1t || y2t ? `<div class="uwb" title="How the UW built this category${y2t ? `: Year 1, then Year 2${blT ? `; this budget year = ${n1}/12 of Year 1 + ${12 - n1}/12 of Year 2 = ${blT}` : ''}` : ''}${B && B.t12 ? ` · seller T12 ${money(B.t12)}` : ''}">UW ${esc(y1t)}${y2t ? ` → ${esc(y2t)}` : ''}${blT ? ` · ${esc(blT)} for ${S.bv && S.bv.budget ? S.bv.budget.year : 'the year'}` : ''}</div>` : '';
  if (!U.posted) return { label, cell: '' };
  if (opts.noPosted) return { label, cell: '<td class="muted">—</td>' };
  // posted, annualized, for a category or a subtotal; NOI = income less expenses
  const P = U.posted;
  const sumOf = (ps) => ps.reduce((a, p) => a + (P[p] || 0), 0);
  const posted = key === 'noi' ? sumOf(UWB_SUM.income) - sumOf(UWB_SUM.opex) : UWB_SUM[key] ? sumOf(UWB_SUM[key]) : (P[key] ?? null);
  if (posted == null || (!posted && !r.uw)) return { label, cell: '<td class="muted">—</td>' };
  const expense = ['6', '7', '8', '9', '10', '11', '12', '13', '14', 'opex'].includes(key);
  const ref = r.uw || 0, uwRef = !!opts.uwRef;
  const off = ref ? (posted - ref) / Math.abs(ref) : null;
  // signed like the rows: income above / expense below / a loss less negative = better
  const worse = off == null || !uwRef ? null : expense ? off > 0.02 : off < -0.02;
  // the UW's own measure for the hover: $/unit, % of GPR, % of EGI
  const units = U.units || 0, gprB = opts.gpr || 0, egiB = opts.egi || 0, gprP = P['1'] || 0, egiP = sumOf(UWB_SUM.income);
  const meas = (v, gpr, egi) => !B || !B.y1 ? '' : B.y1.kind === 'perUnit' && units ? `$${money(Math.abs(v) / units)}/u` : B.y1.kind === 'pctGpr' && gpr ? p1(Math.abs(v) / gpr) + ' GPR' : B.y1.kind === 'pctEgi' && egi ? p1(v / egi) + ' EGI' : '';
  const tip = `Posted, annualized: ${U.postedLabel} × ${+(12 / (U.postedMonths || 12)).toFixed(2)} = ${money(posted)}${meas(posted, gprP, egiP) ? ` (${meas(posted, gprP, egiP)})` : ''}`
    + `\nBudget: ${money(r.budget)}${meas(r.budget, gprB, egiB) ? ` (${meas(r.budget, gprB, egiB)})` : ''}`
    + `\n${uwRef ? 'UW target' : 'Reference'}: ${money(ref)}${y1t ? ` — UW built it as ${y1t}${y2t ? `, then ${y2t}` : ''}` : ''}`
    + (off != null ? `\nPosted run-rate is ${off >= 0 ? '+' : ''}${(off * 100).toFixed(1)}% vs ${uwRef ? 'UW' : 'the reference'}` : '')
    + (U.postedMonths < 3 ? `\nOnly ${U.postedMonths} month${U.postedMonths === 1 ? '' : 's'} posted: read with care` : '');
  return { label, cell: `<td class="posted ${worse == null ? '' : worse ? 'bad' : 'good'}" title="${esc(tip)}">${money(posted)}</td>` };
}
function tieHtml(bv) {
  if (!bv.uw) return bv.annual ? '<p class="muted">No statement linked — upload the Yardi budget template (or a 12 Month Statement) and point this budget at it under Data sources.</p>' : '<p class="muted">No UW snapshot linked — tie-out unavailable.</p>';
  if (bv.annual) return tieGrowthHtml(bv);
  const refLabel = bv.refLabel || 'UW Y1';
  const t = bv.tieout;
  const rebalanceable = new Set(['loss', '2', '3', '4', '5', '6', '8', '9', '10', '11', '12', '13', '14']);
  const basisable = new Set(['4', '5', '6', '8', '9', '10', '11', '12', '13', '14']);
  const catBasis = (bv.budget.inputs || {}).catBasis || {};
  const canPerUnit = !!bv.compUnits;
  const SHORT = {
    '1': 'Gross Potential Rent', loss: 'Loss to Lease', '2': 'Concessions', '3': 'Delinq & Other Loss',
    '4': 'Utility Income', '5': 'Other Income', '6': 'Insurance', '7': 'Mgmt Fee', '8': 'RE & PP Taxes',
    '9': 'Admin & Acct', '10': 'Payroll', '11': 'Marketing', '12': 'Utilities', '13': 'R&M', '14': 'Rehab / Reserves',
    'Effective Gross Income': 'Total Income (EGI)', 'Total Operating Expenses': 'Total OpEx', 'Net Operating Income': 'NOI',
  };
  const row = (r, big) => {
    const cls = Math.abs(r.variance) < 1 ? 'good' : (Math.abs(r.variance) / (Math.abs(r.uw) || 1) > 0.02 ? 'bad' : '');
    const basis = catBasis[r.pcode] === 'perUnit' ? 'perUnit' : 'uw';
    const basisCtl = !big && basisable.has(r.pcode) && canPerUnit
      ? `<button class="rb basis" data-b="${r.pcode}" title="Level basis — click to switch">${basis === 'perUnit' ? '$/unit' : 'UW'}</button>` : '';
    const isNoi = r.label === 'Net Operating Income';
    const noiCtl = isNoi && Math.abs(r.variance) >= 1 ? `<button class="rb" data-noi="1" title="Scale the flex categories (admin, marketing, R&M, rehab) so NOI equals ${esc(refLabel)} exactly">tie NOI</button>` : '';
    const isEgi = r.label === 'Effective Gross Income';
    const egiCtl = isEgi && Math.abs(r.variance) >= 1 ? `<button class="rb" data-egi="1" title="Adjust loss-to-lease so Total Income equals ${esc(refLabel)} exactly (GPR stays on the UAD)">tie income</button>` : '';
    // UW basis vs actuals: the subtotal / category this row is (the Vacancy split shows category 3's basis only)
    const KEYOF = { 'Effective Gross Income': 'income', 'Total Operating Expenses': 'opex', 'Net Operating Income': 'noi', 'Net Gross Potential Rent': 'ngpr', 'Total Rental Income': 'rental', 'Total Other + Utility Inc': 'oth' };
    const bk = KEYOF[r.label] || (r.pcode === 'Vacancy' ? '3' : r.label === 'Delinquency & Other Loss' ? null : r.pcode);
    const ub = uwBasisParts(bv, bk, r, { uwRef: true, noPosted: r.pcode === 'Vacancy', gpr: (byP['1'] || {}).budget || 0, egi: t.egi.budget || 0 });
    return `<tr class="${big ? 'big' : ''}"><td title="${esc(r.label)}">${esc(SHORT[big ? r.label : r.pcode] || r.label)}${ub.label}</td>
      <td>${money(r.budget)}</td><td>${money(r.uw)}</td>
      <td class="var ${cls}">${money(r.variance)}</td>${ub.cell}
      <td>${noiCtl}${egiCtl}${basisCtl}${!big && rebalanceable.has(r.pcode) && Math.abs(r.variance) >= 1 ? `<button class="rb" data-p="${r.pcode}">tie</button>` : ''}</td></tr>`;
  };
  const INCOME = new Set(['1', 'loss', '2', '3', '4', '5']);
  const byP = Object.fromEntries(t.rows.map((r) => [r.pcode, r]));
  // UW-native subtotals: aggregate the category rows so they compare 1:1 with
  // the UW's own subtotal lines (e.g. Total Rental Income)
  const agg = (ps, label) => {
    const budget = ps.reduce((a, p) => a + ((byP[p] || {}).budget || 0), 0);
    const uw = ps.reduce((a, p) => a + ((byP[p] || {}).uw || 0), 0);
    return { pcode: label, label, budget, uw, variance: budget - uw, pct: uw ? (budget - uw) / Math.abs(uw) : null };
  };
  const gprRows = ['1', 'loss'].map((p) => byP[p]).filter(Boolean);
  // split cat 3 for display: Vacancy (5031) vs Delinquency & other rental loss.
  // UW-side split uses the UW's vacancy % assumption × UW GPR.
  const vacLine = bv.lines.find((l) => l.gl_code === '5031');
  const vacBudget = vacLine ? sumM(vacLine.months) : 0;
  const cat3 = byP['3'] || { budget: 0, uw: 0 };
  const uwVac = bv.uw ? -Math.abs((Number(bv.uw.assumptions?.vacancyPct) || 0) * (bv.uw.y1['1'] || 0)) : 0;
  const vacRow = { pcode: 'Vacancy', label: 'Vacancy', budget: vacBudget, uw: uwVac, variance: vacBudget - uwVac, pct: uwVac ? (vacBudget - uwVac) / Math.abs(uwVac) : null };
  const badRow = { pcode: '3', label: 'Delinquency & Other Loss', budget: cat3.budget - vacBudget, uw: cat3.uw - uwVac, variance: (cat3.budget - vacBudget) - (cat3.uw - uwVac), pct: null };
  const lossRows = [byP['2'], vacRow, badRow].filter(Boolean);
  const otherRows = ['4', '5'].map((p) => byP[p]).filter(Boolean);
  const expenseRows = t.rows.filter((r) => !INCOME.has(r.pcode));
  const subRow = (r) => row(r, false).replace('<tr class="">', '<tr class="sub">');
  return `<table>
    <tr><th>Category</th><th>Budget</th><th>${esc(refLabel)}</th><th>Δ</th>${bv.uwBasis && bv.uwBasis.posted ? `<th title="${esc(bv.uwBasis.postedLabel)}, annualized — red where it runs worse than the UW">Posted</th>` : ''}<th></th></tr>
    ${gprRows.map((r) => row(r, false)).join('')}
    ${subRow(agg(['1', 'loss'], 'Net Gross Potential Rent'))}
    ${lossRows.map((r) => row(r, false)).join('')}
    ${subRow(agg(['1', 'loss', '2', '3'], 'Total Rental Income'))}
    ${otherRows.map((r) => row(r, false)).join('')}
    ${subRow(agg(['4', '5'], 'Total Other + Utility Inc'))}
    ${row(t.egi, true)}
    ${expenseRows.map((r) => row(r, false)).join('')}
    ${row(t.toe, true)}${row(t.noi, true)}
  </table>
  ${bv.annual
    ? `<p class="muted" style="font-size:11px"><b>Nothing ties automatically.</b> Every line follows the Yardi template rule (own trailing-12 × factor, October actual, corporate rate, debt schedule…) and this panel shows the Δ against <b>${esc(refLabel)}</b>. Category “tie” scales that category's non-overridden lines to match the reference total; “tie NOI” / “tie income” are explicit buttons. Switch the reference above to compare against the current-year budget or your own EGI/NOI targets.</p>`
    : `<p class="muted" style="font-size:11px"><b>NOI ties 100% to UW</b> — at generation and via “tie NOI”, the flex categories (admin, marketing, R&M, rehab) absorb the gap; other categories stay in line with their basis. Category “tie” scales that category's non-overridden lines to its own target. Basis buttons switch a category between <b>UW</b> and <b>Minot $/unit × units</b>. Payroll benefits/bonuses follow Minot ratios on the property's wage totals. GPR always anchors to the UAD.</p>`}`;
}

function inputsHtml(inp) {
  if (S.bv && S.bv.annual) return annualInputsHtml(inp);
  const g = inp.gpr || {};
  const l = inp.ltl || {};
  return `
    <h3>Income · Year 1 starts at the start month and runs 12 months</h3>
    <div class="row">
      <div class="fld"><label>Start month (GPR anchors here)</label><select id="in-start">${MONTHS.map((m, i) => `<option value="${i + 1}" ${inp.startMonth === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
      <div class="fld"><label>GPR base $/mo${S.bv && S.bv.rollMarket > 0 ? ' · UAD' : ''}</label><input id="in-gprbase" value="${g.baseMonthly ?? 0}" style="width:110px"${S.bv && S.bv.rollMarket > 0 ? ' readonly title="The linked UAD&#39;s market total. To use a different number for a month, hard-code that cell on the GPR row."' : ''}></div>
      <div class="fld"><label>GPR growth %/mo (1 or 12 vals)</label><input id="in-gprgrow" value="${show12(g.growthPct || [])}" style="width:130px"></div>
    </div>
    <h3>Loss to lease ${S.bv && S.bv.leaseCount ? `<span class="badge">${S.bv.leaseCount} leases on file</span>` : '<span class="badge">no lease detail — upload the UAD</span>'}</h3>
    <div class="row">
      <div class="fld"><label>Method</label><select id="in-ltlmode">
        <option value="leases" ${l.mode !== 'ramp' ? 'selected' : ''}>Lease burnoff (per turnover)</option>
        <option value="ramp" ${l.mode === 'ramp' ? 'selected' : ''}>Linear ramp</option>
      </select></div>
      <div class="fld"><label>Renewal rate %</label><input id="in-ltlrenew" value="${((l.renewalPct ?? 0.7) * 100).toFixed(0)}" style="width:70px" title="Share of expiring leases that renew. Largest-LTL leases renew first; GTL / low-LTL leases turn over."></div>
      <div class="fld"><label>Burnoff on renewal %</label><input id="in-ltlbr" value="${((l.burnoffRenew ?? 0.5) * 100).toFixed(0)}" style="width:70px" title="Share of a renewing lease's LTL captured at renewal"></div>
      <div class="fld"><label>Burnoff on move-in %</label><input id="in-ltlbn" value="${((l.burnoffNew ?? 1) * 100).toFixed(0)}" style="width:70px" title="Share of a turning lease's LTL captured on the new lease"></div>
    </div>
    <div class="row" style="margin-top:6px">
      <div class="fld"><label>Ramp: start $/mo (neg)</label><input id="in-ltlstart" value="${l.startMonthly ?? 0}" style="width:100px"></div>
      <div class="fld"><label>Ramp: target % of GPR</label><input id="in-ltlpct" value="${((l.targetPct || 0) * 100).toFixed(2)}" style="width:80px"></div>
      <div class="fld"><label>Ramp months</label><input id="in-ltlramp" value="${l.rampMonths ?? 12}" style="width:70px"></div>
    </div>
    <div class="row" style="margin-top:6px">
      <div class="fld"><label>Vacancy % (1 or 12 vals)</label><input id="in-vac" value="${show12(inp.vacancyPct || [])}" style="width:120px"></div>
      <div class="fld"><label>Concessions %</label><input id="in-conc" value="${((inp.concessionPct || 0) * 100).toFixed(2)}" style="width:80px"></div>
      <div class="fld"><label>Rental loss % (total)</label><input id="in-rloss" value="${((inp.rentalLossPct || 0) * 100).toFixed(2)}" style="width:80px"></div>
    </div>
    <h3>Utilities ${S.bv && S.bv.hasSellerUtil ? '<span class="badge">seller statement on file</span>' : '<span class="badge">no seller T12 utility lines — falls back to UW</span>'}</h3>
    <div class="row">
      <div class="fld"><label>Source</label><select id="in-utsrc">
        <option value="seller" ${(inp.utilities || {}).source !== 'uw' ? 'selected' : ''}>Seller statements (× growth)</option>
        <option value="uw" ${(inp.utilities || {}).source === 'uw' ? 'selected' : ''}>UW allocation</option>
      </select></div>
      <div class="fld"><label>Growth %</label><input id="in-utgrow" value="${(((inp.utilities || {}).growthPct ?? 0.03) * 100).toFixed(1)}" style="width:70px"></div>
      <div class="fld"><label>Recovery % of prior-month billing</label><input id="in-utrec" value="${(inp.utilities || {}).recoveryPct != null ? ((inp.utilities.recoveryPct) * 100).toFixed(1) : ''}" placeholder="auto (seller ratio)" style="width:150px" title="Utility income = this % of last month's utility expense. Blank = derived from the seller's actual income/expense ratio."></div>
    </div>
    <h3>Fees & financing</h3>
    <div class="row">
      <div class="fld"><label>Mgmt fee % of prior-month income</label><input id="in-mgmt" value="${((inp.mgmtPct || 0) * 100).toFixed(2)}" style="width:80px"></div>
      <div class="fld"><label>Units</label><input id="in-units" value="${inp.units ?? 0}" style="width:70px"></div>
      <div class="fld"><label>Loan $</label><input id="in-loan" value="${inp.loan ?? 0}" style="width:110px"></div>
      <div class="fld"><label>Rate %</label><input id="in-rate" value="${((inp.rate || 0) * 100).toFixed(2)}" style="width:70px"></div>
      <div class="fld"><label>Capital $ (CoC)</label><input id="in-cap" value="${inp.capital ?? 0}" style="width:110px"></div>
    </div>
    <h3>Ties to underwriting</h3>
    <div class="row">
      <label title="Adjust loss-to-lease so Total Income equals UW Year 1 EGI"><input type="checkbox" id="in-tieinc" ${inp.tieIncome !== false ? 'checked' : ''}> Tie income (via LTL)</label>
      <label title="Scale the flex categories (admin, marketing, R&M, rehab) so NOI equals UW Year 1 NOI"><input type="checkbox" id="in-tienoi" ${inp.tieNoi !== false ? 'checked' : ''}> Tie NOI (via flex cats)</label>
    </div>
    <h3>UW category targets ($/yr)</h3>
    <div class="row">
      ${['4', '5', '6', '8', '9', '10', '11', '12', '13', '14'].map((p) => `
        <div class="fld"><label>cat ${p}</label><input class="in-uwabs" data-p="${p}" value="${(inp.uwAbs || {})[p] ?? 0}" style="width:92px"></div>`).join('')}
    </div>`;
}

async function applyInputs(b, el) {
  if (S.bv && S.bv.annual) return applyAnnualInputs(b, el);
  const num = (id) => parseFloat(String(el.querySelector(id).value).replace(/,/g, '')) || 0;
  const uwAbs = {};
  el.querySelectorAll('.in-uwabs').forEach((x) => { uwAbs[x.dataset.p] = parseFloat(String(x.value).replace(/,/g, '')) || 0; });
  const inputs = {
    year: b.year,
    units: num('#in-units'),
    capital: num('#in-cap'),
    loan: num('#in-loan'),
    rate: num('#in-rate') / 100,
    startMonth: Number(el.querySelector('#in-start').value),
    gpr: { baseMonthly: num('#in-gprbase'), growthPct: parse12(el.querySelector('#in-gprgrow').value, Array(12).fill(0)) },
    ltl: {
      mode: el.querySelector('#in-ltlmode').value,
      renewalPct: num('#in-ltlrenew') / 100,
      burnoffRenew: num('#in-ltlbr') / 100,
      burnoffNew: num('#in-ltlbn') / 100,
      startMonthly: num('#in-ltlstart'), targetPct: num('#in-ltlpct') / 100, rampMonths: num('#in-ltlramp') || 12,
    },
    vacancyPct: parse12(el.querySelector('#in-vac').value, Array(12).fill(0.05)),
    concessionPct: num('#in-conc') / 100,
    rentalLossPct: num('#in-rloss') / 100,
    mgmtPct: num('#in-mgmt') / 100,
    tieIncome: el.querySelector('#in-tieinc').checked,
    tieNoi: el.querySelector('#in-tienoi').checked,
    utilities: {
      source: el.querySelector('#in-utsrc').value,
      growthPct: num('#in-utgrow') / 100,
      recoveryPct: String(el.querySelector('#in-utrec').value).trim() === '' ? null : num('#in-utrec') / 100,
    },
    uwAbs,
  };
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs });
  render();
}

/* WHERE THE T12 ENDS (Troy 2026-12-02: "the ability to regress back to Nov '25 for calculations, T12 basis, etc so that
   we can toggle where it is advantageous"): the latest posted month, or an earlier end whose whole window is on file.
   Pinning moves everything that reads the history — the T12 column, the last actual month, T3/T4 — and stays put when
   a later month is dropped in. */
function t12EndPickHtml(bv) {
  const tb = bv.t12Basis;
  if (!tb || !(tb.ends || []).length) return '';
  const cur = tb.through || '';
  const nextOf = (ym) => { const [y, m] = ym.split('-').map(Number); const k = y * 12 + m - 1 - 11; return `${MONTHS[((k % 12) + 12) % 12]} ${Math.floor(k / 12)}`; };
  return `<div class="fld" style="margin:0 0 6px">
      <label>T12 ends${tb.through ? ' <span class="badge" title="Pinned: a newer month on file does not move this budget">pinned</span>' : ''}</label>
      <select data-t12thru style="max-width:260px">
        ${tb.ends.map((e) => `<option value="${e.latest ? '' : esc(e.ym)}" ${(e.latest ? '' : e.ym) === cur ? 'selected' : ''}>${esc(e.latest ? `Latest — ${ymLabel(e.ym)}` : ymLabel(e.ym))} (from ${esc(nextOf(e.ym))})${e.missing ? ` · ${e.missing} mo not on file` : ''}</option>`).join('')}
      </select><div class="muted" style="font-size:10.5px; margin-top:2px">The whole basis — the trailing-12 every formula reads and every label, column, email and report shows; Latest follows each month dropped in.</div>
      ${tb.calc ? `<div class="warnflag" style="font-size:10.5px; margin-top:3px" title="${esc(`Lines still built on ${tb.calcPeriod || ymLabel(tb.calc)}; everything shown reads ${ymLabel(tb.used)}. Review them to move them, or pick an end above to rebuild every line on it.`)}">${(tb.onPrior || []).length} line${(tb.onPrior || []).length === 1 ? '' : 's'} on the T12 to ${esc(ymLabel(tb.calc))} · shown: ${esc(ymLabel(tb.used))}
        ${bv.t12Review ? ' · the T12 review is open above' : ' · <span class="link" data-t12rv>Review the lines ▸</span>'}</div>` : ''}
      ${tb.budgetFy ? `<div class="muted" style="font-size:10.5px; margin-top:2px">Budget compared against: ${esc(tb.budgetFy.label || `${tb.budgetFy.year} budget`)}${tb.budgetFy.found ? '' : ` <span class="warnflag">no ${tb.budgetFy.year} budget on file — drop it on the Data page</span>`}</div>` : ''}
    </div>`;
}

/* Data-sources panel: shows the workbook/upload each budget POINTS AT and
   re-points it (PUT relink + regenerate). Newer uploads never take effect
   until the budget points at them — this is where you fix that. */
function dataLinksHtml(bv) {
  const st = S.state, b = bv.budget;
  const own = (list) => list.filter((x) => !x.property_code || x.property_code === b.property_code);
  const stale = (list, cur) => cur && list.length && Number(list[0].id) !== Number(cur); // list is newest-first
  // annual: the template's own two statements are implied — only list them
  // separately when the budget points somewhere else (a Monarch export)
  const tpl = (st.templates || []).find((x) => Number(x.id) === Number(b.template_id));
  const stmtsFromTpl = tpl && Number(tpl.py_stmt_id) === Number(b.py_stmt_id) && Number(tpl.cy_budget_stmt_id) === Number(b.cy_budget_stmt_id);
  const LINKS = bv.annual ? [
    { key: 'templateId', cur: b.template_id, label: 'Yardi budget template', list: own(st.templates || []), name: (x) => `${x.label} (${x.budget_year})`,
      note: stmtsFromTpl ? `T12 actuals${tpl.actual_period ? ` ${tpl.actual_period}` : ''} and CY budget come from this template` : '' },
    ...(stmtsFromTpl ? [] : [
      { key: 'pyStmtId', cur: b.py_stmt_id, label: 'Trailing-12 actuals', list: own((st.stmtSnapshots || []).filter((x) => x.kind === 'actual')), name: (x) => `${x.period || ''} · ${x.label}` },
      { key: 'cyBudgetStmtId', cur: b.cy_budget_stmt_id, label: 'Current-year budget', list: own((st.stmtSnapshots || []).filter((x) => x.kind === 'budget')), name: (x) => `${x.period || ''} · ${x.label}` },
    ]),
    { key: 'rentSnapshotId', cur: b.rent_snapshot_id, label: 'UAD (GPR anchor, per-lease LTL, lease expirations)', list: own(st.rentSnapshots), name: (x) => `${x.as_of ? new Date(x.as_of).toLocaleDateString() : '#' + x.id} · ${x.units || '?'}u${x.report === 'uad' ? '' : ' · old rent roll'}` },
    { key: 'payrollModelId', cur: b.payroll_model_id, label: `Payroll model${b.payroll_model_id && !bv.payrollWages ? ' <span class="warnflag" title="The linked model has NO wages for this property">⚠ no wages for this property</span>' : ''}`, list: st.payrollModels || [], name: (x) => x.label },
  ] : [
    { key: 'uwSnapshotId', cur: b.uw_snapshot_id, label: 'UW book', list: own(st.uwSnapshots), name: (x) => x.label },
    { key: 'rentSnapshotId', cur: b.rent_snapshot_id, label: 'UAD', list: own(st.rentSnapshots), name: (x) => `${x.as_of ? new Date(x.as_of).toLocaleDateString() : '#' + x.id} · ${x.units || '?'}u${x.report === 'uad' ? '' : ' · old rent roll'}` },
    { key: 't12SnapshotId', cur: b.t12_snapshot_id, label: 'Seller T12', list: own(st.t12Snapshots || []), name: (x) => `${x.label} · ${x.period || ''}` },
    { key: 'compSetId', cur: b.comp_set_id, label: 'Comp set', list: st.compSets, name: (x) => x.name },
    { key: 'payrollModelId', cur: b.payroll_model_id, label: `Payroll model${b.payroll_model_id && !bv.payrollWages ? ' <span class="warnflag" title="The linked model has NO wages for this property — ✎ edit it on the Data page (add/fix this property\'s row)">⚠ no wages for this property</span>' : ''}`, list: st.payrollModels || [], name: (x) => x.label },
  ];
  return LINKS.map((L) => `
    <div class="fld" style="margin:0 0 6px">
      <label>${L.label}${stale(L.list, L.cur) ? ' <span class="warnflag" title="A newer upload exists — this budget still points at an older one">⚠ newer upload available</span>' : ''}</label>
      <select data-link="${L.key}" style="max-width:260px">
        <option value="">— none —</option>
        ${L.list.map((x) => `<option value="${x.id}" ${Number(L.cur) === Number(x.id) ? 'selected' : ''}>${esc(String(L.name(x) || '#' + x.id).slice(0, 44))}</option>`).join('')}
      </select>${L.note ? `<div class="muted" style="font-size:10.5px; margin-top:2px">${esc(L.note)}</div>` : ''}
    </div>`).join('') + (bv.annual ? t12EndPickHtml(bv) + '<p class="muted" style="font-size:10.5px; margin:4px 0 0">More files: Data page, or ⬆ in the New budget dialog.</p>' : '');
}

/* Non-accrual billing smell test: sellers that book bills as paid (no
   accruals) leave credits, missing months, and catch-up spikes in the
   monthly series — bad inputs for a budget line. Returns the issues found,
   or null when the series looks like clean monthly accruals. */
function billingSmell(months) {
  const nz = months.filter((v) => v);
  if (nz.length < 3) return null;
  const issues = [];
  if (nz.some((v) => v > 0) && nz.some((v) => v < 0)) issues.push('credit / negative month');
  const idx = months.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const gaps = months.slice(idx[0], idx[idx.length - 1] + 1).filter((v) => !v).length;
  if (gaps) issues.push(`${gaps} missing month${gaps > 1 ? 's' : ''} mid-stream`);
  const abs = nz.map(Math.abs).sort((a, b) => a - b);
  const med = abs[Math.floor(abs.length / 2)];
  if (med > 0 && abs[abs.length - 1] > 3 * med) issues.push(`${(abs[abs.length - 1] / med).toFixed(1)}× spike vs the median month`);
  // sawtooth: a big month right NEXT TO a tiny one is catch-up billing, not
  // seasonality — real seasonal series ramp gradually (gas's worst adjacent
  // step is ~1.7×). Two or more >2.5× whipsaws between adjacent months flag.
  let saw = 0;
  for (let i = 1; i < months.length; i++) {
    const a = Math.abs(months[i - 1]), b2 = Math.abs(months[i]);
    if (a && b2 && Math.max(a, b2) >= 300 && Math.max(a, b2) / Math.min(a, b2) > 2.5) saw++;
  }
  if (saw >= 2) issues.push(`sawtooth billing — ${saw} whipsaw month-to-month jumps`);
  return issues.length ? issues : null;
}
/* One-click missed-bill smoothing: repeated centered 1-2-1 passes pull each
   catch-up spike into its surrounding low months (a 3-month bill melts back
   over ~3 months) and soak up credit months. No wrap — month 0 and month 11
   are a real year boundary — reflective edges keep the annual total exact.
   Stops as soon as the series stops smelling like bad billing (max 12 passes). */
function smoothMonths(months, opt) {
  if (opt && opt.gl) return smoothGentle(months, opt);
  let m = months.slice();
  const total = Math.round(m.reduce((a, v) => a + v, 0) * 100) / 100;
  let passes = 0;
  while (passes < 12) {
    const nz = m.filter((v) => v);
    const abs = nz.map(Math.abs).sort((a, b) => a - b);
    const med = abs.length ? abs[Math.floor(abs.length / 2)] : 0;
    const mixed = nz.some((v) => v > 0) && nz.some((v) => v < 0);
    let saw = false;
    for (let i = 1; i < 12; i++) {
      const a = Math.abs(m[i - 1]), b2 = Math.abs(m[i]);
      if (a && b2 && Math.max(a, b2) >= 300 && Math.max(a, b2) / Math.min(a, b2) > 2) saw = true;
    }
    const spiky = med > 0 && abs[abs.length - 1] > 1.75 * med;
    if (passes >= 2 && !mixed && !saw && !spiky) break;   // at least 2 passes, then stop when clean
    m = m.map((_, i) => {
      const prev = i > 0 ? m[i - 1] : m[0];               // reflective edges — total-preserving
      const next = i < 11 ? m[i + 1] : m[11];
      return (2 * m[i] + prev + next) / 4;
    });
    passes++;
  }
  m = m.map((v) => Math.round(v * 100) / 100);
  const drift = Math.round((total - m.reduce((a, v) => a + v, 0)) * 100) / 100;
  if (drift) {
    const bi = m.reduce((mi, v, i) => (Math.abs(v) > Math.abs(m[mi]) ? i : mi), 0);
    m[bi] = Math.round((m[bi] + drift) * 100) / 100;
  }
  if (opt && opt.gl) {
    // a budget line: no month against the line's sign (an expense is never negative), then MROUND $5
    const sign = Number(opt.gl) >= 6000 || total >= 0 ? 1 : -1;
    if (m.some((v) => v * sign < 0)) {
      if (total * sign <= 0) m = m.map(() => 0);
      else { const keep = m.map((v) => (v * sign > 0 ? v : 0)); const k = total / keep.reduce((a, v) => a + v, 0); m = keep.map((v) => v * k); }
    }
    const mult = opt.round || 5;
    m = m.map((v) => Math.round(v / mult) * mult);
  }
  return { months: m, passes };
}

/* GENTLE smoothing for a budget line (Troy 2026-11-11: "Smooth tool also is too aggressive for many
   adjustments"). The old pass ran 1-2-1 over EVERY month at least twice, flattening seasonality that was
   real. Now only the months that are actually wrong move:
     1. a month against the line's sign (a credit on an expense) is taken out of the nearest high month;
     2. a spike (more than 1.5x the typical month AND 1.5x both months beside it) gives its EXCESS to the low months within three months
        of it, nearest first and the months before it first (a catch-up bill follows the missed ones),
        filling each only up to the typical month. What does not fit stays in the spike;
     3. a sudden drop (a run of 1-3 months under 35% of the typical month and of the months either side) is
        filled back to the level beside it, taken from every other month in proportion.
   Months that were already ordinary are not touched. When nothing qualifies the line is left alone unless
   the user says yes to one half-strength 1-2-1 pass. Total kept, then MROUND $5. */
function smoothGentle(months, opt) {
  const total = Math.round(months.reduce((a, v) => a + v, 0) * 100) / 100;
  const sign = Number(opt.gl) >= 6000 || total >= 0 ? 1 : -1;
  let w = months.map((v) => v * sign);
  const pos = w.filter((v) => v > 0).sort((a, b) => a - b);
  const med = pos.length ? pos[Math.floor((pos.length - 1) / 2)] : 0;
  let moved = 0;
  const near = (i, d) => [i - d, i + d].filter((j) => j >= 0 && j < 12);
  // 1. credits
  for (let i = 0; i < 12; i++) {
    if (!(w[i] < 0)) continue;
    let need = -w[i]; w[i] = 0;
    for (const floor of [med, 0]) for (let d = 1; d < 12 && need > 0.005; d++) for (const j of near(i, d)) {
      const take = Math.min(need, Math.max(0, w[j] - floor));
      if (take > 0) { w[j] -= take; need -= take; moved += take; }
    }
    if (need > 0.005) w[i] = -need;   // the whole line is a credit: left for the sign guard below
  }
  // 2. spikes
  if (med > 0) for (let i = 0; i < 12; i++) {
    // a spike stands out from the months NEXT to it too: the top of a seasonal run is not one
    const nb = Math.max(w[(i + 11) % 12], w[(i + 1) % 12]);
    if (!(w[i] > 1.5 * med && w[i] - med >= 50 && w[i] > 1.5 * nb)) continue;
    let excess = w[i] - med;
    for (let d = 1; d <= 3 && excess > 0.005; d++) for (const j of near(i, d)) {
      const give = Math.min(excess, Math.max(0, med - w[j]));
      if (give > 0) { w[j] += give; w[i] -= give; excess -= give; moved += give; }
    }
  }
  // 3. drops (Troy 2026-11-12: "Smoothing only looks for spikes, not massive drops"): a run of at most
  //    three months that falls off a cliff — each under 35% of the typical month AND under 35% of the
  //    average of the months on either side of the run, which themselves sit at half the typical month or
  //    more — is filled back to the level around it (never above the typical month). A real seasonal low
  //    tapers in (its neighbours are in between), and a long off-season (snow in summer) is more than
  //    three months, so neither qualifies. The fill comes out of every other month in proportion, so the
  //    year total and the rest of the line's shape are kept.
  if (med > 0) {
    const dip = Array(12).fill(false);
    const deep = (v) => v < 0.35 * med && med - v >= 50;
    for (let i = 0; i < 12;) {
      if (!deep(w[i])) { i++; continue; }
      let j = i; while (j + 1 < 12 && deep(w[j + 1])) j++;
      const sides = [i - 1, j + 1].filter((k) => k >= 0 && k < 12).map((k) => w[k]);
      const level = sides.length ? sides.reduce((a, v) => a + v, 0) / sides.length : 0;
      const sharp = j - i < 3 && sides.length && level >= 0.5 * med && Math.max(...w.slice(i, j + 1)) < 0.35 * level;
      if (sharp) for (let k = i; k <= j; k++) dip[k] = Math.min(med, level);
      i = j + 1;
    }
    const add = dip.reduce((a, t, k) => a + (t ? t - w[k] : 0), 0);
    const rest = w.reduce((a, v, k) => a + (dip[k] ? 0 : Math.max(0, v)), 0);
    if (add > 0 && rest > add) {
      const k2 = (rest - add) / rest;
      w = w.map((v, k) => (dip[k] ? dip[k] : v > 0 ? v * k2 : v));
      moved += add;
    }
  }
  // nothing was wrong enough: one soft pass (half way to a 1-2-1), reflective edges keep the total
  const soft = moved < 1;
  if (soft) w = w.map((v, i) => 0.5 * v + 0.5 * ((2 * v + (i > 0 ? w[i - 1] : w[0]) + (i < 11 ? w[i + 1] : w[11])) / 4));
  let m = w.map((v) => v * sign);
  if (m.some((v) => v * sign < 0)) {
    if (total * sign <= 0) m = m.map(() => 0);
    else { const keep = m.map((v) => (v * sign > 0 ? v : 0)); const k = total / keep.reduce((a, v) => a + v, 0); m = keep.map((v) => v * k); }
  }
  const mult = opt.round || 5;
  return { months: m.map((v) => Math.round(v / mult) * mult), passes: 1, soft };
}

function sellerDerived(l) {
  const d = l && l.driver;
  return !!d && (['sellerUtil', 'sellerLine', 'recovery', 't12curve'].includes(d.method) || (d.method === 'wavg' && d.srcType === 'seller'));
}

/* ---------------- formula recompute (shared: row tools + formula copier) ----------------
   Each helper re-evaluates one named formula against a budget view's OWN data
   sources (its seller T12, its comps at its unit count), so a formula recipe
   can be replayed on any property with that property's references. */
function fcSellerRows(bv) { return (bv.sellerT12 || []).filter((r) => r.months && r.months.some((v) => v)); }
function fcFindSeller(bv, name) {
  if (!name) return null;
  const want = String(name).trim().toLowerCase();
  const rows = fcSellerRows(bv);
  return rows.find((r) => r.name.trim().toLowerCase() === want)
      || rows.find((r) => r.name.trim().toLowerCase().startsWith(want))   // stored names are truncated
      || null;
}
/* The GL's own CURRENT-YEAR BUDGET by month as a source row (Troy 2026-11-11: "The budget template has T12
   data in it... Same with budget numbers"). It comes off the Yardi template with the T12; nothing to pick. */
function fcBudgetRow(bv, gl) {
  const m = bv.hist && bv.hist.budget && bv.hist.budget.cal && bv.hist.budget.cal[gl];
  if (!m || !m.some((v) => v)) return null;
  const start = ((bv.budget || {}).inputs || {}).startMonth || 1;
  const a = S.state.coa.find((x) => x.code === gl) || {};
  return { gl, basis: 'budget', name: `${gl} ${a.name || ''}`.trim(), months: m.slice(), monthCal: m.map((_, i) => ((start - 1 + i) % 12) + 1), pcode: a.pcode || null, total: m.reduce((x, y) => x + (y || 0), 0) };
}
/* Annual budgets: a GL-based option reads the row's OWN GL. Its trailing-12 first; a GL with no T12 offers its
   own current-year budget (one yes/no, never a list). Returns the row, false = declined (do nothing), or null =
   nothing of its own on the template / Shift-click / acquisition budget -> the caller opens the picker. */
function fcOwnSource(bv, gl, rows) {
  if (!bv.annual || S.pickOther) return null;
  const own = rows.find((r) => String(r.gl) === String(gl));
  if (own) return own;
  const bud = fcBudgetRow(bv, gl);
  if (!bud) return null;
  return confirm(`${gl} has no trailing-12 actuals on the template.\n\nUse its current-year budget (${money(bud.total)}) as the source instead?`) ? bud : false;
}
function fcSellerCal(r) {
  const cal = Array(12).fill(0);
  r.months.forEach((v, i) => { cal[((r.monthCal && r.monthCal[i]) || i + 1) - 1] += v || 0; });
  return cal;
}
function fcSellerLine(bv, inp, row, pct) {
  const start = inp.startMonth || 1;
  const cal = fcSellerCal(row);
  return {
    months: Array.from({ length: 12 }, (_, i) => Math.round(cal[(start - 1 + i) % 12] * (1 + pct / 100) * 100) / 100),
    driver: { method: 'sellerLine', name: row.name.slice(0, 40), pct, ...(row.basis ? { basis: row.basis } : {}) },
  };
}
function fcMinot(bv, inp, gl, pcode) {
  if (!bv.compWeights || !bv.compUnits || !bv.compWeights[gl]) return null;
  const start = inp.startMonth || 1;
  const annual = (bv.compWeights[gl] / bv.compUnits) * (inp.units || 0);
  const cal = (bv.compShapes && bv.compShapes[gl]) || Array(12).fill(1);
  const shape = cal.map((_, i) => cal[(start - 1 + i) % 12]);   // Jan-Dec → ownership order
  const wsum = shape.reduce((a, x) => a + x, 0) || 1;
  return {
    months: shape.map((w) => Math.round(((annual * w) / wsum) * 100) / 100),
    driver: { method: 'perUnitComp', pcode: pcode || '', perUnit: Math.round((bv.compWeights[gl] / bv.compUnits) * 100) / 100 },
  };
}
function fcT3avg(bv, inp, srcGl, pct) {
  if (!bv.compShapes || !bv.compShapes[srcGl] || !bv.compWeights || !bv.compWeights[srcGl] || !bv.compUnits) return null;
  const shape = bv.compShapes[srcGl];
  const wsum = shape.reduce((a, x) => a + x, 0) || 1;
  const monthly = shape.map((w) => (bv.compWeights[srcGl] * w) / wsum); // comp $ by calendar month
  const t3 = (monthly[9] + 2 * monthly[10] + monthly[11]) / 4;          // last 3, mid ×2
  const scaled = (t3 / bv.compUnits) * (inp.units || 0) * (1 + pct / 100);
  const rounded = Math.round(scaled / 10) * 10;   // $10 (Troy 2026-11-30: rounding to the nearest $10, never $250)
  const a = S.state.coa.find((x) => x.code === srcGl) || {};
  return { months: Array(12).fill(rounded), driver: { method: 't3avg', pct, src: srcGl, srcName: (a.name || srcGl).slice(0, 30) } };
}
/* WAVG source rows for a budget view: its own seller T12 lines (scale 1) +
   Minot comp lines (per-unit scaled to its units). */
function fcWavgRows(bv, inp, gl) {
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const rows = [];
  for (const r of fcSellerRows(bv)) {
    rows.push({ srcType: 'seller', name: r.name, pcode: r.pcode, cal: fcSellerCal(r), scale: 1, total: r.total || fcSellerCal(r).reduce((a, x) => a + x, 0), own: !!bv.annual && String(r.gl) === String(gl) });
  }
  for (const k of Object.keys(bv.compShapes || {})) {
    if (!bv.compWeights || !bv.compWeights[k] || !bv.compUnits) continue;
    const a = coaByCode.get(k) || {};
    const shape = bv.compShapes[k];
    const wsum = shape.reduce((x, y) => x + y, 0) || 1;
    const cal = shape.map((w) => (bv.compWeights[k] * w) / wsum);
    rows.push({ srcType: 'comp', glCode: k, name: `${k} ${a.name || ''}`, pcode: a.pcode, cal, scale: (inp.units || 0) / bv.compUnits, total: bv.compWeights[k], own: k === gl });
  }
  return rows;
}
/* T12-TOTAL-ON-A-CURVE (Troy's methodology for non-accrual seller lines):
   the seller's ANNUAL total is trustworthy even when the monthly timing is
   garbage (no accruals → credits/gaps/spikes), so take total × (1+g) and
   spread it on a CLEAN seasonal shape — the Minot per-GL shape, a named
   curve (snow/heat/…), or flat — rotated into ownership order. */
function fcT12Curve(bv, inp, row, pct, shapeKey, gl, mult, customWeights) {
  const start = inp.startMonth || 1;
  const annual = fcSellerCal(row).reduce((a, x) => a + x, 0) * (1 + pct / 100);
  let cal = null; // Jan-Dec weights
  if (shapeKey === 'minot') cal = bv.compShapes && bv.compShapes[gl];
  else if (shapeKey === 'custom') cal = customWeights;
  else if (shapeKey && shapeKey !== 'flat') cal = (S.state.curves || {})[shapeKey];
  if (!cal || !cal.some((v) => v > 0)) cal = Array(12).fill(1);
  const shape = cal.map((_, i) => Math.abs(cal[(start - 1 + i) % 12]));   // ownership order
  const wsum = shape.reduce((a, x) => a + x, 0) || 1;
  let months = shape.map((w) => Math.round(((annual * w) / wsum) * 100) / 100);
  if (mult) months = months.map((v) => Math.round(v / mult) * mult);
  else {
    // penny-fix the largest month so the year lands exactly on total × growth
    const drift = Math.round((Math.round(annual * 100) / 100 - months.reduce((a, v) => a + v, 0)) * 100) / 100;
    if (drift) {
      const bi = months.reduce((mi, v, i) => (Math.abs(v) > Math.abs(months[mi]) ? i : mi), 0);
      months[bi] = Math.round((months[bi] + drift) * 100) / 100;
    }
  }
  return { months, driver: { method: 't12curve', name: row.name.slice(0, 40), pct, shape: shapeKey, mult: mult || 0, weights: shapeKey === 'custom' ? customWeights : undefined, ...(row.basis ? { basis: row.basis } : {}) } };
}

function fcWavg(bv, inp, row, pct, mult) {
  const start = inp.startMonth || 1;
  // centered 1-2-1 smoothing on the calendar series (wraps at year edges)
  const sm = row.cal.map((_, c) => (2 * row.cal[c] + row.cal[(c + 11) % 12] + row.cal[(c + 1) % 12]) / 4);
  const months = Array.from({ length: 12 }, (_, i) => {
    const v = sm[(start - 1 + i) % 12] * row.scale * (1 + pct / 100);
    return mult ? Math.round(v / mult) * mult : Math.round(v * 100) / 100;
  });
  return { months, driver: { method: 'wavg', pct, mult: mult || 0, srcType: row.srcType, srcName: row.name.slice(0, 30), ...(row.basis ? { basis: row.basis } : {}) } };
}

/* ---------------- row quick tools ---------------- */
function openRowTools(b, gl, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const inp = S.bv.budget.inputs || {};
  const start = inp.startMonth || 1;
  const acc = S.state.coa.find((a) => a.code === gl) || {};
  const hasComp = S.bv.compWeights && S.bv.compUnits && S.bv.compWeights[gl];
  const line = S.bv.lines.find((l) => l.gl_code === gl);
  const dm = drvMeta(line && (sumM(line.months) || line.override || (line.driver || {}).method === 'dropped' || (line.driver || {}).small) ? line : null);
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  // the chip each tool leaves on the row — same tag and colour as the grid (Troy 2026-11-11)
  const TOOL_CHIP = { billSmooth: ['drv-t12', 'SMOOTHED'], undrop: ['drv-flat', 'FLATLINE'], flatGrow: ['drv-flat', 'FLATLINE'], flatMonthly: ['drv-flat', 'FLATLINE'], flatAnnual: ['drv-flat', 'FLATLINE'], ownFormula: ['drv-uw', 'OWN'], zero: ['drv-int', 'ZERO'], grow: ['drv-man', 'MAN'], minot: ['drv-comp', 'MINOT'], t3avg: ['drv-comp', 'T3'], shape: ['drv-base', 'SHAPE'], pctgpr: ['drv-base', '%GPR'], suggest: ['drv-corp', 'CORP'], seller: ['drv-t12', 'SLR'], ownBudget: ['drv-t12', 'CY BUD'], t12curve: ['drv-t12', 'T12C'], link: ['drv-fee', 'LINK'], smooth: ['drv-t12', 'SMOOTH'], recmap: ['drv-t12', 'REC'], wavg: ['drv-comp', 'WAVG'], reset: ['drv-uw', 'ENGINE'], burdenFrom: ['drv-pay', '%WAGES'] };
  const dot = (cls, act) => { const c = act && TOOL_CHIP[act]; return c ? `${chipHtml(c[0], c[1])} ` : `<span class="dot ${cls}" style="margin-right:6px"></span>`; };
  menu.innerHTML = `
    <div class="rm-head">${gl} ${esc(acc.name || '')}<br>
      <span class="drv ${dm.cls}" style="margin-top:3px; display:inline-block">${dm.tag}</span>${drvExtraHtml(dm)}
      <span style="margin-left:5px">${esc(dm.label)}</span></div>
    ${(() => {
      /* THIS GL'S T12 BASIS (Troy 2026-12-02: "I want it on each GL for selection"): while the lines are built on an earlier
         T12 than the one shown (a month dropped in), the line picks the prior T12 or the new one; back and forth. */
      const tb = S.bv.t12Basis || {};
      if (!S.bv.annual || !tb.calc || !tb.used) return '';
      const onNew = !t12OnPrior(gl);
      const sub = (act, text, on, tip) => `<button class="rm-sub${on ? ' on' : ''}" data-act="${act}" title="${esc(tip)}">${text}${on ? ' <span class="rm-cur">● current</span>' : ''}</button>`;
      return `<div class="rm-head" style="margin-top:4px">Calculated on</div>
        ${sub('t12prior', `Prior T12 <span class="muted">(${esc(tb.calcPeriod || ymLabel(tb.calc))})</span>`, !onNew, `This line figured from the T12 to ${ymLabel(tb.calc)}, as the rest of the budget`)}
        ${sub('t12new', `New T12 <span class="muted">(to ${esc(ymLabel(tb.used))})</span>`, onNew, `This line figured from the T12 to ${ymLabel(tb.used)} — the T12 the labels and growth over T12 show`)}`;
    })()}
    ${line && (line.driver || {}).method === 'dropped' ? `<button data-act="undrop" title="The template dropped this line because its trailing-12 is at or under $1,000. This budgets it at T12 ÷ 12 with the line's usual increase factor."><b>${dot('drv-base', 'undrop')}Budget this line — T12 ÷ 12 ($${money(line.driver.t12 || 0)} a year before the factor)</b></button>` : ''}
    ${(() => {
      /* FLATLINE (Troy 2026-11-19: "for T12/12 chip, title flatline, and show the current method as well as a $ per month
         and $ per year option"): one chip, three ways to set a flat line. The one the row is on now is marked. */
      const d0 = (line && line.driver) || {};
      const cur = d0.method === 'flatline' ? d0.per : d0.method === 'baseline' && d0.shape === 'flat' ? 't12' : null;
      const sub = (act, text, on, tip) => `<button class="rm-sub${on ? ' on' : ''}" data-act="${act}" title="${esc(tip)}">${text}${on ? ' <span class="rm-cur">● current</span>' : ''}</button>`;
      const t12 = S.bv.annual ? rowT12(gl) : 0;
      return `<button class="rm-grp" data-flgrp title="The same amount every month. Click to show the ways to set it.">${dot('drv-flat', 'flatGrow')}<b>Flatline</b> <span class="rm-more">${cur ? '▾' : '▸'} ${t12 ? 3 : 2} options</span></button>
      <div class="rm-subs"${cur ? '' : ' hidden'}>
        ${t12 ? sub('flatGrow', `T12 ÷ 12 × growth… <span class="muted">(T12 ${money(t12)})</span>`, cur === 't12', "Every month = this line's trailing-12 total ÷ 12 × (1 + the growth % you type). Works on any line with history. It replaces the line's own formula until you put it back.") : ''}
        ${sub('flatMonthly', `$ per month…${cur === 'month' ? ` <span class="muted">(${money(d0.amount || 0)})</span>` : ''}`, cur === 'month', 'Type a dollar amount; every month gets it.')}
        ${sub('flatAnnual', `$ per year…${cur === 'year' ? ` <span class="muted">(${money(d0.amount || 0)})</span>` : ''}`, cur === 'year', 'Type a yearly dollar amount; it is spread evenly, ÷ 12.')}
      </div>`;
    })()}
    ${S.bv.annual && ((inp.baseline || {}).glShape || {})[gl] ? `<button data-act="ownFormula" title="Drop the shape chosen on this row; the line goes back to its usual formula">${dot('drv-uw', 'ownFormula')}Back to this line's own formula</button>` : ''}
    ${(() => {
      // auto-smoothing of the T12 billing (Troy 2026-11-23): on by default for the utility bills, any history line can have it
      if (!S.bv.annual || !line || line.override || !line.driver || line.driver.method !== 'baseline') return '';
      const gfv = (inp.gapFill || {})[gl];
      const on = !!line.driver.billSmooth || gfv === true || (gfv !== false && BILL_SMOOTH_GLS.has(gl));
      return on
        ? `<button data-act="billSmooth" data-on="1" title="Read the trailing-12 exactly as it posted: no catch-up bills spread back, no missed months filled">${dot('drv-t12', 'billSmooth')}Auto-smooth T12 billing: <b>on</b> — turn off</button>`
        : `<button data-act="billSmooth" data-on="0" title="Before the formula reads the trailing-12: a catch-up bill gives its excess back to the missed months before it, credits are netted, a month still at nothing is brought up to the months around it. The T12 total is kept.">${dot('drv-t12', 'billSmooth')}Auto-smooth T12 billing${gfv === false ? ' <span class="muted">(turned off)</span>' : ''}</button>`;
    })()}
    <button data-act="zero">${dot('drv-int', 'zero')}Zero out row</button>
    ${S.bv.annual ? '' : `<button data-act="grow">${dot('drv-man', 'grow')}Start $ /mo + growth %/mo…</button>`}
    ${hasComp ? `<button data-act="minot">${dot('drv-comp', 'minot')}Minot $/unit × units (${money((S.bv.compWeights[gl] / S.bv.compUnits) * inp.units)}/yr, seasonal)</button>` : ''}
    ${hasComp && S.bv.compShapes && S.bv.compShapes[gl] ? `<button data-act="t3avg" title="Weighted average of the comp's last 3 months (1-2-1), per-unit scaled, × (1+growth), rounded to $10">${dot('drv-comp', 't3avg')}T3 actuals avg × growth → MROUND $10…</button>` : ''}
    ${S.bv.annual ? `<button data-act="shape" title="Pick how this GL's own trailing-12 history becomes the budget: same month × factor (template), 1-2-1 weighted distribution, the turnover curve, or the T12 total on the GL's seasonal curve (GLs that have one). Flat is the first item of this menu: Flat + growth over T12">${dot('drv-base', 'shape')}Own T12 → shape × factor…</button>` : ''}
    ${S.bv.annual && acc.pcode && ['1', 'loss', '2', '3'].includes(acc.pcode) && gl !== '4994' ? `<button data-act="pctgpr" title="This line as a % of budget GPR">${dot('drv-base', 'pctgpr')}% of GPR…</button>` : ''}
    ${S.bv.annual && S.bv.template && S.bv.template.suggestions && S.bv.template.suggestions[gl] && S.bv.template.suggestions[gl].some((v) => v) ? `<button data-act="suggest" title="${esc((S.bv.template.suggestionNotes[gl] || []).join('; '))}">${dot('drv-corp', 'suggest')}Corporate suggestion (${money(S.bv.template.suggestions[gl].reduce((a, v) => a + v, 0))}/yr)…</button>` : ''}
    ${(S.bv.sellerT12 || []).length ? `<button data-act="seller" title="${S.bv.annual ? 'This GL\'s own trailing-12 months × growth. No GL to pick: the row is the GL. Shift-click to take another statement line instead. A GL with no T12 offers its own current-year budget.' : 'Match this GL to a seller T12 line and take its monthly actuals × growth'}">${dot('drv-t12', 'seller')}${S.bv.annual ? 'Own T12 actuals × growth (this GL)' : 'Seller actuals — match a seller line…'}</button>` : ''}
    ${S.bv.annual && fcBudgetRow(S.bv, gl) ? `<button data-act="ownBudget" title="This GL's own current-year budget, month by month, × growth. It is read from the Yardi template along with the T12: no GL to pick.">${dot('drv-t12', 'ownBudget')}CY budget × growth (this GL · ${money(fcBudgetRow(S.bv, gl).total)})</button>` : ''}
    ${(S.bv.sellerT12 || []).length && !(S.bv.annual && !glHasCurve(gl)) ? `<button data-act="t12curve" title="${S.bv.annual ? 'Take a statement line\'s T12 total × growth and spread it on a clean seasonal curve' : 'For non-accrual seller billing (credits/gaps/spikes): the ANNUAL total is still right even when the months are garbage. Takes the seller line\'s T12 total × growth and spreads it on a clean seasonal curve.'}">${dot('drv-t12', 't12curve')}${S.bv.annual ? 'T12 TOTAL → seasonal curve… (this GL)' : 'Seller T12 TOTAL → seasonal curve… (bad bills)'}</button>` : ''}
    ${acqRuns() ? (((S.bv.budget.inputs || {}).offPlan || []).includes(gl)
      ? `<button data-act="onPlan" title="Back on the acquisition plan (UW level, its history months). The row's own % / formula stays saved but is not used.">${dot('drv-fee', 'onPlan')}Put back on the UW plan</button>`
      : line && line.driver && line.driver.acq ? `<button data-act="offPlan" title="Take this line off the acquisition plan: it runs on its own formula (its T12 × the row %, a shape, a fit…) and its gap to UW shows on the compare card. Typing a % or picking a formula on the row does this too.">${dot('drv-base', 'offPlan')}Use this line's own formula (off the UW plan)</button>` : '') : ''}
    ${S.bv.annual ? `<button data-act="shapeFrom" title="Keep this line's year total, but spread it over the months on another property's trailing-12 curve for this GL (e.g. ECND's utilities). Curve, not value.">${dot('drv-base', 'shapeFrom')}Monthly shape from another property…${((S.bv.budget.inputs || {}).shapeFromGl || {})[gl] ? ` <span class="muted">(${esc(((S.bv.shapeGlSrc || {})[gl] || {}).code || ((S.bv.budget.inputs || {}).shapeFromGl[gl] || []).join('+').toUpperCase())})</span>` : ''}</button>` : ''}
    ${S.bv.annual && acc.pcode === '10' && !BUDGET_WAGE_GLS.includes(gl) && gl !== '6413' ? `<button data-act="burdenFrom" title="Take this line's % of wages and its monthly shape (annual true-ups, quarterly bonuses) from other properties — one, several pooled, or a whole region — applied to this property's own wages. Only this line; the others keep their own ratios.">${dot('drv-pay', 'burdenFrom')}% of wages from other properties…${((S.bv.budget.inputs || {}).burdenFromGl || {})[gl] ? ` <span class="muted">(${esc(((S.bv.burdenGlSrc || {})[gl] || {}).code || ((S.bv.budget.inputs || {}).burdenFromGl[gl] || []).join('+').toUpperCase())})</span>` : ''}</button>` : ''}
    ${(() => {
      // WHEN IT LANDS (Kara 2026-11-23: dues / rebates "locked on putting it all to February"): the one-time month, per row
      if (!S.bv.annual || !line || line.override || !line.driver || !['baseline', 'wavg', 'sellerLine', 't12curve'].includes(line.driver.method) || !rowT12(gl)) return '';
      const typed = ((inp.timing || {})[gl]);
      const cur = line.driver.timing;
      const now = typed === null ? 'its own months (typed)' : cur ? (cur.kind === 'quarters' ? 'the same each quarter' : `one-time part in ${MONTHS[(cur.month || 1) - 1]}${typed ? ' (typed)' : ' (region default)'}`) : 'its own months';
      return `<button data-act="timing" title="Which month the line's one-time part (its largest spike in the history) lands in. The region's review checklist sets the default (Settings → Budget review checklist); a formula picked on the row keeps its own months unless a month is typed here.">${dot('drv-corp', 'timing')}When it lands… <span class="muted">(${esc(now)})</span></button>`;
    })()}
    ${(() => {
      // RECOVERY TARGET (Kara 2026-11-23: sewer "capping at 90% recovery but some properties are above 90%")
      if (!S.bv.annual) return '';
      const grp = recoveryGroupUi(gl);
      if (!grp) return '';
      const t = ((inp.utilRecovery || {})[grp.key]);
      const r = recoveryRatios(grp);
      return `<button data-act="recovery" title="Set this group's reimbursements (${grp.reims.join(', ')}) to a share of its utility expense (${grp.expenses.join(', ')}), above 90% included. Blank = the formula (a group over 100% is reset to 90%).">${dot('drv-t12', 'recovery')}Recovery target % of the ${esc(grp.key)} expense… <span class="muted">(${t != null ? `${Math.round(t * 100)}% typed` : r.now != null ? `now ${(r.now * 100).toFixed(1)}%` : '—'}${r.t12 != null ? `, last year ${(r.t12 * 100).toFixed(1)}%` : ''})</span></button>`;
    })()}
    ${S.bv.annual && gl === '6309' ? (line && line.driver && line.driver.method === 'collectionFee'
      ? (line.driver.of ? `<button data-act="feeOff" title="Back to this line's own history formula (the % of bad debt recovery is cleared)">${dot('drv-uw', 'ownFormula')}Back to this line's own formula (not % of 5110)</button>` : '')
      : `<button data-act="feeOn" title="Collection fees = a % of bad debt recovery (5110) every month, whatever formula 5110 is on (Kara 2026-11-23)">${dot('drv-base', 'pctgpr')}= % of bad debt recovery (5110)…</button>`) : ''}
    <button data-act="link" title="Set this GL equal to another budget line × a weight (e.g. sewer = water × 0.8). LIVE: re-follows the source on every regeneration.">${dot('drv-fee', 'link')}= another line × weight… (moves in conjunction)</button>
    ${line && line.months.some((v) => v) && !(line.driver && line.driver.method === 'contract') ? `<button data-act="smooth" title="Gentle: only the months that are wrong move. A spike gives its excess to the low months next to it and a credit month is netted against the nearest high month; ordinary months are not touched. A line with nothing wrong is left alone unless you ask for a light pass. No negative months; every month rounded to $5, so the total can move by a few dollars. The line keeps its formula chip and gains a SMOOTH chip.">${dot('drv-t12', 'smooth')}Smooth missed bills — spikes into surrounding months</button>` : ''}
    ${line && (line.driver || {}).method === 'recovery' ? `<button data-act="recmap" title="Pick exactly which utility expense lines this reimbursement recovers (recovery % × their prior month). Claims are exclusive — a line you take here is released by whichever reim had it.">${dot('drv-t12', 'recmap')}Edit what this reim recovers…</button>` : ''}
    ${((S.bv.sellerT12 || []).length || hasComp) ? `<button data-act="wavg" title="Troy's distribution formula: each month = (2×that month + prior + next)/4 of the source actuals, × (1+growth), MROUND to a multiple">${dot('drv-comp', 'wavg')}Weighted avg distribution (1-2-1) × growth → MROUND…</button>` : ''}
    <button data-act="reset" title="Back to the engine's own formula: clears hand-typed months and any formula picked on this row (shape, fit to T12, a borrowed curve). The row's increase % and rounding stay.">${dot('drv-uw', 'reset')}Reset to engine formula (clear override)</button>`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${r.left + window.scrollX}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  const close = () => menu.remove();
  setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
  // a group of options (Flatline): open / close it in place
  menu.querySelectorAll('[data-flgrp]').forEach((g) => g.addEventListener('click', (e) => {
    e.stopPropagation();
    const subs = g.nextElementSibling;
    if (!subs) return;
    subs.hidden = !subs.hidden;
    const more = g.querySelector('.rm-more');
    if (more) more.textContent = more.textContent.replace(/^[▸▾]/, subs.hidden ? '▸' : '▾');
  }));

  const put = async (months, driver) => {
    pushUndo();
    S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, driver ? { months, driver } : { months });
    render();
  };

  menu.querySelectorAll('button[data-act]').forEach((mb) => mb.addEventListener('click', async (e) => {
    e.stopPropagation(); close();
    const act = mb.dataset.act;
    S.pickOther = !!e.shiftKey;   // Shift-click a GL-based option = pick ANOTHER line instead of this row's own
    if (act === 'zero') return put(Array(12).fill(0), { method: 'zero' });
    if (act === 'timing') { openTimingChip(b, gl, anchorBtn); return; }
    if (act === 'recovery') {
      const grp = recoveryGroupUi(gl); if (!grp) return;
      const r = recoveryRatios(grp);
      const curT = (inp.utilRecovery || {})[grp.key];
      const ans = prompt(`${gl} ${acc.name || ''}\nRecovery target: the ${grp.key} reimbursements as a % of the ${grp.key} expense (${grp.expenses.join(', ')}).\n${r.t12 != null ? `Last year's own ratio: ${(r.t12 * 100).toFixed(1)}%. ` : ''}${r.now != null ? `Now: ${(r.now * 100).toFixed(1)}%.` : ''}\nBlank = the formula.`, curT != null ? String(+(curT * 100).toFixed(1)) : r.t12 != null ? String(+(r.t12 * 100).toFixed(1)) : '');
      if (ans == null) return;
      const raw = String(ans).replace(/[%\s]/g, '');
      const ur = { ...(inp.utilRecovery || {}) };
      if (raw === '') delete ur[grp.key];
      else { const v = parseFloat(raw); if (!Number.isFinite(v) || v <= 0 || v > 300) { alert('Type a % above 0 (e.g. 95), or leave it blank for the formula.'); return; } ur[grp.key] = v / 100; }
      try { await saveInputs(b, { utilRecovery: Object.keys(ur).length ? ur : null }); } catch (err) { alert(err.message); }
      return;
    }
    if (act === 'feeOn') {
      const ans = prompt(`6309 Collection fees as a % of bad debt recovery (5110), every month:`, String(inp.collectionFeePct != null ? +(inp.collectionFeePct * 100).toFixed(1) : 50));
      if (ans == null) return;
      const v = parseFloat(String(ans).replace(/[%\s]/g, ''));
      if (!Number.isFinite(v) || v < 0) return;
      pushUndo();
      if (line && line.override) S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { collectionFeePct: v / 100 } });
      render();
      return;
    }
    if (act === 'feeOff') { try { await saveInputs(b, { collectionFeePct: null }); } catch (err) { alert(err.message); } return; }
    if (act === 'billSmooth') { try { await saveInputs(b, { gapFill: { ...(inp.gapFill || {}), [gl]: mb.dataset.on !== '1' } }); } catch (err) { alert(err.message); } return; }
    if (act === 'shape') return openShapeMenu(b, gl, acc, anchorBtn, inp);
    if (act === 't12new' || act === 't12prior') {
      if ((act === 't12new') === !t12OnPrior(gl)) return;   // already there
      return setGlT12Basis(b, gl, act === 't12new' ? 'new' : 'prior');
    }
    if (act === 'pctgpr') {
      const cur = line && line.driver && line.driver.method === 'pctGpr' ? (line.driver.pct || 0) * 100 : 0;
      const v = parseFloat(String(prompt(`${gl} ${acc.name || ''} as a % of budget GPR (negative for contra-income, e.g. -1.5):`, cur ? cur.toFixed(3) : '') || '').replace(/,/g, ''));
      if (!Number.isFinite(v)) return;
      pushUndo();
      S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { pctGpr: { ...(inp.pctGpr || {}), [gl]: v / 100 } } });
      render();
      return;
    }
    if (act === 'suggest') {
      const s = S.bv.template.suggestions[gl];
      return put(s.map((v) => Math.round(v * 100) / 100), { method: 'suggested', note: (S.bv.template.suggestionNotes[gl] || []).join('; ') });
    }
    if (act === 'flatAnnual' || act === 'flatMonthly') {
      // Flatline at a typed $: the row keeps the FLATLINE chip and says what was typed
      const yr = act === 'flatAnnual';
      const now = line ? line.months.reduce((a, v) => a + (Number(v) || 0), 0) : 0;
      const ans = prompt(`${gl} ${acc.name || ''}\nFlatline: ${yr ? 'a yearly $, spread evenly over the 12 months' : 'the same $ every month'}.\n\n${yr ? '$ per year' : '$ per month'}:`, String(Math.round(yr ? now : now / 12)));
      if (ans == null) return;
      const v = parseFloat(String(ans).replace(/[$,]/g, ''));
      if (!Number.isFinite(v)) return;
      const mo = Math.round((yr ? v / 12 : v) * 100) / 100;
      return put(Array(12).fill(mo), { method: 'flatline', per: yr ? 'year' : 'month', amount: v });
    }
    if (act === 'grow') {
      const base = parseFloat(String(prompt('Starting amount for the first month ($/mo):') || '').replace(/,/g, ''));
      if (!Number.isFinite(base)) return;
      const g = parseFloat(String(prompt('Growth % per month (e.g. 0.5):') || '').replace(/,/g, '')) || 0;
      let cur = base;
      return put(Array.from({ length: 12 }, () => {
        const val = Math.round(cur * 100) / 100;
        cur = cur * (1 + g / 100);
        return val;
      }));
    }
    if (act === 'minot') {
      const res = fcMinot(S.bv, inp, gl, acc.pcode);
      if (res) return put(res.months, res.driver);
      return;
    }
    if (act === 't3avg') {
      // Troy's formula: T3 weighted average of a PICKABLE comp line,
      // per-unit → subject units, × (1+increase), MROUND $10, flat.
      openCompT3Match(b, gl, acc, anchorBtn, put, inp);
      return;
    }
    if (act === 'ownBudget') {
      const r = fcBudgetRow(S.bv, gl);
      if (!r) return;
      const g = parseFloat(String(prompt(`Growth % on the ${money(r.total)} current-year budget for ${gl} ${acc.name || ''} (0 = the budget as-is):`, '3') || '').replace(/,/g, ''));
      if (!Number.isFinite(g)) return;
      const res = fcSellerLine(S.bv, inp, r, g);
      return put(res.months, res.driver);
    }
    if (act === 'seller') {
      openSellerMatch(b, gl, acc, anchorBtn, put);
      return;
    }
    if (act === 't12curve') {
      openT12CurveMatch(b, gl, acc, anchorBtn, put, inp);
      return;
    }
    if (act === 'burdenFrom') { openBurdenFrom(b, gl, acc); return; }
    if (act === 'shapeFrom') { openShapeFrom(b, gl, acc); return; }
    if (act === 'offPlan' || act === 'onPlan') {
      const cur = new Set(((S.bv.budget.inputs || {}).offPlan || []).map(String));
      if (act === 'offPlan') cur.add(gl); else cur.delete(gl);
      try { await saveInputs(b, { offPlan: [...cur].sort() }); } catch (e) { alert(e.message); }
      return;
    }
    if (act === 'link') {
      openLinkLineMatch(b, gl, acc, anchorBtn, put);
      return;
    }
    if (act === 'recmap') {
      openRecMapEditor(b, gl, acc, anchorBtn, line);
      return;
    }
    if (act === 'smooth') {
      // a contract line is the contract's months: no smoothing (Troy 2026-11-19)
      if (line && line.driver && line.driver.method === 'contract') { alert(`${gl} carries a contract: its months are the contract's billing, so it is not smoothed. Change the billing months under Contracts & known costs.`); return; }
      const cur = line ? line.months : Array(12).fill(0);
      const res = smoothMonths(cur, { gl, round: 5 });
      // nothing on the line looks wrong: leave it alone unless asked
      if (res.soft && !confirm(`${gl} ${acc.name || ''}
No spike or credit month stands out on this line, so Smooth would leave it as it is.

Apply a light overall smoothing anyway? (each month moves half way toward the average of itself and its neighbours)`)) return;
      const prev = line && line.driver && line.driver.method && line.driver.method !== 'manual' ? line.driver : null;
      // the formula keeps its chip; smoothing rides along as a second one
      if (prev && prev.method !== 'smooth') { const { hard: _typed, ...p2 } = prev; return put(res.months, { ...p2, smooth: { passes: ((prev.smooth || {}).passes || 0) + res.passes, mult: 5 } }); }
      return put(res.months, { method: 'smooth', passes: ((prev || {}).passes || 0) + res.passes, mult: 5, of: prev ? prev.of : undefined, srcName: prev ? prev.srcName : undefined });
    }
    if (act === 'undrop') { await budgetDroppedLines(b, [gl]); return; }
    if (act === 'flatGrow' || act === 'ownFormula') {
      const bl = inp.baseline || {};
      const glShape = { ...(bl.glShape || {}) }, glGrowth = { ...(bl.glGrowth || {}) };
      if (act === 'flatGrow') {
        const cur = glGrowth[gl] != null ? glGrowth[gl] * 100 : 3;
        const t12 = rowT12(gl);
        const ans = prompt(`${gl} ${acc.name || ''}\nFlat + growth over T12: every month = T12 ${money(t12)} ÷ 12 × (1 + growth).\n\nGrowth % over the trailing-12 (0 = hold it flat):`, String(+cur.toFixed(2)));
        if (ans == null) return;
        const g = parseFloat(String(ans).replace(/[%,]/g, ''));
        if (!Number.isFinite(g)) return;
        glShape[gl] = 'flat'; glGrowth[gl] = g / 100;
      } else { delete glShape[gl]; delete glGrowth[gl]; }
      pushUndo();
      if (line && line.override) S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
      S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glShape, glGrowth } } });
      render();
      return;
    }
    if (act === 'wavg') {
      openWavgMatch(b, gl, acc, anchorBtn, put, inp);
      return;
    }
    if (act === 'reset') {
      pushUndo();
      // reset also drops a formula picked on this row (Troy 2026-11-30: the management fee stayed on a row shape)
      S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false, reset: true });
      // a typed first month on loss to lease / GPR is part of the override: reset clears it too (Kara 2026-11-23:
      // "the 'reset to engine' button doesn't work")
      if (gl === '5003' && inp.ltl && inp.ltl.month0 != null) S.bv = await PUT(`/budgets/${b.id}`, { inputs: { ltl: { ...inp.ltl, month0: null } } });
      else if (gl === '4994' && inp.gpr && inp.gpr.month0 != null) S.bv = await PUT(`/budgets/${b.id}`, { inputs: { gpr: { ...inp.gpr, month0: null } } });
      else S.bv = await POST(`/budgets/${b.id}/recalc`);
      render();
    }
  }));
}

/* utility recovery groups — a mirror of RECOVERY_GROUPS / RECOVERY_GROUPS_FLAT_FEE in shared/annual.ts (keep in step);
   trash (5169) and pest (5158) are never in a group: they may earn a margin */
const RECOVERY_GROUPS_UI = [
  { key: 'water', reims: ['5174'], expenses: ['6622'] },
  { key: 'sewer', reims: ['5167'], expenses: ['6614'] },
  { key: 'gas', reims: ['5171'], expenses: ['6608', '6604', '6606'] },
];
const RECOVERY_GROUPS_FLAT_UI = [{ key: 'flat fee (all but trash and pest)', reims: ['5170', '5174', '5167', '5171', '5172'], expenses: ['6622', '6614', '6608', '6604', '6606'] }];
function recoveryGroupUi(gl) {
  const inp = (S.bv && S.bv.budget && S.bv.budget.inputs) || {};
  const flat = ((inp.utilities || {}).billing || (S.bv && S.bv.flatFeeSite ? 'flat' : 'rubs')) === 'flat';
  return (flat ? RECOVERY_GROUPS_FLAT_UI : RECOVERY_GROUPS_UI).find((g) => g.reims.includes(gl)) || null;
}
/* the group's recovery ratio now (the budget) and last year (the T12 on file) */
function recoveryRatios(grp) {
  const sumGls = (get, gls) => gls.reduce((a, g) => a + Math.abs(get(g)), 0);
  const byGl = new Map((S.bv.lines || []).map((l) => [l.gl_code, l]));
  const bud = (g) => sumM((byGl.get(g) || {}).months || []);
  const cal = ((S.bv.hist || {}).t12 || {}).cal || {};
  const t12 = (g) => sumM(cal[g] || []);
  const eB = sumGls(bud, grp.expenses), eT = sumGls(t12, grp.expenses);
  return { now: eB > 0 ? sumGls(bud, grp.reims) / eB : null, t12: eT > 0 ? sumGls(t12, grp.reims) / eT : null };
}

/* Seller-line matcher: browse the seller T12's lines (same-category first),
   pick one, grow it — the row takes the seller's monthly actuals, aligned to
   the ownership calendar. */
function openSellerMatch(b, gl, acc, anchorBtn, put) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const start = (S.bv.budget.inputs || {}).startMonth || 1;
  const rows = (S.bv.sellerT12 || []).filter((r) => r.months && r.months.some((v) => v));
  const isOwn = (r) => String(r.gl) === String(gl);
  rows.sort((a, z) => {
    const am = isOwn(a) ? -1 : a.pcode === acc.pcode ? 0 : 1, zm = isOwn(z) ? -1 : z.pcode === acc.pcode ? 0 : 1;
    return am - zm || Math.abs(z.total) - Math.abs(a.total);
  });
  const applyRow = async (r) => {
    const g = parseFloat(String(prompt(`Growth % on "${r.name}"${r.basis === 'budget' ? ' current-year budget' : ''} (0 = ${r.basis === 'budget' ? 'the budget' : 'actuals'} as-is):`, '3') || '').replace(/,/g, ''));
    if (!Number.isFinite(g)) return;
    const res = fcSellerLine(S.bv, S.bv.budget.inputs || {}, r, g);
    await put(res.months, res.driver);
  };
  // Troy 2026-11-11: "I still am having to repick the GL when I pick an option that is GL based". The row
  // already IS the GL: its own statement line is the source, no picker. Shift-click the option to pick another line.
  const ownRow = fcOwnSource(S.bv, gl, rows);
  if (ownRow === false) return;
  if (ownRow) { applyRow(ownRow); return; }
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '420px';
  menu.style.overflow = 'auto';
  menu.innerHTML = `
    <div class="rm-head">Match ${gl} ${esc(acc.name || '')} to a seller line</div>
    <div style="padding:4px 6px"><input id="sm-filter" placeholder="filter…" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:4px 7px"></div>
    ${rows.map((r, i) => {
      const sm = billingSmell(fcSellerCal(r));
      return `<button data-sm="${i}" ${r.pcode === acc.pcode ? '' : 'style="opacity:.75"'}>
      ${esc(r.name.slice(0, 34))}${sm ? ` <span class="warnflag" title="Non-accrual pattern: ${esc(sm.join('; '))} — likely bad bills">⚠</span>` : ''} <span class="muted" style="float:right">${money(r.total)}${r.pcode === acc.pcode ? ' · suggested' : ''}</span></button>`;
    }).join('')}`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelector('#sm-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    menu.querySelectorAll('button[data-sm]').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  menu.querySelectorAll('button[data-sm]').forEach((btn) => btn.addEventListener('click', async () => {
    menu.remove();
    await applyRow(rows[Number(btn.dataset.sm)]);
  }));
}

/* T12-total-on-a-curve picker: pick the seller line (its TOTAL is used, so
   even ⚠ non-accrual lines are fine here), then pick the seasonal shape. */
function openT12CurveMatch(b, gl, acc, anchorBtn, put, inp) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const isOwn = (r) => String(r.gl) === String(gl);
  const rows = fcSellerRows(S.bv).slice().sort((a, z) => {
    const am = isOwn(a) ? -1 : a.pcode === acc.pcode ? 0 : 1, zm = isOwn(z) ? -1 : z.pcode === acc.pcode ? 0 : 1;
    return am - zm || Math.abs(z.total) - Math.abs(a.total);
  });
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '420px';
  menu.style.overflow = 'auto';
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);

  const pickShape = (row) => {
    const total = fcSellerCal(row).reduce((a, x) => a + x, 0);
    const shapes = [];
    if (S.bv.compShapes && S.bv.compShapes[gl]) shapes.push(['minot', `Minot shape for ${gl} (clean comp seasonality)`]);
    const own = (S.state.coa.find((x) => x.code === gl) || {}).curve;
    for (const k of Object.keys(S.state.curves || {})) {
      shapes.push([k, `${k} curve${k === own ? ' — this GL’s default' : ''}`]);
    }
    menu.innerHTML = `
      <div class="rm-head">Spread ${esc(row.name.slice(0, 30))} ${row.basis === 'budget' ? 'current-year budget' : 'T12'} total (${money(total)}) on:</div>
      ${shapes.map(([k, lbl]) => `<button data-sh="${k}">${lbl}</button>`).join('')}
      <button data-sh="smoothed" title="No shape to pick: the seller's own months, missed-bill smoothed (spikes into surrounding months), scaled to total × growth">smoothed seller months — spikes spread out, total kept</button>`;
    menu.querySelectorAll('button[data-sh]').forEach((btn) => btn.addEventListener('click', async () => {
      const shapeKey = btn.dataset.sh;
      menu.remove();
      let weights = null;
      if (shapeKey === 'smoothed') {
        // seller's own calendar series, smoothed → becomes the shape
        weights = smoothMonths(fcSellerCal(row)).months.map((v) => Math.max(0, v));
      }
      const g = parseFloat(String(prompt(`Growth % on the ${money(total)} T12 total:`, '3') || '').replace(/,/g, ''));
      if (!Number.isFinite(g)) return;
      const mult = parseFloat(String(prompt(`MROUND multiple ($, 0 = none) — annual lands at ≈ ${money(total * (1 + g / 100))}:`, '0') || '').replace(/,/g, ''));
      if (!Number.isFinite(mult) || mult < 0) return;
      const res = fcT12Curve(S.bv, inp, row, g, shapeKey === 'smoothed' ? 'custom' : shapeKey, gl, mult, weights);
      await put(res.months, res.driver);
    }));
  };

  // the row's own statement line is the source: straight to the curve choice (Shift-click the option to pick another line)
  { const ownRow = fcOwnSource(S.bv, gl, rows); if (ownRow === false) { menu.remove(); return; } if (ownRow) { pickShape(ownRow); return; } }
  menu.innerHTML = `
    <div class="rm-head">T12 total source for ${gl} ${esc(acc.name || '')} — the TOTAL is used, so ⚠ bad-bill lines are fine here</div>
    <div style="padding:4px 6px"><input id="tc-filter" placeholder="filter…" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:4px 7px"></div>
    ${rows.map((r, i) => {
      const sm = billingSmell(fcSellerCal(r));
      return `<button data-tc="${i}" ${r.pcode === acc.pcode ? '' : 'style="opacity:.75"'}>
      ${esc(r.name.slice(0, 34))}${sm ? ` <span class="warnflag" title="Non-accrual months (${esc(sm.join('; '))}) — exactly what this tool is for; only the total is used">⚠</span>` : ''} <span class="muted" style="float:right">${money(r.total)}${r.pcode === acc.pcode ? ' · suggested' : ''}</span></button>`;
    }).join('')}`;
  menu.querySelector('#tc-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    menu.querySelectorAll('button[data-tc]').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  menu.querySelectorAll('button[data-tc]').forEach((btn) => btn.addEventListener('click', () => pickShape(rows[Number(btn.dataset.tc)])));
}

/* Recovery-mapping editor: pick exactly which utility expense lines a
   reimbursement recovers. Saves to inputs.recMap (per budget) — claims are
   exclusive, custom mappings win over the default named claims. */
function openRecMapEditor(b, gl, acc, anchorBtn, line) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  // current claim from the chip's src ("6604+6608 (custom)" → codes)
  const cur = new Set(String((line.driver || {}).src || '').match(/\d{4}/g) || []);
  const cands = S.bv.lines
    .map((l) => ({ l, a: coaByCode.get(l.gl_code) }))
    .filter(({ a }) => a && a.kind === 'detail' && a.pcode === '12' && a.active !== false)
    .map(({ l, a }) => ({ gl: l.gl_code, name: a.name, annual: sumM(l.months) }))
    .sort((x, y) => Number(x.gl) - Number(y.gl));
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '440px';
  menu.style.overflow = 'auto';
  menu.innerHTML = `
    <div class="rm-head">${gl} ${esc(acc.name || '')} recovers (% × prior month of):</div>
    ${cands.map((c, i) => `<label style="display:block; font-size:12.3px; padding:2px 8px">
      <input type="checkbox" data-rm="${c.gl}" ${cur.has(c.gl) ? 'checked' : ''}>
      ${c.gl} ${esc(c.name.slice(0, 26))} <span class="muted" style="float:right">${money(c.annual)}</span></label>`).join('')}
    <div style="padding:6px 8px; display:flex; gap:6px">
      <button class="btn sub" data-rmact="default" title="Remove the custom mapping — back to the named default claims">Default</button>
      <button class="btn" data-rmact="save" style="margin-left:auto">Save mapping</button>
    </div>`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  const apply = async (recMap) => {
    menu.remove();
    pushUndo();
    S.bv = await PUT(`/budgets/${b.id}`, { inputs: { recMap } });
    render();
  };
  menu.querySelector('[data-rmact="save"]').addEventListener('click', () => {
    const picked = [...menu.querySelectorAll('[data-rm]')].filter((c) => c.checked).map((c) => c.dataset.rm);
    apply({ ...(S.bv.budget.inputs.recMap || {}), [gl]: picked });
  });
  menu.querySelector('[data-rmact="default"]').addEventListener('click', () => {
    const recMap = { ...(S.bv.budget.inputs.recMap || {}) };
    delete recMap[gl];
    apply(recMap);
  });
}

/* Link-line picker: set this GL = another budget line × weight, LIVE — the
   server re-follows the source on every regeneration (W/S move in conjunction). */
function openLinkLineMatch(b, gl, acc, anchorBtn, put) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const thisLine = S.bv.lines.find((l) => l.gl_code === gl);
  const rows = S.bv.lines
    .filter((l) => l.gl_code !== gl && l.months.some((v) => v))
    .map((l) => {
      const a = coaByCode.get(l.gl_code) || {};
      return { gl: l.gl_code, name: a.name || '', pcode: a.pcode, annual: sumM(l.months) };
    })
    .sort((x, y) => {
      const xs = x.pcode === acc.pcode ? 0 : 1, ys = y.pcode === acc.pcode ? 0 : 1;
      return xs - ys || Math.abs(y.annual) - Math.abs(x.annual);
    });
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '420px';
  menu.style.overflow = 'auto';
  menu.innerHTML = `
    <div class="rm-head">${gl} ${esc(acc.name || '')} = which line × weight?</div>
    <div style="padding:4px 6px"><input id="lk-filter" placeholder="filter…" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:4px 7px"></div>
    ${rows.map((r, i) => `<button data-lk="${i}" ${r.pcode === acc.pcode ? '' : 'style="opacity:.75"'}>
      ${r.gl} ${esc(r.name.slice(0, 30))} <span class="muted" style="float:right">${money(r.annual)}${r.pcode === acc.pcode ? ' · same category' : ''}</span></button>`).join('')}`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelector('#lk-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    menu.querySelectorAll('button[data-lk]').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  menu.querySelectorAll('button[data-lk]').forEach((btn) => btn.addEventListener('click', async () => {
    const r = rows[Number(btn.dataset.lk)];
    menu.remove();
    const cur = thisLine ? sumM(thisLine.months) : 0;
    const suggest = cur && r.annual ? (Math.round((cur / r.annual) * 1000) / 1000).toString() : '1';
    const w = parseFloat(String(prompt(`Weight on ${r.gl} ${r.name} (this line = source × weight; live):`, suggest) || '').replace(/,/g, ''));
    if (!Number.isFinite(w)) return;
    const src = S.bv.lines.find((l) => l.gl_code === r.gl);
    const months = src.months.map((v) => Math.round(v * w * 100) / 100);
    await put(months, { method: 'linkLine', src: r.gl, srcName: r.name.slice(0, 30), weight: w });
  }));
}

/* T3 comp-line picker: choose WHICH Minot line feeds the T3 weighted average
   (defaults visually to the row's own GL, same-category lines suggested). */
function openCompT3Match(b, gl, acc, anchorBtn, put, inp) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const rows = Object.keys(S.bv.compShapes || {})
    .filter((k) => S.bv.compWeights && S.bv.compWeights[k])
    .map((k) => {
      const a = coaByCode.get(k) || {};
      return { gl: k, name: a.name || k, pcode: a.pcode, annual: S.bv.compWeights[k] };
    })
    .sort((x, y) => {
      const xs = x.gl === gl ? -1 : x.pcode === acc.pcode ? 0 : 1;
      const ys = y.gl === gl ? -1 : y.pcode === acc.pcode ? 0 : 1;
      return xs - ys || Math.abs(y.annual) - Math.abs(x.annual);
    });
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '420px';
  menu.style.overflow = 'auto';
  menu.innerHTML = `
    <div class="rm-head">T3 avg source for ${gl} ${esc(acc.name || '')}</div>
    <div style="padding:4px 6px"><input id="t3-filter" placeholder="filter…" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:4px 7px"></div>
    ${rows.map((r, i) => `<button data-t3="${i}" ${r.pcode === acc.pcode || r.gl === gl ? '' : 'style="opacity:.75"'}>
      ${r.gl} ${esc(r.name.slice(0, 28))} <span class="muted" style="float:right">${money(r.annual)}${r.gl === gl ? ' · this GL' : r.pcode === acc.pcode ? ' · suggested' : ''}</span></button>`).join('')}`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelector('#t3-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    menu.querySelectorAll('button[data-t3]').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  menu.querySelectorAll('button[data-t3]').forEach((btn) => btn.addEventListener('click', async () => {
    const r = rows[Number(btn.dataset.t3)];
    menu.remove();
    const g = parseFloat(String(prompt(`Increase factor % on "${r.name}" (the (1+$D) in your formula):`, '3') || '').replace(/,/g, ''));
    if (!Number.isFinite(g)) return;
    const res = fcT3avg(S.bv, inp, r.gl, g);
    if (res) await put(res.months, res.driver);
  }));
}

/* Troy's weighted-average DISTRIBUTION formula, rewritten from Excel:
     budget[month] = MROUND( (2×act[month] + act[prev] + act[next]) / 4 × (1+g), mult )
   Source actuals are pickable — the property's own seller T12 lines or a Minot
   comp line (per-unit scaled to subject units). Year wraps for prev/next. */
function openWavgMatch(b, gl, acc, anchorBtn, put, inp) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const rows = fcWavgRows(S.bv, inp, gl);
  // the property's own SELLER actuals outrank the per-unit-scaled Minot comps —
  // picking a comp line thinking it was actuals silently shrank the total by
  // the unit ratio (e.g. $79K × 268/712u ≈ $30K)
  rows.sort((x, y) => {
    const rank = (r) => r.srcType === 'seller' && r.pcode === acc.pcode ? -2 : r.own ? -1 : r.pcode === acc.pcode ? 0 : 1;
    return rank(x) - rank(y) || Math.abs(y.total * y.scale) - Math.abs(x.total * x.scale);
  });
  const applyWavg = async (r) => {
    const g = parseFloat(String(prompt(`Increase factor % on "${r.name}" (the (1+$D)):`, '3') || '').replace(/,/g, ''));
    if (!Number.isFinite(g)) return;
    const estTotal = r.cal.reduce((a, x) => a + x, 0) * r.scale * (1 + g / 100);
    const mult = parseFloat(String(prompt(`MROUND multiple ($, 0 = no rounding) — annual total lands at ≈ ${money(estTotal)}${r.scale !== 1 ? ` (Minot ${money(r.total)} scaled to ${inp.units || 0} units)` : ''}:`, '10') || '').replace(/,/g, ''));
    if (!Number.isFinite(mult) || mult < 0) return;
    const res = fcWavg(S.bv, inp, r, g, mult);
    await put(res.months, res.driver);
  };
  // Troy 2026-11-09: "the WAVG should not need to ask what GL it should be tied to — it already
  // has the GL". When this GL has its own history that IS the source; the picker only opens
  // for a GL with no history of its own (it then has to borrow another line's shape).
  // (annual budgets only: the row's own statement line. An acquisition budget still picks between the seller's lines and the Minot comps.)
  let ownRow = S.bv.annual && !S.pickOther ? rows.find((r) => r.own && r.srcType === 'seller') : null;
  if (!ownRow && S.bv.annual && !S.pickOther) {
    // no T12 for this GL: its own current-year budget (also on the template), after a yes
    const bud = fcOwnSource(S.bv, gl, []);
    if (bud === false) return;
    if (bud) ownRow = { srcType: 'seller', basis: 'budget', name: bud.name, pcode: bud.pcode, cal: fcSellerCal(bud), scale: 1, total: bud.total, own: true };
  }
  if (ownRow) { applyWavg(ownRow); return; }
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.style.maxHeight = '420px';
  menu.style.overflow = 'auto';
  menu.innerHTML = `
    <div class="rm-head">Weighted avg (1-2-1) source for ${gl} ${esc(acc.name || '')}</div>
    <div style="padding:4px 6px"><input id="wa-filter" placeholder="filter…" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:4px 7px"></div>
    ${rows.map((r, i) => {
      const sm = r.srcType === 'seller' ? billingSmell(r.cal) : null;
      return `<button data-wa="${i}" ${r.own || r.pcode === acc.pcode ? '' : 'style="opacity:.75"'}>
      <span class="badge" style="margin:0 4px 0 0">${r.srcType === 'seller' ? (S.bv.annual ? 'T12' : 'Seller') : 'Minot'}</span>${esc(r.name.slice(0, 30))}${sm && !S.bv.annual ? ` <span class="warnflag" title="Non-accrual pattern: ${esc(sm.join('; '))} — likely bad bills">⚠</span>` : ''}
      <span class="muted" style="float:right">${r.scale !== 1 ? `${money(r.total)} → ${money(r.total * r.scale)} at ${inp.units || 0}u` : money(r.total)}${r.own ? ' · this GL' : r.pcode === acc.pcode ? ' · suggested' : ''}</span></button>`;
    }).join('')}`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 60)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelector('#wa-filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    menu.querySelectorAll('button[data-wa]').forEach((btn) => {
      btn.style.display = btn.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  menu.querySelectorAll('button[data-wa]').forEach((btn) => btn.addEventListener('click', async () => {
    const r = rows[Number(btn.dataset.wa)];
    menu.remove();
    await applyWavg(r);
  }));
}

/* Tie choosers: pick WHERE the gap goes instead of the app deciding. */
function openTieIncomeMenu(b, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const gap = S.bv.tieout.egi.variance;
  const current = (S.bv.budget.inputs || {}).tieIncomeGl || '5003';
  const CANDIDATES = ['5003', '5031', '5035', '5036', '5040', '5020', '5021'];
  const linesByGl = new Map(S.bv.lines.map((l) => [l.gl_code, l]));
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = `
    <div class="rm-head">Income is ${gap > 0 ? 'over' : 'under'} UW by ${money(Math.abs(gap))} — absorb via:</div>
    ${CANDIDATES.map((gl) => {
      const a = S.state.coa.find((x) => x.code === gl);
      if (!a) return '';
      const l = linesByGl.get(gl);
      const cur = l ? sumM(l.months) : 0;
      const locked = l && l.override;
      return `<button data-tg="${gl}" ${locked ? 'disabled title="overridden — unlock first"' : ''}>
        ${gl === current ? '✓ ' : ''}${gl} ${esc(a.name.slice(0, 26))} <span class="muted" style="float:right">${money(cur)}</span></button>`;
    }).join('')}`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 180)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelectorAll('button[data-tg]').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation(); menu.remove();
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/tie-income`, { gl: btn.dataset.tg });
    render();
  }));
}

function openTieNoiMenu(b, anchorBtn) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const gap = S.bv.tieout.noi.variance;
  const sel = new Set((S.bv.budget.inputs || {}).noiFlexPcodes || ['9', '11', '13', '14']);
  const inclF = (S.bv.budget.inputs || {}).noiFlexFormulas === true;
  const CATS = [['6', 'Insurance'], ['8', 'RE & PP Taxes'], ['9', 'Admin & Acct'], ['10', 'Payroll'], ['11', 'Marketing'], ['12', 'Utilities'], ['13', 'R&M'], ['14', 'Rehab / Reserves']];
  // what CAN the tie actually move in each category?
  const SCALABLE = new Set(['wavg', 't3avg', 'sellerLine', 'perUnitComp', 't12curve', 'smooth']);
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const room = {};
  for (const l of S.bv.lines) {
    const a = coaByCode.get(l.gl_code);
    if (!a || a.kind !== 'detail' || !a.pcode) continue;
    const ann = sumM(l.months);
    if (!ann) continue;
    const r = (room[a.pcode] = room[a.pcode] || { free: 0, formula: 0 });
    if (!l.override) r.free += ann;
    else if (SCALABLE.has((l.driver || {}).method)) r.formula += ann;
  }
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = `
    <div class="rm-head">NOI is ${gap > 0 ? 'over' : 'under'} UW by ${money(Math.abs(gap))} — scale these categories:</div>
    ${CATS.map(([p, label]) => {
      const r = room[p] || { free: 0, formula: 0 };
      return `<label><input type="checkbox" data-tf="${p}" ${sel.has(p) ? 'checked' : ''}> ${label}
        <span class="muted" style="float:right">${r.free ? money(r.free) : '<b style="color:var(--warn)">nothing free</b>'}${r.formula ? ` · fx ${money(r.formula)}` : ''}</span></label>`;
    }).join('')}
    <label title="Let the tie also scale WAVG/T3/Seller/T12C/Minot/Smooth-driven lines in the chosen categories. Manual cells, typed totals, zeros and linked lines are never touched. Scaled formula lines get a * (revised)."><input type="checkbox" data-tff="1" ${inclF ? 'checked' : ''}> <b>Also scale formula-driven lines</b> (copied budgets often have nothing else free)</label>
    <button data-go="1" style="color:var(--accent); font-weight:600">Tie NOI</button>`;
  const rct = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rct.left + window.scrollX - 180)}px`;
  menu.style.top = `${rct.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  menu.querySelector('[data-go]').addEventListener('click', async () => {
    const flex = [...menu.querySelectorAll('[data-tf]')].filter((c) => c.checked).map((c) => c.dataset.tf);
    const includeFormulas = menu.querySelector('[data-tff]').checked;
    menu.remove();
    if (!flex.length) return;
    pushUndo();
    S.bv = await POST(`/budgets/${b.id}/tie-noi`, { flexPcodes: flex, includeFormulas });
    render();
    const left = S.bv.tieout.noi.variance;
    if (Math.abs(left) >= 1) {
      alert(`NOI is still off UW by ${money(Math.abs(left))}.\n\nThe chosen categories don't have enough scalable dollars — everything else in them is manually overridden (or the tie would push lines negative). Options: tick "Also scale formula-driven lines", pick more categories, or unlock (🔓) lines in the flex categories.`);
    }
  });
}

/* Bulk MROUND dialog: pick a multiple, tick exactly which lines it applies
   to. Engine-allocated lines are pre-checked; the "specific" formulas (GPR,
   LTL, vacancy, mgmt fee, interest, wages, recovery, charges) are not. */
function openRoundDialog(b) {
  const dlg = document.getElementById('round-dlg');
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const AUTO = new Set(['catShare', 'perUnitComp', 't3avg', 'sellerLine', 'sellerUtil', 'burdenRatio']);
  const cands = S.bv.lines
    .filter((l) => l.months.some((v) => v) || l.round)
    .map((l) => {
      const a = coaByCode.get(l.gl_code) || {};
      return { gl: l.gl_code, name: a.name || '', section: a.section || '', annual: sumM(l.months),
               suggested: AUTO.has((l.driver || {}).method) && !l.override, tag: drvMeta(l).tag, round: l.round || 0 };
    })
    .sort((x, y) => Number(x.gl) - Number(y.gl));
  const bySection = {};
  for (const c of cands) (bySection[c.section] = bySection[c.section] || []).push(c);
  dlg.innerHTML = `
    <h2>Bulk MROUND — standing rounding (not a lock)</h2>
    <p class="muted" style="margin:0 0 8px; font-size:12px">Sets a rounding multiple ON the selected lines: applies now and re-applies automatically whenever formulas regenerate. Lines stay live on their formulas. Multiple 0 clears rounding.</p>
    <div class="row">
      <div class="fld"><label>Multiple $ (0 = clear)</label><input id="rd-mult" value="10" style="width:90px"></div>
      ${[0, 5, 10, 25, 50, 100].map((m) => `<button class="btn sub" data-preset="${m}">${m === 0 ? 'Clear' : '$' + m}</button>`).join('')}
      <span class="spacer" style="flex:1"></span>
      <button class="btn sub" id="rd-sugg">Suggested</button>
      <button class="btn sub" id="rd-rounded">Currently rounded</button>
      <button class="btn sub" id="rd-all">All</button>
      <button class="btn sub" id="rd-none">None</button>
    </div>
    <div style="max-height:46vh; overflow:auto; margin-top:10px; border:1px solid var(--line); border-radius:8px; padding:6px 10px">
      ${Object.entries(bySection).map(([sec, list]) => `
        <div style="margin:6px 0 2px"><label style="font-weight:650; font-size:12px; color:var(--dim); text-transform:uppercase">
          <input type="checkbox" data-sec="${esc(sec)}"> ${esc(sec.replace(/_/g, ' '))}</label></div>
        ${list.map((c) => `<label style="display:inline-block; width:49%; font-size:12.3px; padding:1px 0">
          <input type="checkbox" data-rd="${c.gl}" data-secof="${esc(c.section)}" data-sugg="${c.suggested ? 1 : 0}" data-rounded="${c.round ? 1 : 0}" ${c.suggested ? 'checked' : ''}>
          ${c.gl} ${esc(c.name.slice(0, 24))} <span class="muted">${money(c.annual)} · ${c.tag}${c.round ? ` · ≈$${c.round}` : ''}</span></label>`).join('')}`).join('')}
    </div>
    <div class="err" id="rd-err"></div>
    <div class="foot">
      <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">Rounding drift shows as small tie-out variance — re-tie NOI if you want it exact.</span>
      <button class="btn sub" id="rd-x">Cancel</button>
      <button class="btn" id="rd-go">Apply</button>
    </div>`;
  const boxes = () => [...dlg.querySelectorAll('[data-rd]')];
  dlg.querySelectorAll('[data-preset]').forEach((p) => p.addEventListener('click', () => { dlg.querySelector('#rd-mult').value = p.dataset.preset; }));
  dlg.querySelector('#rd-sugg').addEventListener('click', () => boxes().forEach((c) => { c.checked = c.dataset.sugg === '1'; }));
  dlg.querySelector('#rd-rounded').addEventListener('click', () => boxes().forEach((c) => { c.checked = c.dataset.rounded === '1'; }));
  dlg.querySelector('#rd-all').addEventListener('click', () => boxes().forEach((c) => { c.checked = true; }));
  dlg.querySelector('#rd-none').addEventListener('click', () => boxes().forEach((c) => { c.checked = false; }));
  dlg.querySelectorAll('[data-sec]').forEach((s) => s.addEventListener('change', () => {
    boxes().filter((c) => c.dataset.secof === s.dataset.sec).forEach((c) => { c.checked = s.checked; });
  }));
  dlg.querySelector('#rd-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#rd-go').addEventListener('click', async () => {
    const multiple = parseFloat(String(dlg.querySelector('#rd-mult').value).replace(/,/g, ''));
    const gls = boxes().filter((c) => c.checked).map((c) => c.dataset.rd);
    if (!Number.isFinite(multiple) || multiple < 0) { dlg.querySelector('#rd-err').textContent = 'Enter a multiple ≥ 0 (0 clears)'; return; }
    if (!gls.length) { dlg.querySelector('#rd-err').textContent = 'Pick at least one line'; return; }
    try {
      pushUndo();
      S.bv = await POST(`/budgets/${b.id}/round`, { multiple, gls });
      render();
    } catch (e) { dlg.querySelector('#rd-err').textContent = e.message; }
  });
  dlg.showModal();
}

/* ---------------- save points (persisted iterations) ----------------
   Named server-side snapshots of the whole budget (lines + inputs). Restore
   brings one back verbatim; a "before restoring" point is captured first so
   a restore can itself be undone. */
function openSavePoints(b) {
  const dlg = document.getElementById('sp-dlg');
  const paint = () => {
    const sps = S.bv.savePoints || [];
    dlg.innerHTML = `
      <h2>Save points — ${sps.length} iteration${sps.length === 1 ? '' : 's'} kept</h2>
      <div class="row">
        <div class="fld" style="flex:1"><label>Name this iteration</label><input id="sp-name" placeholder="e.g. pre-utility rework · sent to review · v2" style="width:100%"></div>
        <button class="btn" id="sp-save" style="align-self:flex-end">⎘ Save current</button>
      </div>
      <div style="max-height:46vh; overflow:auto; margin-top:10px; border:1px solid var(--line); border-radius:8px">
        ${sps.length ? `<table class="list" style="width:100%"><tr><th>Save point</th><th>NOI</th><th>Income</th><th>OpEx</th><th>Overrides</th><th>By</th><th>When</th><th></th></tr>
          ${sps.map((s) => {
            const sm = s.summary || {};
            return `<tr><td>${esc(s.name)}</td>
              <td>${money(sm.noi)}</td><td>${money(sm.income)}</td><td>${money(sm.expense)}</td>
              <td class="muted">${sm.overrides ?? ''}</td>
              <td class="muted">${esc(s.created_by)}</td>
              <td class="muted">${new Date(s.created_at).toLocaleString()}</td>
              <td style="white-space:nowrap">
                <button class="rb" data-sprestore="${s.id}" title="Restore this iteration verbatim (current state is saved first)">⟲ restore</button>
                <button class="rb" data-spdel="${s.id}" title="Delete this save point">🗑</button>
              </td></tr>`;
          }).join('')}</table>` : '<p class="muted" style="padding:10px">No save points yet — capture one before big changes (copies, releases, re-links).</p>'}
      </div>
      <div class="err" id="sp-err"></div>
      <div class="foot"><button class="btn sub" id="sp-x">Close</button></div>`;
    // NOTE: no render() while the dialog is open — a full re-render would
    // replace the dialog element out from under us; the grid refreshes on Close
    dlg.querySelector('#sp-x').addEventListener('click', () => { dlg.close(); render(); });
    dlg.querySelector('#sp-save').addEventListener('click', async () => {
      try {
        S.bv = await POST(`/budgets/${b.id}/snapshots`, { name: dlg.querySelector('#sp-name').value });
        paint();
      } catch (e) { dlg.querySelector('#sp-err').textContent = e.message; }
    });
    dlg.querySelectorAll('[data-sprestore]').forEach((x) => x.addEventListener('click', async () => {
      if (!confirm('Restore this iteration? The current state is saved as its own point first.')) return;
      try {
        S.bv = await POST(`/budgets/${b.id}/snapshots/${x.dataset.sprestore}/restore`);
        S.undo = { budgetId: b.id, stack: [] };   // undo stack belongs to the old iteration
        paint();
      } catch (e) { dlg.querySelector('#sp-err').textContent = e.message; }
    }));
    dlg.querySelectorAll('[data-spdel]').forEach((x) => x.addEventListener('click', async () => {
      if (!confirm('Delete this save point permanently?')) return;
      try {
        S.bv = await DEL(`/budgets/${b.id}/snapshots/${x.dataset.spdel}`);
        paint();
      } catch (e) { dlg.querySelector('#sp-err').textContent = e.message; }
    }));
  };
  paint();
  dlg.showModal();
}

/* ---------------- overrides audit / lock release ----------------
   The old bulk-MROUND LOCKED lines (override=true, driver manual) instead of
   setting a standing multiple — those leftovers masquerade as manual work.
   This dialog lists every override, flags MAN lines whose months sit in exact
   $ multiples as likely round-locks, and releases them back to their live
   engine formula with the detected multiple as a standing MROUND. */
function detectLockMultiple(months) {
  const nz = months.filter((v) => v);
  if (!nz.length) return 0;
  for (const m of [1000, 500, 300, 250, 100]) {
    if (nz.every((v) => Math.abs(Math.round(v) - v) < 0.005 && Math.round(Math.abs(v)) % m === 0)) return m;
  }
  return 0;
}
function openOverridesAudit(b) {
  const dlg = document.getElementById('ovr-dlg');
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const rows = S.bv.lines.filter((l) => l.override).map((l) => {
    const a = coaByCode.get(l.gl_code) || {};
    const dm = drvMeta(l);
    const isMan = !l.driver || !l.driver.method || l.driver.method === 'manual';
    const lockMult = isMan ? detectLockMultiple(l.months) : 0;
    const zeroed = !l.months.some((v) => v);
    return { gl: l.gl_code, name: a.name || '', dm, lockMult, zeroed, annual: sumM(l.months), round: l.round || 0 };
  }).sort((x, y) => Number(x.gl) - Number(y.gl));
  const locks = rows.filter((r) => r.lockMult).length;
  dlg.innerHTML = `
    <h2>Overridden lines — ${rows.length} on this budget</h2>
    <p class="muted" style="margin:0 0 8px; font-size:12px">MAN lines whose months all sit in exact $ multiples are usually leftovers of the old bulk-MROUND, which <b>locked</b> lines instead of setting a standing multiple. Releasing puts a line back on its live engine formula with the detected multiple as a standing MROUND — same rounded look, real formula. ${locks ? `<b>${locks} likely round-lock${locks > 1 ? 's' : ''} detected (pre-checked).</b>` : 'No round-locks detected.'}</p>
    <div class="row" style="margin:0 0 6px">
      <button class="btn sub" id="ov-all">All</button>
      <button class="btn sub" id="ov-locks">Round-locks only</button>
      <button class="btn sub" id="ov-none">None</button>
    </div>
    <div style="max-height:46vh; overflow:auto; border:1px solid var(--line); border-radius:8px; padding:6px 10px">
      ${rows.map((r, i) => `<label style="display:block; font-size:12.3px; padding:2px 0">
        <input type="checkbox" data-ov="${i}" data-lock="${r.lockMult ? 1 : 0}" data-zero="${r.zeroed ? 1 : 0}" ${r.lockMult ? 'checked' : ''}>
        ${r.gl} ${esc(r.name.slice(0, 32))} <span class="drv ${r.dm.cls}" style="margin:0 4px">${r.dm.tag}</span>
        <span class="muted">${money(r.annual)} · ${r.zeroed ? '<b>zeroed out — release would let the engine refill it</b> · ' : ''}${esc(r.dm.label.slice(0, 55))}${r.lockMult ? ` · <b>likely $${r.lockMult} round-lock</b>` : ''}${r.round ? ` · ≈$${r.round}` : ''}</span></label>`).join('')}
    </div>
    <div class="err" id="ov-err"></div>
    <div class="foot">
      <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">Release = unlock + standing MROUND (where detected) + one recalc. Ties re-apply. One Undo reverses everything.</span>
      <button class="btn sub" id="ov-x">Close</button>
      <button class="btn" id="ov-go" ${rows.length ? '' : 'disabled'}>Release selected → live formulas</button>
    </div>`;
  const ovBoxes = () => [...dlg.querySelectorAll('[data-ov]')];
  // "All" deliberately skips zeroed-out lines — releasing one lets the engine
  // refill a GL that was silenced on purpose; tick those individually
  dlg.querySelector('#ov-all').addEventListener('click', () => ovBoxes().forEach((c) => { c.checked = c.dataset.zero !== '1'; }));
  dlg.querySelector('#ov-locks').addEventListener('click', () => ovBoxes().forEach((c) => { c.checked = c.dataset.lock === '1'; }));
  dlg.querySelector('#ov-none').addEventListener('click', () => ovBoxes().forEach((c) => { c.checked = false; }));
  dlg.querySelector('#ov-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#ov-go').addEventListener('click', async () => {
    const go = dlg.querySelector('#ov-go');
    const picked = [...dlg.querySelectorAll('[data-ov]')].filter((c) => c.checked).map((c) => rows[Number(c.dataset.ov)]);
    if (!picked.length) { dlg.querySelector('#ov-err').textContent = 'Pick at least one line'; return; }
    go.disabled = true;
    try {
      pushUndo();
      // standing MROUNDs first (grouped), so the recalc re-applies them
      const byMult = {};
      for (const r of picked) if (r.lockMult && !r.round) (byMult[r.lockMult] = byMult[r.lockMult] || []).push(r.gl);
      for (const [multiple, gls] of Object.entries(byMult)) {
        S.bv = await POST(`/budgets/${b.id}/round`, { multiple: Number(multiple), gls });
      }
      let n = 0;
      for (const r of picked) {
        go.textContent = `Releasing ${++n}/${picked.length}…`;
        S.bv = await PUT(`/budgets/${b.id}/lines/${r.gl}`, { override: false });
      }
      S.bv = await POST(`/budgets/${b.id}/recalc`);
      dlg.close();
      render();
    } catch (e) {
      dlg.querySelector('#ov-err').textContent = e.message;
      go.disabled = false; go.textContent = 'Release selected → live formulas';
    }
  });
  dlg.showModal();
}

/* ---------------- formula copier ----------------
   Replay another budget's named formulas (WAVG, T3, Seller line, Minot $/unit)
   onto THIS budget — every formula re-evaluates against this property's OWN
   data (its seller statement, comps scaled to its units), so nothing from the
   source property carries over. Fixed values (manual edits, typed totals,
   flats, zeros) are listed but never copied. */
/* Re-evaluate one row-tool formula (its saved driver) against a budget view's OWN data: its seller T12, its comps at
   its unit count, its own lines. Shared by "Copy formulas from another budget" and the formula-set replay (Troy
   2026-11-18: sets now carry these lines). Returns { res: { months, driver } | null, why }. */
function fcReplay(bv, gl, d) {
  const tinp = bv.budget.inputs || {};
  const acc = (S.state.coa || []).find((a) => a.code === gl) || {};
  let res = null, why = '';
  if (d.method === 'perUnitComp') {
    res = fcMinot(bv, tinp, gl, d.pcode || acc.pcode);
    if (!res) why = 'no Minot comp data for this GL on this budget';
  } else if (d.method === 't3avg') {
    res = fcT3avg(bv, tinp, d.src || gl, d.pct || 0);
    if (!res) why = 'no Minot comp shape for the source GL on this budget';
  } else if (d.method === 'sellerLine') {
    const row = d.basis === 'budget' ? fcBudgetRow(bv, gl) : fcFindSeller(bv, d.name);
    if (row) res = fcSellerLine(bv, tinp, row, d.pct || 0);
    else why = d.basis === 'budget' ? 'no current-year budget for this GL on this budget' : `no seller line named "${d.name || '?'}" on this budget's T12`;
  } else if (d.method === 't12curve') {
    const row = d.basis === 'budget' ? fcBudgetRow(bv, gl) : fcFindSeller(bv, d.name);
    if (row) res = fcT12Curve(bv, tinp, row, d.pct || 0, d.shape, gl, Math.min(d.mult || 0, 10), d.weights || null);   // an old MROUND is held to $10
    else why = `no seller line named "${d.name || '?'}" on this budget's T12`;
  } else if (d.method === 'linkLine') {
    // live on the server: seed the months from this budget's own source line
    const src = (bv.lines || []).find((x) => x.gl_code === d.src);
    if (src) res = { months: src.months.map((v) => Math.round(v * (d.weight || 1) * 100) / 100), driver: { method: 'linkLine', src: d.src, srcName: d.srcName || '', weight: d.weight ?? 1 } };
    else why = `no line ${d.src || '?'} on this budget`;
  } else if (d.method === 'wavg') {
    const rows = fcWavgRows(bv, tinp, gl);
    let row = null;
    if (d.basis === 'budget') {
      const bud = fcBudgetRow(bv, gl);
      if (bud) row = { srcType: 'seller', basis: 'budget', name: bud.name, pcode: bud.pcode, cal: fcSellerCal(bud), scale: 1, total: bud.total, own: true };
      else why = 'no current-year budget for this GL on this budget';
    } else if (d.srcType === 'seller') {
      const want = String(d.srcName || '').trim().toLowerCase();
      row = rows.find((r) => r.srcType === 'seller' && r.name.trim().toLowerCase() === want)
         || rows.find((r) => r.srcType === 'seller' && r.name.trim().toLowerCase().startsWith(want));
      if (!row) why = `no seller line named "${d.srcName || '?'}" on this budget's T12`;
    } else {
      const glCode = String(d.srcName || '').match(/^(\S+)/)?.[1];
      row = rows.find((r) => r.srcType === 'comp' && r.glCode === glCode);
      if (!row) why = `no Minot comp line ${glCode || '?'} on this budget`;
    }
    if (row) res = fcWavg(bv, tinp, row, d.pct || 0, Math.min(d.mult || 0, 10));   // an old MROUND is held to $10 (Troy 2026-11-30)
  } else why = `unknown formula ${d.method || '?'}`;
  return { res, why };
}

/* After a formula set is given to a budget (Troy 2026-11-18: "I just saved CWND, but it is not transferring over
   properly to RRND ... ties to other budgets, fits, smoothing, ties to other GL's"): the parts that need THIS budget's
   own data are replayed here, in order — the row-tool lines and links, then smoothing on top of the formulas, then the
   compare-card ties (re-solved against this budget's UW). A line typed by hand on this budget is never touched.
   Returns what happened, for the report. */
async function replayFormulaSet(b, rp) {
  const out = { lines: [], smooth: [], ties: [], skipped: [] };
  if (!rp) return out;
  const coaName = (gl) => `${gl} ${(((S.state.coa || []).find((a) => a.code === gl)) || {}).name || ''}`.trim();
  const lineOf = (gl) => (S.bv.lines || []).find((x) => x.gl_code === gl);
  const RECIPE = new Set(['wavg', 't3avg', 'sellerLine', 'perUnitComp', 't12curve', 'linkLine']);
  const entries = Object.entries(rp.lines || {});
  for (const [gl, r] of entries) {
    if (!r.recipe && !r.link) continue;
    const l = lineOf(gl);
    if (l && l.override && !(l.driver && RECIPE.has(l.driver.method))) { out.skipped.push(`${coaName(gl)}: typed by hand on this budget`); continue; }
    const { res, why } = fcReplay(S.bv, gl, r.link ? { method: 'linkLine', ...r.link } : r.recipe);
    if (!res) { out.skipped.push(`${coaName(gl)}: ${why}`); continue; }
    try {
      S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months: res.months, driver: res.driver });
      out.lines.push(`${coaName(gl)} · ${drvMeta({ gl_code: gl, months: res.months, driver: res.driver, override: true }).tag}`);
    } catch (e) { out.skipped.push(`${coaName(gl)}: ${e.message}`); }
  }
  for (const [gl, r] of entries) {
    if (!r.smooth) continue;
    const l = lineOf(gl);
    if (!l || !l.months.some((v) => v)) { out.skipped.push(`${coaName(gl)}: nothing on this line to smooth`); continue; }
    const d = l.driver || {};
    if (d.method === 'linkLine') { out.skipped.push(`${coaName(gl)}: follows another line, so it is not smoothed`); continue; }
    if (l.override && !RECIPE.has(d.method) && !d.smooth) { out.skipped.push(`${coaName(gl)}: typed by hand on this budget`); continue; }
    if (d.method === 'contract') { out.skipped.push(`${coaName(gl)}: a contract line here — not smoothed`); continue; }
    const sm = smoothMonths(l.months, { gl, round: 5 });
    const { hard: _typed, ...p2 } = d;
    try {
      S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months: sm.months, driver: { ...p2, smooth: { passes: r.smooth, mult: 5 } } });
      out.smooth.push(coaName(gl));
    } catch (e) { out.skipped.push(`${coaName(gl)}: ${e.message}`); }
  }
  if ((rp.ties || []).length) {
    const TIE_NAME = { rental: 'Total rental income', income: 'Total income', opex: 'OpEx', noi: 'NOI' };
    if (!acqRuns()) out.skipped.push(`compare-card ties (${rp.ties.map((t) => TIE_NAME[t.key] || ACQ_CAT[t.key] || t.key).join(', ')}): this budget does not run off the acquisition plan, so they were not re-tied`);
    else for (const t of rp.ties) {
      const nm = TIE_NAME[t.key] || ACQ_CAT[t.key] || t.key;
      try { S.bv = await POST(`/budgets/${b.id}/tie-growth`, { pcode: t.key, pct: t.pct }); out.ties.push(`${nm} at ${t.pct >= 0 ? '+' : ''}${(t.pct * 100).toFixed(2)}% vs UW`); }
      catch (e) { out.skipped.push(`tie ${nm}: ${e.message}`); }
    }
  }
  return out;
}
function replayReportHtml(rp, out) {
  const li = (xs) => xs.map((x) => `<li>${esc(x)}</li>`).join('');
  const c = (rp && rp.carried) || {};
  const A = { vacancyPct: 'vacancy %', vacancyMonthPct: 'vacancy % by month', vacancyExpWeight: 'vacancy curve weight', pctGpr: '% of GPR lines (DQ, concessions…)', collectPct: 'prior-period collections %', recoveryPct: 'bad debt recovery %', collectionFeePct: 'collection fee %', utilRecoveryPct: 'utility recovery %', acqFit: 'plan fit %', growthTargets: 'compare-card targets', growthTargetsT3: 'T3 targets', tieBasis: 'tie basis' };
  const assume = rp && rp.assume !== false ? (c.assume || []).map((k) => A[k] || k) : [];
  return `<div style="font-size:12.5px">
    <p style="margin:0 0 6px"><b>Applied.</b> ${c.rules || 0} line formulas${c.fits ? `, ${c.fits} fits` : ''}${c.curves ? `, ${c.curves} seasonality picks` : ''}${assume.length ? `; assumptions: ${esc(assume.join(', '))}` : ''}.${rp && rp.released && rp.released.length ? ` ${rp.released.length} line${rp.released.length === 1 ? '' : 's'} built by a row tool here were put back on the set's formula.` : ''}</p>
    ${out.lines.length ? `<p style="margin:6px 0 2px"><b>Rebuilt on this property's own data</b> (${out.lines.length})</p><ul style="margin:0 0 0 18px">${li(out.lines)}</ul>` : ''}
    ${out.smooth.length ? `<p style="margin:6px 0 2px"><b>Smoothed</b> (${out.smooth.length})</p><ul style="margin:0 0 0 18px">${li(out.smooth)}</ul>` : ''}
    ${out.ties.length ? `<p style="margin:6px 0 2px"><b>Re-tied to this budget's UW</b></p><ul style="margin:0 0 0 18px">${li(out.ties)}</ul>` : ''}
    ${out.skipped.length ? `<p style="margin:6px 0 2px"><b>Not carried</b> (${out.skipped.length})</p><ul style="margin:0 0 0 18px" class="muted">${li(out.skipped)}</ul>` : ''}
  </div>`;
}

function openCopyFormulas(b) {
  const dlg = document.getElementById('copy-dlg');
  const coaByCode = new Map(S.state.coa.map((a) => [a.code, a]));
  const sources = S.state.budgets.filter((x) => x.id !== b.id);
  if (!sources.length) { alert('No other budgets to copy from.'); return; }
  const RECOMPUTABLE = new Set(['wavg', 't3avg', 'sellerLine', 'perUnitComp', 't12curve', 'linkLine']);
  let plan = null;

  const buildPlan = async (srcId) => {
    const srcBv = await GET(`/budgets/${srcId}`);
    const tinp = S.bv.budget.inputs || {};
    const items = [];   // resolvable formulas
    const skipped = []; // fixed values + unresolvable
    for (const l of srcBv.lines) {
      const d = l.driver || {};
      const acc = coaByCode.get(l.gl_code) || {};
      const label = `${l.gl_code} ${acc.name || ''}`;
      if (!l.override) continue;                       // engine lines — the target's engine already is the "this property" version
      if (!RECOMPUTABLE.has(d.method)) {
        // a ZERO-OUT is structural, not a dollar value — it's the part of the
        // recipe that KILLS a GL's engine share (commercial rent etc.). Not
        // copying these left the target's engine shares alive and inflated
        // the category. Copy them.
        if (!l.months.some((v) => v)) {
          const tl = S.bv.lines.find((x) => x.gl_code === l.gl_code);
          items.push({
            gl: l.gl_code, label, months: Array(12).fill(0), driver: { method: 'zero' },
            fx: { cls: 'drv-int', tag: 'ZERO', label: 'Zero out (kills the engine share)' },
            newAnnual: 0,
            replaces: tl && tl.override ? 'replaces an override here' : '',
          });
        } else {
          skipped.push({ label, why: 'fixed value (manual / typed total / flat) — set it here directly' });
        }
        continue;
      }
      const { res, why } = fcReplay(S.bv, l.gl_code, d);
      if (res) {
        const tl = S.bv.lines.find((x) => x.gl_code === l.gl_code);
        items.push({
          gl: l.gl_code, label, months: res.months, driver: res.driver,
          fx: drvMeta({ ...l, driver: res.driver, override: true }),
          newAnnual: res.months.reduce((a, v) => a + v, 0),
          replaces: tl && tl.override ? 'replaces an override here' : '',
        });
      } else skipped.push({ label, why });
    }
    // standing MROUND multiples on the source (engine lines included)
    const rounds = srcBv.lines.filter((l) => l.round > 0).map((l) => ({ gl: l.gl_code, multiple: l.round }));
    return { srcBv, items, skipped, rounds };
  };

  const paint = () => {
    const p = plan;
    dlg.innerHTML = `
      <h2>Copy formulas from another budget</h2>
      <p class="muted" style="margin:0 0 8px; font-size:12px">Replays the source's named formulas (WAVG, T3, Seller line, Minot $/unit) using <b>this property's own data</b> — its seller statement, comps at its unit count. Nothing references the source property. <b>Zero-outs copy too</b> — they're the part of the recipe that kills a GL's engine share (commercial rent etc.). Dollar values (manual edits, typed totals, flats) don't copy. Finishes with a recalc so ties, standing MROUNDs and inactive-GL exclusions land consistently.</p>
      <div class="row">
        <div class="fld"><label>Source budget</label>
          <select id="cf-src">${sources.map((x) => `<option value="${x.id}" ${p && p.srcBv.budget.id === x.id ? 'selected' : ''}>${esc(x.property_code)} ${x.year} — ${esc(x.label || '')}</option>`).join('')}</select></div>
      </div>
      ${!p ? '<p class="muted">Loading…</p>' : `
      <div style="max-height:40vh; overflow:auto; margin-top:8px; border:1px solid var(--line); border-radius:8px; padding:6px 10px">
        ${p.items.length ? p.items.map((it, i) => `<label style="display:block; font-size:12.3px; padding:2px 0">
          <input type="checkbox" data-cf="${i}" checked>
          ${esc(it.label.slice(0, 40))} <span class="drv ${it.fx.cls}" style="margin:0 4px">${it.fx.tag}</span>
          <span class="muted">${esc(it.fx.label.slice(0, 60))} → Year 1 ${money(it.newAnnual)}${it.replaces ? ' · ' + it.replaces : ''}</span></label>`).join('')
          : '<p class="muted">No transferable formulas on the source budget.</p>'}
        ${p.skipped.length ? `<div style="margin-top:8px; border-top:1px solid var(--line); padding-top:6px">
          <b style="font-size:11.5px; color:var(--dim)">NOT copied:</b>
          ${p.skipped.map((s) => `<div class="muted" style="font-size:11.5px">✗ ${esc(s.label.slice(0, 40))} — ${esc(s.why)}</div>`).join('')}</div>` : ''}
      </div>
      <div class="row" style="margin-top:8px">
        ${p.rounds.length ? `<label style="align-self:center"><input type="checkbox" id="cf-rounds" checked> Copy standing MROUND multiples (${p.rounds.length} lines)</label>` : ''}
      </div>`}
      <div class="err" id="cf-err"></div>
      <div class="foot">
        <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">One Undo step reverses the whole copy.</span>
        <button class="btn sub" id="cf-x">Cancel</button>
        <button class="btn" id="cf-go" ${p && p.items.length ? '' : 'disabled'}>Apply</button>
      </div>`;
    dlg.querySelector('#cf-x').addEventListener('click', () => dlg.close());
    dlg.querySelector('#cf-src').addEventListener('change', async (e) => {
      plan = null; paint();
      plan = await buildPlan(Number(e.target.value)); paint();
    });
    const go = dlg.querySelector('#cf-go');
    if (go) go.addEventListener('click', async () => {
      const picked = [...dlg.querySelectorAll('[data-cf]')].filter((c) => c.checked).map((c) => plan.items[Number(c.dataset.cf)]);
      const doRounds = dlg.querySelector('#cf-rounds')?.checked && plan.rounds.length;
      if (!picked.length && !doRounds) { dlg.querySelector('#cf-err').textContent = 'Pick at least one formula'; return; }
      go.disabled = true;
      try {
        pushUndo();
        let n = 0;
        for (const it of picked) {
          go.textContent = `Applying ${++n}/${picked.length}…`;
          S.bv = await PUT(`/budgets/${b.id}/lines/${it.gl}`, { months: it.months, driver: it.driver });
        }
        if (doRounds) {
          // group by multiple — one round call per distinct multiple
          const byMult = {};
          for (const r of plan.rounds) (byMult[r.multiple] = byMult[r.multiple] || []).push(r.gl);
          for (const [multiple, gls] of Object.entries(byMult)) {
            S.bv = await POST(`/budgets/${b.id}/round`, { multiple: Number(multiple), gls });
          }
        }
        // land the budget consistent: regenerate engine lines (inactive GLs
        // zero out), re-apply ties and standing rounds
        go.textContent = 'Recalculating…';
        S.bv = await POST(`/budgets/${b.id}/recalc`);
        dlg.close();
        render();
      } catch (e2) {
        dlg.querySelector('#cf-err').textContent = e2.message;
        go.disabled = false; go.textContent = 'Apply';
      }
    });
  };

  paint();
  dlg.showModal();
  buildPlan(sources[0].id).then((p) => { plan = p; paint(); })
    .catch((e) => { dlg.querySelector('#cf-err').textContent = e.message; });
}

/* ---------------- payroll model editor ----------------
   Edit the model's per-property wage aggregates IN PLACE — when a re-upload
   or repoint isn't the fix, change the numbers here; every budget linked to
   this model regenerates (wage-line overrides in budgets are still kept). */
async function openPayrollEditor(id) {
  const dlg = document.getElementById('pm-dlg');
  const m = await GET(`/payroll-models/${id}`);
  const gls = [['6402', 'Admin'], ['6404', 'Maintenance'], ['6405', 'Landscaping'], ['6407', 'Rover']];
  const codes = Object.keys(m.properties || {}).sort();
  dlg.innerHTML = `
    <h2>Edit payroll model</h2>
    <div class="row"><div class="fld"><label>Model name</label><input id="pme-label" value="${esc(m.label || '')}" style="min-width:280px"></div></div>
    <div style="max-height:50vh; overflow:auto; margin-top:8px">
      <table class="list"><tr><th>Property</th>${gls.map(([g, l]) => `<th>${g} ${l}</th>`).join('')}<th>Total</th></tr>
      ${codes.map((c) => `<tr><td><b>${esc(c)}</b></td>
        ${gls.map(([g]) => `<td><input data-pme="${c}:${g}" value="${(m.properties[c] || {})[g] ?? 0}" style="width:92px; text-align:right"></td>`).join('')}
        <td class="pme-tot" data-tot="${c}"><b>${money(gls.reduce((a, [g]) => a + ((m.properties[c] || {})[g] || 0), 0))}</b></td></tr>`).join('')}</table>
    </div>
    <div class="row" style="margin-top:8px">
      <button class="btn sub" id="pme-move65" title="Landscaping is contracted work, not payroll — folds every property's 6405 into 6404 and zeroes 6405 (in the fields; Save applies it)">6405 → 6404 (landscaping is not payroll)</button>
      <button class="btn sub" id="pme-addprop" title="Add a property row this model is missing (e.g. the parser didn't find it)">＋ Add property</button>
      <label style="align-self:center" title="Point EVERY budget at this model when saving — the recovery move when budgets got detached"><input type="checkbox" id="pme-linkall" checked> Link ALL budgets to this model</label>
    </div>
    <div class="err" id="pme-err"></div>
    <div class="foot">
      <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">Saving regenerates every linked budget. Benefits/bonuses follow the new wage totals via the Minot ratios.</span>
      <button class="btn sub" id="pme-x">Cancel</button>
      <button class="btn" id="pme-go">Save & regenerate</button>
    </div>`;
  const recalcTot = () => {
    for (const c of codes) {
      const tot = gls.reduce((a, [g]) => a + (parseFloat(String(dlg.querySelector(`[data-pme="${c}:${g}"]`).value).replace(/,/g, '')) || 0), 0);
      dlg.querySelector(`[data-tot="${c}"]`).innerHTML = `<b>${money(tot)}</b>`;
    }
  };
  dlg.querySelectorAll('[data-pme]').forEach((x) => x.addEventListener('input', recalcTot));
  dlg.querySelector('#pme-move65').addEventListener('click', () => {
    for (const c of codes) {
      const from = dlg.querySelector(`[data-pme="${c}:6405"]`);
      const to = dlg.querySelector(`[data-pme="${c}:6404"]`);
      const v = parseFloat(String(from.value).replace(/,/g, '')) || 0;
      if (v) {
        to.value = String(Math.round(((parseFloat(String(to.value).replace(/,/g, '')) || 0) + v) * 100) / 100);
        from.value = '0';
      }
    }
    recalcTot();
  });
  dlg.querySelector('#pme-addprop').addEventListener('click', () => {
    const code = String(prompt('Property code to add (e.g. cwnd):', '') || '').trim().toLowerCase();
    if (!code || codes.includes(code)) return;
    codes.push(code);
    dlg.querySelector('table.list').insertAdjacentHTML('beforeend', `<tr><td><b>${esc(code)}</b></td>
      ${gls.map(([g]) => `<td><input data-pme="${code}:${g}" value="0" style="width:92px; text-align:right"></td>`).join('')}
      <td class="pme-tot" data-tot="${esc(code)}"><b>${money(0)}</b></td></tr>`);
    dlg.querySelectorAll(`[data-pme^="${code}:"]`).forEach((x) => x.addEventListener('input', recalcTot));
  });
  dlg.querySelector('#pme-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#pme-go').addEventListener('click', async () => {
    const properties = {};
    dlg.querySelectorAll('[data-pme]').forEach((x) => {
      const [c, g] = x.dataset.pme.split(':');
      (properties[c] = properties[c] || {})[g] = parseFloat(String(x.value).replace(/,/g, '')) || 0;
    });
    try {
      const resp = await PUT(`/payroll-models/${id}`, { label: dlg.querySelector('#pme-label').value, properties, linkAll: dlg.querySelector('#pme-linkall').checked });
      dlg.close();
      S.upload = S.upload || {}; S.upload.msg = `Payroll model saved · ${resp.regenerated || 0} budget(s) regenerated`;
      await refreshState(); render();
    } catch (e2) { dlg.querySelector('#pme-err').textContent = e2.message; }
  });
  dlg.showModal();
}

/* ---------------- settings ---------------- */
/* ---------------- payroll (pay rates) ----------------
   Its own gate (payroll password) on top of the app login. Mirrors
   shared/payroll.ts math; RM pay is masked SERVER-side — this view only
   renders what the API already decided the viewer may see. Iteration chains
   are per REGION (property market). */
const payMo = (method, rate, pct) => Math.round((method === 'Hourly' ? (rate * 2080) / 12 : rate / 12) * pct * 100) / 100;
/* mirrors shared/payroll newRate: a raised HOURLY rate lands on the nearest
   25¢ (Troy 2026-11-02); the adjusted % is what the budget actually pays */
const payNewRate = (method, rate, pct) => method === 'Hourly'
  ? Math.round(Math.round((rate * (1 + pct / 100)) / 0.25) * 0.25 * 100) / 100
  : Math.round(rate * (1 + pct / 100) * 100) / 100;
const payAdjPct = (method, rate, pct) => (rate ? payNewRate(method, rate, pct) / rate - 1 : 0);
const payBurden = (position) => (7.65 + 1.0 + (/regional|lms|arm|bookkeep|office|leasing|apm|\bpm\b|manager|market/i.test(position) ? 0.8 : 4.0)) / 100;
const payRateStr = (method, rate) => method === 'Hourly' ? `$${Number(rate).toFixed(2)}/hr` : `$${money(rate)}/yr`;
const paySigned = (v) => `${v < 0 ? '−' : '+'}$${money(Math.abs(v))}`;
const PAY_STATUSES = [['not_started', 'Not started'], ['in_progress', 'In progress'], ['submitted', 'Submitted'], ['approved', 'Approved']];

async function loadPayState() {
  S.pay.loading = true; render();
  try {
    S.pay.st = await GET('/payroll/state');
    if (S.pay.st.unlocked) {
      if (!S.pay.cycleId && S.pay.st.cycles.length) S.pay.cycleId = S.pay.st.cycles[0].id;
      if (S.pay.cycleId) await loadPayCycle(S.pay.cycleId);
    }
  } catch (e) { S.pay.err = e.message; }
  S.pay.loading = false; render();
}
async function loadPayCycle(id) {
  S.pay.cycleId = id; S.pay.err = '';
  try {
    S.pay.cycle = await GET(`/payroll/cycles/${id}`);
    // the tab opens on All regions (Troy 2026-11-10); a region picked by hand is kept while it exists
    if (S.pay.region !== '*' && !S.pay.cycle.regions.includes(S.pay.region)) S.pay.region = '*';
    S.pay.iterId = null;   // re-defaults to the region's latest
  } catch (e) { S.pay.cycle = null; S.pay.err = e.message; }
}
const payIters = () => (S.pay.cycle ? S.pay.cycle.iterations.filter((i) => i.region === S.pay.region) : []);
function payIter() {
  const its = payIters();
  return its.find((i) => i.id === S.pay.iterId) || its[its.length - 1] || null;
}

function renderPayroll(el) {
  const P = S.pay;
  if (!P.st && !P.loading) { loadPayState(); return; }
  if (P.loading && !P.st) { el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>'; return; }
  if (!P.st.unlocked) {
    el.innerHTML = `<div class="card login">
      <h2>Payroll — pay rates</h2>
      <p class="muted" style="font-size:12.5px">This area holds individual pay and sits behind its own password, separate from the app sign-in.</p>
      <div class="fld"><label>Payroll password</label><input id="pp" type="password"></div>
      <div class="err" id="pperr">${esc(P.err || '')}</div>
      <button class="btn" id="ppgo">Unlock</button>
    </div>`;
    const go = async () => {
      try { await POST('/payroll/unlock', { password: el.querySelector('#pp').value }); P.err = ''; P.st = null; render(); }
      catch (e) { el.querySelector('#pperr').textContent = e.message; }
    };
    el.querySelector('#ppgo').addEventListener('click', go);
    el.querySelector('#pp').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return;
  }
  const st = P.st;
  const c = P.cycle;
  el.innerHTML = `
    ${payHeaderHtml(st)}
    ${P.err ? `<div class="card"><div class="err">${esc(P.err)}</div></div>` : ''}
    ${c ? payCycleHtml(c) : (st.cycles.length ? '' : '<div class="card"><p class="muted">No raise cycles yet — an admin creates one from a staffing report above.</p></div>')}
    ${st.isAdmin ? payAdminHtml(st) : ''}`;
  wirePayHeader(el, st);
  if (c) wirePayCycle(el, c);
  if (st.isAdmin) wirePayAdmin(el, st);
}

function payHeaderHtml(st) {
  const P = S.pay;
  return `<div class="card">
    <div class="row" style="align-items:center; gap:10px; flex-wrap:wrap">
      <h2 style="margin:0">Pay rates</h2>
      <span class="paylock" title="This area has its own password; Regional-Manager pay is visible only to the RM-pay allowlist">🔒 payroll area</span>
      ${st.canRmPay ? '<span class="paylock">RM pay visible</span>' : '<span class="paylock" title="Regional-Manager rows show with pay masked">RM pay hidden</span>'}
      <span class="spacer"></span>
      ${st.cycles.length ? `<label class="muted" style="font-size:12px">Cycle</label>
      <select id="pay-cycle">${st.cycles.map((x) => `<option value="${x.id}" ${x.id === P.cycleId ? 'selected' : ''}>${esc(x.label)} · eff. ${esc(x.effective)}</option>`).join('')}</select>` : ''}
      ${st.isAdmin && P.cycleId && st.snapshots.length && (st.cycles.find((x) => x.id === P.cycleId) || {}).staffing_snapshot_id !== st.snapshots[0].id
        ? `<button class="btn sub" id="pay-relink-snap" title="Point this cycle at the newest staffing report — raises carry over (rows match by person)">↻ Use latest staffing</button>` : ''}
      ${st.isAdmin ? `<button class="btn sub" id="pay-newcycle">＋ New cycle</button>` : ''}
    </div>
    ${P.newCycle && st.isAdmin ? `<div class="row" style="margin-top:10px; gap:10px; flex-wrap:wrap; align-items:flex-end">
      <div class="fld"><label>Label</label><input id="nc-label" placeholder="FY27 raises" style="min-width:180px"></div>
      <div class="fld"><label>Effective (YYYY-MM)</label><input id="nc-eff" value="${new Date().getFullYear() + 1}-01" style="width:110px"></div>
      <div class="fld"><label>Staffing report</label><select id="nc-snap">${st.snapshots.map((s) => `<option value="${s.id}">${esc(s.label)} · ${s.people} people · ${fmtd(s.created_at)}</option>`).join('')}</select></div>
      <button class="btn" id="nc-go" ${st.snapshots.length ? '' : 'disabled title="Load a staffing report first"'}>Create</button>
      <button class="btn sub" id="nc-x">Cancel</button>
    </div>` : ''}
    ${P.msg ? `<div class="ok">${esc(P.msg)}</div>` : ''}
  </div>`;
}
function wirePayHeader(el, st) {
  const sel = el.querySelector('#pay-cycle');
  if (sel) sel.addEventListener('change', async () => { await loadPayCycle(Number(sel.value)); render(); });
  const nb = el.querySelector('#pay-newcycle');
  if (nb) nb.addEventListener('click', () => { S.pay.newCycle = !S.pay.newCycle; render(); });
  const rl = el.querySelector('#pay-relink-snap');
  if (rl) rl.addEventListener('click', async () => {
    try {
      // preview first: how every raise carries onto the new roster; nothing moves until confirmed
      const snapId = st.snapshots[0].id;
      const pv = await PUT(`/payroll/cycles/${S.pay.cycleId}`, { staffingSnapshotId: snapId, dryRun: true });
      const lines = [`Point this cycle at "${st.snapshots[0].label}"?`, '', `${pv.carried} raise(s) carry over as-is (same person key).`];
      if (pv.rematched.length) lines.push('', `${pv.rematched.length} re-matched by name (their key changed in the new sheet):`, ...pv.rematched.map((n) => `  • ${n}`));
      if ((pv.seatMatched || []).length) lines.push('', `${pv.seatMatched.length} follow their SEAT (same position and property split, different person on the new sheet):`, ...pv.seatMatched.map((m) => `  • ${m.from} → ${m.to}`));
      const cp = pv.moved.filter((m) => m.copied), nc = pv.moved.filter((m) => !m.copied);
      if (cp.length) lines.push('', `${cp.length} moved home region; their raise is copied into the new region's open iteration:`, ...cp.map((m) => `  • ${m.name} (${m.from} → ${m.to})`));
      if (nc.length) lines.push('', `${nc.length} moved home region but CANNOT be copied:`, ...nc.map((m) => `  • ${m.name}: ${m.why}`));
      if (pv.orphaned.length) lines.push('', `${pv.orphaned.length} raise(s) match no one on the new sheet. They are KEPT (not deleted) and come back if you re-point to the old sheet:`, ...pv.orphaned.map((o) => `  • ${o.name}: ${o.why}`));
      if (!confirm(lines.join('\n'))) return;
      const r = await PUT(`/payroll/cycles/${S.pay.cycleId}`, { staffingSnapshotId: snapId });
      S.pay.msg = `Cycle now reads the latest staffing report · ${r.carried} raise(s) carried${r.rematched.length ? ` · ${r.rematched.length} re-matched by name` : ''}${(r.seatMatched || []).length ? ` · ${r.seatMatched.length} followed their seat` : ''}${cp.length ? ` · ${cp.length} copied to a new home region` : ''}${r.orphaned.length ? ` · ${r.orphaned.length} unmatched (kept): ${r.orphaned.map((o) => o.name).join(', ')}` : ''}`;
      S.pay.st = null; render();
    } catch (e) { S.pay.err = e.message; render(); }
  });
  const go = el.querySelector('#nc-go');
  if (go) go.addEventListener('click', async () => {
    try {
      const r = await POST('/payroll/cycles', {
        label: el.querySelector('#nc-label').value, effective: el.querySelector('#nc-eff').value.trim(),
        staffingSnapshotId: Number(el.querySelector('#nc-snap').value),
      });
      S.pay.newCycle = false; S.pay.msg = `Cycle created (regions: ${r.regions.join(', ')})`; S.pay.st = null; S.pay.cycleId = r.cycle.id; render();
    } catch (e) { S.pay.err = e.message; render(); }
  });
  const nx = el.querySelector('#nc-x');
  if (nx) nx.addEventListener('click', () => { S.pay.newCycle = false; render(); });
}

/* one property's wage totals (guardrail cards). `raises` = person key → pct,
   already merged across regions; `hid` = the masked-RM aggregate for the code. */
function payPropCalc(c, code, raises, hid) {
  let curMo = 0, newMo = 0, dYrB = 0;
  for (const p of c.people) {
    const a = (p.allocations || []).find((x) => x.code === code);
    if (!a || p.payHidden) continue;
    const pct = raises[p.key] || 0;
    const cur = payMo(p.payMethod, p.payRate, a.pct);
    const nxt = payMo(p.payMethod, payNewRate(p.payMethod, p.payRate, pct), a.pct);
    curMo += cur; newMo += nxt;
    dYrB += (nxt - cur) * 12 * (1 + payBurden(p.position));
  }
  if (hid) { curMo += hid.curMo; newMo += hid.newMo; dYrB += (hid.newMo - hid.curMo) * 12 * (1 + 0.0945); }
  return { curMo, newMo, dYrB, pct: curMo ? (newMo - curMo) / curMo : 0 };
}

/* every person's CURRENT raise = their home region's latest iteration */
function payMergedRaises(c) {
  const latest = {};
  for (const i of c.iterations) { const cur = latest[i.region]; if (!cur || i.num > cur.num) latest[i.region] = i; }
  const out = {};
  for (const p of c.people) {
    const it = latest[p.homeRegion];
    if (!it) continue;
    const e = it.entries[p.key];
    out[p.key] = { pct: e ? Number(e.pct) : 0, by: e ? e.by : '', at: e ? e.at : '', iterId: it.id, locked: !!it.finalizedAt };
  }
  return out;
}

/* EACH PERSON ONCE, in their HOME region only (Troy 2026-10-30 — a
   cross-region LMS was repeating in four region views). region '*' = the
   All-regions view: everyone, edits routed to each person's home chain. */
function payPersonRows(c, visCodes, iter, prior, merged, region) {
  const all = region === '*';
  const rows = [];
  for (const p of c.people) {
    if (all ? !p.homeRegion : p.homeRegion !== region) continue;
    const inVis = (p.allocations || []).filter((a) => visCodes.has(a.code));
    const regA = inVis.length ? inVis : (p.allocations || []);
    if (!regA.length) continue;
    const prim = [...regA].sort((a, b) => b.pct - a.pct)[0];
    let pct, by, at, iterId, locked;
    if (all) {
      const m = merged[p.key] || { pct: 0, by: '', at: '', iterId: null, locked: true };
      pct = m.pct; by = m.by; at = m.at; iterId = m.iterId; locked = m.locked;
    } else {
      const e = iter ? iter.entries[p.key] : null;
      pct = e ? Number(e.pct) : 0; by = e ? e.by : ''; at = e ? e.at : '';
      iterId = iter ? iter.id : null; locked = !iter || !!iter.finalizedAt;
    }
    const priorPct = (!all && prior) ? (prior.entries[p.key] ? Number(prior.entries[p.key].pct) : 0) : null;
    const others = (p.allocations || []).filter((a) => a.code !== prim.code);
    const splitTip = [
      others.length ? `also ${others.map((x) => `${x.code.toUpperCase()} ${Math.round(x.pct * 100)}%`).join(' · ')}` : '',
      p.rm ? 'MIMG corporate 30%' : '',   // MI covers 30% of every RM's pay
    ].filter(Boolean).join(' · ');
    const row = { p, pct, prim, regA, splitN: others.length, splitTip, by, at, iterId, locked, priorPct, hidden: !!p.payHidden };
    if (!p.payHidden) {
      const nr = payNewRate(p.payMethod, p.payRate, pct);
      let cur = 0, nxt = 0;
      for (const a of regA) { cur += payMo(p.payMethod, p.payRate, a.pct); nxt += payMo(p.payMethod, nr, a.pct); }
      row.newRate = nr;
      row.adj = payAdjPct(p.payMethod, p.payRate, pct);
      row.curMo = cur;
      row.dMo = nxt - cur;
      row.dYrB = (nxt - cur) * 12 * (1 + payBurden(p.position));
    }
    rows.push(row);
  }
  // group exactly like the payroll workbook when its section labels exist
  // (Minot Support Staff / Bismarck 4 / …, in the workbook's own row order);
  // fall back to primary-site grouping for rosters without sections
  const useGroups = rows.some((r) => r.p.group);
  for (const r of rows) {
    r.gkey = useGroups ? (r.p.group || 'Other') : r.prim.code;
    r.glabel = useGroups ? (r.p.group || 'Other') : '';
  }
  if (useGroups) {
    const minOrd = {};
    for (const r of rows) { const o = r.p.ord ?? 0; if (!(r.gkey in minOrd) || o < minOrd[r.gkey]) minOrd[r.gkey] = o; }
    rows.sort((x, y) => (minOrd[x.gkey] - minOrd[y.gkey]) || ((x.p.ord ?? 0) - (y.p.ord ?? 0)));
  } else {
    rows.sort((x, y) => x.prim.code.localeCompare(y.prim.code) || (x.p.position || '').localeCompare(y.p.position || '') || (x.p.name || '').localeCompare(y.p.name || ''));
  }
  return rows;
}

/* budgeted rental-income growth for the guardrail, from /state's dash block */
function payIncomeGrowth(code, year) {
  const b = (S.state?.budgets || []).find((x) => x.property_code === code && x.year === year);
  if (!b || !b.dash || b.dash.egiVar == null || !b.dash.income) return null;
  const ref = b.dash.income - b.dash.egiVar;
  return ref > 0 ? b.dash.income / ref - 1 : null;
}

function payCycleHtml(c) {
  const P = S.pay;
  const all = P.region === '*';
  const its = all ? [] : payIters();
  const iter = all ? null : payIter();
  const prior = iter ? its.find((i) => i.num === iter.num - 1) : null;
  const year = Number(String(c.cycle.effective).slice(0, 4));
  const props = all ? c.properties : c.properties.filter((p) => (String(p.market || '').trim() || 'Other') === P.region);
  const locked = all ? false : (!iter || !!iter.finalizedAt);   // the All view locks per row
  const merged = payMergedRaises(c);
  // card math: every allocated person counts — home people from the selected
  // iteration, foreign-home people from their own region's latest chain
  const raises = {};
  const hiddenByCode = {};
  if (all) {
    for (const [k, m] of Object.entries(merged)) raises[k] = m.pct;
    const latest = {};
    for (const i of c.iterations) { const cur = latest[i.region]; if (!cur || i.num > cur.num) latest[i.region] = i; }
    for (const i of Object.values(latest)) Object.assign(hiddenByCode, i.hidden || {});
  } else if (iter) {
    for (const p of c.people) {
      if (p.homeRegion === P.region) raises[p.key] = iter.entries[p.key] ? Number(iter.entries[p.key].pct) : 0;
      else if (iter.foreignRaises && p.key in iter.foreignRaises) raises[p.key] = Number(iter.foreignRaises[p.key]);
    }
    Object.assign(hiddenByCode, iter.hidden || {});
  }
  const calc = Object.fromEntries(props.map((p) => [p.code, payPropCalc(c, p.code, raises, hiddenByCode[p.code])]));
  const totCur = props.reduce((a, p) => a + calc[p.code].curMo, 0);
  const totNew = props.reduce((a, p) => a + calc[p.code].newMo, 0);
  const totDyr = props.reduce((a, p) => a + calc[p.code].dYrB, 0);
  const totPct = totCur ? (totNew - totCur) / totCur : 0;
  // three tiers, mockup semantics: red = beats the property's budgeted income
  // growth, amber = above the 3–4% guidance, green = within it
  const payTier = (pct, growth) => (growth != null && pct > growth + 0.0001) ? 'bad' : pct > 0.0401 ? 'warn' : 'good';
  const TIER_LABEL = { bad: 'exceeds income growth', warn: 'above 4% guidance', good: 'within guidance' };
  for (const p of props) calc[p.code].tier = payTier(calc[p.code].pct, payIncomeGrowth(p.code, year));
  const statusHtml = (code) => {
    if (all) return '';   // statuses live on each region's own chain
    const stat = iter && iter.propStatus && iter.propStatus[code];
    return `<div style="display:flex; align-items:center; gap:6px; margin-top:4px">
      <select class="pay-stat" data-code="${code}" ${locked ? 'disabled' : ''}>
        ${PAY_STATUSES.map(([v, l]) => `<option value="${v}" ${stat && stat.status === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      ${stat ? `<span class="muted" style="font-size:11px">${esc(stat.by)} · ${fmtd(stat.at)}</span>` : ''}
    </div>`;
  };
  const cardHtml = (title, pct, cur, nxt, dyr, growth, units, status) => `
    <div class="paycard ${payTier(pct, growth)}">
      <div class="pc-top"><span>${esc(title)}</span><span class="pc-badge">${TIER_LABEL[payTier(pct, growth)]}</span></div>
      <div class="pc-big">${(pct * 100 >= 0 ? '+' : '')}${(pct * 100).toFixed(1)}%</div>
      <div class="muted">${paySigned(dyr)}/yr burdened · wages $${money(cur)} → $${money(nxt)}/mo · $${money(cur * 12)} → $${money(nxt * 12)}/yr</div>
      <div class="muted">${growth != null ? `rental income growth +${(growth * 100).toFixed(1)}%` : `no ${year} budget linked`}${units ? ` · wages $${money((nxt * 12) / units)}/unit/yr` : ''}</div>
      ${status || ''}
    </div>`;
  return `<div class="card">
    <div class="row" style="align-items:center; gap:8px; flex-wrap:wrap">
      <button class="paypill payreg ${all ? 'on' : ''}" data-reg="*" title="Everyone, once — edits land on each person's home-region chain">All regions</button>
      ${c.regions.map((r) => `<button class="paypill payreg ${!all && r === P.region ? 'on' : ''}" data-reg="${esc(r)}">${esc(r)}</button>`).join('')}
      <span class="spacer"></span>
      ${its.map((i) => `<button class="paypill payit ${iter && i.id === iter.id ? 'on' : ''}" data-it="${i.id}">Iteration ${i.num}${i.finalizedAt ? ' ✓' : ''}</button>`).join('')}
      ${prior ? `<label class="muted" style="font-size:12px"><input type="checkbox" id="pay-cmp" ${P.compare ? 'checked' : ''}> changes vs #${prior.num}</label>` : ''}
    </div>
    ${all ? `<p class="muted" style="font-size:12px; margin:8px 0 0">
      Every region at its latest iteration · each person once, in their home region · edits save to that region's chain (a ✓-finalized region is read-only here) · raises effective ${esc(c.cycle.effective)}
    </p>` : ''}
    ${iter ? `<p class="muted" style="font-size:12px; margin:8px 0 0">
      Iteration ${iter.num} · started by ${esc(iter.createdBy)} ${fmtd(iter.createdAt)}${iter.basedOn ? ` · based on #${iter.num - 1}` : ''}
      ${iter.finalizedAt ? ` · <b>finalized by ${esc(iter.finalizedBy)} ${fmtd(iter.finalizedAt)}</b> — read-only` : ' · draft'}
      · raises effective ${esc(c.cycle.effective)} · burden est. FICA+SUTA+WC
    </p>` : ''}
    <div class="paycards">
      ${cardHtml(`${all ? 'All regions' : P.region} · ${props.length} properties`, totPct, totCur, totNew, totDyr, null, props.reduce((a, p) => a + (p.units || 0), 0), '')}
      ${props.map((p) => cardHtml(p.code.toUpperCase(), calc[p.code].pct, calc[p.code].curMo, calc[p.code].newMo, calc[p.code].dYrB, payIncomeGrowth(p.code, year), p.units, statusHtml(p.code))).join('')}
    </div>
    ${all ? (() => {
      // every region's latest iteration and whether it is final; admins finalize the drafts from here
      const latest = {};
      for (const i of c.iterations) { const cur = latest[i.region]; if (!cur || i.num > cur.num) latest[i.region] = i; }
      const list = Object.values(latest).sort((a, b) => String(a.region).localeCompare(String(b.region)));
      const drafts = list.filter((i) => !i.finalizedAt);
      return `<div class="row" style="margin-top:10px; gap:8px; flex-wrap:wrap; align-items:center">
        ${list.map((i) => `<span class="paypill" style="cursor:default" title="${i.finalizedAt ? `finalized by ${esc(i.finalizedBy || '')} ${fmtd(i.finalizedAt)}` : 'draft — entries can still change'}">${esc(i.region)} · iteration ${i.num} ${i.finalizedAt ? '✓ final' : 'draft'}</span>`).join('')}
        ${c.viewer.isAdmin && drafts.length ? `<button class="btn paygold" id="pay-final-all" title="Locks every raise entry in each region's draft iteration. A region that is already final is left alone.">Finalize ${drafts.length === list.length ? 'all' : 'the'} ${drafts.length} draft region${drafts.length === 1 ? '' : 's'}</button>` : ''}
        ${!drafts.length && list.length ? '<span class="muted" style="font-size:12px">every region is final</span>' : ''}
      </div>`;
    })() : ''}
    ${c.viewer.isAdmin && iter ? `<div class="row" style="margin-top:10px; gap:8px; flex-wrap:wrap">
      ${!iter.finalizedAt ? `<button class="btn paygold" id="pay-final">Finalize iteration ${iter.num} (${esc(P.region)})</button>` : ''}
      ${iter.finalizedAt && iter.id === its[its.length - 1].id ? `<button class="btn paygreen" id="pay-next">Start iteration ${iter.num + 1} from #${iter.num}</button>` : ''}
      ${iter.finalizedAt ? `<button class="btn sub" id="pay-apply" title="Write each property's wage GLs (annual $, raise prorated from the effective month) into its ${year} budget's inputs and regenerate — taxes, benefits and bonuses follow the engine">Apply to ${year} budgets</button>` : ''}
    </div>` : ''}
  </div>
  ${payRegionTableHtml(c, props, iter, prior, locked, { totCur, totNew, totPct, totDyr }, merged)}`;
}

/* ONE table: every person exactly once, in their home region, grouped by the
   payroll workbook's sections. Region '*' covers everyone at once. */
function payRegionTableHtml(c, props, iter, prior, locked, tot, merged) {
  const P = S.pay;
  const all = P.region === '*';
  const visCodes = new Set(props.map((p) => p.code));
  const nameOf = new Map(props.map((p) => [p.code, p.name || p.code]));
  const rows = payPersonRows(c, visCodes, iter, P.compare ? prior : null, merged, P.region);
  const body = [];
  let lastKey = null;
  for (const r of rows) {
    if (r.gkey !== lastKey) {
      lastKey = r.gkey;
      const n = rows.filter((x) => x.gkey === lastKey).length;
      const label = r.glabel ? esc(r.glabel) : `${lastKey.toUpperCase()} — ${esc(nameOf.get(lastKey) || '')}`;
      body.push(`<tr class="paygrp"><td colspan="11">${label} · ${n}</td></tr>`);
    }
    body.push(payRowHtml(r));
  }
  const xUrl = all ? rUrl(`/api/payroll/cycles/${c.cycle.id}/export.xlsx`) : (iter ? rUrl(`/api/payroll/iterations/${iter.id}/export.xlsx`) : '');
  return `<div class="card paysec">
    <div class="payhead">
      <b>${all ? 'All regions' : esc(P.region)}</b><span class="muted">${rows.length} people · each listed once, in their home region · sections match the payroll workbook · ⇄ marks a split (hover for the full allocation)</span>
      <span class="spacer"></span>
      ${xUrl ? `<a class="paypill sm" href="${xUrl}" title="Excel workbook — live formulas, Raw Data sheet, importable back. RM pay is always masked in files.">⬇ Excel</a>` : ''}
      ${(all || !locked) ? `<button class="paypill sm" id="pay-ximp" title="Load raise %s from an edited export (matches rows by the Key column; each lands on that person's home-region chain)">⬆ Import raises</button>
        <input type="file" id="pay-ximp-file" accept=".xlsx,.xlsm" style="display:none">
        <span class="muted" style="font-size:12px">Set all:</span>
        <button class="paypill sm pay-setall" data-v="3">3%</button>
        <button class="paypill sm pay-setall" data-v="4">4%</button>
        <button class="paypill sm pay-setall" data-v="0">0%</button>` : ''}
    </div>
    <div class="paytblwrap"><table class="paytbl">
      <tr><th>Position</th><th>Employee</th><th>Based at</th><th>Type</th><th class="num">Current</th><th class="num">Raise %</th><th class="num" title="Hourly rates round to the nearest 25¢">New rate</th><th class="num" title="The raise actually paid after 25¢ rounding">Adj %</th><th class="num">Δ wages/mo</th><th class="num">Δ burdened/yr</th><th>By</th></tr>
      ${body.join('')}
      <tr class="paysub"><td colspan="4">${all ? 'All regions' : esc(P.region)} total (all allocations${rows.some((r) => r.hidden) ? ', masked rows included' : ''}) · annual $${money(tot.totCur * 12)} → $${money(tot.totNew * 12)}</td>
        <td class="num">$${money(tot.totCur)}/mo</td>
        <td class="num muted" style="font-size:11px">wtd avg →</td>
        <td class="num">$${money(tot.totNew)}/mo</td>
        <td class="num">${(tot.totPct * 100 >= 0 ? '+' : '')}${(tot.totPct * 100).toFixed(2)}%</td>
        <td class="num">${paySigned(tot.totNew - tot.totCur)}</td>
        <td class="num">${paySigned(tot.totDyr)}</td><td></td></tr>
    </table></div>
  </div>`;
}
/* COMPANION SPLIT SWITCH (Troy 2026-11-30: "For Payroll ONLY on TPND, 41.11% of specific people get allocated to Corp
   tenant"; he picks the people): a person with a TPND share gets a tick that moves 41.11% of it to TPNDC. Admins tick;
   everyone sees a ticked one. Budgets pick the change up on Recalc. */
function paySplitHtml(p) {
  const c = S.pay && S.pay.cycle;
  const defs = (c && c.splits) || [];
  const admin = !!(c && c.viewer && c.viewer.isAdmin);
  return defs.map((d) => {
    const on = !!(p.split && p.split.from === d.from);
    if (!on && !(p.allocations || []).some((a) => a.code === d.from && a.pct)) return '';
    const txt = `${d.from.toUpperCase()} ${+(d.pct * 100).toFixed(2)}% → ${d.to.toUpperCase()}`;
    // the staffing file may give this person a share of the companion (C&P techs: TPND 10% / TPNDC 7%). It is not a
    // booking (Troy 2026-12-08): un-ticked, the whole share sits at TPND; ticked, the split share of the whole moves
    const has = !on && p.folded && p.folded.to === d.to ? p.folded : null;
    const warn = has ? ` The staffing file puts ${+(has.pct * 100).toFixed(2)}% at ${d.to.toUpperCase()}; until ticked it is booked to ${d.from.toUpperCase()}.` : '';
    if (!admin) return on ? ` <span class="pay-split on" title="${esc(`${+(d.pct * 100).toFixed(2)}% of this person's ${d.from.toUpperCase()} share is allocated to ${d.to.toUpperCase()}`)}">⇢ ${esc(txt)}</span>` : '';
    return ` <label class="pay-split${on ? ' on' : ''}" title="${esc(on ? `Ticked: ${+(d.pct * 100).toFixed(2)}% of this person's ${d.from.toUpperCase()} share sits at ${d.to.toUpperCase()} (shown in the split). Untick to put it back.` : `Tick if this person is booked to ${d.to.toUpperCase()}: ${+(d.pct * 100).toFixed(2)}% of their ${d.from.toUpperCase()} share moves there. Budgets pick it up on Recalc.${warn}`)}"><input type="checkbox" data-paysplit="${esc(p.key)}" data-from="${esc(d.from)}" ${on ? 'checked' : ''}> ${esc(txt)}${has ? ' *' : ''}</label>`;
  }).join('');
}
function payRowHtml(r) {
  const p = r.p;
  const canEdit = !r.locked && r.iterId != null;
  /* THE SPLIT ON SHOW (Troy 2026-11-30: "On payroll, I cant even see the splits"): every property this person is
     allocated to in the region being viewed, largest first, to two decimals; properties outside it as "+n elsewhere" */
  const sp2 = (v) => `${+(v * 100).toFixed(2)}%`;
  const inReg = [...(r.regA || [r.prim])].sort((a, b) => b.pct - a.pct);
  const elsewhere = (p.allocations || []).filter((a) => !inReg.some((x) => x.code === a.code));
  const based = `${inReg.map((a) => `<span class="pay-al${a.code === r.prim.code ? ' prim' : ''}">${esc(a.code.toUpperCase())} ${sp2(a.pct)}</span>`).join(' ')}${elsewhere.length || p.rm ? ` <span class="muted" title="${esc([elsewhere.length ? elsewhere.map((x) => `${x.code.toUpperCase()} ${sp2(x.pct)}`).join(' · ') : '', p.rm ? 'MIMG corporate 30%' : ''].filter(Boolean).join(' · '))}" style="cursor:help">${elsewhere.length ? `+${elsewhere.length} elsewhere` : '+ MIMG 30%'}</span>` : ''}${paySplitHtml(p)}`;
  const meta = [p.startDate ? `hired ${String(p.startDate).slice(0, 4)}` : '', p.oldPay ? `prior ${payRateStr(p.payMethod, p.oldPay)}` : '', p.status !== 'FULL' ? p.status : ''].filter(Boolean).join(' · ');
  if (r.hidden) {
    return `<tr><td><b>${esc(p.position)}</b></td><td>${esc(p.name)}</td><td class="muted">${based}</td><td class="muted">${p.payMethod}</td>
      <td class="num muted">•••</td>
      <td class="num"><span class="muted" style="font-size:11px" title="Regional-Manager pay — RM-pay allowlist only">🔒 TS/RC only</span></td>
      <td class="num muted">•••</td><td class="num muted">•••</td><td class="num muted">•••</td><td class="num muted">•••</td>
      <td class="muted" style="font-size:11.5px">${esc(r.by || '')}</td></tr>`;
  }
  const was = r.priorPct != null && Math.abs(r.pct - r.priorPct) > 0.001 ? ` <span class="paywas">was ${r.priorPct}%</span>` : '';
  return `<tr><td><b>${esc(p.position)}</b></td>
    <td>${esc(p.name)}${meta ? ` <span class="muted" style="font-size:11px">· ${esc(meta)}</span>` : ''}</td>
    <td class="muted">${based}</td>
    <td class="muted">${p.payMethod}</td>
    <td class="num">${payRateStr(p.payMethod, p.payRate)}</td>
    <td class="num"><input class="payin" data-key="${esc(p.key)}" data-iter="${r.iterId ?? ''}" value="${r.pct}" inputmode="decimal" ${canEdit ? '' : 'disabled'} ${!canEdit && r.locked ? 'title="This region’s iteration is finalized"' : ''} aria-label="Raise % for ${esc(p.name)}">${was}</td>
    <td class="num"><b>${payRateStr(p.payMethod, r.newRate)}</b></td>
    <td class="num muted">${(r.adj * 100).toFixed(2)}%</td>
    <td class="num">${paySigned(r.dMo)}</td>
    <td class="num">${paySigned(r.dYrB)}</td>
    <td class="muted" style="font-size:11.5px; white-space:nowrap">${r.by ? `${esc(r.by)} · ${fmtd(r.at)}` : ''}</td></tr>`;
}

function wirePayCycle(el, c) {
  const P = S.pay;
  el.querySelectorAll('.payreg').forEach((b) => b.addEventListener('click', () => { P.region = b.dataset.reg; P.iterId = null; render(); }));
  el.querySelectorAll('.payit').forEach((b) => b.addEventListener('click', () => { P.iterId = Number(b.dataset.it); render(); }));
  const cmp = el.querySelector('#pay-cmp');
  if (cmp) cmp.addEventListener('change', () => { P.compare = cmp.checked; render(); });
  const all = P.region === '*';
  const iter = all ? null : payIter();
  // every save names its iteration: the selected one in a region view, each
  // person's home-region latest in the All view (the input carries it)
  const saveEntry = async (iterId, key, pct) => {
    const r = await PUT(`/payroll/iterations/${iterId}/entries`, { key, pct });
    const it2 = c.iterations.find((i) => i.id === iterId);
    if (it2) it2.entries[key] = { pct, by: r.by, at: r.at };
  };
  el.querySelectorAll('[data-paysplit]').forEach((cb) => cb.addEventListener('change', async () => {
    cb.disabled = true;
    try {
      await PUT(`/payroll/splits/${encodeURIComponent(cb.dataset.paysplit)}`, { from: cb.dataset.from, on: cb.checked });
      P.cycle = await GET(`/payroll/cycles/${P.cycleId}`);   // the roster re-reads with the split; the region / iteration stay
      render();
    } catch (e) { P.err = e.message; render(); }
  }));
  el.querySelectorAll('.payin').forEach((inp) => inp.addEventListener('change', async () => {
    const iterId = Number(inp.dataset.iter);
    const pct = parseFloat(inp.value);
    if (!Number.isFinite(pct)) {
      const it2 = c.iterations.find((i) => i.id === iterId);
      inp.value = (it2 && it2.entries[inp.dataset.key] ? it2.entries[inp.dataset.key].pct : 0);
      return;
    }
    try { await saveEntry(iterId, inp.dataset.key, pct); render(); }
    catch (e) { P.err = e.message; render(); }
  }));
  el.querySelectorAll('.pay-setall').forEach((b) => b.addEventListener('click', async () => {
    const v = Number(b.dataset.v);
    const props = all ? c.properties : c.properties.filter((p) => (String(p.market || '').trim() || 'Other') === P.region);
    const rows = payPersonRows(c, new Set(props.map((p) => p.code)), iter, null, payMergedRaises(c), P.region);
    try {
      for (const r of rows) {
        if (r.hidden || r.locked || r.iterId == null || (r.p.rm && !c.viewer.canRmPay)) continue;
        await saveEntry(r.iterId, r.p.key, v);
      }
      render();
    } catch (e) { P.err = e.message; render(); }
  }));
  el.querySelectorAll('.pay-stat').forEach((sel) => sel.addEventListener('change', async () => {
    try {
      const r = await PUT(`/payroll/iterations/${iter.id}/status`, { property: sel.dataset.code, status: sel.value });
      iter.propStatus = r.propStatus; render();
    } catch (e) { P.err = e.message; render(); }
  }));
  const ximp = el.querySelector('#pay-ximp');
  if (ximp) {
    const file = el.querySelector('#pay-ximp-file');
    ximp.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files[0];
      if (!f) return;
      const fd = new FormData(); fd.append('file', f);
      try {
        const r = await api(all ? `/payroll/cycles/${c.cycle.id}/import` : `/payroll/iterations/${iter.id}/import`, { method: 'POST', body: fd });
        P.msg = `Imported ${r.applied} raise(s)${r.unchanged ? ` · ${r.unchanged} unchanged` : ''}${r.fromNewRate ? ` · ${r.fromNewRate} worked back from a typed New rate` : ''}${r.zeroSkipped ? ` · ${r.zeroSkipped} left as they were (0 or blank in the file)` : ''}`
          + (r.rekeyed && r.rekeyed.length ? ` · ${r.rekeyed.length} matched by name to the current roster: ${r.rekeyed.slice(0, 6).join(', ')}${r.rekeyed.length > 6 ? '…' : ''}` : '')
          + (r.skipped.length ? ` · skipped ${r.skipped.length}: ${r.skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}` : '');
        await loadPayCycle(c.cycle.id); render();
      } catch (e) { P.err = e.message; render(); }
    });
  }
  const finAll = el.querySelector('#pay-final-all');
  if (finAll) finAll.addEventListener('click', async () => {
    const latest = {};
    for (const i of c.iterations) { const cur = latest[i.region]; if (!cur || i.num > cur.num) latest[i.region] = i; }
    const drafts = Object.values(latest).filter((i) => !i.finalizedAt);
    if (!confirm(`Finalize ${drafts.map((i) => `${i.region} iteration ${i.num}`).join(', ')}?\n\nEvery raise entry in those iterations locks. To change one afterwards, start that region's next iteration.`)) return;
    try {
      const r = await POST(`/payroll/cycles/${c.cycle.id}/finalize-all`, {});
      P.err = ''; P.msg = r.finalized.length ? `Finalized ${r.finalized.map((x) => `${x.region} #${x.num}`).join(', ')} — recalc the budgets to drop the "prelim" flag` : 'Every region was already final';
      await loadPayCycle(c.cycle.id); render();
    } catch (e) { P.err = e.message; render(); }
  });
  const fin = el.querySelector('#pay-final');
  if (fin) fin.addEventListener('click', async () => {
    if (!confirm(`Finalize ${P.region} iteration ${iter.num}? Every raise entry locks; the next iteration starts from this one.`)) return;
    try { const r = await POST(`/payroll/iterations/${iter.id}/finalize`, {}); iter.finalizedBy = r.finalized_by; iter.finalizedAt = r.finalized_at; render(); }
    catch (e) { P.err = e.message; render(); }
  });
  const nxt = el.querySelector('#pay-next');
  if (nxt) nxt.addEventListener('click', async () => {
    try { await POST(`/payroll/cycles/${c.cycle.id}/regions/${encodeURIComponent(P.region)}/iterations`, {}); await loadPayCycle(c.cycle.id); render(); }
    catch (e) { P.err = e.message; render(); }
  });
  const ap = el.querySelector('#pay-apply');
  if (ap) ap.addEventListener('click', async () => {
    try {
      const r = await POST(`/payroll/iterations/${iter.id}/apply`, {});
      P.msg = `Applied to ${r.applied.length} budget(s): ${r.applied.map((a) => a.code.toUpperCase()).join(', ') || '—'}`
        + (r.skipped.length ? ` · skipped ${r.skipped.map((s) => `${s.code.toUpperCase()} (${s.reason})`).join(', ')}` : '');
      await refreshState(); render();
    } catch (e) { P.err = e.message; render(); }
  });
}

/* admin: staffing report upload + RM site scoping */
function payAdminHtml(st) {
  return `<div class="card">
    <h2>Staffing data <span class="badge">admin</span></h2>
    <p class="muted" style="font-size:12px">Drop the files you already have — <b>"North Dakota Payroll - Ongoing"</b> (names, rates, property splits) and, together or later on its own, the <b>payroll detail report</b> ("_PayrollReports_Detail_…"), which cross-references canonical titles, salaried-vs-hourly per position, and each person's booked-to wage GL. One drop also refreshes the wage-aggregate model. Stored in one step behind this gate; properties the tool doesn't track are dropped.</p>
    <div class="row" style="align-items:center; gap:8px">
      <input type="file" id="pay-file" accept=".xlsx,.xls,.xlsb,.xlsm" multiple>
      <button class="btn" id="pay-upload">Load staffing files</button>
    </div>
    ${st.snapshots.length ? `<table class="list" style="margin-top:10px"><tr><th>Report</th><th>People</th><th>Loaded</th><th></th></tr>
      ${st.snapshots.map((s) => `<tr><td>${esc(s.label)}</td><td>${s.people}</td><td>${fmtd(s.created_at)} · ${esc(s.uploaded_by || '')}</td>
        <td><button class="rb pay-delsnap" data-id="${s.id}" title="Delete (refused while a cycle uses it)">✕</button></td></tr>`).join('')}</table>` : ''}
    <h2 style="margin-top:18px">Regional managers & sites <span class="badge">admin</span></h2>
    <p class="muted" style="font-size:12px">A non-admin sees only the properties listed on their row (comma-separated codes). Users appear after their first sign-in. RM pay stays masked for everyone outside RM_PAY_USERS regardless of sites.</p>
    <table class="list"><tr><th>User</th><th>Sites</th><th></th></tr>
      ${(st.users || []).map((u) => `<tr><td>${esc(u.display || u.key)}</td>
        <td><input class="pay-sites" data-key="${esc(u.key)}" value="${esc((u.sites || []).join(', '))}" placeholder="spnd, wynd, clnd" style="min-width:220px"></td>
        <td><button class="rb pay-savesites" data-key="${esc(u.key)}">Save</button></td></tr>`).join('')}
    </table>
  </div>`;
}
function wirePayAdmin(el, st) {
  const up = el.querySelector('#pay-upload');
  if (up) up.addEventListener('click', async () => {
    const fs = [...el.querySelector('#pay-file').files];
    if (!fs.length) { S.pay.err = 'Pick the staffing file(s) first'; render(); return; }
    const fd = new FormData();
    for (const f of fs) fd.append('files', f);
    try {
      const r = await api('/payroll/staffing', { method: 'POST', body: fd });
      S.pay.msg = `Loaded ${r.people} people across ${Object.keys(r.perProperty).length} properties (${r.salaried} salaried · ${r.skippedOffPortfolio} off-portfolio rows skipped)`
        + (r.detailMatched ? ` · detail report matched ${r.detailMatched}${r.flippedToSalary ? `, ${r.flippedToSalary} flipped to salary` : ''}` : '')
        + (r.allocatedWithoutSplit.length ? ` · no split rows for: ${r.allocatedWithoutSplit.slice(0, 5).join(', ')}${r.allocatedWithoutSplit.length > 5 ? '…' : ''}` : '');
      S.pay.st = null; render();
    } catch (e) { S.pay.err = e.message; render(); }
  });
  el.querySelectorAll('.pay-delsnap').forEach((b) => b.addEventListener('click', async () => {
    try { await DEL(`/payroll/staffing/${b.dataset.id}`); S.pay.st = null; render(); }
    catch (e) { S.pay.err = e.message; render(); }
  }));
  el.querySelectorAll('.pay-savesites').forEach((b) => b.addEventListener('click', async () => {
    const inp = el.querySelector(`.pay-sites[data-key="${b.dataset.key}"]`);
    const sites = inp.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    try { await PUT(`/payroll/users/${encodeURIComponent(b.dataset.key)}/sites`, { sites }); S.pay.msg = 'Sites saved'; S.pay.st = null; render(); }
    catch (e) { S.pay.err = e.message; render(); }
  }));
}

/* ---- Settings -> Budget review checklist (Troy 2026-11-12, the "Budget Review" workbook): this region's rules, one
   per known pattern; the Summary tab's Review view checks every budget against them. Loaded on first view of
   Settings (GET /review-rules); admins edit, add, remove, or go back to the built-in rules. ---- */
function reviewRulesSettingsHtml() {
  if (!S.revRules) { GET('/review-rules').then((r) => { S.revRules = r; render(); }).catch(() => {}); return '<div class="card"><h2>Budget review checklist</h2><p class="muted">Loading…</p></div>'; }
  const R = S.revRules, admin = S.auth.isAdmin;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const kindOf = (k) => R.kinds.find((x) => x.kind === k) || {};
  const row = (r, i) => {
    const k = kindOf(r.kind);
    if (!admin) return `<tr><td><b>${esc(r.gl)}</b></td><td>${esc(r.label)}</td><td>${esc(k.label || r.kind)}${k.month && r.month ? ` · ${MON[r.month - 1]}` : ''}${k.amount && r.amount != null ? ` · $${r.amount}` : ''}${k.pct && r.pct != null ? ` · ${+(r.pct * 100).toFixed(2)}%` : ''}</td><td>${esc((r.props || []).join(', ').toUpperCase()) || 'all'}</td></tr>`;
    return `<tr data-rvi="${i}">
      <td><input data-rf="gl" value="${esc(r.gl)}" style="width:52px"></td>
      <td><input data-rf="label" value="${esc(r.label)}" style="width:100%; min-width:220px"></td>
      <td><select data-rf="kind">${R.kinds.map((x) => `<option value="${x.kind}" ${x.kind === r.kind ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></td>
      <td><select data-rf="month" ${k.month ? '' : 'disabled'}><option value=""></option>${MON.map((m, j) => `<option value="${j + 1}" ${r.month === j + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></td>
      <td><input data-rf="amount" value="${r.amount ?? ''}" ${k.amount ? '' : 'disabled'} style="width:62px; text-align:right" placeholder="$"></td>
      <td><input data-rf="pct" value="${r.pct != null ? +(r.pct * 100).toFixed(3) : ''}" ${k.pct ? '' : 'disabled'} style="width:52px; text-align:right" placeholder="%"></td>
      <td><input data-rf="props" value="${esc((r.props || []).join(', ').toUpperCase())}" placeholder="all" style="width:120px" title="Property codes the rule applies to, comma separated; blank = every property"></td>
      <td><button class="rb" data-rvdel="${i}" title="Remove this rule">✕</button></td></tr>`;
  };
  return `<div class="card">
    <h2>Budget review checklist <span class="badge">${R.rules.length}</span>${R.isDefault ? ' <span class="badge">built-in</span>' : ''}</h2>
    <p class="muted" style="margin:0 0 6px">Known patterns every budget in this region is checked against on the Summary tab's <b>Review</b> view (from the budget review workbook): a month that should stand out, every month, quarterly, the same each quarter, zero, budgeted, a $ every month, $ per unit in a month, a % over the T12, or a reminder. Properties: blank = all; list codes to keep a rule to some (e.g. Healthy Homes on the KC sites). A checklist only: nothing is changed by it.</p>
    <div style="overflow-x:auto"><table class="list rvset">
      <tr><th>GL</th><th>What to look for</th><th>Check</th><th>Month</th><th>$</th><th>%</th><th>Properties</th>${admin ? '<th></th>' : ''}</tr>
      ${R.rules.map(row).join('')}
    </table></div>
    ${admin ? `<div class="row" style="justify-content:space-between; margin-top:6px">
      <span><button class="btn sub sm" id="rv-add">+ Add rule</button> ${R.isDefault ? '' : `<button class="btn sub sm" id="rv-reset" title="Forget this region's own list and use the built-in rules again">Use built-in rules</button>`}</span>
      <button class="btn sm" id="rv-save">Save</button></div>` : ''}
  </div>`;
}
function wireReviewRules(el) {
  const R = S.revRules; if (!R || !S.auth.isAdmin) return;
  // read the table back into rules (keeps edits when a row is added or removed before saving)
  const read = () => [...el.querySelectorAll('tr[data-rvi]')].map((tr) => {
    const v = (f) => { const x = tr.querySelector(`[data-rf="${f}"]`); return x ? x.value.trim() : ''; };
    const r = R.rules[Number(tr.dataset.rvi)] || {};
    return { id: r.id || `r${Date.now().toString(36)}${tr.dataset.rvi}`, gl: v('gl'), label: v('label'), kind: v('kind'),
      month: v('month') ? Number(v('month')) : null, amount: v('amount') === '' ? null : Number(v('amount').replace(/[$,]/g, '')),
      pct: v('pct') === '' ? null : Number(v('pct').replace(/%/g, '')) / 100, props: v('props').split(/[\s,]+/).map((c) => c.toLowerCase()).filter(Boolean) };
  });
  el.querySelectorAll('tr[data-rvi] [data-rf="kind"]').forEach((sel) => sel.addEventListener('change', () => { R.rules = read(); render(); }));
  el.querySelectorAll('[data-rvdel]').forEach((b) => b.addEventListener('click', () => { const rs = read(); rs.splice(Number(b.dataset.rvdel), 1); R.rules = rs; render(); }));
  { const a = el.querySelector('#rv-add'); if (a) a.addEventListener('click', () => { R.rules = [...read(), { id: `r${Date.now().toString(36)}`, gl: '', label: '', kind: 'peak', month: 1, amount: null, pct: null, props: [] }]; render(); }); }
  { const x = el.querySelector('#rv-reset'); if (x) x.addEventListener('click', async () => { if (!confirm("Go back to the built-in review rules for this region? This region's own list is forgotten.")) return; S.revRules = { ...R, ...(await PUT('/review-rules', { reset: true })) }; S.sum = null; render(); }); }
  { const sv = el.querySelector('#rv-save'); if (sv) sv.addEventListener('click', async () => {
    const rs = read();
    if (rs.some((r) => !/^\d{4}$/.test(r.gl))) { alert('Every rule needs a four-digit GL.'); return; }
    try { S.revRules = { ...R, ...(await PUT('/review-rules', { rules: rs })) }; S.sum = null; render(); } catch (e) { alert(e.message); }
  }); }
}

/* the region's budget guidance ranges (exec team 2027 guidance by default) */
const GUIDANCE_FIELDS = [
  ['incomePct', 'Total income growth', true], ['expensePct', 'Total expense growth', true],
  ['noiPct', 'NOI growth, at least', true], ['spreadMax', 'Expense growth over income growth, at most', true],
  ['marchVsLastPct', 'March rental income vs October, at least', true],
  ['insurancePerUnit', 'Insurance $/unit/yr', false], ['reTaxPct', 'RE taxes over actuals', true],
  ['payrollPct', 'Payroll growth', true],
  ['expenseMax', 'Expense growth, at most (green at or under)', true], ['payrollMax', 'Payroll growth, at most (green at or under)', true],
  ['spPctCapital', 'SP as a share of capital', true],
  ['tolerance', 'A tie lands within ±', true],
  ['t12Month', 'Scored on the T12 through month (10 = Oct, the year before)', false],
];
function guidanceSettingsHtml(st) {
  const g = st.guidance || {};
  const box = ([k, label, pct]) => `<div class="fld"><label>${esc(label)}</label>${S.auth.isAdmin ? `<input data-gdk="${k}" ${pct ? 'data-pct="1"' : ''} value="${g[k] == null ? '' : pct ? +(g[k] * 100).toFixed(3) : g[k]}" style="width:70px; text-align:right">${pct ? ' %' : ''}` : `<b>${g[k] == null ? '—' : pct ? (g[k] * 100).toFixed(2) + '%' : g[k]}</b>`}</div>`;
  return `<div class="card">
    <h2>Budget guidance</h2>
    <p class="muted" style="margin:0 0 6px">The exec team's targets every annual budget in this region is scored against (the 2027 guidance to start): growth vs the October T12. A scorecard only — nothing is changed by it. Misses on the must-hold lines show before a Yardi export.</p>
    <div class="row" style="flex-wrap:wrap; gap:10px">${GUIDANCE_FIELDS.map(box).join('')}
      <div class="fld"><label>NOI not below the current budget</label>${S.auth.isAdmin ? `<input type="checkbox" data-gdk="noiVsCyBudget" ${g.noiVsCyBudget !== false ? 'checked' : ''}>` : `<b>${g.noiVsCyBudget !== false ? 'yes' : 'no'}</b>`}</div></div>
    ${S.auth.isAdmin ? '<div class="row" style="justify-content:flex-end; margin-top:6px"><button class="btn sm" id="gd-save">Save</button></div>' : ''}
  </div>`;
}
function renderSettings(el) {
  const st = S.state;
  const pf = new Map(st.portfolios.map((p) => [p.id, p.name]));
  el.innerHTML = `
    <div class="card">
      <h2>Properties</h2>
      <table class="list"><tr><th>Code</th><th>Name</th><th>Units</th><th>Market</th><th>Portfolio</th><th>Role</th></tr>
      ${st.properties.map((p) => `<tr><td><b>${p.code}</b></td><td>${S.auth.isAdmin ? `<input data-pname="${p.code}" value="${esc(p.name)}" style="width:190px">` : esc(p.name)}</td>
        <td>${S.auth.isAdmin ? `<input data-units="${p.code}" value="${p.units}" style="width:60px">` : p.units}</td>
        <td>${esc(p.market)}</td><td>${esc(pf.get(p.portfolio_id) || '')}</td>
        <td>${S.auth.isAdmin ? `<select data-role="${p.code}" title="subject = budgeted here: listed on the dashboard and in the New budget dialog. comp = comparison data only."><option value="subject" ${p.role === 'subject' ? 'selected' : ''}>subject</option><option value="comp" ${p.role === 'comp' ? 'selected' : ''}>comp</option></select>` : esc(p.role)}</td></tr>`).join('')}</table>
      ${S.auth.isAdmin ? '<p class="muted">Edit a name or unit count and press Enter to save. Role saves when picked: a <b>subject</b> is budgeted here (dashboard list, New budget dialog); a <b>comp</b> is comparison data only. Changing it never touches comp sets or existing budgets.</p>' : ''}
    </div>
    ${guidanceSettingsHtml(st)}
    ${reviewRulesSettingsHtml()}
    <div class="card">
      <h2>Required budget lines <span class="badge">${(st.requiredLines || []).length}</span></h2>
      <p class="muted" style="margin:0 0 6px">GLs every annual budget in this region must carry. A budget with one at zero is flagged under <b>Defaults in use</b> and before a Yardi export. One per line: <code>GL — why</code>.</p>
      ${S.auth.isAdmin ? `<textarea id="req-lines" rows="4" style="width:100%; font-family:inherit">${esc((st.requiredLines || []).map((r) => `${r.gl} — ${r.why}`).join('\n'))}</textarea>
      <div class="row" style="justify-content:flex-end; margin-top:6px"><button class="btn sm" id="req-save">Save</button></div>` : `<ul>${(st.requiredLines || []).map((r) => `<li>${esc(r.gl)} — ${esc(r.why)}</li>`).join('') || '<li class="muted">none</li>'}</ul>`}
    </div>
    <div class="card">
      <h2>Chart of accounts <span class="badge">${st.coa.length} accounts</span></h2>
      <div class="row"><div class="fld"><label>Filter</label><input id="coa-f" placeholder="code or name"></div></div>
      <div style="max-height:420px; overflow:auto; margin-top:8px">
        <table class="list" id="coa-t"><tr><th>Code</th><th>Name</th><th>Kind</th><th>Section</th><th>P-code</th><th>Curve</th><th>CSV#</th><th>Active</th></tr>
        ${st.coa.map((a) => `<tr data-row="${a.code} ${esc(a.name).toLowerCase()}" ${a.active === false ? 'style="opacity:.45"' : ''}><td>${a.code}</td><td>${esc(a.name)}</td><td class="muted">${a.kind}</td><td class="muted">${a.section}</td>
          <td>${S.auth.isAdmin && a.kind === 'detail' ? `<input data-pc="${a.code}" value="${a.pcode ?? ''}" style="width:44px">` : (a.pcode ?? '')}</td>
          <td>${S.auth.isAdmin && a.kind === 'detail' ? `<input data-cv="${a.code}" value="${a.curve ?? ''}" style="width:70px">` : (a.curve ?? '')}</td>
          <td class="muted">${a.csv_order ?? ''}</td>
          <td>${S.auth.isAdmin && a.kind === 'detail' ? `<input type="checkbox" data-ac="${a.code}" ${a.active !== false ? 'checked' : ''} title="Inactive GLs are hidden from the grid AND excluded from comp-weight category spreads (their share re-spreads over the active GLs; the category still ties). CSV exports still include them as zero rows.">` : (a.active !== false ? '✓' : '')}</td></tr>`).join('')}</table>
      </div>
      <p class="muted">Curves: flat, snow, snowContract (Nov–Apr flat), winter, heat, electric, summer, turnover. P-codes: 1, loss, 2–14 (blank = below the line). Unchecking Active removes a GL from category spreads on the next recalc — use it for comp-set GLs the subjects can't earn (e.g. 5118 COMMERCIAL RENT).</p>
    </div>`;
  el.querySelector('#coa-f').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    el.querySelectorAll('#coa-t tr[data-row]').forEach((tr) => { tr.style.display = tr.dataset.row.includes(q) ? '' : 'none'; });
  });
  el.querySelectorAll('[data-pname]').forEach((box) => box.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const p = st.properties.find((x) => x.code === box.dataset.pname);
    await POST('/properties', { ...p, code: p.code, name: box.value.trim(), portfolioId: p.portfolio_id });
    await refreshState(); render();
  }));
  wireReviewRules(el);
  { const gs = el.querySelector('#gd-save'); if (gs) gs.addEventListener('click', async () => {
    const out = {};
    el.querySelectorAll('[data-gdk]').forEach((box) => {
      const k = box.dataset.gdk;
      if (box.type === 'checkbox') out[k] = box.checked;
      else if (box.value.trim() !== '') out[k] = box.dataset.pct ? Number(box.value) / 100 : Number(box.value);
    });
    await PUT('/guidance', { guidance: out });
    await refreshState(); render();
  }); }
  { const rs = el.querySelector('#req-save'); if (rs) rs.addEventListener('click', async () => {
    const lines = el.querySelector('#req-lines').value.split('\n').map((t) => t.trim()).filter(Boolean)
      .map((t) => { const m = t.match(/^(\d{4})\s*(?:[—–:-]\s*)?(.*)$/); return m ? { gl: m[1], why: m[2] } : null; }).filter(Boolean);
    await PUT('/required-lines', { lines });
    await refreshState(); render();
  }); }
  el.querySelectorAll('[data-units]').forEach((box) => box.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const p = st.properties.find((x) => x.code === box.dataset.units);
    await POST('/properties', { ...p, code: p.code, units: Number(box.value) || 0, portfolioId: p.portfolio_id });
    await refreshState(); render();
  }));
  el.querySelectorAll('select[data-role]').forEach((sel) => sel.addEventListener('change', async () => {
    const p = st.properties.find((x) => x.code === sel.dataset.role);
    await POST('/properties', { ...p, code: p.code, portfolioId: p.portfolio_id, role: sel.value });
    await refreshState(); render();
  }));
  const saveGl = async (box, field) => {
    await PUT(`/gl/${box.dataset.pc || box.dataset.cv}`, field === 'pcode' ? { pcode: box.value || null } : { curve: box.value || null });
    await refreshState();
  };
  el.querySelectorAll('[data-pc]').forEach((b2) => b2.addEventListener('change', () => saveGl(b2, 'pcode')));
  el.querySelectorAll('[data-cv]').forEach((b2) => b2.addEventListener('change', () => saveGl(b2, 'curve')));
  el.querySelectorAll('[data-ac]').forEach((b2) => b2.addEventListener('change', async () => {
    await PUT(`/gl/${b2.dataset.ac}`, { active: b2.checked });
    await refreshState(); render();
  }));
}

boot();


/* ---------------- actualize a closed month (partial-month rule) ----------------
   After a month closes, its Yardi Property Comparison (Cash) locks that month
   of the budget 1:1 to what posted. In-window months overlay the grid (✓
   column); a pre-start closing month (close mid-Aug, plan starts Sep) rides
   only in the calendar-year CSV. Plan formulas are untouched — release
   hands the month back to them. */
function openActualize(b, result) {
  const dlg = document.getElementById('act-dlg');
  if (!dlg) return;
  const acts = (S.bv && S.bv.actualMonths) || [];
  const labels = (S.bv && S.bv.monthLabels) || MONTHS;
  const code = String(b.property_code).toUpperCase();
  const exList = (title, arr, cls) => arr && arr.length ? `<div style="margin-top:6px"><b style="font-size:11.5px; color:var(--dim)">${title}</b>${arr.map((e) =>
    `<div style="font-size:11.5px"><span class="drv ${cls}" style="margin-right:4px">${esc(e.gl)}</span>${esc(e.name)} <b>${money2(e.amount)}</b>${e.to ? ` → budgeted on ${esc(e.to)}` : ''} <span class="muted">— ${esc(e.reason)}</span></div>`).join('')}</div>` : '';
  const summaryHtml = (a) => {
    const tot = Object.values(a.glMonths || {}).reduce((x, y) => x + y, 0);
    const s = a.summary || {};
    return `<div style="border:1px solid var(--line); border-radius:8px; padding:8px 10px; margin-top:8px">
      <b>✓ ${esc(a.period)}</b> · ${esc(a.book)} · ${a.index >= 0 ? `ownership month <b>${esc(labels[a.index])}</b> — column locked in the grid` : 'partial closing month before the ownership window — carried in the calendar-year Yardi CSV only'}
      <div class="muted" style="font-size:11.5px; margin-top:2px">${Object.keys(a.glMonths || {}).length} GL lines budgeted 1:1 (${s.mirrored || 0} mirrored${(s.remapped || []).length ? `, ${s.remapped.length} remapped` : ''}) · signed total ${money2(tot)} · ${s.subtotals || 0} report subtotal rows skipped · source ${esc(a.source || '')}</div>
      ${exList('Remapped', s.remapped, 'drv-rr')}
      ${exList('Not carried', s.excluded, 'drv-int')}
      ${exList('⚠ Unmapped — review', s.unmapped, 'drv-man')}
    </div>`;
  };
  dlg.innerHTML = `
    <h2>Actualize a closed month — ${esc(code)}</h2>
    <p class="muted" style="margin:0 0 8px; font-size:12px">Upload the Yardi <b>Property Comparison</b> for the closed month (Book = <b>Cash</b>, one period). Every upload-chart GL in that month is set 1:1 to what posted for ${esc(code)}; GLs with nothing posted go to zero. The month stays locked through every recalc and export — cells stay editable, an edit corrects the posted figure. Tenant rent posted to 5006 is budgeted on 4994; loan proceeds, depreciation/amortization and balance-sheet movements are never mirrored (listed, not dropped).</p>
    ${acts.length ? `<h3>Locked months</h3>${acts.map((a) => `<div class="row" style="justify-content:space-between; align-items:center; font-size:12.3px; padding:3px 0">
        <span>✓ <b>${esc(a.period)}</b> · ${esc(a.book)} · ${a.index >= 0 ? esc(labels[a.index]) : 'pre-start (CSV only)'} · ${Object.keys(a.glMonths || {}).length} lines · applied ${esc(String(a.appliedAt || '').slice(0, 10))}${a.appliedBy ? ' by ' + esc(a.appliedBy) : ''}</span>
        <span><button class="rb" data-actshow="${esc(a.key)}">details</button> <button class="rb" data-actrel="${esc(a.key)}" title="Unlock this month — the plan formulas take it back over">release</button></span></div>`).join('')}` : ''}
    <p class="muted" style="font-size:12px; margin:0 0 6px">Budget already uploaded to Yardi and edited there? <button class="rb" id="act-tocsv">✓ Actualize from Yardi CSVs…</button> instead — it revises the exported CSV in place, so nothing changed in Yardi is undone.</p>
    <h3>Upload (this budget's plan as the base)</h3>
    <div class="row"><input type="file" id="act-file" accept=".xlsx"><button class="btn" id="act-go">Apply</button></div>
    <div id="act-result">${result ? summaryHtml(result) : ''}</div>
    <div class="err" id="act-err"></div>
    <div class="foot">
      <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">The current iteration is captured as a save point first; one Undo reverses it.</span>
      <button class="btn sub" id="act-x">Close</button>
    </div>`;
  dlg.querySelector('#act-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#act-tocsv').addEventListener('click', () => { dlg.close(); openActualizeCsv(); });
  dlg.querySelectorAll('[data-actshow]').forEach((x) => x.addEventListener('click', () => {
    const a = acts.find((y) => y.key === x.dataset.actshow);
    if (a) dlg.querySelector('#act-result').innerHTML = summaryHtml(a);
  }));
  dlg.querySelectorAll('[data-actrel]').forEach((x) => x.addEventListener('click', async () => {
    const a = acts.find((y) => y.key === x.dataset.actrel);
    if (!a || !confirm(`Release ${a.period}? The plan formulas take that month back over.`)) return;
    try {
      pushUndo();
      S.bv = await DEL(`/budgets/${b.id}/actualize/${encodeURIComponent(a.key)}`);
      render();
      openActualize(S.bv.budget);
    } catch (e) { S.undo.stack.pop(); dlg.querySelector('#act-err').textContent = e.message; }
  }));
  dlg.querySelector('#act-go').addEventListener('click', async () => {
    const f = dlg.querySelector('#act-file').files[0];
    const err = dlg.querySelector('#act-err');
    if (!f) { err.textContent = 'Choose the Property Comparison .xlsx first'; return; }
    const go = dlg.querySelector('#act-go'); go.disabled = true; err.textContent = '';
    const fd = new FormData(); fd.append('file', f);
    try {
      pushUndo();
      S.bv = await POST(`/budgets/${b.id}/actualize`, fd);
      const r = S.bv.actualizeResult;
      render();
      openActualize(S.bv.budget, r);
    } catch (e) { S.undo.stack.pop(); err.textContent = 'Actualize failed: ' + e.message; go.disabled = false; }
  });
  if (!dlg.open) dlg.showModal();
}


/* ---------------- actualize from Yardi budget CSVs (bulk, dashboard) ----------------
   Runs the partial-month rule off the budget AS IT SITS IN YARDI: each CSV
   (exported from Yardi, or the file last uploaded) comes back with the closed
   month set 1:1 to what posted and every other cell untouched. The property
   is read from each CSV's header; the matching budget records the month and,
   with "adopt", takes the CSV's other months as its plan. */
function openActualizeCsv(resp) {
  const dlg = document.getElementById('actcsv-dlg');
  if (!dlg) return;
  const exList = (title, arr, cls) => arr && arr.length ? `<div style="margin-top:4px"><b style="font-size:11px; color:var(--dim)">${title}</b> ${arr.map((e) =>
    `<span style="font-size:11px; margin-right:8px"><span class="drv ${cls}">${esc(e.gl)}</span> ${esc(e.name)} <b>${money2(e.amount)}</b>${e.to ? ` → ${esc(e.to)}` : ''}</span>`).join('')}</div>` : '';
  const resultsHtml = (rr) => `<h3>Result — ${esc(rr.period || '')}</h3>${(rr.results || []).map((r) => {
    const s = r.summary || {};
    return `<div style="border:1px solid var(--line); border-radius:8px; padding:8px 10px; margin-top:6px; font-size:12.3px">
      <b>${esc((r.code || '?').toUpperCase())}</b> <span class="muted">${esc(r.file)}</span><br>
      ${r.error ? `<span class="neg">✗ ${esc(r.error)}</span>` : `✓ ${r.glCount} GL lines set 1:1 (${s.mirrored || 0} mirrored${(s.remapped || []).length ? `, ${s.remapped.length} remapped` : ''}) · ${r.rewritten} rows kept verbatim${(r.appended || []).length ? ` · ${r.appended.length} row(s) appended (${r.appended.join(', ')})` : ''} → <b>${esc(r.filename)}</b>
        ${r.adopted ? `<div class="muted">adopted into budget #${r.budgetId}: ${r.adopted.changed} plan line(s) differed from the tool and now follow Yardi (YARDI chip)</div>` : r.budgetId ? `<div class="muted">recorded on budget #${r.budgetId} (plan not adopted)</div>` : ''}
        ${exList('Remapped', s.remapped, 'drv-rr')}${exList('Not carried', s.excluded, 'drv-int')}${exList('⚠ Unmapped — review', s.unmapped, 'drv-man')}`}
      ${(r.warnings || []).map((w) => `<div class="neg" style="font-size:11.5px">⚠ ${esc(w)}</div>`).join('')}
    </div>`; }).join('')}`;
  dlg.innerHTML = `
    <h2>Actualize a closed month from Yardi budget CSVs</h2>
    <p class="muted" style="margin:0 0 8px; font-size:12px">Runs the partial-month rule off the budget <b>as it sits in Yardi</b>. Export each property's budget from Yardi (or use the CSV you last uploaded), add the month-end <b>Property Comparison</b> (Book = Cash, one period), and every CSV comes back with that month set 1:1 to what posted — every other cell untouched, so anything changed in Yardi is kept. The property is read from each budget's header record — a Yardi export holding several budgets in one file (the six-site ND export) is handled per budget and re-emitted as one complete file. The matching budget in the tool records the month (a save point is captured first). Tenant rent on 5006 → 4994; loan proceeds, depreciation/amortization and balance-sheet rows are never mirrored (listed, not dropped).</p>
    <div class="row">
      <div class="fld"><label>Property Comparison (.xlsx)</label><input type="file" id="ac-cmp" accept=".xlsx"></div>
      <div class="fld"><label>Budget CSVs (one or more)</label><input type="file" id="ac-csv" accept=".csv" multiple></div>
    </div>
    <label style="display:block; margin-top:8px; font-size:12.3px"><input type="checkbox" id="ac-adopt" checked> Adopt each CSV into its budget — months that differ from the tool's plan become <b>YARDI</b> overrides, so a later export from the tool can't undo changes made in Yardi</label>
    <div id="ac-res">${resp ? resultsHtml(resp) : ''}</div>
    <div class="err" id="ac-err"></div>
    <div class="foot">
      <span class="muted" style="align-self:center; margin-right:auto; font-size:11.5px">Revised CSVs download automatically. Roll back a budget via ⎘ Save points.</span>
      <button class="btn sub" id="ac-x">Close</button>
      <button class="btn" id="ac-go">Run</button>
    </div>`;
  dlg.querySelector('#ac-x').addEventListener('click', () => dlg.close());
  dlg.querySelector('#ac-go').addEventListener('click', async () => {
    const cmp = dlg.querySelector('#ac-cmp').files[0];
    const csvs = [...dlg.querySelector('#ac-csv').files];
    const err = dlg.querySelector('#ac-err');
    if (!cmp) { err.textContent = 'Choose the Property Comparison .xlsx'; return; }
    if (!csvs.length) { err.textContent = 'Choose at least one budget CSV'; return; }
    const go = dlg.querySelector('#ac-go'); go.disabled = true; err.textContent = '';
    const fd = new FormData();
    fd.append('comparison', cmp);
    for (const f of csvs) fd.append('csv', f);
    fd.append('adopt', dlg.querySelector('#ac-adopt').checked ? '1' : '0');
    try {
      const out = await POST('/actualize-csv', fd);
      for (const r of out.files || []) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' }));
        a.download = r.filename;
        document.body.appendChild(a); a.click(); a.remove();
        await new Promise((res) => setTimeout(res, 600));
      }
      S.state = await GET('/state');
      if (S.bv && (out.results || []).some((r) => r.budgetId === S.bv.budget.id)) S.bv = await GET(`/budgets/${S.bv.budget.id}`);
      render();
      openActualizeCsv(out);
    } catch (e) { err.textContent = 'Failed: ' + e.message; go.disabled = false; }
  });
  if (!dlg.open) dlg.showModal();
}


/* ============================================================================
   ANNUAL (non-acquisition) budgets — client pieces. The engine is
   shared/annual.ts (Yardi budget template rules on the property's own
   trailing-12); these are the assumptions dialog, the shape picker, and the
   template / statement upload preview.
   ========================================================================== */

const ANNUAL_CATS = [['4', 'Utility income (reims)'], ['5', 'Other income'], ['8', 'RE & PP taxes'], ['9', 'Admin & accounting'], ['10', 'Payroll (no model)'], ['11', 'Marketing'], ['12', 'Utilities (no forecast)'], ['13', 'Repairs & maintenance'], ['14', 'Rehab / replacement'], ['*', 'everything else']];
/* Prior-year move-outs from the 2027 template's MoveOuts sheet, shown under the expirations
   input as a reference (NOT an input): scheduled = 60+ days' notice, unscheduled = under 60
   days, month-to-month, skips and evictions. The ratio to expirations flags heavy months
   the way the template does (red over 40%, amber 30-40%). */
function moveOutsHtml(tpl, exp) {
  const mo = tpl && tpl.moveOuts;
  if (!mo) return '';
  const sch = mo.scheduled || [], un = mo.unscheduled || [];
  const cells = MONTHS.map((m, i) => {
    const tot = (sch[i] || 0) + (un[i] || 0), e = (exp || [])[i] || 0, r = e ? tot / e : null;
    const col = r == null ? '' : r > 0.4 ? 'var(--bad)' : r >= 0.3 ? 'var(--warn)' : 'var(--ok)';
    return `<td title="${m}: ${sch[i] || 0} scheduled + ${un[i] || 0} unscheduled = ${tot} move-outs${e ? ` · ${Math.round(r * 100)}% of ${e} expirations` : ''}" style="text-align:right;padding:1px 6px;${col ? `color:${col};font-weight:600` : ''}">${tot}</td>`;
  }).join('');
  const sum = (a) => a.reduce((s, v) => s + (v || 0), 0);
  return `<div class="fld" style="grid-column:1/-1"><label>PY move-outs (template MoveOuts sheet, reference only): ${sum(sch)} scheduled + ${sum(un)} unscheduled = ${sum(sch) + sum(un)} · colour = move-outs ÷ expirations (red over 40%, amber 30-40%)</label>
    <table style="font-size:11.5px;border-collapse:collapse"><tr>${MONTHS.map((m) => `<th style="text-align:right;font-weight:500;color:var(--muted);padding:1px 6px">${m}</th>`).join('')}</tr><tr>${cells}</tr></table></div>`;
}
const SHAPE_LABELS = { turns: 'Turnover curve: T12 total on lease expirations, +1 month lag', actual: 'Same month × factor (template default)', wavg: '1-2-1 weighted distribution × factor', flat: 'T12 total ÷ 12, flat', curve: 'T12 total on the GL seasonal curve',
  // back on the menus (Troy 2026-11-13: "I also do not have an option to base any line off of most recent month, such as MTM")
  last: 'Most recent month, flat × factor (e.g. month-to-month)' };

function annualInputsHtml(inp) {
  /* ASSUMPTIONS, REORGANISED (Troy 2026-11-13: "assumptions page is a fucking disaster"). Same fields and ids as before
     (the save reads them by id); grouped by what is changed most, explanations moved to hover text, the flat / ramp
     loss-to-lease boxes shown only for those methods, the history-formula defaults (which the grid's own row / section
     pickers override) folded into Advanced. Each section header carries its current values; open / closed is remembered. */
  const g = inp.gpr || {};
  const l = inp.ltl || {};
  const bl = inp.baseline || {};
  const gp = bl.growthPct || {};
  const tpl = (S.bv && S.bv.template) || null;
  const exp = inp.expirations || (tpl && tpl.leaseExpirations) || [];
  const pct1 = (v) => (v == null ? '' : +(v * 100).toFixed(2));
  const corp = { ...corpDefaults(S.bv.budget.year), ...(inp.corpRates || {}) };
  const refT12 = (S.bv.refs || []).find((r) => r.key === 'actual');
  const acq = S.bv.acquisition || {}, fy = inp.mgmtFirstYear || null;
  const fyPct = fy && fy.pct !== undefined ? fy.pct : acq.firstYearPct;
  const fyStart = (fy && fy.start) || acq.start || '';
  const ltlMode = l.mode === 'ramp' || l.mode === 'flat' || l.mode === 'pct' ? l.mode : 'leases';
  const billing = (inp.utilities && inp.utilities.billing) || (S.bv.flatFeeSite ? 'flat' : 'rubs');
  const debtSched = !!(tpl && tpl.debt && tpl.debt.interest.some((v) => v));
  const open = (() => { try { return JSON.parse(localStorage.getItem('bt-asec') || '{}'); } catch (_) { return {}; } })();
  const sec = (key, title, summary, body, dflt) => `<details class="asec" data-asec="${key}" ${(open[key] ?? dflt) ? 'open' : ''}>
      <summary><span class="asec-t">${title}</span><span class="asec-s">${summary}</span></summary>
      <div class="asec-b">${body}</div></details>`;
  const f = (label, input, hint = '', cls = '') => `<div class="fld${cls ? ' ' + cls : ''}"><label${hint ? ` title="${esc(hint)}"` : ''}>${label}${hint ? ' <span class="hint">ⓘ</span>' : ''}</label>${input}</div>`;
  const pc = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${(Number(v) * 100).toFixed(d)}%`);
  const steps = (g.growthPct || []).map((v, i) => (v ? `${MONTHS[i]} +${+(v * 100).toFixed(2)}%` : '')).filter(Boolean).join(', ') || 'no steps';

  // 1. property, fee & returns
  const s1 = [
    f('Units', `<input id="in-units" value="${inp.units ?? 0}" style="width:70px">`),
    f('Capital $', `<input id="in-cap" value="${inp.capital ?? 0}" style="width:110px">`, 'The capital the cash-on-cash return is measured on.'),
    f('Ownership began', `<input id="in-acq" value="${esc(fyStart)}" placeholder="YYYY-MM" style="width:90px">`, `The first month of ownership (YYYY-MM).${acq.start ? ' On file: ' + acq.start + '.' : ''} Sets the first-year fee months and what counts as posted since closing.`),
    f(`Mgmt fee %${/⚠/.test(mgmtActualHint(inp, tpl)) ? ' <span style="color:var(--bad)">⚠</span>' : ''}`, `<input id="in-mgmt" value="${((inp.mgmtPct || 0) * 100).toFixed(2)}" style="width:70px">`, `% of the PRIOR month's total income (billed a month in arrears).${mgmtActualHint(inp, tpl)}`),
    (() => {
      // returns by quarter (Troy 2026-11-19): the fee follows the template's fee matrix in each typed quarter
      const mr = Array.isArray(inp.mgmtReturns) ? inp.mgmtReturns : [];
      const ql = quarterLabels(), proj = budgetQuarterReturns(), mx = feeMatrixText();
      return f('Returns by quarter % (annualized)', `<span class="row" style="gap:4px; flex-wrap:nowrap">${[0, 1, 2, 3].map((q) => `<input id="in-mret${q}" value="${mr[q] == null ? '' : +(mr[q] * 100).toFixed(2)}" placeholder="${esc(ql[q])}" title="${esc(`${ql[q]} return, annualized${proj && proj[q] != null ? ` · the budget projects ${(proj[q] * 100).toFixed(1)}%` : ''}`)}" style="width:58px">`).join('')}</span>`,
        `Each typed return sets the fee's tier on the template's fee matrix${mx ? `: ${mx}` : ' (none on the linked template: the fee % stays)'}, on the income from the month after that quarter ends, so the fee moves the 2nd month after it, billed a month in arrears (Q1's from the 5th month, Q2's from the 8th, Q3's from the 11th; Q4's is next year's). Blank = the Mgmt fee %.${proj ? ` The budget projects ${proj.map((v, q) => `${ql[q]} ${(v * 100).toFixed(1)}%`).join(', ')}.` : ''}`, 'wide');
    })(),
    (() => {
      const mq = Array.isArray(inp.mgmtQuarterPct) ? inp.mgmtQuarterPct : [];
      const ql = quarterLabels(), ch = feeQuarterChoices(inp, (S.bv.lines || []).find((x) => x.gl_code === '6112'));
      return f('Fee by quarter', `<span class="row" style="gap:4px; flex-wrap:nowrap">${[0, 1, 2, 3].map((q) => `<select id="in-mq${q}" title="${esc(`The fee billed in ${ql[q]}`)}">${ch(q).map(([v, l]) => `<option value="${v}" ${String(v) === String(mq[q] == null ? '' : +(mq[q] * 100).toFixed(2)) ? 'selected' : ''}>${esc(`${ql[q]}: ${l}`)}</option>`).join('')}</select>`).join('')}</span>`,
        'The fee billed in each quarter\'s own months. Auto = the Mgmt fee %, the first-year rate, or a typed return\'s tier; a picked % wins over all of them.', 'wide');
    })(),
    f('First-year fee %', `<input id="in-mgmt1" value="${fyPct != null && fyPct > 0 ? +(fyPct * 100).toFixed(2) : ''}" placeholder="none" style="width:70px">`, `The first 12 months of ownership (from Ownership began) bill at this rate, then the Mgmt fee %. Blank = none.${acq.firstYearPct != null ? ' On file from the acquisition budget: ' + (acq.firstYearPct * 100).toFixed(2) + '%.' : ''}`),
    debtSched ? `<div class="fld"><label>Debt</label><span class="muted" style="font-size:11.5px">Yardi amortization schedule (${esc((tpl.debt.loans || []).join(', '))}: interest ${money(tpl.debt.interest.reduce((a, b) => a + b, 0))}/yr)</span></div>`
      : f('Loan $', `<input id="in-loan" value="${inp.loan ?? 0}" style="width:110px">`, 'No amortization schedule on file: interest = loan × rate.') + f('Rate %', `<input id="in-rate" value="${((inp.rate || 0) * 100).toFixed(2)}" style="width:70px">`),
    f('Utility reimbursements', `<select id="in-utilbill"><option value="rubs" ${billing === 'flat' ? '' : 'selected'}>RUBS / history${S.bv.flatFeeSite ? '' : ' (site default)'}</option><option value="flat" ${billing === 'flat' ? 'selected' : ''}>Flat fee × occupancy${S.bv.flatFeeSite ? ' (site default)' : ''}</option></select>`, 'Flat fee: residents pay an in-house flat utility fee per occupied unit, so the income is the most recent actual month scaled to each month\'s budgeted occupancy. RUBS / history: each GL\'s own trailing-12 × factor (Conservice billing).'),
  ].join('');
  const sum1 = `${inp.units || 0} units · capital ${money(inp.capital || 0)} · fee ${pc(inp.mgmtPct)}${fyPct ? ` (first year ${pc(fyPct)})` : ''}`;

  // 2. rent: GPR + loss to lease
  const s2 = `
    <div class="row">
      ${f(S.bv && S.bv.rollMarket > 0 ? `GPR base $/mo <span class="muted">(UAD${S.bv.rollAsOf ? ` ${esc(S.bv.rollAsOf)}` : ''})</span>` : 'GPR base $/mo', `<input id="in-gprbase" value="${g.baseMonthly ?? 0}" style="width:120px"${S.bv && S.bv.rollMarket > 0 ? ' readonly title="Always the linked UAD&#39;s market total, all units"' : ''}>`, S.bv && S.bv.rollMarket > 0 ? 'Always the UAD\'s market total (all units). Hard-code a GPR cell on the grid to override one month.' : '0 = the last actual month\'s GPR.')}
      ${f('% increase in each month', gprStepsGrid(g.growthPct || [], 'in-gprstep'), 'Compounds. Leave a month blank for no change (e.g. 3 in Mar, 2 in Sep).', 'wide')}
    </div>
    <div class="asub">Loss to lease ${S.bv.leaseCount ? `<span class="muted">· ${S.bv.leaseCount} leases on file${S.bv.rollAsOf ? `, roll ${esc(S.bv.rollAsOf)}` : ''}</span>` : ''}</div>
    <div class="row">
      ${f('Method', `<select id="in-ltlmode"><option value="leases" ${ltlMode === 'leases' ? 'selected' : ''}>Burnoff (per lease / expirations)</option><option value="pct" ${ltlMode === 'pct' ? 'selected' : ''}>% of GPR (follows every GPR change)</option><option value="flat" ${ltlMode === 'flat' ? 'selected' : ''}>Flat — hold it</option><option value="ramp" ${ltlMode === 'ramp' ? 'selected' : ''}>Linear ramp</option></select>`)}
      ${f('% of GPR', `<input id="in-ltlgpr" value="${l.pct != null ? +(Math.abs(l.pct) * 100).toFixed(2) : ''}" style="width:60px" placeholder="T12 ratio">`, 'The % of GPR method only: loss to lease as a share of each month\'s GPR. Blank = the trailing-12\'s own ratio.')}
      ${f('Renewal %', `<input id="in-ltlrenew" value="${((l.renewalPct ?? (tpl && tpl.renewalPct) ?? 0.65) * 100).toFixed(1)}" style="width:60px">`, 'The share of expiring leases that renew; the largest gaps renew first.')}
      ${f('Burnoff on renewal %', `<input id="in-ltlbr" value="${((l.burnoffRenew ?? 0.75) * 100).toFixed(0)}" style="width:60px">`)}
      ${f('Burnoff on move-in %', `<input id="in-ltlbn" value="${((l.burnoffNew ?? 1) * 100).toFixed(0)}" style="width:60px">`)}
      <label class="chk" title="Market-rent growth deepens the loss to lease 1:1 (the template's 'change in market rent' row)"><input type="checkbox" id="in-ltlfollow" ${l.followGpr !== false ? 'checked' : ''}> follows GPR growth</label>
      ${f('Start $/mo', `<input id="in-ltlstart" value="${l.startMonthly ?? 0}" style="width:100px">`, 'Negative. 0 = the UAD gap / last actual month.', 'ltl-fr')}
      ${f('Ramp target % of GPR', `<input id="in-ltlpct" value="${((l.targetPct || 0) * 100).toFixed(2)}" style="width:70px">`, '', 'ltl-r')}
    </div>
    <div class="row">
      ${f(`Lease expirations by month${tpl ? ' <span class="muted">(template)</span>' : ''}`, `<input id="in-exp" value="${(exp || []).join(', ')}" style="width:300px" placeholder="from the UAD">`, '12 values. Drive the loss-to-lease burnoff, vacancy timing and the application / admin / deposit fees.')}
    </div>
    ${tpl && tpl.moveOuts ? `<details class="asub-d"><summary>Prior-year move-outs (reference)</summary>${moveOutsHtml(tpl, exp)}</details>` : ''}`;
  const sum2 = `GPR ${money(g.baseMonthly || 0)}/mo · ${steps} · LTL ${ltlMode === 'leases' ? `burnoff, renew ${((l.renewalPct ?? (tpl && tpl.renewalPct) ?? 0.65) * 100).toFixed(0)}%` : ltlMode}`;

  // 3. rental loss
  const s3 = `<div class="row">
      ${f('Vacancy % of GPR', `<input id="in-vac" value="${show12(inp.vacancyPct || [])}" style="width:200px">`, 'The annual average (one value), or twelve values typed month by month and used as they are.')}
      ${f('Follows move-outs & carry-over %', `<input id="in-vacw" value="${Math.round(((inp.vacancyExpWeight ?? 1)) * 100)}" style="width:60px">`, '100 = vacancy starts at the last actual month\'s level, move-outs land the month after a lease expires and empty units fill gradually (slowest in winter). 0 = the average every month. The year\'s vacancy $ is the average either way.')}
      <label class="chk" title="Ticked: the carry-over chain starts at the last actual month's vacancy %, so the early months are what that start leaves behind and a change to the average lands mostly on the later months. Unticked: the chain runs from its own steady state and every month scales with the average (the winter / summer shape stays)."><input type="checkbox" id="in-vacanchor" ${inp.vacancyStart === 'steady' ? '' : 'checked'}> starts from the last actual month</label>
    </div>
    <p class="muted asec-note">Delinquency, collections and concessions: change one on its row (its % chip or "% of GPR…" in the row menu).</p>`;
  const sum3 = `vacancy ${show12(inp.vacancyPct || []) || '—'}%`;

  // 4. payroll
  const rl = S.bv.rosterLink, manualW = inp.wageSource === 'manual';
  /* PAYROLL: UW PLAN OR THE PAYROLL TAB (Troy 2026-12-01: "For NRND, Payroll is pulling as being derived from UW, even
     though there is a payroll schedule. I should be able to select/move between the 2 formulas"): on a budget run off
     its acquisition plan, the payroll category (P-code 10) follows the plan until it is taken off it (inputs.offPlan);
     this picker moves the whole category either way. A row taken off by hand alone shows as mixed. */
  const payPlan = payrollPlanMode(inp);
  const wageSel = payPlan ? (payPlan === 'uw' ? 'uw' : payPlan === 'mixed' ? 'mixed' : manualW ? 'manual' : 'payroll') : (manualW ? 'manual' : 'payroll');
  const stat = rl ? `${esc(rl.label)}, effective ${esc(rl.effective)}` : `no raise cycle books staff here in ${S.bv.budget.year}`;
  const own = String(S.bv.budget.property_code || '').toLowerCase();
  const have = [...new Set(((S.state && S.state.stmtSnapshots) || []).filter((x) => x.kind === 'actual').map((x) => String(x.property_code).toLowerCase()))].filter((c) => c !== own).sort();
  const curFrom = String(inp.burdenFrom || '').toLowerCase();
  const bs = S.bv.burdenSrc;
  const nameOf = (c) => ((S.state.properties.find((p) => p.code === c) || {}).name || '');
  const s4 = `<div class="row">
      ${f(`Wages from <span class="muted">(${stat})</span>`, `<select id="in-wagesrc">${payPlan ? `<option value="uw" ${wageSel === 'uw' ? 'selected' : ''}>UW plan — the acquisition plan's payroll</option>` : ''}<option value="payroll" ${wageSel === 'payroll' ? 'selected' : ''}>Payroll tab — roster + raises</option><option value="manual" ${wageSel === 'manual' ? 'selected' : ''}>Own history × the raise % below</option>${wageSel === 'mixed' ? '<option value="mixed" selected>Mixed — some payroll rows taken off the plan by hand</option>' : ''}</select>`, `${payPlan ? 'UW plan: the payroll lines follow the acquisition plan (UW, moved toward what has posted). Picking the Payroll tab or own history takes the whole payroll category off the plan; its gap to UW shows on the compare card. ' : ''}Payroll tab: the roster's current rates with each person's raise from the raise cycle (drafts included), half the increase in February, all of it from March. Own history: the payroll model if linked, else trailing-12 wages × the raise %.`)}
      ${f(`Fallback raise %${rl && !manualW ? ' <span class="muted">(not in use)</span>' : ''}`, `<input id="in-raise" value="${((inp.payrollRaisePct ?? 0.035) * 100).toFixed(1)}" style="width:60px">`, 'Used only when wages are NOT on the Payroll tab.')}
      ${f('Other payroll lines = % of wages from', `<select id="in-burden"><option value="t12" ${(inp.burdenBasis || 't12') === 't12' ? 'selected' : ''}>T12 actual ratio</option><option value="budget" ${inp.burdenBasis === 'budget' ? 'selected' : ''}>CY budget ratio</option><option value="mix" ${inp.burdenBasis === 'mix' ? 'selected' : ''}>Average of the two</option></select>`, 'Taxes, benefits, bonus, overtime and the other non-wage payroll lines. A single line can borrow its ratio from other properties in its row menu.')}
      ${f(`…from${curFrom && bs && !bs.found ? ` <span style="color:var(--bad)">(no statements for ${esc(curFrom.toUpperCase())})</span>` : ''}`, `<select id="in-burdenfrom"><option value="">this property</option>${have.map((c) => `<option value="${esc(c)}" ${curFrom === c ? 'selected' : ''}>${esc(c.toUpperCase())}${nameOf(c) ? ' — ' + esc(nameOf(c)) : ''}</option>`).join('')}</select>`, 'Borrow the ratio and its monthly shape for ALL non-wage payroll lines from another property (a thin or unusual history, e.g. a new acquisition). Wages always stay this property\'s own.')}
    </div>`;
  const sum4 = `${wageSel === 'uw' ? 'UW plan' : wageSel === 'mixed' ? 'payroll mixed (plan / own)' : manualW ? 'own history' : 'Payroll tab'} · burden ${inp.burdenBasis || 't12'}${curFrom ? ` from ${curFrom.toUpperCase()}` : ''}`;

  // 5. new acquisition (only when relevant)
  const y = S.bv.y1Plan;
  const startup = (S.bv.t12Dead || []).length || (S.bv.t12Startup || []).length;
  const s5 = (y || startup) ? `<div class="row">
      ${y ? (() => { const span = y.months.length ? `${MONTHS[y.months[0]]}–${MONTHS[y.months[y.months.length - 1]]}` : ''; return f(`Year-1 plan <span class="muted">(Year 1 NOI ${money(y.y1Noi)} vs ${y.uwNoi != null ? 'UW ' + money(y.uwNoi) : 'plan ' + money(y.planNoi)})</span>`, `<select id="in-y1plan"><option value="1" ${inp.y1Plan !== false ? 'selected' : ''}>the whole year from the Year-1 budget</option><option value="0" ${inp.y1Plan === false ? 'selected' : ''}>this budget's own formulas</option></select>`, `The acquisition plan (UW): ${span} = ${y.months.length}/12 of Year 1, the months after on the UW Year-2 trend; months on the property's own history. UAD GPR / LTL, taxes, the fee, contracts and lines picked on their row keep their own formulas.`); })() : ''}
      ${y && y.on && y.acq ? f(`Fit to posted actuals % <span class="muted">(${y.acq.postedMonths} mo posted)</span>`, `<input id="in-acqfit" value="${Math.round((inp.acqFit ?? y.acq.fit) * 100)}" style="width:52px">`, 'How far each category\'s level and GL mix move from UW toward what has posted since closing. 0 = exactly UW.') : ''}
      ${startup ? f(`Start-up months left out${(S.bv.t12Startup || []).length ? ` <span class="muted">(now ${esc(S.bv.t12Startup.join(', '))})</span>` : ''}`, `<select id="in-startup">${[0, 1, 2, 3].map((n) => `<option value="${n}" ${(inp.startupExclude ?? 1) === n ? 'selected' : ''}>${n === 0 ? 'none' : n === 1 ? 'the first month' : `the first ${n} months`}</option>`).join('')}</select>`, 'A new acquisition\'s first months (partial rent, closing entries, catch-up bills) are left out of the history.') : ''}
    </div>` : '';

  // 6. per move-in income & corporate rates
  const s6 = `<div class="row">
      ${[['5105', 'Application fees'], ['5152', 'Deposit forfeitures']].map(([gl, label]) => f(`${gl} ${label} $/move-in`, `<input class="in-turn" data-gl="${gl}" value="${(inp.turnFees || {})[gl] ?? ''}" style="width:80px" placeholder="auto">`, 'Blank = the T12 ÷ the starting move-ins, so the year starts at the T12 and follows the renewal % and expirations. A typed $ always applies.')).join('')}
      ${f('5157 Admin fee: setup $/move-in', `<input class="in-turn" data-gl="5157" value="${(inp.turnFees || {})['5157'] ?? ''}" style="width:80px" placeholder="150">`, 'The 2027 template: new move-ins × the setup fee (blank = $150) + VCR admin fees.')}
      ${f('5157 VCR fee + $', `<input id="in-vcrinc" value="${inp.vcrFeeIncrease ?? ''}" style="width:60px" placeholder="0">`, "Added to the current VCR admin fee (the template's VcrAdmin sheet), held to the fee cap. Last year's VCR count by month × the fee.")}
    </div>
    <div class="row">
      ${f('6108 Insurance $/unit/yr', `<input class="in-corp" data-gl="6108" data-k="perUnitYr" value="${corp[6108].perUnitYr ?? ''}" style="width:70px">`)}
      ${f('6310 IT & alloc $/unit/yr', `<input class="in-corp" data-gl="6310" data-k="perUnitYr" value="${corp[6310].perUnitYr ?? ''}" style="width:70px">`)}
      ${f('6310 flat $/mo', `<input class="in-corp" data-gl="6310" data-k="flatMo" value="${corp[6310].flatMo ?? ''}" style="width:70px">`)}
      ${f('6320 Legal $/unit/yr', `<input class="in-corp" data-gl="6320" data-k="perUnitYr" value="${corp[6320].perUnitYr ?? ''}" style="width:70px">`)}
      ${f('6560 Marketing $/unit/yr', `<input class="in-corp" data-gl="6560" data-k="perUnitYr" value="${corp[6560].perUnitYr ?? ''}" style="width:70px">`)}
    </div>`;
  const sum6 = `insurance $${corp[6108].perUnitYr ?? '—'}/unit`;

  // 7. advanced: history formula defaults + ties
  const s7 = `<p class="muted asec-note">The defaults for lines built on their own history. A formula, % or fit picked on a row or a section header on the grid wins over these.</p>
    <div class="row">
      ${f('History', `<select id="in-blsrc"><option value="actual" ${bl.source !== 'budget' ? 'selected' : ''}>Trailing-12 actuals${refT12 ? ` (${esc(refT12.period)})` : ''}</option><option value="budget" ${bl.source === 'budget' ? 'selected' : ''}>Current-year budget</option></select>`)}
      ${f('Shape', `<select id="in-blshape">${['actual', 'wavg', 'flat', 'curve'].map((k) => `<option value="${k}" ${(bl.shape || 'actual') === k ? 'selected' : ''}>${SHAPE_LABELS[k]}</option>`).join('')}</select>`)}
      ${f('MROUND $', `<input id="in-blmround" value="${bl.mround || 0}" style="width:70px">`, '0 = each GL\'s own multiple.')}
      ${f('Cost drift Jan → Dec %', `<input id="in-drift" value="${+(((bl.costDrift ?? 0.03)) * 100).toFixed(2)}" style="width:60px">`, 'History-based expense lines run this much higher in December than January, in a straight line; the year total does not change. Not payroll, taxes, insurance, the fee or contract-flat lines.')}
      <label class="chk" title="The Yardi template's Conservice per-GL per-month utility % forecasts, where one exists."><input type="checkbox" id="in-blutil" ${bl.useUtilForecast ? 'checked' : ''}> Conservice utility forecasts</label>
    </div>
    <div class="row">
      ${ANNUAL_CATS.map(([p, label]) => f(`${label} %`, `<input class="in-blpct" data-p="${p}" value="${gp[p] == null ? '' : pct1(gp[p])}" placeholder="per GL" style="width:62px">`, 'Blank = each GL keeps its own factor. A typed % applies to every T12 × factor line in the category; a GL\'s own typed % still wins (the grid\'s section boxes do the same).')).join('')}
    </div>
    <div class="row">
      <label class="chk" title="Adjust loss to lease so Total Income equals the reference EGI at every recalculation"><input type="checkbox" id="in-tieinc" ${inp.tieIncome === true ? 'checked' : ''}> Tie income to ${esc(S.bv.refLabel || 'T12')} (via LTL)</label>
      <label class="chk" title="Scale admin, marketing, R&M and rehab so NOI equals the reference NOI at every recalculation"><input type="checkbox" id="in-tienoi" ${inp.tieNoi === true ? 'checked' : ''}> Tie NOI (via flex categories)</label>
    </div>`;
  const tiesOn = inp.tieIncome === true || inp.tieNoi === true;

  return `<div class="asecs">
    ${sec('prop', 'Property, fee & returns', sum1, `<div class="row">${s1}</div>`, true)}
    ${sec('rent', 'Rent: GPR & loss to lease', sum2, s2, true)}
    ${sec('loss', 'Rental loss', sum3, s3, true)}
    ${sec('pay', 'Payroll', sum4, s4, false)}
    ${s5 ? sec('acq', 'New acquisition', y && y.on ? 'runs off the Year-1 plan' : 'start-up months', s5, true) : ''}
    ${sec('rates', 'Per move-in income & corporate rates', sum6, s6, false)}
    ${sec('adv', 'Advanced: history formula defaults & ties', tiesOn ? '<b style="color:var(--warn)">ties on</b>' : 'defaults', s7, false)}
  </div>`;
}

/* the payroll category's place on a plan-run budget: 'uw' (every payroll line on the plan), 'off' (all taken off), 'mixed',
   or null when the budget does not run off an acquisition plan */
const payrollGls = () => (S.state.coa || []).filter((a) => a.kind === 'detail' && String(a.pcode) === '10' && (S.bv.lines || []).some((l) => l.gl_code === a.code)).map((a) => a.code);
function payrollPlanMode(inp) {
  if (!acqRuns()) return null;
  const gls = payrollGls();
  if (!gls.length) return null;
  const off = new Set(((inp || {}).offPlan || []).map(String));
  const n = gls.filter((g) => off.has(g)).length;
  return n === 0 ? 'uw' : n === gls.length ? 'off' : 'mixed';
}
/* the Wages-from pick -> the inputs it sets: the wage source, and on a plan-run budget the payroll category on / off the
   plan (only when the pick moves it; "mixed" leaves the rows as they are) */
function payrollSourceInputs(cur, v) {
  if (v == null) return { wageSource: cur.wageSource || 'payroll' };
  const mode = payrollPlanMode(cur);
  if (!mode || v === 'mixed') return { wageSource: v === 'mixed' || v === 'uw' ? (cur.wageSource || 'payroll') : v };
  const gls = payrollGls();
  const off = new Set((cur.offPlan || []).map(String));
  if (v === 'uw') { if (mode === 'uw') return { wageSource: cur.wageSource || 'payroll' }; gls.forEach((g) => off.delete(g)); return { wageSource: cur.wageSource || 'payroll', offPlan: [...off].sort() }; }
  if (mode === 'off') return { wageSource: v };
  gls.forEach((g) => off.add(g));
  return { wageSource: v, offPlan: [...off].sort() };
}
async function applyAnnualInputs(b, el) {
  const q = (id) => el.querySelector(id);
  const num = (id, dflt = 0) => { const e = q(id); if (!e) return dflt; const v = parseFloat(String(e.value).replace(/[$,]/g, '')); return Number.isFinite(v) ? v : dflt; };
  const cur = S.bv.budget.inputs || {};
  const growthPct = {};
  el.querySelectorAll('.in-blpct').forEach((x) => { const v = parseFloat(String(x.value).replace(/,/g, '')); if (Number.isFinite(v)) growthPct[x.dataset.p] = v / 100; });
  const turnFees = { ...(cur.turnFees || {}) };
  el.querySelectorAll('.in-turn').forEach((x) => { const v = parseFloat(String(x.value).replace(/[$,]/g, '')); if (Number.isFinite(v)) turnFees[x.dataset.gl] = v; else delete turnFees[x.dataset.gl]; });
  const corpRates = { ...(cur.corpRates || {}) };
  el.querySelectorAll('.in-corp').forEach((x) => { const v = parseFloat(String(x.value).replace(/[$,]/g, '')); corpRates[x.dataset.gl] = { ...(corpRates[x.dataset.gl] || {}), [x.dataset.k]: Number.isFinite(v) ? v : 0 }; });
  // a box left at the year's default is NOT saved onto the budget — it keeps following the
  // engine's rate (a pinned default is how a 2027 budget would have kept the 2026 6310 rate)
  const corpDef = corpDefaults(S.bv.budget.year);
  for (const [gl, v] of Object.entries(corpRates)) {
    const d = corpDef[gl];
    if (d && (Number(v.perUnitYr) || 0) === (d.perUnitYr || 0) && (Number(v.flatMo) || 0) === (d.flatMo || 0)) delete corpRates[gl];
  }
  const expText = String(q('#in-exp').value || '').trim();
  const expVals = expText ? expText.split(',').map((s) => parseFloat(s.trim())).filter((v) => Number.isFinite(v)) : [];
  const inputs = {
    ...cur,
    mode: 'annual',
    year: b.year,
    units: num('#in-units'),
    capital: num('#in-cap'),
    loan: q('#in-loan') ? num('#in-loan') : (cur.loan || 0),
    rate: q('#in-rate') ? num('#in-rate') / 100 : (cur.rate || 0),
    startMonth: 1,
    gpr: { baseMonthly: num('#in-gprbase'), growthPct: readGprSteps(el, 'in-gprstep', (cur.gpr || {}).growthPct) },
    ltl: {
      ...(cur.ltl || {}),
      mode: q('#in-ltlmode').value,
      renewalPct: num('#in-ltlrenew') / 100, burnoffRenew: num('#in-ltlbr') / 100, burnoffNew: num('#in-ltlbn') / 100,
      followGpr: q('#in-ltlfollow').checked,
      startMonthly: num('#in-ltlstart'), targetPct: num('#in-ltlpct') / 100, rampMonths: 12,
      pct: String(q('#in-ltlgpr').value || '').trim() === '' ? null : Math.abs(num('#in-ltlgpr')) / 100,
    },
    vacancyStart: q('#in-vacanchor') && !q('#in-vacanchor').checked ? 'steady' : null,
    expirations: expVals.length === 12 ? expVals : null,
    vacancyPct: parse12(q('#in-vac').value, cur.vacancyPct || Array(12).fill(0.05)),
    vacancyExpWeight: q('#in-vacw') ? Math.min(1, Math.max(0, num('#in-vacw', 100) / 100)) : (cur.vacancyExpWeight ?? 1),
    mgmtPct: num('#in-mgmt') / 100,
    mgmtQuarterPct: (() => {
      if (!q('#in-mq0')) return cur.mgmtQuarterPct ?? null;
      const r = [0, 1, 2, 3].map((i) => { const v = parseFloat(q(`#in-mq${i}`).value); return Number.isFinite(v) ? v / 100 : null; });
      return r.some((v) => v != null) ? r : null;
    })(),
    mgmtReturns: (() => {
      if (!q('#in-mret0')) return cur.mgmtReturns ?? null;
      const r = [0, 1, 2, 3].map((i) => { const t = String(q(`#in-mret${i}`).value || '').trim().replace(/[%,]/g, ''); const v = parseFloat(t); return t === '' || !Number.isFinite(v) ? null : v / 100; });
      return r.some((v) => v != null) ? r : null;
    })(),
    // first-year fee: only stored when it differs from what is on file (the acquisition budget /
    // the template's acquisition date), so an untouched box keeps following those
    mgmtFirstYear: (() => {
      if (!q('#in-mgmt1')) return cur.mgmtFirstYear;
      const acq = S.bv.acquisition || {};
      const raw = String(q('#in-mgmt1').value || '').trim();
      const pct = raw === '' ? null : Math.max(0, parseFloat(raw.replace(/[%,]/g, '')) || 0) / 100;
      const start = String(q('#in-acq').value || '').trim() || null;
      const same = Math.abs((pct || 0) - (acq.firstYearPct || 0)) < 1e-9 && (start || null) === (acq.start || null);
      return same ? null : { pct, start };
    })(),
    payrollRaisePct: num('#in-raise') / 100,
    ...payrollSourceInputs(cur, q('#in-wagesrc') ? q('#in-wagesrc').value : null),
    ...(q('#in-startup') ? { startupExclude: Number(q('#in-startup').value) } : {}),
    burdenBasis: q('#in-burden') ? q('#in-burden').value : (cur.burdenBasis || 't12'),
    ...(q('#in-burdenfrom') ? { burdenFrom: q('#in-burdenfrom').value || null } : {}),
    ...(q('#in-y1plan') ? { y1Plan: q('#in-y1plan').value === '0' ? false : (cur.y1Plan === false ? true : cur.y1Plan) } : {}),
    // posted-actuals fit for a new acquisition's whole-year plan: stored only when it differs from what is in force
    ...(() => { const el = q('#in-acqfit'); if (!el) return {}; const v = parseFloat(String(el.value).replace(/[%\s]/g, '')); if (!Number.isFinite(v)) return {}; const f = Math.min(1, Math.max(0, v / 100)); const now = cur.acqFit ?? ((S.bv.y1Plan || {}).acq || {}).fit; return Math.abs(f - now) > 1e-9 ? { acqFit: f } : {}; })(),
    utilities: { ...(cur.utilities || {}), billing: q('#in-utilbill') ? q('#in-utilbill').value : ((cur.utilities || {}).billing || 'rubs') },
    baseline: { ...(cur.baseline || {}), source: q('#in-blsrc').value, shape: q('#in-blshape').value, mround: num('#in-blmround'), costDrift: q('#in-drift') ? Math.max(0, num('#in-drift', 3)) / 100 : (cur.baseline || {}).costDrift, growthPct, useUtilForecast: q('#in-blutil').checked },
    turnFees, corpRates,
    vcrFeeIncrease: (() => { const x = el.querySelector('#in-vcrinc'); if (!x) return cur.vcrFeeIncrease ?? null; const v = parseFloat(String(x.value).replace(/[$,]/g, '')); return Number.isFinite(v) && v !== 0 ? v : null; })(),
    tieIncome: q('#in-tieinc').checked,
    tieNoi: q('#in-tienoi').checked,
  };
  pushUndo();
  S.bv = await PUT(`/budgets/${b.id}`, { inputs });
  render();
}

/* Per-line shape picker: how THIS GL's own history becomes its budget. Saves
   inputs.baseline.glShape / glGrowth so the line stays live on regeneration. */
function openShapeMenu(b, gl, acc, anchorBtn, inp) {
  document.querySelectorAll('.rowmenu').forEach((m) => m.remove());
  const bl = inp.baseline || {};
  const curShape = (bl.glShape || {})[gl] || null;
  const line = S.bv.lines.find((l) => l.gl_code === gl);
  const curPct = (bl.glGrowth || {})[gl] ?? (line && line.driver && line.driver.method === 'baseline' ? line.driver.pct : null);
  const menu = document.createElement('div');
  menu.className = 'rowmenu';
  menu.innerHTML = `
    <div class="rm-head">${gl} ${esc(acc.name || '')} — own history → budget</div>
    ${Object.entries(SHAPE_LABELS).filter(([k]) => (k !== 'curve' || glHasCurve(gl)) && (k !== 'flat' || curShape === 'flat')).map(([k, label]) => `<button data-sh="${k}">${shapeChip(k)} ${curShape === k ? '✓ ' : ''}${label}</button>`).join('')}
    ${RETIRED_SHAPES.filter(([k]) => k === curShape).map(([k, t]) => `<button data-sh="${k}" disabled title="No longer offered; this line keeps it until you pick another">${shapeChip(k)} ✓ ${t}</button>`).join('')}
    <button data-sh="" style="color:var(--dim)">Template default for this GL</button>
    ${hasT12(gl) && !(line && line.driver && FIT_SKIP.has(line.driver.method) && !line.override) ? `<div class="rm-head" style="margin-top:4px">Monthly spread</div><button data-fit="1" title="Lean this line's months toward its own trailing-12 months; the year total does not change">Fit to T12 %… <span class="muted">(now ${Math.round(((bl.glFit || {})[gl] ?? fitOfLine(line)) * 100)}%)</span></button>` : ''}`;
  const r = anchorBtn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.left + window.scrollX - 40)}px`;
  menu.style.top = `${r.bottom + window.scrollY + 2}px`;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => e.stopPropagation());
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  { const fb = menu.querySelector('button[data-fit]'); if (fb) fb.addEventListener('click', async () => {
    menu.remove();
    const cur = Math.round(((bl.glFit || {})[gl] ?? fitOfLine(line)) * 100);
    const f = parseFloat(String(prompt(`Fit to T12 % for ${gl} ${acc.name || ''}\n0 = the formula's own months, 50 = half and half, 100 = its trailing-12 months. The year total does not change.`, String(cur)) || '').replace(/[%,]/g, ''));
    if (!(Number.isFinite(f) && f >= 0 && f <= 100)) return;
    pushUndo();
    if (line && line.override) S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
    S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glFit: { ...(bl.glFit || {}), [gl]: f / 100 } } } });
    render();
  }); }
  menu.querySelectorAll('button[data-sh]').forEach((btn) => btn.addEventListener('click', async () => {
    const shape = btn.dataset.sh;
    menu.remove();
    const g = parseFloat(String(prompt(`Increase factor % on ${gl} ${acc.name || ''} (blank = keep ${curPct != null ? (curPct * 100).toFixed(1) + '%' : 'the category default'}):`, curPct != null ? (curPct * 100).toFixed(1) : '') || '').replace(/,/g, ''));
    const glShape = { ...(bl.glShape || {}) };
    if (shape) glShape[gl] = shape; else delete glShape[gl];
    const glGrowth = { ...(bl.glGrowth || {}) };
    if (Number.isFinite(g)) glGrowth[gl] = g / 100;
    const glFit = { ...(bl.glFit || {}) };
    if (FIT_SHAPES.has(shape)) {
      const curFit = Math.round(((bl.glFit || {})[gl] ?? ((line && line.driver && line.driver.fit) || 0)) * 100);
      const f = parseFloat(String(prompt(`Fit to T12 % for ${gl} ${acc.name || ''}\n0 = the pure curve, 50 = half curve / half its own T12 months, 100 = the T12 months themselves. The year total does not change.`, String(curFit)) || '').replace(/[%,]/g, ''));
      if (Number.isFinite(f) && f >= 0 && f <= 100) glFit[gl] = f / 100;
    }
    pushUndo();
    if (line && line.override) S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { override: false });
    S.bv = await PUT(`/budgets/${b.id}`, { inputs: { baseline: { ...bl, glShape, glGrowth, glFit } } });
    render();
  }));
}

/* Upload preview for the Yardi budget template / Monarch statements: one row
   per file, property guessed from the file, relink option. */
/* ONE PUBLISHED MONTH FOR EVERY BUDGET (Troy 2026-12-02: "drop in a 1 month property comparison for all budgets and have
   the T12 for the specific month added in & replaced"). Each property's Actual column is saved as that month's actuals
   (replacing the month if it was dropped in before; it wins the month over any other statement), and the budgets ticked
   here are rebuilt on the new T12 with a save point first. A budget pinned to an earlier T12 end keeps it. */
const ymLabel = (ym) => { const m = String(ym || '').match(/^(\d{4})-(\d{2})$/); return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ''; };
/* THE MONTH-ACTUALS REVIEW (Troy 2026-12-02: "Prior to applying those actuals, I should have some form of a review, as well
   as a set of actions … apply changes, hold, import no recalculation, and no import"; "I need a better way to compare in
   more depth. I also should be able to drop in, leave the page or look at one specifically, then come back and not have
   to redrop and redo the report"). The review is computed once and kept on the server; the choices save as they change;
   the Data page lists open reviews. Compare ▸ opens a property line by line, rolled up to the budget's own total rows.
   A budget taking the month gets only the month's change; hard codes, flat fees, rates and corporate lines are kept. */
const MA_ACTIONS = [
  ['apply', 'Apply — review lines', 'Save the month; every budget shows the new T12. Each ticked budget holds a T12 review: the lines the month changes, GL by GL, to accept, flag or deny on the budget. Nothing changes in a budget until a line is accepted.'],
  ['import', 'Import, no recalculation', 'Save the month; every budget of the property shows the new T12 (headers, the T12 column, growth over T12, emails, reports). The lines stay built on the T12 they had; review them later from Data sources → T12 ends.'],
  ['hold', 'Hold', 'Save nothing yet; the property stays in this review on the Data page.'],
  ['skip', 'No import', 'Save nothing for this property.'],
];
function renderMonthActualsPreview(el, parsed) {
  const M = parsed.month, props = M.properties || [];
  const can = (p) => p.known && p.rows > 0;
  const act = Object.fromEntries(props.map((p) => [p.code, can(p) ? (parsed.actions || {})[p.code] || p.action || 'import' : 'skip']));
  const tick = new Set(parsed.ticks || props.flatMap((p) => (p.budgets || []).filter((b) => b.pick).map((b) => b.id)));
  let saveT = null;
  const persist = () => {   // the choices are kept on the server as they change
    parsed.actions = { ...act }; parsed.ticks = [...tick];
    clearTimeout(saveT);
    saveT = setTimeout(() => { if (parsed.reviewId) api(`/month-actuals/reviews/${parsed.reviewId}`, { method: 'PUT', body: { actions: act, ticks: [...tick] } }).catch(() => {}); }, 300);
  };
  const dm = (v) => (v == null ? '' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${money(Math.abs(v))}`);
  const arrow = (a, b) => (a == null || b == null ? '—' : `${money(a)} → ${money(b)} <span class="${b - a < 0 ? 'neg' : 'muted'}">(${dm(b - a)})</span>`);
  const ymLbl = (ym) => (ym ? ymLabel(ym) : '—');
  const budgetHtml = (p, b) => {
    const a = act[p.code];
    const rv = a === 'apply' && tick.has(b.id);
    const lines = `${b.lines} line${b.lines === 1 ? '' : 's'}${b.follows ? ` (+${b.follows} that follow)` : ''}`;
    const what = !b.linked ? 'no T12 statement linked — not touched'
      : a === 'apply' || a === 'import' ? `shows the T12 to ${ymLbl(b.t12After)}; lines stay on ${ymLbl(b.linesOn)}${rv ? ` · ${lines} held for review on the budget` : ''}`
      : 'not touched';
    return `<div style="display:flex; gap:6px; align-items:flex-start; margin:2px 0; font-size:11.5px">
      <input type="checkbox" data-mbud="${b.id}" ${rv ? 'checked' : ''} ${a === 'apply' && b.linked && b.lines ? '' : 'disabled'} title="Hold a T12 review on this budget: each line the month changes, to accept, flag or deny">
      <div><b>${esc(String(b.year))}</b> ${esc(b.label || '')} <span class="muted">· ${esc(bstLabel(b.status))}</span>
        <span class="link" data-mopen="${b.id}" title="Open this budget; this review stays here">open ↗</span>
        ${(b.gaps || []).length ? ` <span class="warnflag" title="${esc(`No statement on file for ${b.gaps.join(', ')} — those months would be zero in the new T12`)}">⚠ ${b.gaps.length} mo not on file</span>` : ''}
        ${b.waiting ? ` <span class="badge" title="A T12 review is already open on this budget; this one replaces it">${b.waiting} waiting</span>` : ''}
        <div>${b.linked ? `${lines} change${b.after ? ` · NOI ${arrow(b.now.noi, b.after.noi)} <span class="muted">if every line is accepted</span>` : ''}${(b.kept || []).length ? ` · <span class="badge" title="${esc(`Their T12 moves, but they are protected and keep their months:\n${b.kept.map((k) => `${k.gl} ${k.reason}`).join('\n')}`)}">${b.kept.length} protected kept</span>` : ''}` : ''}</div>
        <div class="muted" style="font-size:10.5px">${esc(what)}</div></div></div>`;
  };
  const draw = () => {
    const n = (k) => props.filter((p) => act[p.code] === k).length;
    const nb = props.filter((p) => act[p.code] === 'apply').flatMap((p) => p.budgets || []).filter((b) => tick.has(b.id)).length;
    el.innerHTML = `<div class="row" style="justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap">
        <h3 style="margin:0">${esc(M.period)} actuals (${esc(M.book || 'Cash')}) — review</h3>
        <span class="row" style="gap:6px; align-items:center"><span class="muted" style="font-size:11px">${esc(parsed.filename || '')} · figures as of ${new Date(parsed.computedAt || Date.now()).toLocaleString()}</span>
          <button class="btn sub" id="ma-refresh" title="Work the figures out again against the budgets as they are now; your choices are kept">Refresh</button>
          <button class="btn sub" id="ma-close" title="Put the review away; it stays under Month actuals in review">Close</button>
          <button class="rb" id="ma-discard" title="Discard this review (nothing was saved from it)">✕</button></span></div>
      <p class="muted" style="font-size:11.5px">Nothing is saved until <b>Carry out</b>; your choices are kept, so you can leave and come back. Carried out, every budget shows the new T12 and its lines stay where they are until you accept them line by line in the budget's T12 review — hard codes, flat fees, rates and corporate lines are never moved.</p>
      <div class="row" style="align-items:center; gap:10px; font-size:12px"><span class="muted">Set every property to</span>
        <select id="ma-all"><option value="">—</option>${MA_ACTIONS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      <div class="mapping"><table class="list"><tr><th>Action</th><th>Property</th><th>${esc(M.period)}</th><th>T12 NOI before → after</th><th>Budgets</th></tr>
      ${props.map((p) => `<tr>
        <td><select data-mact="${esc(p.code)}" ${can(p) ? '' : 'disabled'} title="${esc((MA_ACTIONS.find(([k]) => k === act[p.code]) || [])[2] || '')}">${MA_ACTIONS.filter(([k]) => can(p) || k === 'skip').map(([k, l]) => `<option value="${k}" ${act[p.code] === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td><b>${esc(p.code.toUpperCase())}</b>${p.name ? ` <span class="muted">${esc(p.name)}</span>` : ''}
          ${p.known ? '' : '<div class="warnflag">not in the tool</div>'}
          <div class="muted" style="font-size:10.5px">${p.rows} rows${p.outside.length ? ` · <span class="warnflag" title="${esc(`Posted outside the chart, not read: ${p.outside.join(', ')}`)}">${p.outside.length} off-chart</span>` : ''}${p.onFile ? ` · ${esc(p.onFile)}` : ''}</div></td>
        <td class="num" title="${esc(`Income ${money(p.month.income)} · expense ${money(p.month.expense)} · GPR ${money(p.month.gpr)}`)}">NOI ${money(p.month.noi)}${p.yearAgo ? `<div class="muted" style="font-size:10.5px">${esc(p.yearAgo.label)} (leaves T12) ${money(p.yearAgo.noi)}</div>` : ''}</td>
        <td class="num" ${p.t12 ? `title="${esc(`${p.t12.before.period} → ${p.t12.after.period}. Income ${dm(p.t12.after.income - p.t12.before.income)}, expense ${dm(p.t12.after.expense - p.t12.before.expense)}`)}"` : ''}>${p.t12 ? arrow(p.t12.before.noi, p.t12.after.noi) : '—'}</td>
        <td>${(p.budgets || []).map((b) => budgetHtml(p, b)).join('') || '<span class="muted">no annual budget</span>'}</td>
      </tr>`).join('')}</table></div>
      <div class="row" style="margin-top:10px; align-items:center; gap:10px">
        <button class="btn" id="up-apply">Carry out</button>
        <span class="muted" style="font-size:12px">Apply ${n('apply')} (${nb} budget${nb === 1 ? '' : 's'} get a T12 review) · import only ${n('import')} · hold ${n('hold')} · no import ${n('skip')}</span>
      </div>`;
    el.querySelectorAll('[data-mact]').forEach((sel) => sel.addEventListener('change', () => { act[sel.dataset.mact] = sel.value; persist(); draw(); }));
    el.querySelectorAll('[data-mbud]').forEach((cb) => cb.addEventListener('change', () => { if (cb.checked) tick.add(Number(cb.dataset.mbud)); else tick.delete(Number(cb.dataset.mbud)); persist(); draw(); }));
    el.querySelectorAll('[data-mopen]').forEach((x) => x.addEventListener('click', () => openBudget(Number(x.dataset.mopen))));
    el.querySelector('#ma-all').addEventListener('change', (e) => { const v = e.target.value; if (!v) return; for (const p of props) if (can(p)) act[p.code] = v; persist(); draw(); });
    el.querySelector('#ma-close').addEventListener('click', () => { S.upload.parsed = null; S.upload.files = []; S.monthHeld = undefined; render(); });
    el.querySelector('#ma-discard').addEventListener('click', async () => {
      if (!confirm(`Discard the ${M.period} review? Nothing was saved from it; drop the file again to bring it back.`)) return;
      try { await api(`/month-actuals/reviews/${parsed.reviewId}`, { method: 'DELETE' }); } catch (e) { S.upload.err = e.message; }
      S.upload.parsed = null; S.upload.files = []; S.monthHeld = undefined; render();
    });
    el.querySelector('#ma-refresh').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Working…';
      try { clearTimeout(saveT); await api(`/month-actuals/reviews/${parsed.reviewId}`, { method: 'PUT', body: { actions: act, ticks: [...tick] } });
        S.upload.parsed = await POST(`/month-actuals/reviews/${parsed.reviewId}/refresh`, {}); }
      catch (err) { S.upload.err = err.message; }
      render();
    });
    el.querySelector('#up-apply').addEventListener('click', async () => {
      const actions = Object.fromEntries(props.filter(can).map((p) => [p.code, act[p.code]]));
      if (!Object.values(actions).some((a) => a !== 'skip')) { S.upload.err = 'Every property is set to No import — nothing to carry out'; render(); return; }
      const budgets = props.filter((p) => act[p.code] === 'apply').flatMap((p) => p.budgets || []).filter((b) => tick.has(b.id) && b.linked).map((b) => b.id);
      try {
        clearTimeout(saveT);
        const r = await POST('/uploads/apply', { kind: 'month_actuals', filename: parsed.filename, mappings: { reviewId: parsed.reviewId, actions, budgets } });
        const repl = r.saved.filter((x) => x.replaced).length;
        const rl = r.reviewed.reduce((a, x) => a + (x.lines || 0), 0);
        S.upload.msg = [
          r.saved.length ? `Saved ${r.period} actuals for ${r.saved.map((x) => x.code.toUpperCase()).join(', ')}${repl ? ` (${repl} replaced an earlier drop)` : ''}` : `Nothing saved for ${r.period}`,
          r.pinned.length ? `${r.pinned.length} budget${r.pinned.length === 1 ? '' : 's'} now show the ${r.period} T12; ${r.pinned.length === 1 ? 'its' : 'their'} lines stay where they were` : '',
          r.reviewed.length ? `${rl} line${rl === 1 ? '' : 's'} held for review on ${r.reviewed.length} budget${r.reviewed.length === 1 ? '' : 's'} (${r.reviewed.map((x) => x.code.toUpperCase()).join(', ')}) — open each budget to accept, flag or deny` : '',
          r.held.length ? `held ${r.held.map((c) => c.toUpperCase()).join(', ')} — still under Month actuals in review` : '',
        ].filter(Boolean).join(' · ') + '.';
        S.upload.parsed = null; S.upload.files = []; S.monthHeld = undefined;
      } catch (e) { S.upload.err = e.message; }
      await refreshState(); render();
    });
  };
  draw();
}
/* Open month-actuals reviews: kept until carried out (held properties stay) or discarded. */
function monthHeldHtml() {
  if (S.monthHeld === undefined) { S.monthHeld = null; GET('/month-actuals/reviews').then((r) => { S.monthHeld = r.reviews || []; render(); }).catch(() => { S.monthHeld = []; }); return ''; }
  const list = (S.monthHeld || []).filter((r) => !(S.upload.parsed && S.upload.parsed.reviewId === r.id));
  if (!list.length) return '';
  return `<div class="card"><h2>Month actuals in review</h2>
    ${list.map((r) => `<div class="row" style="align-items:center; gap:8px; margin:4px 0; font-size:12.5px">
      <b>${esc(r.period || '')}</b> <span>${r.properties} propert${r.properties === 1 ? 'y' : 'ies'}${r.held.length ? ` · held ${esc(r.held.map((c) => c.toUpperCase()).join(', '))}` : ''}</span>
      <span class="muted">· dropped ${new Date(r.at).toLocaleDateString()}${r.by ? ` by ${esc(r.by)}` : ''} · ${esc(r.filename || '')}</span>
      <button class="btn sub" data-mh-review="${r.id}">Open</button><button class="rb" data-mh-discard="${r.id}" title="Discard this review (nothing was saved from it)">✕</button>
    </div>`).join('')}</div>`;
}
function wireMonthHeld(el) {
  el.querySelectorAll('[data-mh-review]').forEach((b) => b.addEventListener('click', async () => {
    S.upload.busy = true; S.upload.err = ''; S.upload.msg = ''; render();
    try { S.upload.parsed = await GET(`/month-actuals/reviews/${b.dataset.mhReview}`); S.upload.kind = 'month_actuals'; }
    catch (e) { S.upload.err = e.message; S.monthHeld = undefined; }
    S.upload.busy = false; render();
  }));
  el.querySelectorAll('[data-mh-discard]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Discard this review? Nothing was saved from it; drop the file again to bring it back.')) return;
    try { await api(`/month-actuals/reviews/${b.dataset.mhDiscard}`, { method: 'DELETE' }); } catch (e) { S.upload.err = e.message; }
    S.monthHeld = undefined; render();
  }));
}

function renderAnnualUploadPreview(el, parsed) {
  const files = parsed.files || [];
  const isTpl = parsed.kind === 'yardi_template';
  const isPay = parsed.kind === 'payroll_template';
  el.innerHTML = `<h3>${isTpl ? 'Yardi budget templates' : isPay ? 'Payroll Budget Workbook — property payroll sheets' : 'Monarch statements'} — one per property</h3>
    ${isPay ? '<p class="muted" style="font-size:11.5px">Only the GL × month table (§3, the paste table) is read — the employee sections are never read. Saved as a reference: it shows under each payroll GL and ties out against the budget\'s own payroll lines; it never changes a line.</p>' : ''}
    <div class="mapping"><table class="list"><tr><th>File</th><th>${isTpl ? 'Template' : isPay ? 'Sheet' : 'Statement'}</th><th>Period</th><th>Rows</th><th>${isPay ? 'Payroll total' : 'GPR (T12)'}</th><th>${isTpl ? 'Units · capital · last actual' : 'Kind'}</th><th>Property</th></tr>
    ${files.map((f, i) => {
      if (f.error) return `<tr><td>${esc(f.filename)}</td><td colspan="6" class="neg">✗ ${esc(f.error)}</td></tr>`;
      const st = isTpl ? f.actual : f.statement;
      const t = f.template;
      const known = S.state.properties.some((p) => p.code === f.propertyGuess);
      return `<tr>
        <td>${esc(f.filename)}</td>
        <td>${esc(isTpl ? `${t.name} (${t.code}) · budget ${t.budgetYear}` : st.label)}${isTpl && (f.skippedSheets || []).length ? ` <span class="badge" title="Never read — restricted individual compensation">payroll sheet skipped</span>` : ''}</td>
        <td>${esc(st.period || '')}${isTpl ? `<div class="muted" style="font-size:10.5px">budget ${esc(f.budget.period || '')}</div>` : ''}</td>
        <td>${st.rows.length}</td><td>${money(isPay ? st.total : st.gpr)}</td>
        <td>${isTpl ? `${t.units}u · ${money(t.capital)} · ${esc(String(t.lastActual.year))}-${String(t.lastActual.month).padStart(2, '0')}` : isPay ? `FY ${st.year} payroll template` : (st.kind === 'budget' ? 'CY budget' : 'actuals')}</td>
        <td><select data-map="${i}">${propOptions(known ? f.propertyGuess : guessProp(st.label))}${f.propertyGuess && !known && !isPay ? `<option value="${esc(f.propertyGuess)}" selected>${esc(f.propertyGuess)} — NEW property (${esc(isTpl ? t.name : st.label)})</option>` : ''}</select></td>
      </tr>`; }).join('')}</table></div>
    <div class="row" style="margin-top:10px">
      ${isPay ? '' : '<label style="align-self:center" title="Point every existing ANNUAL budget of a mapped property at the new data and regenerate — overrides and MROUNDs are kept"><input type="checkbox" id="up-relink" checked> Relink existing annual budgets &amp; regenerate</label>'}
      <button class="btn" id="up-apply">Save</button>
    </div>
    ${isTpl ? '<p class="muted" style="font-size:11.5px">Each template saves three things: the trailing-12 actuals statement, the current-year budget statement, and the template facts (debt schedule, fee matrix, Conservice utility forecasts, corporate suggestions, lease expirations, property info).</p>' : ''}`;
  el.querySelector('#up-apply').addEventListener('click', async () => {
    const mappings = [...el.querySelectorAll('[data-map]')].map((sel) => ({ index: Number(sel.dataset.map), propertyCode: sel.value || null })).filter((m) => m.propertyCode);
    if (!mappings.length) { S.upload.err = 'Map at least one file to a property'; render(); return; }
    const relink = isPay ? false : el.querySelector('#up-relink').checked;
    try {
      const resp = await POST('/uploads/apply', { kind: parsed.kind, filename: files.map((f) => f.filename).join(', ').slice(0, 200), payload: parsed, mappings, relink });
      S.upload.msg = `Saved ${resp.created.length} ${isTpl ? 'template(s)' : isPay ? 'payroll template sheet(s) — open the budget: reference rows under the payroll GLs and the tie-out chip' : 'statement(s)'}${relink ? ` · relinked ${resp.relinked || 0} budget(s)` : ''}`;
      S.upload.parsed = null;
    } catch (e) { S.upload.err = e.message; }
    await refreshState(); render();
  });
}

/* ============================================================================
   SUMMARY (Troy 2026-11-10) — the budget-comps layout Troy keeps in Excel
   ("Minot 2025 Budget Comps": the per-property / "Minot Avg." panel and the
   "Schedule" table), reproduced on screen with the workbook's own fills, bold
   rows and borders. Light-blue = the T12 column and growth over T12; light-green
   = the T4-annualized column and growth over T4. The panel keeps the workbook's
   colours in dark mode too.
   ========================================================================== */
const xsGr = (a, b) => (b ? (a - b) / b : null);
const xsPct = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '' : `${(v * 100).toFixed(dp)}%`);
/* accounting format: "$" hard left, the number hard right, negatives in parentheses, zero as "-" */
function xsAcct(v) {
  if (v == null) return '';
  const n = Math.round(v);
  const body = n === 0 ? '-' : n < 0 ? `(${Math.abs(n).toLocaleString('en-US')})` : n.toLocaleString('en-US');
  return `<span class="xs-d">$</span><span class="xs-n">${body}</span>`;
}
const xsNum = (v) => (v == null ? '' : Math.round(v).toLocaleString('en-US'));

/* One summary panel. `s` = { labels, capital, units, t12, t4, bud }; `opts.budgetId` makes the
   three column headers editable (they are saved on that budget, no recalculation). */
/* The Summary view's toggles (Troy 2026-11-20: "customization options for the property level summary page… columns
   like budget from Current Year, Subtotal maint exp growth, returns, etc. Make them toggles"): optional columns
   between the draft and GR% over T12, and optional rows — remembered per browser. The email picture and the
   workbook keep the fixed layout. */
const SUM_OPTS = [
  { k: 'cy', t: 'Current-year budget', hint: 'The current-year budget beside the draft, with the draft\'s growth over it' },
  { k: 'delta', t: 'Δ vs T12 ($)', hint: 'The draft minus the trailing-12, in dollars' },
  { k: 'pu', t: 'Per unit', hint: 'The draft per unit, for the year' },
  { k: 't4gr', t: 'GR% over T4', hint: 'The draft\'s growth over the four months annualized (three at a new acquisition: a T3), every row' },
  { k: 'maint', t: 'Maintenance subtotal', hint: 'In-House + Exterior / CAM + Contract Services + Rehab / Replace as a row, with its growth', row: true },
];
function sumOpts() { try { return JSON.parse(localStorage.getItem('bt-sumopts') || '{}') || {}; } catch { return {}; } }
function setSumOpt(k, on) { const o = sumOpts(); if (on) o[k] = true; else delete o[k]; localStorage.setItem('bt-sumopts', JSON.stringify(o)); }
function summaryPanelHtml(title, s, opts = {}) {
  const C = s.t12, D = s.t4, E = s.bud; const o = opts.cols || {}; const CY = o.cy && s.cy ? s.cy : null;
  const T4 = `T${s.t4n || 4}`;   // a new acquisition's is a T3: its closing month left out
  const RN = s.refName || 'T12'; // a new acquisition on its plan compares to the UW for the year (Troy 2026-12-07)
  const cap = s.capital || 0;
  const maint = (col) => (col ? col.inHouse + col.exterior + col.contract + col.rehab : null);
  const spOf = (col) => (col === C ? s.sp?.t12 : col === D ? s.sp?.t4 : col === E ? s.sp?.bud : col === CY ? s.sp?.cy : null);
  // a row's value in a column: the summary line, or one of the optional rows
  // a companion's NOI (TPNDC on TPND) counts in every column's return, as the workbook
  const co = s.companion && s.companion.amount ? s.companion : null, coAmt = co ? co.amount : 0;
  const v = (col, k) => (!col ? null : k === 'maint' ? maint(col) : k === 'co' ? coAmt : k === 'sp' ? spOf(col) : k === 'cfsp' ? (spOf(col) == null ? null : col.cashFlow - spOf(col) + coAmt) : col[k]);
  const ret = (col) => (col && cap ? (col.cashFlow + coAmt) / cap : null);
  const retSp = (col) => (col && cap && spOf(col) != null ? (col.cashFlow - spOf(col) + coAmt) / cap : null);
  // the optional columns, between the draft and GR% over T12
  const ext = [];
  if (CY) { ext.push({ k: 'cy', h: s.cyLabel || 'CY Budget', cls: 'xs-x xs-cy', cell: (k) => xsAcct(v(CY, k)) }); ext.push({ k: 'cygr', h: 'GR% over CY Bud.', cls: 'xs-x xs-pct xs-cy', gr: true, cell: (k) => xsPct(E ? xsGr(v(E, k), v(CY, k)) : null) }); }
  if (o.delta) ext.push({ k: 'delta', h: `Δ vs ${RN}`, cls: 'xs-x', gr: true, cell: (k) => xsAcct(E && C && v(E, k) != null && v(C, k) != null ? v(E, k) - v(C, k) : null) });
  if (o.pu) ext.push({ k: 'pu', h: 'Per unit', cls: 'xs-x xs-pct', gr: true, cell: (k) => (E && s.units && v(E, k) != null ? `${v(E, k) < 0 ? '-' : ''}$${Math.round(Math.abs(v(E, k)) / s.units).toLocaleString('en-US')}` : '') });
  if (o.t4gr) ext.push({ k: 't4gr', h: `GR% over ${T4}`, cls: 'xs-x xs-pct xs-green', gr: true, cell: (k) => xsPct(E && D ? xsGr(v(E, k), v(D, k)) : null) });
  const xh = ext.map((x) => `<td class="${x.cls} xs-h">${esc(x.h)}</td>`).join('');
  const xe = ext.map((x) => `<td class="${x.cls}"></td>`).join('');
  const xc = (k, ro = {}) => ext.map((x) => `<td class="${x.cls}${ro.dbl ? ' xs-dbl' : ''}${ro.dtop ? ' xs-dtop' : ''}">${ro.noF && x.gr ? '' : x.cell(k)}</td>`).join('');
  const xp = (fn) => ext.map((x) => `<td class="${x.cls} xs-r xs-bold">${x.k === 'cy' ? fn(x) : ''}</td>`).join('');
  // WITH TOGGLED COLUMNS (Troy 2026-12-08: "Fix the formatting issues with toggled categories"): GR% over the T12 heads
  // the header row beside them and is framed top to bottom like them, instead of starting a row lower on its own
  const FX = ext.length ? ' xs-fx' : '';
  const f0 = `<td class="xs-f0${FX}"></td>`;
  // right-hand notes: label on one row, the green / blue figure on the next (the workbook's column G)
  const G = {};
  const note = (labelRow, text, valueRow, value, cls, dp = 1) => { G[labelRow] = `<td class="xs-g xs-glabel">${esc(text)}</td>`; G[valueRow] = `<td class="xs-g xs-gval ${cls}">${xsPct(value, dp)}</td>`; };
  note(7, `Rental Income Growth over ${T4}`, 8, E && D ? xsGr(E.rental, D.rental) : null, 'xs-green');
  note(9, `Total Income Growth over ${T4}`, 10, E && D ? xsGr(E.income, D.income) : null, 'xs-green');
  note(15, `Payroll Growth over ${T4}`, 16, E && D ? xsGr(E.payroll, D.payroll) : null, 'xs-green');
  note(18, `Maintenance Expense Growth over ${T4}`, 19, E && D ? xsGr(maint(E), maint(D)) : null, 'xs-green');
  note(22, 'Total Expense Growth net of MGMT and RE Tax', 23, E && C && C.expense ? ((E.expense - (E.tax - C.tax + E.fee - C.fee)) - C.expense) / C.expense : null, 'xs-green');
  note(25, `Total NOI Growth over ${T4}`, 26, E && D ? xsGr(E.noi, D.noi) : null, 'xs-green');
  note(31, `NOI Growth Excluding RE Tax (${T4})`, 32, E && D && (D.noi + (D.tax - E.tax)) ? (E.noi - (D.noi + (D.tax - E.tax))) / (D.noi + (D.tax - E.tax)) : null, 'xs-green');
  note(33, `NOI Growth Excluding RE Tax & MGMT FEE (${RN})`, 34, E && C && C.noi ? ((E.noi + (E.tax - C.tax + E.fee - C.fee)) - C.noi) / C.noi : null, 'xs-blue', 2);
  if (o.maint) { G.m1 = G[22]; delete G[22]; }
  const g = (r) => G[r] || '<td class="xs-g"></td>';
  // a data row: T12 on light blue, T4 on light green, the draft plain
  const fpct = (k, extra = '') => `<td class="xs-f xs-blue${FX} ${extra}">${xsPct(E && C ? xsGr(v(E, k), v(C, k)) : null)}</td>`;
  const line = (r, code, label, k, o = {}) => `<tr class="${o.tr || ''}">
    <td class="xs-a">${code || ''}</td><td class="xs-b">${label}</td>
    <td class="xs-c ${o.plain ? '' : 'xs-blue'} ${o.dbl ? 'xs-dbl' : ''} ${o.dtop ? 'xs-dtop' : ''}">${xsAcct(v(C, k))}</td>
    <td class="xs-d2 ${o.plain ? '' : o.dBlue ? 'xs-blue' : 'xs-green'} ${o.dbl ? 'xs-dbl' : ''} ${o.dtop ? 'xs-dtop' : ''}">${o.noD ? '' : xsAcct(v(D, k))}</td>
    <td class="xs-e ${o.dbl ? 'xs-dbl' : ''} ${o.dtop ? 'xs-dtop' : ''}">${xsAcct(v(E, k))}</td>${xc(k, o)}
    ${o.noF ? f0 : fpct(k, o.f || '')}${g(r)}</tr>`;
  // a row outside the outline: the gap between the panel and its blocks underneath (workbook rows 35, 40)
  const gap = `<tr class="xs-gap"><td colspan="${7 + ext.length}"></td></tr>`;
  const blank = (r) => `<tr class="xs-blank"><td class="xs-a"></td><td class="xs-b"></td><td class="xs-c"></td><td class="xs-d2"></td><td class="xs-e"></td>${xe}${f0}${g(r)}</tr>`;
  const hdr = (k, cls) => `<td class="${cls} xs-h" ${opts.budgetId ? `data-xslabel="${k}" title="Click to rename this column header — for example the T12 you are comparing to"` : ''}>${esc(s.labels[k])}</td>`;
  return `<div class="xsum"><table>
    <tr><td class="xs-a"></td><td class="xs-b xs-title" colspan="${6 + ext.length}">${esc(title)}</td></tr>
    <tr class="xs-blank"><td class="xs-a"></td><td class="xs-basis" colspan="${6 + ext.length}">${esc(s.basis || '')}</td></tr>
    <tr class="xs-hrow"><td class="xs-a"></td><td class="xs-b"></td>${hdr('t12', 'xs-c')}${hdr('t4', 'xs-d2 xs-left')}${hdr('draft', 'xs-e')}${xh}${FX ? `<td class="xs-f xs-h xs-fx">GR% Over ${esc(RN)}</td>` : '<td class="xs-f0"></td>'}<td class="xs-g"></td></tr>
    <tr class="xs-blank"><td class="xs-a"></td><td class="xs-b"></td><td class="xs-c"></td><td class="xs-d2"></td><td class="xs-e"></td>${xe}${f0}<td class="xs-g"></td></tr>
    <tr><td class="xs-a"></td><td class="xs-b">Capital Contributed</td><td class="xs-c">${xsAcct(cap || null)}</td><td class="xs-d2">${xsAcct(cap || null)}</td><td class="xs-e">${xsAcct(cap || null)}</td>${xp(() => xsAcct(cap || null))}${f0}<td class="xs-g"></td></tr>
    <tr><td class="xs-a"></td><td class="xs-b">Unit Count</td><td class="xs-c xs-r">${xsNum(s.units)}</td><td class="xs-d2 xs-r">${xsNum(s.units)}</td><td class="xs-e xs-r">${xsNum(s.units)}</td>${xp(() => xsNum(s.units))}${FX ? f0 : `<td class="xs-f xs-fhead" rowspan="2">GR% Over ${esc(RN)}</td>`}<td class="xs-g"></td></tr>
    <tr class="xs-blank"><td class="xs-a"></td><td class="xs-b"></td><td class="xs-c"></td><td class="xs-d2"></td><td class="xs-e"></td>${xe}${FX ? f0 : ''}${g(7)}</tr>
    ${line(8, '5070', 'Total Rental Income', 'rental', { f: 'xs-ftop' })}
    ${line(9, '5190', 'Total Other Income', 'other', { dbl: true, f: 'xs-fbot' })}
    ${line(10, '', 'Total Income', 'income', { plain: true, f: 'xs-fbox' })}
    ${blank(11)}
    ${line(12, '6170', 'Fixed Admin Less RE TAXES &amp; MGMT FEE', 'fixedLess', { f: 'xs-ftop xs-fl' })}
    ${line(13, '6116', '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Real Estate Taxes', 'tax', { f: 'xs-fl' })}
    ${line(14, '6112', '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Management Fee', 'fee', { f: 'xs-fl' })}
    ${line(15, '6370', 'Admin', 'admin', { f: 'xs-fl' })}
    ${line(16, '6470', 'Payroll', 'payroll', { f: 'xs-fl' })}
    ${line(17, '6570', 'Marketing', 'marketing', { f: 'xs-fl' })}
    ${line(18, '6670', 'Utilities', 'utilities', { f: 'xs-fl' })}
    ${line(19, '6770', 'In-House', 'inHouse', { f: 'xs-fl' })}
    ${line(20, '6870', 'Exterior / CAM', 'exterior', { f: 'xs-fl' })}
    ${line(21, '6970', 'Contract Services', 'contract', { f: 'xs-fl' })}
    ${line(22, '7070', 'Rehab / Replace', 'rehab', { dbl: true, f: 'xs-fl xs-fbot' })}
    ${o.maint ? line('m1', '', '&nbsp;&nbsp;&nbsp;Maintenance subtotal (6770 + 6870 + 6970 + 7070)', 'maint', { plain: true, f: 'xs-fbox', tr: 'xs-sub' }) : ''}
    ${line(23, '', 'Total Expense', 'expense', { plain: true, dtop: true, f: 'xs-fbox' })}
    ${blank(24)}
    ${blank(25)}
    ${line(26, '', 'NOI', 'noi', { plain: true, f: 'xs-fbox' })}
    ${blank(27)}
    ${line(28, '7300', 'Int Expense', 'interest', { dBlue: true, noF: true })}
    ${line(29, '3080', '1st MTGE', 'mtg1', { dBlue: true, noF: true })}
    ${line(30, '3090', '2nd MTGE', 'mtg2', { dBlue: true, noF: true })}
    ${blank(31)}
    ${line(32, '', 'Cash Flow', 'cashFlow', { plain: true, f: 'xs-fbox' })}
    ${blank(33)}
    <tr class="xs-ret"><td class="xs-a"></td><td class="xs-b">${co ? `Return (incl. ${esc(co.short)} NOI)` : 'Return'}</td><td class="xs-c xs-bold xs-r">${xsPct(ret(C), 2)}</td><td class="xs-d2 xs-bold xs-r">${xsPct(ret(D), 2)}</td><td class="xs-e xs-bold xs-r">${xsPct(ret(E), 2)}</td>${xp(() => xsPct(ret(CY), 2))}${f0}${g(34)}</tr>
    ${s.sp ? `${gap}
    ${co ? line('co', '', esc(co.label), 'co', { noF: true, tr: 'xs-boxtop' }) : ''}
    ${line('s1', '7500', 'Special Projects', 'sp', { f: 'xs-ftop xs-fl', tr: co ? '' : 'xs-boxtop' })}
    ${line('s2', '', 'Cash Flow after SP', 'cfsp', { plain: true, f: 'xs-fbot xs-fl', tr: 'xs-thintop' })}
    <tr class="xs-ret"><td class="xs-a"></td><td class="xs-b">Return after SP</td><td class="xs-c xs-bold xs-r">${xsPct(retSp(C), 2)}</td><td class="xs-d2 xs-bold xs-r">${xsPct(retSp(D), 2)}</td><td class="xs-e xs-bold xs-r">${xsPct(retSp(E), 2)}</td>${xp(() => xsPct(retSp(CY), 2))}${f0}<td class="xs-g"></td></tr>` : ''}
    ${Array.isArray(s.quarters) && s.quarters.length === 4 ? `${gap}
    ${s.quarters.map((qv, i) => `<tr class="xs-q${i === 0 ? ' xs-qtop' : ''}${i === 3 ? ' xs-qbot' : ''}"><td class="xs-a"></td><td class="xs-b"></td><td class="xs-qlab" colspan="2">Q${i + 1} Return (annualized)</td><td class="xs-e xs-r">${xsPct(qv, 2)}</td>${ext.map(() => '<td></td>').join('')}<td class="xs-f0"></td><td class="xs-g"></td></tr>`).join('')}` : ''}
  </table></div>`;
}
/* THE SUMMARY PANEL AS A PICTURE (Troy 2026-11-20: "Add in a screenshot of this" — the budget summary email): the same
   rows, fills and notes as summaryPanelHtml, drawn on a canvas so Outlook shows it exactly. Returns a PNG data URL and
   its width in CSS pixels. */
function summaryPanelPng(title, s) {
  const C = s.t12, D = s.t4, E = s.bud, cap = s.capital || 0;
  const SC = 2, W = 1086, RH = 23;
  const X = { b: 18, c: 278, d: 418, e: 558, f: 702, g: 784 }, WD = { c: 140, d: 140, e: 140, f: 76, g: 286 };
  // the blocks under Return, as the workbook (Troy 2026-11-30): a companion's NOI, special projects, cash flow and return
  // after them (rows 36+), then the draft's return by quarter in a box of its own
  const co = s.companion && s.companion.amount ? s.companion : null, coAmt = co ? co.amount : 0;
  const sp = s.sp || null;
  const coR = sp && co ? 36 : null, spR = sp ? (co ? 37 : 36) : null, cfR = sp ? spR + 1 : null, raR = sp ? spR + 2 : null;
  const qs = Array.isArray(s.quarters) && s.quarters.length === 4 ? s.quarters : null;
  const q0 = qs ? (raR ? raR + 2 : 36) : null;
  const rows = qs ? q0 + 3 : raR || 34, top = 10, H = top + 40 + (rows - 1) * RH + 14;
  const cv = document.createElement('canvas'); cv.width = W * SC; cv.height = H * SC;
  const x = cv.getContext('2d'); x.scale(SC, SC);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  const FONT = 'Calibri, "Segoe UI", Arial, sans-serif';
  const yOf = (r) => top + 40 + (r - 2) * RH;                    // row r's top (row 1 = the title)
  const BLUE = '#DDEBF7', GREEN = '#E2EFDA';
  const fill = (col, r, color) => { x.fillStyle = color; x.fillRect(X[col], yOf(r), WD[col], RH); };
  const text = (t, px, r, o = {}) => { x.font = `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${o.size || 14}px ${FONT}`; x.fillStyle = o.color || '#000'; x.textAlign = o.align || 'left'; x.textBaseline = 'middle'; x.fillText(t, px, yOf(r) + RH / 2 + 1); };
  const acct = (col, r, v, bold) => {
    if (v == null) return;
    const n = Math.round(v);
    text('$', X[col] + 8, r, { bold });
    text(n === 0 ? '-' : n < 0 ? `(${Math.abs(n).toLocaleString('en-US')})` : n.toLocaleString('en-US'), X[col] + WD[col] - 8, r, { align: 'right', bold });
  };
  const line = (x1, y1, x2, y2, w = 1.5) => { x.strokeStyle = '#000'; x.lineWidth = w; x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke(); };
  const box = (x0, y0, w, h, lw = 1.5) => { x.strokeStyle = '#000'; x.lineWidth = lw; x.strokeRect(x0, y0, w, h); };
  const pct = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '' : `${(v * 100).toFixed(dp)}%`);
  const gr = (a, b) => (b ? (a - b) / b : null);
  const maint = (c) => (c ? c.inHouse + c.exterior + c.contract + c.rehab : null);
  // title + column headers
  x.font = `bold 24px ${FONT}`; x.fillStyle = '#000'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(title, X.b, top + 18);
  if (s.basis) text(s.basis, X.b, 2, { italic: true, size: 11, color: '#505050' });
  [['c', s.labels.t12], ['d', s.labels.t4], ['e', s.labels.draft]].forEach(([k, t]) => text(t, X[k] + WD[k] / 2, 3, { bold: true, align: 'center' }));
  // the rows (workbook row numbers, as summaryPanelHtml)
  const R = [
    [5, 'Capital Contributed', null, { cap: true }], [6, 'Unit Count', null, { units: true }],
    [8, 'Total Rental Income', 'rental'], [9, 'Total Other Income', 'other', { dbl: true }], [10, 'Total Income', 'income', { plain: true }],
    [12, 'Fixed Admin Less RE TAXES & MGMT FEE', 'fixedLess'], [13, '     Real Estate Taxes', 'tax'], [14, '     Management Fee', 'fee'],
    [15, 'Admin', 'admin'], [16, 'Payroll', 'payroll'], [17, 'Marketing', 'marketing'], [18, 'Utilities', 'utilities'],
    [19, 'In-House', 'inHouse'], [20, 'Exterior / CAM', 'exterior'], [21, 'Contract Services', 'contract'], [22, 'Rehab / Replace', 'rehab', { dbl: true }],
    [23, 'Total Expense', 'expense', { plain: true, dtop: true }], [26, 'NOI', 'noi', { plain: true }],
    [28, 'Int Expense', 'interest', { debt: true }], [29, '1st MTGE', 'mtg1', { debt: true }], [30, '2nd MTGE', 'mtg2', { debt: true }],
    [32, 'Cash Flow', 'cashFlow', { plain: true }],
  ];
  for (const [r, label, k, o = {}] of R) {
    if (k && !o.plain) { if (C) fill('c', r, BLUE); if (D) fill('d', r, o.debt ? BLUE : GREEN); }
    text(label, X.b, r, { bold: true });
    if (o.cap) { ['c', 'd', 'e'].forEach((c) => acct(c, r, cap || null)); continue; }
    if (o.units) { ['c', 'd', 'e'].forEach((c) => text((s.units || 0).toLocaleString('en-US'), X[c] + WD[c] - 8, r, { align: 'right' })); continue; }
    acct('c', r, C ? C[k] : null); acct('d', r, D ? D[k] : null); acct('e', r, E ? E[k] : null);
    if (o.dbl) ['c', 'd', 'e'].forEach((c) => { line(X[c], yOf(r) + RH - 1, X[c] + WD[c], yOf(r) + RH - 1, 1); line(X[c], yOf(r) + RH + 2, X[c] + WD[c], yOf(r) + RH + 2, 1); });
    if (!o.debt) { fill('f', r, BLUE); text(pct(E && C ? gr(E[k], C[k]) : null), X.f + WD.f / 2, r, { align: 'center' }); box(X.f, yOf(r), WD.f, RH, o.plain ? 2 : 1); }
  }
  text('GR% Over', X.f + WD.f / 2, 6, { bold: true, align: 'center' }); text(s.refName || 'T12', X.f + WD.f / 2, 7, { bold: true, align: 'center' }); box(X.f, yOf(6), WD.f, RH * 2, 2);
  // the return row (a companion's NOI counts in it, as the workbook)
  text(co ? `Return (incl. ${co.short} NOI)` : 'Return', X.b, 34, { bold: true });
  [['c', C], ['d', D], ['e', E]].forEach(([c, col]) => text(pct(col && cap ? (col.cashFlow + coAmt) / cap : null, 2), X[c] + WD[c] - 8, 34, { bold: true, align: 'right' }));
  if (sp) {
    const spv = { c: sp.t12, d: sp.t4, e: sp.bud }, colOf = { c: C, d: D, e: E };
    const cfsp = (c) => (colOf[c] && spv[c] != null ? colOf[c].cashFlow - spv[c] + coAmt : null);
    if (coR) { fill('c', coR, BLUE); fill('d', coR, GREEN); text(co.label, X.b, coR, { bold: true }); ['c', 'd', 'e'].forEach((c) => acct(c, coR, coAmt)); }
    fill('c', spR, BLUE); fill('d', spR, GREEN);
    text('Special Projects', X.b, spR, { bold: true }); ['c', 'd', 'e'].forEach((c) => acct(c, spR, spv[c]));
    fill('f', spR, BLUE); text(pct(gr(spv.e, spv.c)), X.f + WD.f / 2, spR, { align: 'center' });
    text('Cash Flow after SP', X.b, cfR, { bold: true }); ['c', 'd', 'e'].forEach((c) => acct(c, cfR, cfsp(c)));
    line(X.c, yOf(cfR), X.e + WD.e, yOf(cfR), 1);
    fill('f', cfR, BLUE); text(pct(gr(cfsp('e'), cfsp('c'))), X.f + WD.f / 2, cfR, { align: 'center' });
    box(X.f, yOf(spR), WD.f, RH * 2, 2);
    text('Return after SP', X.b, raR, { bold: true });
    ['c', 'd', 'e'].forEach((c) => { const v = cfsp(c); text(pct(v != null && cap ? v / cap : null, 2), X[c] + WD[c] - 8, raR, { bold: true, align: 'right' }); });
    const b0 = coR || spR;
    box(X.c, yOf(b0), WD.c + WD.d, yOf(raR + 1) - yOf(b0), 2); box(X.e, yOf(b0), WD.e, yOf(raR + 1) - yOf(b0), 2);
  }
  if (qs) {
    qs.forEach((v, i) => { text(`Q${i + 1} Return (annualized)`, X.d + WD.d - 8, q0 + i, { italic: true, align: 'right' }); text(pct(v, 2), X.e + WD.e - 8, q0 + i, { align: 'right' }); });
    box(X.c, yOf(q0), WD.c + WD.d, RH * 4, 2); box(X.e, yOf(q0), WD.e, RH * 4, 2);
  }
  // the column frames: T12 + T4 together, the draft on its own, header to the return row
  box(X.c, yOf(3) - 6, WD.c + WD.d, yOf(35) - yOf(3) + 6, 2); box(X.e, yOf(3) - 6, WD.e, yOf(35) - yOf(3) + 6, 2);
  // the notes on the right: a label row, then its figure (green over T4, blue over T12)
  const note = (r, label, v, color, dp = 1) => {
    text(label, X.g + 8, r); box(X.g, yOf(r), WD.g, RH, 2);
    x.fillStyle = color; x.fillRect(X.g, yOf(r + 1), WD.g, RH); text(pct(v, dp), X.g + WD.g / 2, r + 1, { align: 'center' }); box(X.g, yOf(r + 1), WD.g, RH, 2);
  };
  if (E && D) {
    const T4 = `T${s.t4n || 4}`;
    note(7, `Rental Income Growth over ${T4}`, gr(E.rental, D.rental), GREEN);
    note(9, `Total Income Growth over ${T4}`, gr(E.income, D.income), GREEN);
    note(15, `Payroll Growth over ${T4}`, gr(E.payroll, D.payroll), GREEN);
    note(18, `Maintenance Expense Growth over ${T4}`, gr(maint(E), maint(D)), GREEN);
    note(25, `Total NOI Growth over ${T4}`, gr(E.noi, D.noi), GREEN);
    note(31, `NOI Growth Excluding RE Tax (${T4})`, (D.noi + (D.tax - E.tax)) ? (E.noi - (D.noi + (D.tax - E.tax))) / (D.noi + (D.tax - E.tax)) : null, GREEN);
  }
  if (E && C) {
    note(22, 'Total Expense Growth net of MGMT and RE Tax', C.expense ? ((E.expense - (E.tax - C.tax + E.fee - C.fee)) - C.expense) / C.expense : null, GREEN);
    note(33, `NOI Growth Excluding RE Tax & MGMT FEE (${s.refName || 'T12'})`, C.noi ? ((E.noi + (E.tax - C.tax + E.fee - C.fee)) - C.noi) / C.noi : null, BLUE, 2);
  }
  return { png: cv.toDataURL('image/png'), width: W };
}
/* More → Budget summary email: the Summary panel drawn as a picture rides with the request, the .eml comes back */
async function downloadSummaryEmail(b) {
  try {
    const sum = S.bv && S.bv.summary;
    const pic = sum ? summaryPanelPng(String(b.property_code).toUpperCase(), sum) : null;
    const r = await fetch(rUrl(`/api/budgets/${b.id}/summary-email.eml`), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Region': S.region }, body: JSON.stringify(pic ? { png: pic.png, width: 880 } : {}) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || r.statusText); }
    const blob = await r.blob();
    const m = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = m ? m[1] : 'Budget Summary.eml';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) { alert('Could not build the email: ' + e.message); }
}
function wireSummaryLabels(root, budgetId, after) {
  root.querySelectorAll('[data-xslabel]').forEach((td) => td.addEventListener('click', async () => {
    const k = td.dataset.xslabel;
    const v = prompt(`Column header (${k === 't12' ? 'the trailing-12 you are comparing to, e.g. "Nov. 23 T12"' : k === 't4' ? 'the 4-month annualized column, e.g. "Nov. T4 Ann."' : 'this budget, e.g. "Draft #2"'}).\nLeave blank to go back to the automatic header:`, td.textContent.trim());
    if (v == null) return;
    const bv = await POST(`/budgets/${budgetId}/summary-labels`, { [k]: v });
    if (after) after(bv);
  }));
}

/* ---- in a budget: Grid | Summary switch ---- */
/* ---- THE COMPANION BOOK (TPNDC on TPND; Troy 2026-12-04, HANDOFF_TPNDC_2027.md): the third view next to Grid and
   Summary. TPNDC is built on this budget's lines every time it is read (shared/companion.ts); this view sets its lease,
   parking, own lines, SP and the six open decisions, shows every line with how it is built, the checks, and the
   Chevron billing block, and downloads its Yardi CSV. Nothing here changes a TPND line except the fee re-solve on Save
   (TPND's fee bills on TPND + TPNDC income). ---- */
const CO_SPREADS = [['flat', 'flat'], ['q', 'quarterly'], ['once', 'one month']];
function coMonths(r, startMonth) {
  const m = Array(12).fill(0), a = Number(r.annual) || 0, idx = (cal) => (((Number(cal) || 1) - startMonth) % 12 + 12) % 12;
  if (!a) return m;
  if (r.spread === 'once') m[idx(r.month || 12)] = a;
  else if (r.spread === 'q') { const q = Math.round(a / 4 * 100) / 100; for (let k = 0; k < 4; k++) m[idx(((Number(r.month) || 2) - 1 + 3 * k) % 12 + 1)] = k === 3 ? Math.round((a - q * 3) * 100) / 100 : q; }
  else { const f = Math.round(a / 12 * 100) / 100; for (let i = 0; i < 12; i++) m[i] = i === 11 ? Math.round((a - f * 11) * 100) / 100 : f; }
  return m;
}
function renderCompanion(main) {
  const ed = main.querySelector('.editor');
  if (!ed) return;
  const bv = S.bv, b = bv.budget, book = bv.companionBook, setup = bv.companionSetup;
  const start = Number((b.inputs || {}).startMonth) || 1;
  const lab = bv.monthLabels || MONTHS;
  if (!S.coDraft || S.coDraft.id !== b.id) S.coDraft = { id: b.id, cfg: JSON.parse(JSON.stringify(book ? book.cfg : setup.defaults)), replace: true };
  const c = S.coDraft.cfg;
  c.lines = c.lines || []; c.sp = c.sp || []; c.spSplit = c.spSplit || []; c.payroll = c.payroll || { mode: 'roster' };
  const code = String(c.code || 'tpndc').toUpperCase();
  const P = String(b.property_code).toUpperCase();
  const dirty = !book || JSON.stringify(c) !== JSON.stringify(book.cfg);
  // the draft, built on the server without saving (POST …/companion/preview): every change shows before Save
  const draftJson = JSON.stringify(c);
  let shown = book, stale = false;
  if (dirty) {
    // keyed on the draft AND the loaded budget view: a reload (a new upload on the Data page, a line edit) builds it again
    const pv = S.coPreview && S.coPreview.id === b.id ? S.coPreview : null;
    if (pv && pv.json === draftJson && pv.bv === bv) shown = pv.book;
    else {
      stale = true;
      shown = (pv && pv.book) || book;
      const busy = S.coPreviewBusy;
      if (!(busy && busy.json === draftJson && busy.bv === bv)) {
        const req = S.coPreviewBusy = { json: draftJson, bv };
        POST(`/budgets/${b.id}/companion/preview`, { companion: c }).then((r) => {
          S.coPreview = { id: b.id, json: draftJson, bv, book: r.companionBook };
          if (S.coPreviewBusy === req) S.coPreviewBusy = null;
          if (S.edView === 'companion' && S.bv && S.bv.budget.id === b.id) render();
        }).catch((e) => { S.coPreviewBusy = null; toastMsg('Could not preview: ' + e.message); });
      }
    }
  }
  const holder = document.createElement('div');
  holder.className = 'co-holder';
  const $0 = (v) => `${v < 0 ? '−' : ''}$${money(Math.abs(v))}`;
  const calSel = (k, v) => `<select data-co="${k}">${MONTHS.map((m, i) => `<option value="${i + 1}" ${Number(v) === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>`;
  const num = (k, v, w = 90, ph = '') => `<input data-co="${k}" value="${v == null || v === '' ? '' : v}" placeholder="${ph}" style="width:${w}px; text-align:right">`;
  const lineRows = (key, rows) => rows.map((r, i) => `<tr>
      <td><input data-cl="${key}:${i}:gl" value="${esc(r.gl)}" list="gl-dl" style="width:56px"></td><td class="muted">${esc(glName(r.gl))}</td>
      <td>${num(`${key}:${i}:annual`, r.annual != null ? r.annual : r.months ? Math.round(r.months.reduce((a, v) => a + v, 0) * 100) / 100 : '', 90).replace('data-co=', 'data-cl=')}</td>
      <td><select data-cl="${key}:${i}:spread">${CO_SPREADS.map(([v, t]) => `<option value="${v}" ${(r.spread || 'flat') === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
        ${(r.spread || 'flat') !== 'flat' ? `${r.spread === 'q' ? 'from' : 'in'} <select data-cl="${key}:${i}:month">${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(r.month || (r.spread === 'q' ? 2 : 12)) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>` : ''}</td>
      ${key === 'lines' ? `<td><label title="In the CAM pool (admin and marketing never are)"><input type="checkbox" data-cl="${key}:${i}:recoverable" ${r.recoverable === false ? '' : 'checked'}> recoverable</label></td>` : '<td></td>'}
      <td><input data-cl="${key}:${i}:note" value="${esc(r.note || '')}" style="width:260px"></td>
      <td><button class="btn sub" data-cldel="${key}:${i}" title="Remove">×</button></td></tr>`).join('');
  const L = shown ? shown.build.lines : [];
  /* the history comparison beside the grid (Troy 2026-12-07: "compare this budget draft to historical before generating …
     an exclusion toggle for the December, which would move any totals to T11 … or use Dec '26 Budget instead"):
     T12 as posted | T11 (the T12 less its December, against the budget less its December) | T11 + next December's
     budget. Display only; the choice is remembered on this computer. */
  if (!S.coHist) S.coHist = localStorage.getItem('coHistMode') || 'keep';
  const HC = shown && shown.histCompare;
  const hmode = HC && S.coHist !== 'off' && HC[S.coHist] ? S.coHist : (HC && S.coHist !== 'off' ? 'keep' : 'off');
  const cmp = hmode !== 'off' ? HC[hmode] : null;
  const histBar = () => {
    if (!HC) return '';   // the note is at the top of the tab (Troy 2026-12-07: easy to miss down here)
    const k = HC.keep;
    const decYr = (HC.drop && (HC.drop.histLabel.match(/no Dec (\d{4})/) || [])[1]) || '';
    const opt = (m, label, title, dis) => `<button class="${hmode === m ? 'on' : ''}" data-cohist="${m}" ${dis ? 'disabled' : ''} title="${esc(title)}">${label}</button>`;
    return `<div class="co-hbar"><b>Compare to history</b> <span class="np-seg">
      ${opt('keep', `T12`, `${k.histLabel}, against the budget's 12 months`)}
      ${opt('drop', `T11 (leave Dec${decYr ? ` '${decYr.slice(2)}` : ''} out)`, `The T12 less its December, against the budget less its December: like for like on 11 months`, !HC.drop)}
      ${opt('budget', `T11 + Dec${decYr ? ` '${String(+decYr + 1).slice(2)}` : ''} budget`, HC.budget ? `${HC.budget.histLabel}, against the budget's 12 months` : `Needs ${code}'s budget with December ${decYr ? +decYr + 1 : ''} on the Data page`, !HC.budget)}
      ${opt('off', 'Hide', 'Hide the history columns')}</span>
      ${cmp ? `<label title="A history row under each line: the same calendar month, a year back"><input type="checkbox" data-cohm ${S.coHistMonths ? 'checked' : ''}> month by month</label>` : ''}
      ${cmp ? `<span class="muted">${esc(cmp.histLabel)} · ${esc(cmp.budgetLabel.charAt(0).toLowerCase() + cmp.budgetLabel.slice(1))}${cmp.budgetSkip.length ? ` (${esc(lab[cmp.budgetSkip[0]] || 'December')} greyed out)` : ''}. Rows with no budget are in the history only.</span>` : ''}</div>`;
  };
  const cmpBy = cmp ? Object.fromEntries(cmp.rows.map((r) => [r.gl, r])) : {};
  // month by month (Troy 2026-12-07: "I cant see any individual month like I asked for"): a history row under each line,
  // budget month by budget month (the same calendar month a year back; drop: no December; budget: next December's budget)
  if (S.coHistMonths == null) S.coHistMonths = localStorage.getItem('coHistMonths') !== '0';
  const showM = !!(cmp && S.coHistMonths);
  const hmonths = (x) => (x && x.histMonths ? x.histMonths : Array(12).fill(0)).map((v, i) => `<td class="n${cmp.histMonthLabels[i] && /bud/.test(cmp.histMonthLabels[i]) ? ' co-hbud' : ''}">${cmp.histMonthLabels[i] === '' || !x ? '' : money(v)}</td>`).join('');
  const hvar = (x) => x && x.pct != null && Math.abs(x.pct) >= 0.1 && Math.abs(x.diff) >= 1000 ? ' co-hvar' : '';
  const cmpCells = (x) => !cmp ? '' : !x ? `${cmp.budgetSkip.length ? '<td class="n co-hc"></td>' : ''}<td class="n co-hc"></td><td class="n"></td><td class="n"></td>`
    : `${cmp.budgetSkip.length ? `<td class="n co-hc">${money(x.budget)}</td>` : ''}<td class="n co-hc">${money(x.hist)}</td><td class="n${hvar(x)}">${Math.round(x.diff) > 0 ? '+' : ''}${money(Math.round(x.diff) || 0)}</td><td class="n${hvar(x)}">${x.pct == null ? '' : (x.pct > 0 ? '+' : '') + pctf(x.pct)}</td>`;
  const mcell = (v, i) => `<td class="n${cmp && cmp.budgetSkip.includes(i) ? ' co-skip' : ''}">${money(v)}</td>`;
  const grid = () => {
    const blk = (title, lo, hi, tot) => {
      const ls = L.filter((l) => +l.gl_code >= lo && +l.gl_code <= hi);
      const only = cmp ? cmp.rows.filter((r) => !r.inBudget && +r.gl >= lo && +r.gl <= hi) : [];
      if (!ls.length && !only.length) return '';
      const rows = [...ls.map((l) => ({ gl: l.gl_code, l })), ...only.map((r) => ({ gl: r.gl, l: null }))].sort((x, y) => +x.gl - +y.gl);
      return `<tr class="co-sec"><td colspan="${ncol}">${title}</td></tr>${rows.map(({ gl, l }) => l
        ? `<tr${showM ? ' class="co-brow"' : ''}><td>${gl}</td><td>${esc(glName(gl))}</td><td class="co-how">${esc(shown.labels[gl] || '')}${cmpBy[gl] && cmpBy[gl].folded ? `<span class="muted"> · compared with ${cmpBy[gl].folded.join(', ')} folded in, as on the Yardi export</span>` : ''}</td>${l.months.map(mcell).join('')}<td class="n b">${money(l.months.reduce((a, v) => a + v, 0))}</td>${cmpCells(cmpBy[gl])}</tr>${hrow(cmpBy[gl])}`
        : `<tr class="co-honly"><td>${gl}</td><td>${esc(glName(gl))}</td><td class="co-how">In the history only: not budgeted at ${code}</td>${showM ? hmonths(cmpBy[gl]) : Array(12).fill('<td></td>').join('')}<td class="n b">—</td>${cmpCells(cmpBy[gl])}</tr>`).join('')}
        ${tot ? `<tr class="co-tot${showM ? ' co-brow' : ''}"><td></td><td colspan="2">${tot[0]}</td>${tot[1].map(mcell).join('')}<td class="n">${money(tot[1].reduce((a, v) => a + v, 0))}</td>${cmpCells(tot[2])}</tr>${hrow(tot[2])}` : ''}`;
    };
    const B = shown.build, T = cmp && cmp.totals;
    const spM = Array(12).fill(0); L.filter((l) => +l.gl_code >= 7321 && +l.gl_code <= 7499).forEach((l) => l.months.forEach((v, i) => { spM[i] += v; }));
    const ncol = 16 + (cmp ? 3 + (cmp.budgetSkip.length ? 1 : 0) : 0);
    function hrow(x) { return !showM ? '' : `<tr class="co-hrow"><td></td><td></td><td class="co-how">history</td>${hmonths(x)}<td class="n">${x ? money(x.hist) : ''}</td>${'<td></td>'.repeat(ncol - 16)}</tr>`; }
    const hhead = !cmp ? '' : `${cmp.budgetSkip.length ? '<th class="n co-hc" title="The budget less its December">Budget less Dec</th>' : ''}<th class="n co-hc" title="${esc(cmp.histLabel)}">${esc(cmp.histLabel.replace(/ \(.*\)$/, ''))}</th><th class="n" title="${esc(cmp.budgetLabel)} less the history">$ vs history</th><th class="n">% vs history</th>`;
    return `${histBar()}<table class="co-grid"><tr><th>GL</th><th>Name</th><th>How it is built</th>${lab.map((m, i) => `<th class="n${cmp && cmp.budgetSkip.includes(i) ? ' co-skip' : ''}">${esc(m)}</th>`).join('')}<th class="n">Total</th>${hhead}</tr>
      ${showM ? `<tr class="co-hhead"><th></th><th></th><th class="co-how">history row: the month it is from</th>${cmp.histMonthLabels.map((m) => `<th class="n">${esc(m || '—')}</th>`).join('')}<th></th>${'<th></th>'.repeat(ncol - 16)}</tr>` : ''}
      ${blk('INCOME', 4994, 5189, ['Total income', B.income, T && T.income])}${blk('OPERATING EXPENSES', 6101, 7069, ['Total operating expenses', B.opex, T && T.opex])}
      <tr class="co-tot co-noi"><td></td><td colspan="2">NOI (counted in TPND's return)</td>${B.noi.map(mcell).join('')}<td class="n">${money(B.noiTotal)}</td>${cmpCells(T && T.noi)}</tr>${T ? hrow(T.noi) : ''}
      ${blk('SPECIAL PROJECTS (below the line)', 7321, 7499, cmp ? ['Total special projects', spM, T.sp] : null)}</table>`;
  };
  const checks = () => {
    const B = shown.build;
    const rows = B.checks.map((k) => `<li class="${k.ok ? 'ok' : 'warn'}"><b>${k.ok ? '✓' : '⚠'} ${esc(k.label)}</b> · ${esc(k.detail)}</li>`);
    if (shown.fee) rows.push(`<li class="${Math.abs(shown.fee.diff) < 1 ? 'ok' : 'warn'}"><b>${Math.abs(shown.fee.diff) < 1 ? '✓' : '⚠'} Fee: TPND + ${code} = rate × combined income</b> · ${$0(shown.fee.actual)} vs ${$0(shown.fee.expected)}${Math.abs(shown.fee.diff) < 1 ? '' : dirty ? '. Save re-solves TPND\'s fee on the new income.' : shown.solved ? ' (TPND\'s fee is typed or not a % of income)' : '. TPND\'s fee basis is behind TPNDC\'s income: Save here or Recalc re-solves it.'}</li>`);
    return `<ul class="co-checks">${rows.join('')}</ul>`;
  };
  const billing = () => `<table class="co-bill"><tr><th>${b.year} billing</th><th class="n">Rent</th><th class="n">Parking</th><th class="n">CAM estimate</th><th class="n">Tax estimate</th><th class="n">Monthly total</th></tr>
    ${shown.build.billing.map((s) => `<tr><td>${esc(lab[s.from])}${s.to !== s.from ? ` – ${esc(lab[s.to])}` : ''}</td>${[s.rent, s.parking, s.cam, s.tax, s.total].map((v) => `<td class="n">${money2(v)}</td>`).join('')}</tr>`).join('')}</table>`;

  /* ---- THE SP REVIEW (Troy 2026-12-04: "The SP review needs WAY more information and a way better way to review than
     it currently does. Please make sure the interface is very easy to understand and work."): one row per project,
     who pays it, each book's share, whether Chevron reimburses it, the history, and what is left to do ---- */
  const tpLine = (gl) => (bv.lines || []).find((l) => l.gl_code === gl);
  const tpTot = (gl) => { const l = tpLine(gl); return l ? Math.round(l.months.reduce((a, v) => a + v, 0) * 100) / 100 : 0; };
  S.coSpOpen = S.coSpOpen || new Set();
  const sp = () => {
    const R = shown && shown.spReview;
    if (!R) return '';
    const pp = Math.round(R.pct * 10000) / 100, kp = Math.round((1 - R.pct) * 10000) / 100;
    const mon = (i) => MONTHS[(start - 1 + i) % 12];
    const when = (ix) => !ix.length ? '<span class="muted">—</span>' : ix.length === 12 ? 'monthly' : ix.length > 4 ? `${ix.length} months` : ix.map(mon).join(', ');
    const H = R.histLabels;
    const hc = (v) => `<td class="n co-hist">${v == null ? '<span class="muted">—</span>' : v ? money(v) : '<span class="muted">0</span>'}</td>`;
    const amt = (v, strong) => `<td class="n">${v ? `${strong ? '<b>' : ''}${money(v)}${strong ? '</b>' : ''}` : '<span class="muted">—</span>'}</td>`;
    const ncol = 8 + H.length;
    const open = (r) => S.coSpOpen.has(r.key);
    const tog = (r) => `<button class="co-sp-tog" data-spopen="${esc(r.key)}" title="${open(r) ? 'Hide' : 'Show'} month by month">${open(r) ? '▾' : '▸'}</button>`;
    const glCell = (r, about) => `<td class="co-sp-gl">${tog(r)}<b>${esc(r.gl)}</b> ${esc(glName(r.gl))}${about ? `<div class="co-sp-about">${about}</div>` : ''}</td>`;
    const status = (r, okText) => r.todo ? `<span class="co-sp-warn">⚠ ${esc(r.todo)}</span>` : okText;
    const camBox = (key, r, can) => can ? `<label class="co-sp-cam" title="${r.camExplicit ? 'Set by hand on this row' : `The default for SP (D4): ${R.camDefault ? 'in CAM' : 'not in CAM'}`}"><input type="checkbox" data-spcam="${esc(key)}" ${r.cam ? 'checked' : ''}> ${r.cam ? 'yes' : 'no'}</label>` : '<span class="muted">—</span>';
    const detail = (r) => {
      if (!open(r)) return '';
      const part = shown.build.spParts.filter((x) => x.gl === r.gl && (r.kind === 'tpnd' ? x.source === 'tpnd' : r.kind === 'own' ? x.source === 'own' && x.idx === r.idx : r.kind === 'minimum' ? x.source === 'minimum' : r.kind === 'trueUp' ? x.source === 'trueUp' : r.kind === 'typed' ? x.source === 'typed' : false));
      const tm = r.kind === 'tpnd' && tpLine(r.gl) ? tpLine(r.gl).months : null;
      // a line typed on the TPNDC budget: its months (the row carries them)
      const cm = r.tpndcM && r.tpndcM.some((v) => v) ? r.tpndcM : part.length ? part[0].months : null;
      const row = (t, m) => `<tr><td>${t}</td>${m.map((v) => `<td class="n">${v ? money(v) : ''}</td>`).join('')}<td class="n b">${money(m.reduce((a, v) => a + v, 0))}</td></tr>`;
      const hist = H.map((h, i) => `${esc(h.label)}${h.period ? ` <span class="muted">(${esc(h.period)})</span>` : ''}: <b>${r.hist[i] == null ? '—' : $0(r.hist[i])}</b>`).join(' · ');
      return `<tr class="co-sp-detail"><td colspan="${ncol}"><table class="co-sp-mini"><tr><th></th>${lab.map((m) => `<th class="n">${esc(m)}</th>`).join('')}<th class="n">Total</th></tr>
        ${tm ? row(`${P} line`, tm) : ''}${cm ? row(`${code} share`, cm) : ''}${tm && cm ? row('Both books', tm.map((v, i) => Math.round((v + cm[i]) * 100) / 100)) : ''}${!tm && !cm ? `<tr><td colspan="14" class="muted">Nothing budgeted in ${b.year}.</td></tr>` : ''}</table>
        <div class="co-sp-histline">${hist || 'No history on file.'}</div></td></tr>`;
    };
    const gT = R.rows.filter((r) => r.kind === 'tpnd'), gO = R.rows.filter((r) => r.kind === 'own'), gY = R.rows.filter((r) => r.kind === 'typed'), gR = R.rows.filter((r) => r.kind === 'minimum' || r.kind === 'trueUp'), gH = R.rows.filter((r) => r.kind === 'history');
    const howSel = (r) => `<select data-sphow="${r.gl}" class="co-sp-how co-how-${r.how}">
        <option value="none" ${r.how === 'none' ? 'selected' : ''}>${P} only</option>
        <option value="share" ${r.how === 'share' ? 'selected' : ''}>Shared: ${P}'s line is its ${kp}%</option>
        <option value="project" ${r.how === 'project' ? 'selected' : ''}>Shared: split a Plaza total</option></select>`;
    const tRow = (r) => `<tr class="co-sp-r co-sp-${r.how}">${glCell(r, esc(r.about || ''))}
        <td>${when(r.tpndMonths.length ? r.tpndMonths : r.tpndcMonths)}</td>
        <td>${howSel(r)}</td>
        <td class="n">${r.how === 'project' ? `<input data-sptotal="${r.gl}" value="${r.total || ''}" style="width:84px; text-align:right" title="The whole project for the Plaza: ${code} carries ${pp}% of it">` : r.plaza ? money(r.plaza) : '<span class="muted">—</span>'}</td>
        ${amt(r.tpnd)}${amt(r.tpndc, true)}
        <td>${camBox(`tpnd:${r.gl}`, r, r.how !== 'none' || r.typedFormula != null)}</td>
        ${r.hist.map(hc).join('')}
        <td class="co-sp-st">${status(r, r.typedFormula != null ? typedOk(r) : r.how === 'none' ? `<span class="muted">${P} pays all of it</span>` : `<span class="co-sp-ok">✓ ${code} pays ${pp}%</span>`)}${r.how === 'project' && Math.abs(r.gap) >= 1 ? ` <button class="btn sub co-sp-fix" data-spfix="${r.gl}" title="Changes only ${P}'s ${r.gl} line, keeping its months">Set ${P} ${r.gl} to $${money(r.tpndShould)}</button>` : ''}</td></tr>${detail(r)}`;
    const oRow = (r) => {
      const ln = c.sp[r.idx] || {};
      const spread = ln.spread || 'once';
      return `<tr class="co-sp-r co-sp-own">
        <td class="co-sp-gl">${tog(r)}<input data-spown="${r.idx}:gl" value="${esc(ln.gl || '')}" list="gl-dl" style="width:52px" placeholder="GL"> ${esc(glName(ln.gl || ''))}
          <div class="co-sp-about"><input data-spown="${r.idx}:note" value="${esc(ln.note || '')}" placeholder="what it is (vendor, scope)" style="width:100%"></div></td>
        <td><select data-spown="${r.idx}:spread">${CO_SPREADS.map(([v, t]) => `<option value="${v}" ${spread === v ? 'selected' : ''}>${t}</option>`).join('')}</select>${spread !== 'flat' ? ` <select data-spown="${r.idx}:month">${MONTHS.map((m, k) => `<option value="${k + 1}" ${Number(ln.month || (spread === 'q' ? 2 : 12)) === k + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>` : ''}</td>
        <td><span class="co-sp-tag">${code} only</span></td>
        <td class="n"><span class="muted">—</span></td><td class="n"><span class="muted">—</span></td>
        <td class="n"><input data-spown="${r.idx}:annual" value="${ln.annual || ''}" style="width:84px; text-align:right" placeholder="annual $"></td>
        <td>${camBox(`own:${r.idx}`, r, true)}</td>
        ${r.hist.map(hc).join('')}
        <td class="co-sp-st">${r.typedFormula != null ? `<span class="muted">The ${code} budget's typed ${esc(r.gl)} line stands in for this one (shown below)</span>` : status(r, `<span class="co-sp-ok">✓ typed here</span>`)} <button class="btn sub" data-spdel="${r.idx}" title="Remove this line">×</button></td></tr>${detail(r)}`;
    };
    const rRow = (r) => `<tr class="co-sp-r co-sp-rule">${glCell(r, esc(r.about || ''))}<td>${when(r.tpndcMonths)}</td>
        <td><span class="co-sp-tag">${r.kind === 'minimum' ? 'D6 minimum' : 'D3 true-up'}</span></td><td class="n"><span class="muted">—</span></td><td class="n"><span class="muted">—</span></td>${amt(r.tpndc, true)}
        <td>${camBox(`min:${r.gl}`, r, r.kind === 'minimum')}</td>${r.hist.map(hc).join('')}<td class="co-sp-st"><span class="muted">${r.kind === 'minimum' ? 'from SP minimums (D6) above' : 'from True-up (D3) above'}</span></td></tr>${detail(r)}`;
    // a line typed on the TPNDC budget itself (Troy 2026-12-08: TPNDC changes flow to SP): what was typed, and what the
    // formula would be; unlock it on that budget to go back
    const typedOk = (r) => `<span class="co-sp-ok">✓ typed on the ${code} budget</span>${Math.abs((r.typedFormula || 0) - r.tpndc) >= 1 ? ` <span class="muted">(the formula: ${$0(r.typedFormula || 0)})</span>` : ''}`;
    const yRow = (r) => `<tr class="co-sp-r co-sp-own">${glCell(r, esc(r.note || ''))}<td>${when(r.tpndcMonths)}</td>
        <td><span class="co-sp-tag">${code} only</span></td><td class="n"><span class="muted">—</span></td><td class="n"><span class="muted">—</span></td>${amt(r.tpndc, true)}
        <td>${camBox(`tpnd:${r.gl}`, r, r.gl !== '7490')}</td>${r.hist.map(hc).join('')}<td class="co-sp-st">${typedOk(r)}</td></tr>${detail(r)}`;
    const hRow = (r) => `<tr class="co-sp-r co-sp-hist">${glCell(r, '')}<td><span class="muted">—</span></td><td><span class="muted">not budgeted in ${b.year}</span></td><td></td><td></td><td></td><td></td>
        ${r.hist.map(hc).join('')}<td class="co-sp-st">${r.gl === '7490' ? '<span class="muted">the true-up: budget it with True-up (D3) above</span>' : `<button class="btn sub" data-sphist="${r.gl}" title="Adds a ${code} line on ${r.gl}; type the amount and month">+ Budget at ${code}</button>`}</td></tr>${detail(r)}`;
    const sec = (t, sub) => `<tr class="co-sp-sec"><td colspan="${ncol}">${t}${sub ? ` <span class="muted">${sub}</span>` : ''}</td></tr>`;
    const T = R.totals;
    const nByHand = R.rows.filter((r) => r.camExplicit).length;
    const head = `<tr><th>GL · project</th><th>When</th><th>Who pays</th><th class="n" title="The whole project for the Plaza (both books)">Plaza total</th><th class="n">${P} ${b.year}</th><th class="n">${code} ${b.year}</th><th title="In ${code}'s CAM pool, so Chevron reimburses ${code}'s share">Chevron pays back?</th>
      ${H.map((h) => `<th class="n co-hist" title="${esc(h.period || '')}">${esc(h.label)}${h.period ? `<div class="co-sp-per">${esc(h.period)}</div>` : ''}</th>`).join('')}<th>Status</th></tr>`;
    const chips = `<div class="co-sp-chips">
      <span class="co-chip"><i>${P} SP</i><b>${$0(T.tpnd)}</b></span>
      <span class="co-chip"><i>${code} SP</i><b>${$0(T.tpndc)}</b></span>
      <span class="co-chip"><i>Plaza SP</i><b>${$0(T.plaza)}</b></span>
      <span class="co-chip ${T.cam ? 'co-chip-good' : ''}"><i>Chevron pays back (CAM)</i><b>${$0(T.cam)}</b><small>${T.cam ? `+${$0(T.camMonthly)}/mo on the CAM estimate` : 'none in CAM'}</small></span>
      <span class="co-chip"><i>${code}'s net SP cost</i><b>${$0(Math.round((T.tpndc - T.cam) * 100) / 100)}</b></span>
      <span class="co-chip ${T.open ? 'co-chip-warn' : 'co-chip-good'}"><i>To do</i><b>${T.open ? `${T.open} row${T.open === 1 ? '' : 's'}` : 'nothing'}</b></span></div>`;
    return `<section class="co-sp">
      <div class="co-sp-top"><h3>Special projects</h3>${chips}</div>
      <ol class="co-sp-steps">
        <li><b>Who pays</b> each ${P} project: ${P} only, or shared ${kp}% ${P} / ${pp}% ${code}. “${P}'s line is its ${kp}%” grosses ${P}'s line up; “split a Plaza total” takes the whole project and shows what ${P}'s line should be.</li>
        <li><b>Chevron pays back?</b> Ticked = ${code}'s share goes in the CAM pool, so Chevron reimburses it through the monthly CAM estimate. SP sits below NOI, so the reimbursement is the only way SP moves ${code}'s NOI.</li>
        <li>Projects only ${code} has: <b>+ ${code} SP line</b>, or <b>+ Budget at ${code}</b> on a row from the history. ▸ on a row shows it month by month.</li></ol>
      <div class="co-row co-sp-opts">
        <span title="D4: the default for every SP row not ticked by hand. The buttons set every row.">Chevron pays back SP (D4): <b>${R.camDefault ? 'yes by default' : 'no by default'}</b>${nByHand ? ` <span class="muted">(${nByHand} row${nByHand === 1 ? '' : 's'} set by hand)</span>` : ''}
          <button class="btn sub" data-spcamall="1">All yes</button> <button class="btn sub" data-spcamall="0">All no</button></span>
        <label title="D6. $10K concrete (7430) / $10K asphalt (7338) / $5K general (7325), in December.">SP minimums (D6) <select data-co="spMinimums"><option value="plaza" ${c.spMinimums !== 'own' ? 'selected' : ''}>Plaza is one site (${P} carries them)</option><option value="own" ${c.spMinimums === 'own' ? 'selected' : ''}>${code} meets them on its own</option></select></label>
        <label title="D3. The prior year's true-up on 7490 (SP OTHER INCOME, below the line): + = refund paid to Chevron, − = received. Blank = left out (Kara).">True-up (D3) ${num('trueUp.amount', c.trueUp ? c.trueUp.amount : '', 80, 'left out')} in ${calSel('trueUp.month', c.trueUp ? c.trueUp.month : 2)}</label>
      </div>
      <div class="co-sp-wrap"><table class="co-sptbl">${head}
        ${sec(`${P}'s ${b.year} projects`, gT.length ? `· choose who pays each one` : `· ${P} has no SP budgeted`)}${gT.map(tRow).join('')}
        ${sec(`${code} only`, gO.length || gY.length ? '' : '· none yet')}${gO.map(oRow).join('')}${gY.map(yRow).join('')}
        <tr class="co-sp-addrow"><td colspan="${ncol}"><button class="btn sub" id="co-addsp">+ ${code} SP line</button></td></tr>
        ${gR.length ? sec('Rules', '· from D6 and D3 above') + gR.map(rRow).join('') : ''}
        ${gH.length ? sec(`History only`, `· spent before, nothing budgeted in ${b.year}`) + gH.map(hRow).join('') : ''}
        <tr class="co-sp-tot"><td>Total</td><td></td><td></td><td class="n">${money(T.plaza)}</td><td class="n">${money(T.tpnd)}</td><td class="n">${money(T.tpndc)}</td><td>${T.cam ? `${money(T.cam)} in CAM` : ''}</td>${T.hist.map((v) => `<td class="n co-hist">${v == null ? '' : money(v)}</td>`).join('')}<td></td></tr>
      </table></div>
      ${shown.spMissing && shown.spMissing.length ? `<p class="muted co-sp-note">Not on file: ${shown.spMissing.map(esc).join(', ')}. Load the 12 Month Statement (T12) or 12 Month Budget on the Data page to see that history here.</p>` : ''}
    </section>`;
  };

  holder.innerHTML = `${glDatalist()}
    <div class="co-head"><h2 style="margin:0">${code}${shown && shown.name ? ` · ${esc(shown.name)}` : ''} <span class="muted" style="font-size:13px; font-weight:400">built on this ${esc(P)} budget, live</span></h2>
      ${shown ? `<span class="co-kpi">NOI <b>${$0(shown.build.noiTotal)}</b>${dirty ? ' <span class="warn">(unsaved)</span>' : bv.companionNoi && bv.companionNoi.from === 'typed' ? ` · <span class="warn">the return still counts the typed ${$0(bv.companionNoi.amount)} (Journal split…)</span>` : ' · counted in the return'}</span>` : ''}
      ${book ? (bv.companionBudgetId ? `<button class="btn" id="co-open" title="${esc(code)}'s own budget: the normal grid, every line linked to this one; type over any line there">Open ${esc(code)} budget</button> ` : `<button class="btn" id="co-mkbud" title="Make ${esc(code)}'s own budget: the normal grid, every line linked to this one (a book built before 2026-12-08 has none yet)">Make ${esc(code)} budget</button> `) : ''}
      ${book ? `<button class="btn sub" id="co-csv" title="Yardi budget upload for ${code}, the same format as every other upload">⇩ ${code} Yardi CSV</button>` : ''}</div>
    ${dirty ? `<div class="co-dirty">${stale ? '<span class="co-busy">Updating…</span> ' : ''}<b>Unsaved changes</b> — everything below shows them${book ? '' : ` (${code} is not built yet)`}. ${setup && setup.typedNoi ? `<label><input type="checkbox" id="co-repl" ${S.coDraft.replace ? 'checked' : ''}> Count the built NOI in the return instead of the typed ${$0(setup.typedNoi)}</label>` : ''}
      <button class="btn" id="co-save">${book ? 'Save' : `Build ${code}`}</button>${book ? ' <button class="btn sub" id="co-undo">Discard changes</button>' : ''}</div>` : ''}
    ${shown && !shown.histCompare ? `<p class="co-hmiss"><b>No ${code} history to compare with.</b> Load ${code}'s T12 (the 12 Month Statement) on the Data page: the statement grid below then shows the T12 / T11 beside each line, before you ${book ? 'save' : `build ${code}`}.</p>` : ''}
    <div class="co-set">
      <div class="co-row"><b>Lease (5118)</b> ${num('lease.monthly', c.lease.monthly, 100)}/mo, steps to ${num('lease.stepTo', c.lease.stepTo, 100)}/mo from ${calSel('lease.stepMonth', c.lease.stepMonth || 8)}
        <b style="margin-left:14px">Parking</b> <select data-co="parking.gl">${['5160', '5161'].map((g) => `<option ${c.parking && c.parking.gl === g ? 'selected' : ''}>${g}</option>`).join('')}</select> ${num('parking.monthly', c.parking ? c.parking.monthly : '', 70)}/mo</div>
      <div class="co-row">
        <label title="D1. Kara's basis: TPNDC's own GL. The true-up pool adds ${Math.round(((bv.allocOut || {}).pct || 0) * 10000) / 100}% of TPND's common contracts nothing journals (fire, garage door, windows, plumbing, electrical, snow, inspections, exterminating, 15% of janitorial).">CAM basis (D1) <select data-co="camBasis"><option value="gl" ${c.camBasis !== 'pool' ? 'selected' : ''}>TPNDC GL only</option><option value="pool" ${c.camBasis === 'pool' ? 'selected' : ''}>true-up pool</option></select></label>
        <label title="D2. Blank = TPND's 6116 line grossed up (TPND's share stays its line). A typed Plaza total sets TPNDC at its share and shows TPND's gap; TPND's line is not changed.">RE tax for the Plaza (D2) ${num('reTaxTotal', c.reTaxTotal, 100, 'TPND\'s line')}</label>
        <label title="D5. The Payroll tab's people ticked to TPNDC, or a share of the Plaza's payroll (the 2025 true-up shows about 29%).">Payroll (D5) <select data-co="payroll.mode"><option value="roster" ${c.payroll.mode === 'roster' ? 'selected' : ''}>Payroll tab ticks</option><option value="share" ${c.payroll.mode === 'share' ? 'selected' : ''}>share of the Plaza</option><option value="none" ${c.payroll.mode === 'none' ? 'selected' : ''}>none</option></select>${c.payroll.mode === 'share' ? ` ${num('payroll.pct', c.payroll.pct != null ? Math.round(c.payroll.pct * 10000) / 100 : 29, 46)}%` : ''}</label>
        <span class="muted">SP decisions (D3, D4, D6) are in Special projects below.</span>
      </div>
      <details ${c.lines.length ? 'open' : ''}><summary><b>${code}'s own operating lines</b> <span class="muted">(${c.lines.length})</span></summary>
        <table class="co-own"><tr><th>GL</th><th></th><th>Annual</th><th>Spread</th><th></th><th>Note</th><th></th></tr>${lineRows('lines', c.lines)}</table>
        <button class="btn sub" id="co-add">+ line</button></details>
      ${book ? `<div class="co-row"><button class="btn sub" id="co-off" style="margin-left:auto" title="Remove the ${code} book from this budget (the return goes back to ${code}'s T12)">Remove ${code}</button></div>` : ''}
    </div>
    ${shown ? `${sp()}<div class="co-cols"><div>${checks()}</div><div>${billing()}<p class="muted" style="font-size:11.5px; margin:4px 0 0">Kara and Marian enter the comcam / comtax charges from this before 1/1 (2026's reached Yardi 4/1).</p></div></div>${grid()}` : '<p class="muted">Building the preview…</p>'}`;
  ed.replaceWith(holder);
  main.querySelectorAll('.legend').forEach((x) => { x.style.display = 'none'; });
  // the unsaved bar sticks under the app's own sticky bars
  { const d = holder.querySelector('.co-dirty'); if (d) d.style.top = `${['.topbar', '.bhead'].reduce((t, q) => t + ((document.querySelector(q) || {}).offsetHeight || 0), 0)}px`; }
  const setPath = (obj, path, v) => { const ks = path.split('.'); let o = obj; ks.slice(0, -1).forEach((k) => { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }); o[ks[ks.length - 1]] = v; };
  const numOf = (v) => { const n = Number(String(v).replace(/[$,\s]/g, '')); return String(v).trim() === '' || !Number.isFinite(n) ? null : n; };
  holder.querySelectorAll('[data-co]').forEach((el) => el.addEventListener('change', () => {
    const k = el.dataset.co;
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (['lease.monthly', 'lease.stepTo', 'parking.monthly', 'reTaxTotal', 'trueUp.amount'].includes(k)) v = numOf(v);
    if (['lease.stepMonth', 'trueUp.month'].includes(k)) v = Number(v);
    if (k === 'payroll.pct') v = numOf(v) == null ? null : numOf(v) / 100;
    if (k === 'payroll.mode' && v === 'share' && c.payroll.pct == null) c.payroll.pct = 0.29;
    if (k.startsWith('parking.') && !c.parking) c.parking = { gl: '5161', monthly: 0 };
    if (k === 'trueUp.amount' && v == null) { c.trueUp = null; render(); return; }
    if (k === 'trueUp.month' && !c.trueUp) return;
    if (k.startsWith('trueUp.') && !c.trueUp) c.trueUp = { amount: 0, month: 2 };
    setPath(c, k, v);
    render();
  }));
  holder.querySelectorAll('[data-cl]').forEach((el) => el.addEventListener('change', () => {
    const [key, i, f] = el.dataset.cl.split(':');
    const r = c[key][Number(i)];
    if (f === 'annual') r.annual = numOf(el.value) || 0;
    else if (f === 'month') r.month = Number(el.value);
    else if (f === 'recoverable') { if (el.checked) delete r.recoverable; else r.recoverable = false; }
    else r[f] = el.value;
    if (f === 'spread' && r.spread !== 'flat' && !r.month) r.month = r.spread === 'q' ? 2 : 12;
    r.months = coMonths(r, start);
    render();
  }));
  { const m = holder.querySelector('[data-cohm]'); if (m) m.addEventListener('change', () => { S.coHistMonths = m.checked; localStorage.setItem('coHistMonths', m.checked ? '1' : '0'); render(); }); }
  holder.querySelectorAll('[data-cohist]').forEach((el) => el.addEventListener('click', () => { S.coHist = el.dataset.cohist; localStorage.setItem('coHistMode', S.coHist); render(); }));
  holder.querySelectorAll('[data-cldel]').forEach((el) => el.addEventListener('click', () => { const [key, i] = el.dataset.cldel.split(':'); c[key].splice(Number(i), 1); render(); }));
  holder.querySelector('#co-add').addEventListener('click', () => { c.lines.push({ gl: '', annual: 0, spread: 'flat', months: Array(12).fill(0), note: '' }); render(); });
  // the SP review's controls: a TPND project's treatment lives in spProjects (the old spSplit list moves there when touched)
  const spP = (gl) => {
    c.spProjects = c.spProjects || {};
    if (!c.spProjects[gl]) c.spProjects[gl] = { how: c.spSplit.includes(gl) ? 'share' : 'none' };
    c.spSplit = c.spSplit.filter((x) => x !== gl);
    return c.spProjects[gl];
  };
  holder.querySelectorAll('[data-sphow]').forEach((el) => el.addEventListener('change', () => {
    const gl = el.dataset.sphow, p = spP(gl);
    p.how = el.value;
    if (p.how === 'project' && !(Number(p.total) > 0)) p.total = tpTot(gl);
    if (p.how === 'none' && p.cam == null && !p.note && !SP_MIN_GLS.includes(gl)) delete c.spProjects[gl];
    render();
  }));
  holder.querySelectorAll('[data-sptotal]').forEach((el) => el.addEventListener('change', () => { spP(el.dataset.sptotal).total = numOf(el.value) || 0; render(); }));
  holder.querySelectorAll('[data-spcam]').forEach((el) => el.addEventListener('change', () => {
    const [kind, x] = el.dataset.spcam.split(':');
    if (kind === 'own') c.sp[Number(x)].cam = el.checked;
    else spP(x).cam = el.checked;
    render();
  }));
  holder.querySelectorAll('[data-spcamall]').forEach((el) => el.addEventListener('click', () => {
    c.spInCam = el.dataset.spcamall === '1';
    c.sp.forEach((r) => { delete r.cam; });
    Object.keys(c.spProjects || {}).forEach((gl) => { delete c.spProjects[gl].cam; if (c.spProjects[gl].how === 'none' && !c.spProjects[gl].note) delete c.spProjects[gl]; });
    render();
  }));
  holder.querySelectorAll('[data-spown]').forEach((el) => el.addEventListener('change', () => {
    const [i, f] = el.dataset.spown.split(':');
    const r = c.sp[Number(i)];
    if (f === 'annual') r.annual = numOf(el.value) || 0;
    else if (f === 'month') r.month = Number(el.value);
    else r[f] = el.value;
    r.spread = r.spread || 'once';
    if (f === 'spread' && r.spread !== 'flat' && !r.month) r.month = r.spread === 'q' ? 2 : 12;
    r.months = coMonths(r, start);
    render();
  }));
  holder.querySelectorAll('[data-spdel]').forEach((el) => el.addEventListener('click', () => { c.sp.splice(Number(el.dataset.spdel), 1); render(); }));
  const addSp = (gl) => { c.sp.push({ gl, annual: 0, spread: 'once', month: 12, months: Array(12).fill(0), note: '' }); render(); };
  holder.querySelectorAll('[data-sphist]').forEach((el) => el.addEventListener('click', () => addSp(el.dataset.sphist)));
  { const a = holder.querySelector('#co-addsp'); if (a) a.addEventListener('click', () => addSp('')); }
  holder.querySelectorAll('[data-spopen]').forEach((el) => el.addEventListener('click', () => { const k = el.dataset.spopen; if (S.coSpOpen.has(k)) S.coSpOpen.delete(k); else S.coSpOpen.add(k); render(); }));
  const save = async () => {
    S.bv = await PUT(`/budgets/${b.id}/companion`, { companion: c, replaceTypedNoi: !book && !!(setup && setup.typedNoi) && S.coDraft.replace });
    S.coDraft = null; S.coPreview = null;
  };
  // "Set TPND 7338 to $X": the one place this view changes a TPND line, and only on Troy's click (the project's own row)
  holder.querySelectorAll('[data-spfix]').forEach((el) => el.addEventListener('click', async () => {
    const gl = el.dataset.spfix, r = shown.spReview.rows.find((x) => x.key === `tpnd:${gl}`);
    if (!r || r.tpndShould == null) return;
    const kp = Math.round((1 - shown.spReview.pct) * 10000) / 100;
    if (!confirm(`Set ${P} ${gl} ${glName(gl)} to $${money(r.tpndShould)}, its ${kp}% share of the $${money(r.total)} Plaza project?\n\nOnly this line changes; its months keep their shape.${dirty ? ` Your unsaved ${code} changes are saved first.` : ''}`)) return;
    pushUndo();
    if (dirty) await save();
    const cur = tpLine(gl), m = Array(12).fill(0);
    const base = cur ? cur.months.reduce((a, v) => a + v, 0) : 0;
    if (base) { let acc = 0, last = -1; cur.months.forEach((v, i) => { if (v) { m[i] = Math.round(r.tpndShould * v / base * 100) / 100; acc += m[i]; last = i; } }); m[last] = Math.round((m[last] + r.tpndShould - acc) * 100) / 100; }
    else m[((12 - start) % 12 + 12) % 12] = r.tpndShould;
    S.bv = await PUT(`/budgets/${b.id}/lines/${gl}`, { months: m });
    render();
  }));
  { const r = holder.querySelector('#co-repl'); if (r) r.addEventListener('change', () => { S.coDraft.replace = r.checked; }); }
  { const u = holder.querySelector('#co-undo'); if (u) u.addEventListener('click', () => { S.coDraft = null; S.coPreview = null; render(); }); }
  { const s = holder.querySelector('#co-save'); if (s) s.addEventListener('click', async () => { pushUndo(); await save(); render(); }); }
  { const o = holder.querySelector('#co-open'); if (o) o.addEventListener('click', async () => { await openBudget(Number(S.bv.companionBudgetId)); }); }
  { const m = holder.querySelector('#co-mkbud'); if (m) m.addEventListener('click', async () => { m.disabled = true; try { S.bv = await POST(`/budgets/${b.id}/companion/budget`, {}); render(); } catch (e) { alert(e.message); m.disabled = false; } }); }
  { const o = holder.querySelector('#co-off'); if (o) o.addEventListener('click', async () => {
    if (!confirm(`Remove the ${code} book from this budget? Its settings are deleted; TPND's lines stay as they are.`)) return;
    pushUndo(); S.bv = await PUT(`/budgets/${b.id}/companion`, { companion: null }); S.coDraft = null; S.coPreview = null; render();
  }); }
  { const x = holder.querySelector('#co-csv'); if (x) x.addEventListener('click', () => {
    if (dirty) { toastMsg('Save first: the CSV is built from the saved settings.'); return; }
    window.open(rUrl(`/api/budgets/${b.id}/companion.csv?calYear=${b.year}`), '_blank');
  }); }
}
// the D6 minimum GLs (SP_MINIMUMS in shared/companion.ts): a treatment row on one keeps its CAM tick for the top-up
const SP_MIN_GLS = ['7430', '7338', '7325'];

function editorViewToggle(main) {
  if (!S.bv) return;
  if (!S.edView) S.edView = localStorage.getItem('bt-edview') || 'grid';
  if (S.edView === 'companion' && !(S.bv.companionBook || S.bv.companionSetup)) S.edView = 'grid';
  // a linked companion budget's way back to its parent (the header's banner)
  { const p = main.querySelector('#co-parent'); if (p && !p.dataset.wired) { p.dataset.wired = '1'; p.addEventListener('click', async () => { await openBudget(Number(p.dataset.pid)); }); } }
  const bar = main.querySelector('#undo-btn');
  // its own class: the import and T12 reviews' Accept / Flag / Deny buttons are .edseg too, and while a review showed
  // the switch was never added (Troy 2026-12-02: "If review shows I cant switch")
  if (bar && !main.querySelector('.edseg.edview')) {
    const seg = document.createElement('span');
    seg.className = 'edseg edview';
    seg.innerHTML = `<button data-ev="grid" class="${S.edView === 'grid' ? 'on' : ''}" title="The month-by-month budget grid">Grid</button><button data-ev="summary" class="${S.edView === 'summary' ? 'on' : ''}" title="The budget-comps summary: T12, T4 annualized and this budget side by side">Summary</button>${S.bv.companionBook || S.bv.companionSetup ? `<button data-ev="companion" class="${S.edView === 'companion' ? 'on' : ''}" title="The companion book built on this budget (${esc(String(((S.bv.allocOut || {}).to) || '').toUpperCase())}): lease, recoveries, the split lines, its Yardi CSV">${esc(String(((S.bv.allocOut || {}).to) || 'companion').toUpperCase())}</button>` : ''}`;
    bar.parentElement.insertBefore(seg, bar);
    seg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { S.edView = b.dataset.ev; localStorage.setItem('bt-edview', S.edView); render(); }));
  }
  if (S.edView === 'companion') { if (S.bv.companionBook || S.bv.companionSetup) renderCompanion(main); return; }
  if (S.edView !== 'summary') return;
  const ed = main.querySelector('.editor');
  if (!ed) return;
  const b = S.bv.budget;
  const prop = (S.state.properties.find((p) => p.code === b.property_code) || {});
  const holder = document.createElement('div');
  holder.className = 'xsum-holder';
  const so = sumOpts();
  const optBar = S.bv.summary ? `<div class="sum-opts"><span class="sum-opts-l">Show</span>${SUM_OPTS.map((x) => `<label class="sum-opt${x.k === 'cy' && !S.bv.summary.cy ? ' off' : ''}" title="${esc(x.hint)}${x.k === 'cy' && !S.bv.summary.cy ? ' — no current-year budget on file for this property' : ''}"><input type="checkbox" data-sumopt="${x.k}" ${so[x.k] ? 'checked' : ''} ${x.k === 'cy' && !S.bv.summary.cy ? 'disabled' : ''}> ${esc(x.t)}</label>`).join('')}</div>` : '';
  holder.innerHTML = S.bv.summary
    ? `${optBar}${summaryPanelHtml(String(b.property_code).toUpperCase() + (prop.name && prop.name.toUpperCase() !== String(b.property_code).toUpperCase() ? ` — ${prop.name}` : ''), S.bv.summary, { budgetId: b.id, cols: so })}
       <p class="muted" style="font-size:11.5px; margin:8px 0 0">Click a column header to rename it. Blue = the trailing-12 and growth over it; green = the last four months annualized and growth over that. ${S.bv.summary.t12 ? '' : 'No trailing-12 statement is linked to this budget, so only the budget column is filled.'}</p>`
    : '<p class="muted">No summary for this budget.</p>';
  ed.replaceWith(holder);
  // the legend row above the grid belongs to the grid view
  main.querySelectorAll('.legend').forEach((x) => { x.style.display = 'none'; });
  wireSummaryLabels(holder, b.id, (bv) => { S.bv = bv; render(); });
  holder.querySelectorAll('[data-sumopt]').forEach((cb) => cb.addEventListener('change', () => { setSumOpt(cb.dataset.sumopt, cb.checked); render(); }));
}

/* ---- the Summary tab (Troy 2026-11-12: "should look more like the 'Budgets' [list]. It should have all of
   the items we look at in the property level 'compare to' section, with conditional formatting based off of
   the budget guidance sheet. I do not want different panes, I just want different subtotals for each region
   that act as separators"). ONE table: the dashboard Budgets columns, then every compare-card subtotal for
   each property's latest budget of the year. A subtotal row closes each region (properties.market), and an
   all-properties total closes the table. Numbers come from GET /summary (`compareOf` in routes.ts: the same
   computeTieout as the compare card, always vs the T12 for annual budgets, UW Year 1 for acquisitions). ---- */
// a budget's workflow status (Troy 2026-12-01: "make the summary page include a status indicator"); keep in step with
// BUDGET_STATUSES in src/routes.ts. Set by hand only: nothing moves a budget along on its own.
// (Troy 2026-12-01: Pending revisions before Draft; In review renamed TS Review, its key kept so saved budgets keep it; RC Review after it)
const BUDGET_STATUSES = [['pending_revisions', 'Pending revisions'], ['draft', 'Draft'], ['in_review', 'TS Review'], ['rc_review', 'RC Review'], ['submitted', 'Submitted'], ['approved', 'Approved'], ['posted', 'Posted']];   // Posted: Troy 2026-12-08, dark green
const bstLabel = (v) => (BUDGET_STATUSES.find(([k]) => k === v) || [v, v || 'Draft'])[1];
const bstPill = (v) => `<span class="bst bst-${esc(v || 'draft')}">${esc(bstLabel(v || 'draft'))}</span>`;
// the pill as a picker: changes the budget's status in place
const bstPick = (id, v) => `<select class="bst bst-${esc(v || 'draft')}" data-bst="${id}" title="This budget's status: pick to change it">${BUDGET_STATUSES.map(([k, l]) => `<option value="${k}" ${k === (v || 'draft') ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
// a subtotal's status: how many of its budgets sit at each status, e.g. "3 Draft · 2 Approved"
const bstCounts = (props) => BUDGET_STATUSES.map(([k, l]) => [k, l, props.filter((p) => (p.status || 'draft') === k).length]).filter((x) => x[2])
  .map(([k, l, n]) => `<span class="bstn bst-${k}" title="${n} ${l.toLowerCase()}">${n}</span>`).join('');
async function loadSummary(year) {
  S.sum = { ...(S.sum || {}), loading: true, err: '' };
  try { S.sum = { data: await GET(`/summary${year ? `?year=${year}` : ''}`), loading: false, err: '' }; }
  catch (e) { S.sum = { data: null, loading: false, err: e.message }; }
  render();
}
/* the compare card's rows, in its order. `of` = a subtotal of other rows; `d` = income detail (shown when opened) */
// the heat map's good direction: these run green when bigger per unit; every other column (expenses, losses) when smaller
const HEAT_UP_GOOD = new Set(['1', 'ngpr', 'rental', '4', '5', 'oth', 'egi', 'egi4', 'noi', 'noix']);
const SUM_COLS = [
  { k: '1', h: 'GPR', t: 'Gross Potential Rent', d: true },
  // LTL, concessions, vacancy read as a share of GPR (Troy 2026-12-03: "show as % of GPR for LTL, Conc, Vacancy. For those,
  // map to the % compared to other properties"): the cell, the heat map and the sort all use the % of GPR
  { k: 'loss', h: 'LTL', t: 'Loss to Lease', d: true, gp: true },
  { k: 'ngpr', h: 'Net GPR', t: 'Net Gross Potential Rent', of: ['1', 'loss'], d: true },
  { k: '2', h: 'Conc.', t: 'Concessions', d: true, gp: true },
  // vacancy on its own (Riley / Troy 2026-12-04: tie to the Budget Worksheet's vacancy %, 5031 over GPR + HAP); the rest of
  // the rental loss (delinquency, prior-period collections, admin / other loss) beside it. The server's cat.vac / cat.dq
  { k: 'vac', h: 'Vacancy', t: 'Vacancy (5031)', d: true, gp: true },
  { k: 'dq', h: 'Delinq / loss', t: 'Delinquency, prior-period collections & other loss (the rest of the rental loss)', d: true, gp: true },
  { k: 'rental', h: 'Rental inc', t: 'Total Rental Income', of: ['1', 'loss', '2', 'vac', 'dq'] },
  /* RENT RAISE OVER THE YEAR (Riley 2026-12-04: "rent growth expectations per unit from January to December (I.e we need
     to raise rents by $30/unit at X site)"): the server's cat.rent, net GPR (in-place rent with HAP, after loss to lease)
     in the budget's first month (ref) and last (bud). `fig: 'step'`: the cell, heat and sort read (last − first) ÷ units,
     $ / unit / month, the same in every view. A bigger raise shades warm: more the site has to push rents to hit it.
     `span`: the gap to the group that takes full colour. Both lines (Troy 2026-12-04: "Rent should be top line ... You
     could honestly do it for both top line and net"): the top line, GPR (market rent with HAP, cat.rentMkt), then net. */
  { k: 'rentMkt', h: 'GPR raise', sub: '$/unit/mo', d: true, t: 'Top-line rent raise, January to December: GPR (market rent with HAP) per unit per month, the last budget month over the first', fig: 'step', span: 20, pair: 'rent', pairName: 'net GPR' },
  { k: 'rent', h: 'Net raise', sub: '$/unit/mo', d: true, t: 'Net rent raise, January to December: net GPR (in-place rent with HAP, after loss to lease) per unit per month, the last budget month over the first', fig: 'step', span: 20, pair: 'rentMkt', pairName: 'GPR' },
  { k: '4', h: 'Util inc', t: 'Utility Income', d: true },
  { k: '5', h: 'Other inc', t: 'Other Income', d: true },
  { k: 'oth', h: 'Other + util', t: 'Total Other + Utility Income', of: ['4', '5'] },
  { k: 'egi', h: 'Total inc', t: 'Total Income (EGI)', big: true },
  // TOTAL INCOME OVER THE T4 (Riley 2026-12-04: "add total income growth over T4 for the heat map"): the server's
  // cat.egi4, the budget's total income over the last four months annualized. `fig: 'growth'`: heat and sort read the
  // growth itself (a per-unit figure would only repeat Total inc), full colour 3 points off the group
  // A new acquisition's is a T3 (Troy 2026-12-07): its closing month is one of the last four, so it is left out (p.t4n)
  { k: 'egi4', h: 'Inc vs T4', t: 'Total income growth over the T4 (the last four months, annualized; a T3 at a new acquisition, its closing month left out)', refName: 'T4', fig: 'growth', span: 0.03 },
  /* condensed groups (Troy 2026-11-18: "Condense sections ... with an option to break out, such as for MGMT fee,
     Insurance, and RE tax into fixed admin w option to expand into those categories. Same w Maint line items"):
     a group column (`grp` = its own key) always shows; its members (`in`) show when the group is opened */
  { k: 'fixed', h: 'Fixed', t: 'Fixed: Insurance + Management Fee + RE & PP Taxes', of: ['6', '7', '8'], grp: 'fixed' },
  { k: '6', h: 'Insur.', t: 'Insurance', in: 'fixed' },
  { k: '7', h: 'Mgmt fee', t: 'Management Fee', in: 'fixed' },
  { k: '8', h: 'RE tax', t: 'RE & PP Taxes', in: 'fixed' },
  { k: '9', h: 'Admin', t: 'Admin & Acct' },
  { k: '10', h: 'Payroll', t: 'Payroll' },
  { k: '11', h: 'Mktg', t: 'Marketing' },
  { k: '12', h: 'Utilities', t: 'Utilities' },
  { k: 'maint', h: 'Maint', t: 'Maintenance: R&M + Rehab / Reserves', of: ['13', '14'], grp: 'maint' },
  { k: '13', h: 'R&M', t: 'R&M', in: 'maint' },
  { k: '14', h: 'Rehab', t: 'Rehab / Reserves', in: 'maint' },
  { k: 'toe', h: 'OpEx', t: 'Total OpEx', big: true },
  { k: 'noi', h: 'NOI', t: 'NOI', big: true },
  // NOI net of the fixed lines (Troy 2026-11-18; 2026-12-02: tie to the property summary box and the email, "no longer
  // includes insurance"): the server's cat.noix — the reference NOI, and the budget's NOI with the change in RE tax
  // (6116) and the fee (6112) taken out, so the growth is the box "NOI Growth Excluding RE Tax & MGMT FEE (T12)".
  // No guidance colour of its own.
  { k: 'noix', h: 'NOI x-Fix', t: 'NOI growth excluding RE Tax & MGMT FEE: the budget NOI with those two lines held at the T12, over the T12 NOI (the property summary box of the same name)', big: true },
];
/** a `fig` column's own figure from its { ref, bud }: the growth, or the step per unit (last month over first) */
function figOf(c, v, units) {
  if (!v) return null;
  if (c.fig === 'growth') return v.ref ? (v.bud - v.ref) / Math.abs(v.ref) : null;
  if (c.fig === 'step') return units ? (v.bud - v.ref) / units : null;
  return null;
}
/** a contra line's share of GPR on one side ('ref' | 'bud'): its size over GPR; null without GPR */
function gprShare(cat, c, side) {
  const v = sumVal(cat, c), g = cat && cat['1'];
  return v && g && g[side] ? Math.abs(v[side]) / g[side] : null;
}
function sumVal(cat, c) {
  if (!cat) return null;
  const parts = c.of || [c.k];
  if (!parts.some((p) => cat[p])) return null;
  return parts.reduce((a, p) => ({ ref: a.ref + ((cat[p] || {}).ref || 0), bud: a.bud + ((cat[p] || {}).bud || 0) }), { ref: 0, bud: 0 });
}
/* The 2027 guidance memo on one compare cell (Troy 2026-11-12: "If we are above rental income, it should be
   green, not red. Reverse is true for expenses... If there is not a direct category number, you should easily
   be able to derive one"). Income numbers are FLOORS, expense numbers CEILINGS (Settings -> Budget guidance):
     rental income, total income             at least the income %            (memo 2: 3.0-3.25% over Oct T12)
     GPR, net GPR, utility / other income    at least the income %            (derived: they make up income)
     loss to lease, concessions, vacancy     share of GPR no worse than T12   (derived: contra lines of rental income)
     mgmt fee                                no faster than this row's income (derived: the fee is a % of income)
     insurance                               at most $275/unit, as % over the T12 category (memo 3)
     RE taxes, payroll                       at most their own %              (memo 3)
     admin, marketing, utilities, R&M, rehab at most the expense %            (derived: total expense target)
     OpEx                                    at most the expense % AND at most income growth + 50 bps (memo 3 *)
     NOI                                     at least the NOI %               (memo 4)
   `v` = { ref, bud } for the cell, `r` = the row (its summed categories). Returns { ok, text } or null. */
function sumGuide(G, key, v, r) {
  if (!G || !v || !v.ref) return null;
  const P = (x) => `${+(x * 100).toFixed(2)}%`;
  const cat = (r && r.cat) || {};
  const gOf = (k) => (cat[k] && cat[k].ref ? (cat[k].bud - cat[k].ref) / Math.abs(cat[k].ref) : null);
  const g = (v.bud - v.ref) / Math.abs(v.ref);
  const floor = (t, why) => ({ ok: g >= t - GUIDE_EPS, text: `${P(t)} or better (${why})` });
  const ceil = (t, why) => ({ ok: g <= t + GUIDE_EPS, text: `${P(t)} or less (${why})` });
  // a group: green when every member meets its own guidance
  const grpCol = SUM_COLS.find((c) => c.grp === key);
  if (grpCol) {
    const parts = SUM_COLS.filter((c) => c.in === key).map((c) => ({ c, g: sumGuide(G, c.k, sumVal(cat, c), r) })).filter((x) => x.g);
    if (!parts.length) return null;
    const miss = parts.filter((x) => !x.g.ok);
    return { ok: !miss.length, text: miss.length ? `missed on ${miss.map((x) => x.c.t).join(', ')} (open the group to see each)` : `each of ${parts.map((x) => x.c.t).join(', ')} meets its own` };
  }
  switch (key) {
    case 'noi': return floor(G.noiPct, 'NOI over the October T12');
    case 'rental': return floor(G.incomePct, 'rental income over the October T12');
    case 'egi': return floor(G.incomePct, 'total income over the October T12');
    case '1': case 'ngpr': case '4': case '5': case 'oth': return floor(G.incomePct, 'derived from the income target');
    case 'loss': case '2': case 'vac': case 'dq': {
      const gp = cat['1'];
      if (!gp || !gp.ref || !gp.bud) return null;
      const sr = Math.abs(v.ref) / gp.ref, sb = Math.abs(v.bud) / gp.bud;
      return { ok: sb <= sr + GUIDE_EPS / 5, text: `${P(sb)} of GPR vs ${P(sr)} on the T12 (derived: no bigger share of GPR than the T12)` };
    }
    case '7': { const gi = gOf('egi'); return gi == null ? null : { ok: g <= gi + GUIDE_EPS, text: `${P(gi)} or less (derived: the fee should grow no faster than this income)` }; }
    case '6': {
      const c = r && r.ctx;
      if (!c || !c.r6 || !c.units) return null;
      const insD = c.insDollars != null ? c.insDollars : G.insurancePerUnit * c.units;
      const rate = c.units ? insD / c.units : G.insurancePerUnit;
      return ceil((insD + (c.r6 - (c.g6108 || 0))) / c.r6 - 1, `insurance at $${Math.round(rate * 100) / 100}/unit${rate > G.insurancePerUnit + 0.005 ? " (the site's UW rate)" : ''}`);
    }
    case '8': return ceil(G.reTaxPct, 'RE taxes, unless documented');
    case '10': return ceil(payrollCeil(G), 'payroll');
    case '9': case '11': case '12': case '13': case '14': return ceil(expenseCeil(G), 'derived from the total expense ceiling');
    case 'toe': {
      const gi = gOf('egi');
      const cap = gi == null ? expenseCeil(G) : Math.min(expenseCeil(G), gi + G.spreadMax);
      return ceil(cap, gi != null && cap < expenseCeil(G) ? `income grew ${P(gi)}, and expenses may run at most ${Math.round(G.spreadMax * 10000)} bps over it` : `total expenses; also at most ${Math.round(G.spreadMax * 10000)} bps over income growth`);
    }
    default: return null;
  }
}
/* PORTFOLIO SUBTOTALS (Troy 2026-11-19): inside its region, each ownership portfolio closes with its own subtotal. Minot 4
   leaves out WYND (it stands alone in the Minot region); TPND's commercial side (TPNDC) counts in Minot 4 when it has a
   budget of its own. A property in no portfolio (WYND, KC East) sits under the region subtotal only. */
const SUM_PORTFOLIOS = [
  { name: 'Minot 4', codes: ['clnd', 'spnd', 'tpnd', 'tpndc', 'tcnd'], note: 'CLND, SPND, TPND incl. commercial, TCND' },
  { name: 'Williston 2', codes: ['ecnd', 'bcnd'], note: 'ECND, BCND' },
  { name: 'Basin 2', codes: ['fhnd', 'phnd'], note: 'FHND, PHND' },
  { name: 'Bismarck 4', codes: ['cwnd', 'lhnd', 'nrnd', 'rrnd'], note: 'CWND, LHND, NRND, RRND' },
  { name: 'Jamestown 2', codes: ['drnd', 'mwnd'], note: 'DRND, MWND' },
];
/* SUMMARY SCREEN EMAIL (Troy 2026-12-03: "add an email export button for the screen"): the Summary table exactly as it
   shows (view, sort, open groups, income detail, heat map) as an unsent Outlook draft (.eml, X-Unsent: 1). Every cell's
   colours are read off the screen in the light theme and written inline as plain hex: Outlook reads neither CSS
   variables nor color-mix. Controls (status menus, carets) are left out. */
function summaryScreenEml(root, d) {
  const tbl = root.querySelector('table.sumtbl');
  if (!tbl) throw new Error('there is no summary table on the screen');
  const docEl = document.documentElement, prevTheme = docEl.getAttribute('data-theme');
  docEl.setAttribute('data-theme', 'light');
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 1;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    // any CSS colour → #rrggbb over white; null when fully transparent
    const hex = (css) => {
      if (!css || css === 'transparent') return null;
      cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = cx.getImageData(0, 0, 1, 1).data;
      if (!a) return null;
      const k = a / 255, m = (x) => Math.round(x * k + 255 * (1 - k));
      return '#' + [m(r), m(g), m(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
    };
    const txt = (n) => n.textContent.replace(/\s+/g, ' ').trim();
    const rows = [...tbl.rows].filter((tr) => getComputedStyle(tr).display !== 'none').map((tr) => {
      const trBg = hex(getComputedStyle(tr).backgroundColor);
      const cells = [...tr.cells].filter((c) => getComputedStyle(c).display !== 'none').map((c) => {
        const cs = getComputedStyle(c);
        const bg = hex(cs.backgroundColor) || trBg || '#ffffff';
        const col = hex(cs.color) || '#1d232b';
        const k = c.cloneNode(true);
        // a status menu reads as its status, on a line of its own
        k.querySelectorAll('select').forEach((x) => { const o = x.options[x.selectedIndex]; const dv = document.createElement('div'); dv.textContent = o ? o.text : ''; x.replaceWith(dv); });
        k.querySelectorAll('button, input, .bstcts, .sumcaret, .sumgrpbtn').forEach((x) => x.remove());
        // wrapper divs (a div holding divs) give way to what they hold, so the name stays the main line
        for (let w; (w = [...k.querySelectorAll('div')].find((x) => !x.parentElement.closest('div') && x.querySelector('div')));) w.replaceWith(...w.childNodes);
        // the lines under the figure (the $ / unit, units · city, T12 share): smaller, on their own lines
        const subs = [...k.querySelectorAll('div')].filter((x) => !x.parentElement.closest('div')).map((x) => { const t = txt(x); x.remove(); return t; }).filter(Boolean);
        const main = esc(txt(k));
        const span = c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '';
        const tag = c.tagName === 'TH' ? 'th' : 'td';
        const style = `padding:3px 6px; border:1px solid #e2e5ea; font-family:Arial,sans-serif; font-size:${tag === 'th' ? 10.5 : 12}px; font-weight:${Number(cs.fontWeight) >= 600 ? 700 : 400}; color:${col}; background:${bg}; text-align:${cs.textAlign === 'left' || cs.textAlign === 'start' ? 'left' : cs.textAlign === 'center' ? 'center' : 'right'}; vertical-align:top; white-space:nowrap;${tag === 'th' ? ' text-transform:uppercase;' : ''}`;
        return `<${tag}${span} style="${style}">${main || '&nbsp;'}${subs.map((s) => `<div style="font-size:10px; font-weight:400; color:${col}; opacity:.8">${esc(s)}</div>`).join('')}</${tag}>`;
      });
      return `<tr>${cells.join('')}</tr>`;
    });
    const region = (typeof REGIONS_UI !== 'undefined' && REGIONS_UI[S.region]) || 'North Dakota';
    const today = new Date();
    const dateTxt = today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const sortTh = S.sumSort && S.sumSort.k ? tbl.querySelector(S.sumSort.k === 'units' ? '[data-sumunits]' : `th[data-sumsort="${S.sumSort.k}"]`) : null;
    const sortTxt = sortTh ? ` Sorted by ${S.sumSort.k === 'units' ? 'unit count' : S.sumSort.k === 'code' ? 'property' : txt(sortTh).replace(/[▲▼▸▾]/g, '').trim()},${S.sumSort.dir === 'asc' ? 'lowest' : 'highest'} first${S.sumSortAll ? ', across every property' : ', within each region'}.` : '';
    const heatTxt = S.sumHeat ? ' Shading: each property against the rest of its region, green = better per unit (more income / NOI, less expense), amber to red = worse, darker the further off.' : '';
    const p = (t) => `<p style="font-family:Arial,sans-serif; font-size:13px; color:#1d232b; margin:0 0 8px">${t}</p>`;
    const body = `<html><head><meta charset="utf-8"></head><body>
${p(`Below is the ${esc(String(d.year))} budget summary for ${esc(region)} as of ${esc(dateTxt)}.`)}
${p(`<span style="color:#6b7480; font-size:11.5px">Each property's latest ${esc(String(d.year))} budget against its T12 (UW Year 1 for acquisitions). Green / red figures meet / miss the ${esc(String(d.year))} guidance.${esc(sortTxt)}${esc(heatTxt)}</span>`)}
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse">${rows.join('\n')}</table>
</body></html>`;
    const u8b64 = (s) => btoa(unescape(encodeURIComponent(s)));
    const subject = `${d.year} Budget Summary – ${region}`;
    const subjHdr = /^[\x20-\x7e]*$/.test(subject) ? subject : `=?UTF-8?B?${u8b64(subject)}?=`;
    const eml = ['X-Unsent: 1', `Subject: ${subjHdr}`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: base64', '',
      u8b64(body).replace(/.{76}(?=.)/g, '$&\r\n'), ''].join('\r\n');
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return { name: `${d.year} Budget Summary - ${region} - ${ymd}.eml`, eml };
  } finally {
    if (prevTheme == null) docEl.removeAttribute('data-theme'); else docEl.setAttribute('data-theme', prevTheme);
  }
}
function renderSummary(el) {
  if (!S.sum || (!S.sum.data && !S.sum.loading && !S.sum.err)) { loadSummary(S.dashYear); el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>'; return; }
  if (S.sum.loading && !S.sum.data) { el.innerHTML = '<div class="card"><p class="muted">Loading…</p></div>'; return; }
  if (S.sum.err) { el.innerHTML = `<div class="card"><p class="err">${esc(S.sum.err)}</p></div>`; return; }
  const d = S.sum.data, G = d.guidance || null;
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } return null; };
  // two views of the same budgets: the numbers, and the review checklist (Troy 2026-11-12, "Budget Review" workbook)
  if (!S.sumView) S.sumView = store('bt-sumview') || 'numbers';
  const viewSeg = `<span class="edseg"><button data-sumview="numbers" class="${S.sumView === 'numbers' ? 'on' : ''}" title="Every property's budget against the T12 / UW, with the guidance colours">Numbers</button><button data-sumview="review" class="${S.sumView === 'review' ? 'on' : ''}" title="The budget review checklist: each known pattern (January rebates, April accounting fee, November gift cards, bonuses each quarter, snow removal...) checked on every budget">Review</button></span>`;
  const wireView = () => el.querySelectorAll('[data-sumview]').forEach((b) => b.addEventListener('click', () => { S.sumView = b.dataset.sumview; store('bt-sumview', S.sumView); render(); }));
  if (S.sumView === 'review') { S.rvRerender = () => { renderReview(el, d, viewSeg); wireView(); }; S.rvRerender(); return; }
  if (!S.sumMode) S.sumMode = store('bt-summode') || 'pct';
  if (S.sumDetail == null) S.sumDetail = store('bt-sumdetail') === '1';
  // dollars are per unit per year, as subtext under each growth % (Troy 2026-11-23: "instead of the per property per year
  // showing here, just put it in subtext under the % increase for each category. Then we can remove those columns and
  // toggles completely"): the Income / OpEx / NOI / Δ NOI / Δ EGI columns and the $/unit/mo · /yr · Total $ toggle are gone.
  // collapsed subtotal rows (portfolio 'pf:<name>', region 'rg:<name>'): their property rows are hidden
  if (!S.sumShut) { try { S.sumShut = new Set(JSON.parse(store('bt-sumshut') || '[]')); } catch (e) { S.sumShut = new Set(); } }
  const mode = S.sumMode;
  if (!S.sumOpen) { try { S.sumOpen = new Set(JSON.parse(store('bt-sumopen') || '[]')); } catch (e) { S.sumOpen = new Set(); } }
  const cols = SUM_COLS.filter((c) => (S.sumDetail || !c.d) && (!c.in || S.sumOpen.has(c.in)));
  /* HEAT MAP AND SORTING (Troy 2026-12-03: "Heat map the summary page off of per unit number compared to rest of the
     region. Also, make it possible to sort the headers"). Heat: each property cell is tinted by its $ per unit against the
     rest of its region (the other properties' dollars over their units; the budget's, or the T12's in the T12 $ view),
     warmer the bigger it runs, cooler the smaller, full colour at 30% either way; a loss line compares its size. The
     guidance colour stays on the text. Sort: click a header to rank the properties inside each region by that column
     (highest first, again for lowest, a third time back to the usual order); the subtotals stay at the top. */
  if (S.sumHeat == null) S.sumHeat = store('bt-sumheat') === '1';
  if (S.sumSort === undefined) { try { S.sumSort = JSON.parse(store('bt-sumsort') || 'null'); } catch (e) { S.sumSort = null; } }
  // SORT ACROSS EVERY PROPERTY (Troy 2026-12-03: "sort across every property, not just within a region/portfolio"):
  // the default while sorted; "By region" keeps the ranking inside each region
  if (S.sumSortAll == null) S.sumSortAll = store('bt-sumsortall') !== '0';
  const pct = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(dp)}%`);
  // growth of the SIGNED reference, as on the compare card: a contra line whose loss grows reads +, like its card row
  const gr = (bud, ref) => (ref ? (bud - ref) / ref : null);
  // a dollar figure per unit per year. No units = no per-unit figure.
  const perU = (v, units) => (v == null || !units ? null : v / units);
  const $u = (v, units) => { const x = perU(v, units); return x == null ? '—' : money(x); };
  const unitTxt = '$ / unit / year';
  // regions in Troy's order (2026-11-16): Minot, Williston / Watford, Bismarck / Jamestown
  const regions = [...new Set(d.properties.map((p) => regionGroup(p.region)))].sort(regionSort);

  /* one row's figures: a property, or the sum of several */
  function rowData(props) {
    const has = props.filter((p) => p.cmp && p.cmp.hasRef);
    // a subtotal adds like with like: the T12-based (annual) budgets when there are any, else the UW-based ones
    const kind = has.some((p) => p.cmp.refKind === 'T12') ? 'T12' : 'UW';
    const inc = has.filter((p) => p.cmp.refKind === kind);
    const cat = {};
    for (const p of inc) for (const [k, v] of Object.entries(p.cmp.cat)) { cat[k] = cat[k] || { ref: 0, bud: 0 }; cat[k].ref += v.ref; cat[k].bud += v.bud; }
    const sumOf = (f, list = props) => list.reduce((a, p) => a + (f(p) || 0), 0);
    const cyHas = props.filter((p) => p.cyBudgetNoi != null && p.cmp);
    const cap = sumOf((p) => p.cmp && p.cmp.capital);
    return {
      kind, n: props.length, nRef: inc.length, cat: inc.length ? cat : null, props: inc,
      ctx: { units: sumOf((p) => p.units, inc), r6: (cat['6'] || {}).ref || 0, g6108: sumOf((p) => p.cmp.ins6108, inc),
        insDollars: G ? sumOf((p) => Math.max(G.insurancePerUnit, Number(p.cmp.uwInsurance) || 0) * (p.units || 0), inc) : null },
      income: sumOf((p) => p.cmp && p.cmp.income), expense: sumOf((p) => p.cmp && p.cmp.expense), noi: sumOf((p) => p.cmp && p.cmp.noi),
      noiVar: inc.length ? cat.noi.bud - cat.noi.ref : null, egiVar: inc.length ? cat.egi.bud - cat.egi.ref : null,
      overCy: cyHas.length ? gr(sumOf((p) => p.cmp.noi, cyHas), sumOf((p) => p.cyBudgetNoi, cyHas)) : null,
      coc: cap ? sumOf((p) => p.cmp && p.cmp.coc != null ? p.cmp.coc * p.cmp.capital : 0) / cap : null,
      units: sumOf((p) => p.units),
    };
  }
  const heatSide = mode === 'ref' ? 'ref' : 'bud';
  /* HEAT AND SORT READ ONE FIGURE (Troy 2026-12-03: "Why doesn't shading match the sort order?? Shading and the sort are
     both supposed to be tied to the per unit. It should not be all over the place in terms of colors when sorted"):
     `heatFig` is a property's figure for a column, its $ / unit / year (its share of GPR for LTL / concessions /
     vacancy), and both the sort and the shading read it. The shading measures it against ONE benchmark per column, the
     group the rows are ranked in (every property when sorted across all, else the region), self included, so a higher
     figure always shades further the same way and a sorted column runs as one gradient. */
  const heatFig = (c, p) => {
    if (!p || !p.cmp || !p.cmp.hasRef) return null;
    if (c.fig) return figOf(c, sumVal(p.cmp.cat, c), p.units);
    if (c.gp) return gprShare(p.cmp.cat, c, heatSide);
    const v = c.get ? c.get(p) : sumVal(p.cmp.cat, c);
    return v && p.units ? Math.abs(v[heatSide]) / p.units : null;
  };
  const heatAll = !!(S.sumSort && S.sumSort.k && S.sumSortAll);
  const benchMemo = new Map();
  // the group's figure: its dollars over its units (over its GPR on a share column)
  const groupFig = (c, list, key) => {
    const mk = `${c.k}|${key}`;
    if (benchMemo.has(mk)) return benchMemo.get(mk);
    let dol = 0, u = 0;
    const fs = { ref: 0, bud: 0 };
    for (const q of list || []) {
      if (!q.cmp || !q.cmp.hasRef || !q.units) continue;
      const vq = c.get ? c.get(q) : sumVal(q.cmp.cat, c);
      if (!vq) continue;
      if (c.fig) { fs.ref += vq.ref; fs.bud += vq.bud; u += q.units; continue; }
      const base = c.gp ? (q.cmp.cat['1'] || {})[heatSide] : q.units;
      if (!base) continue;
      dol += Math.abs(vq[heatSide]); u += base;
    }
    const out = c.fig ? figOf(c, fs, u) : u ? dol / u : null;
    benchMemo.set(mk, out);
    return out;
  };
  const gpP = (x, dp = 2) => (x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(dp)}%`);
  const sgn$ = (x) => (x == null || !Number.isFinite(x) ? '—' : `${x < -0.5 ? '−' : x >= 0.5 ? '+' : ''}$${money(Math.abs(x))}`);
  function heatOf(c, v, units, self, peers) {
    if (!S.sumHeat || !self || !units) return null;
    // EVERY TILE SHADED (Troy 2026-12-03: "The heat map is supposed to be tied to the per unit number. Everything should
    // be shaded"): no plain band
    const scope = heatAll ? `all ${d.properties.length} properties` : regionGroup(self.region);
    const avg = groupFig(c, heatAll ? d.properties : peers, heatAll ? '*' : scope);
    const pu = heatFig(c, self);
    if (avg == null || pu == null) return null;
    // a `span` column measures the gap itself (points of growth, $ of raise): `span` off the group is full colour
    const dev = c.span ? ((pu - avg) / c.span) * 0.3 : avg ? (pu - avg) / avg : 0;
    // GOOD / BAD SCALE (Troy 2026-12-03: "more varied and more vivid", "No green either", "use dark colors and invert the
    // text color to light"): better than the region (more income / NOI per unit, less expense or loss per unit) runs
    // light → dark green, worse runs amber → orange → deep red; from 15% off the fill is dark and the text turns white
    const good = HEAT_UP_GOOD.has(c.k) ? dev >= 0 : dev <= 0;
    const t = Math.min(1, Math.abs(dev) / 0.3);
    const ramp = good ? ['--heat-g1', '--heat-g2', '--heat-g3'] : ['--heat-b1', '--heat-b2', '--heat-b3'];
    const seg = t < 0.5 ? 0 : 1, f = Math.round((t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5) * 100);
    const hue = `color-mix(in oklab, var(${ramp[seg + 1]}) ${f}%, var(${ramp[seg]}))`;
    const a = Math.min(100, Math.round(45 + t * 180));
    return { style: `background: color-mix(in srgb, ${hue} ${a}%, var(--panel))`, cls: t >= 0.5 ? 'hot' : 'warm',
      tip: ` · heat: ${c.fig === 'growth' ? `${pct(pu)} vs ${pct(avg)}` : c.fig === 'step' ? `${sgn$(pu)} / unit / mo vs ${sgn$(avg)}` : c.gp ? `${gpP(pu)} of GPR vs ${gpP(avg)}` : `${money(pu)} / unit vs ${money(avg)}`} for ${scope} (${c.fig === 'growth' ? `${pu - avg > 0 ? '+' : ''}${((pu - avg) * 100).toFixed(1)} pts` : c.fig === 'step' ? `${sgn$(pu - avg)}` : `${dev > 0 ? '+' : ''}${(dev * 100).toFixed(1)}%${heatSide === 'ref' ? ', T12' : ', budget'}`}, ${c.fig === 'step' ? (good ? 'less to raise' : 'more to raise') : good ? 'better' : 'worse'})` };
  }
  function cmpCells(r, useGuide, self, peers) {
    return cols.map((c, i) => {
      const v = sumVal(r.cat, c);
      if (!v) return `<td class="${i === 0 ? 'cmp1' : ''} muted">—</td>`;
      const ht = heatOf(c, v, r.ctx.units, self, peers);
      const g = gr(v.bud, v.ref);
      const rg = useGuide ? sumGuide(G, c.k, v, r) : null;
      const inn = rg ? rg.ok : null;
      const cu = r.ctx.units;
      // the growth %, with the budget's $ per unit per year under it
      if (c.fig === 'step') {
        // the rent raise: $ / unit / month, last budget month over the first, in every view; the months' rents under it
        const sm = (self && self.cmp && self.cmp.startMonth) || 1;
        const m0 = MONTHS[sm - 1], m1 = MONTHS[(sm + 10) % 12];
        const st = figOf(c, v, cu), mk = c.pair ? r.cat[c.pair] : null;
        const tip = `${c.t}: ${m0} ${cu ? `$${money(v.ref / cu)}` : '—'} → ${m1} ${cu ? `$${money(v.bud / cu)}` : '—'} / unit / mo, ${sgn$(st)} (${pct(gr(v.bud, v.ref))}) on ${xsNum(cu)} units${mk && cu ? ` · ${c.pairName} ${m0} $${money(mk.ref / cu)} → ${m1} $${money(mk.bud / cu)} (${sgn$((mk.bud - mk.ref) / cu)})` : ''}`;
        return `<td class="${i === 0 ? 'cmp1' : ''} ${ht && ht.cls ? ht.cls : ''}"${ht && ht.style ? ` style="${ht.style}"` : ''} title="${esc(tip + (ht ? ht.tip : ''))}">${sgn$(st)}${cu ? `<div class="sumsub">${money(v.ref / cu)} → ${money(v.bud / cu)}</div>` : ''}</td>`;
      }
      const sb = c.gp ? gprShare(r.cat, c, 'bud') : null, sr = c.gp ? gprShare(r.cat, c, 'ref') : null;
      // the T4 column: a new acquisition's is a T3; a subtotal holding both says so
      const t4ns = c.k === 'egi4' ? [...new Set((self ? [self] : r.props || []).map((q) => q.t4n || 4))] : [];
      const refNm = c.k === 'egi4' ? (t4ns.length > 1 ? 'T4 / T3' : `T${t4ns[0] || 4}`) : c.refName;
      const refName = refNm || (r.kind === 'T12' ? 'T12' : 'UW');
      const shown = c.gp
        // a share of GPR: the budget's, the reference's under it; Δ $ = the change in points
        ? (mode === 'pct' ? `${gpP(sb)}<div class="sumsub">${refName} ${gpP(sr)}</div>` : mode === 'dlr' ? (sb == null || sr == null ? '—' : `${sb - sr > 0 ? '+' : ''}${((sb - sr) * 100).toFixed(2)} pts`) : mode === 'bud' ? gpP(sb) : gpP(sr))
        : mode === 'pct' ? `${pct(g)}${cu ? `<div class="sumsub">${refNm ? `${refNm} ${$u(v.ref, cu)}` : $u(v.bud, cu)}</div>` : ''}` : mode === 'dlr' ? $u(v.bud - v.ref, cu) : mode === 'bud' ? $u(v.bud, cu) : $u(v.ref, cu);
      const pu = (cu ? ` (${unitTxt}: ${$u(v.ref, cu)} → ${$u(v.bud, cu)} on ${xsNum(cu)} units)` : '') + (c.gp ? ` · % of GPR: ${refName} ${gpP(sr)} → budget ${gpP(sb)}` : '');
      const tip = `${c.t}: ${refNm || (r.kind === 'T12' ? 'T12' : 'UW Y1')} ${money(v.ref)} → budget ${money(v.bud)} (Δ ${money(v.bud - v.ref)}, ${pct(g)})${pu}${rg ? ` · guidance: ${rg.text}, ${inn ? 'met' : 'missed'}` : ''}`;
      return `<td class="${i === 0 ? 'cmp1' : ''} ${c.big ? 'big' : ''} ${c.grp ? 'sgrp' : ''} ${c.in ? 'sin' : ''} ${inn == null ? '' : inn ? 'gin' : 'gout'} ${ht && ht.cls ? ht.cls : ''}"${ht && ht.style ? ` style="${ht.style}"` : ''} title="${esc(tip + (ht ? ht.tip : ''))}">${shown}</td>`;
    }).join('');
  }
  // special projects: the budget's dollars in every view; the T12's posted SP on hover
  const SP_HEAT = { k: 'sp', get: (q) => (q.cmp && q.cmp.sp != null ? { ref: q.cmp.spRef || 0, bud: q.cmp.sp } : null) };
  const spCell = (sp, spRef, units, self, peers) => {
    if (sp == null) return '<td class="muted">—</td>';
    const ht = self ? heatOf(SP_HEAT, { ref: spRef || 0, bud: sp }, units, self, peers) : null;
    return `<td class="${ht ? ht.cls : ''}"${ht ? ` style="${ht.style}"` : ''} title="${esc(`Special projects (7321-7499) budgeted: ${money(sp)}${spRef != null ? `; the T12 posted ${money(spRef)}` : ''}. Cash flow and cash-on-cash are before SP.${ht ? ht.tip : ''}`)}">${sp ? $u(sp, units) : '<span class="muted">$0</span>'}</td>`;
  };
  // NOI vs the FY budget: the calendar year before the budget's (Troy 2026-11-19), not a budget over the T12 window
  const fyYear = d.year - 1;
  const cyCell = (v, src) => {
    if (v == null) return '<td class="muted">—</td>';
    const notFy = src && src.isFy === false;
    const what = src ? `${src.label}${src.period ? ` (${src.period})` : ''}${src.months && src.months < 12 ? `, annualized from ${src.months} months` : ''}: NOI ${money(src.noi)}` : `the ${fyYear} budget`;
    const tip = `${v < -GUIDE_EPS ? `Below the ${fyYear} budget NOI (the memo: budgets set lower than the ${fyYear} budget are unlikely to be approved)` : `NOI at or above the ${fyYear} budget`} · vs ${what}${notFy ? ` · no FY ${fyYear} (Jan–Dec) budget statement on file for this property, so this is its linked budget's own window` : ''}`;
    return `<td class="${v < -GUIDE_EPS ? 'gout' : 'gin'}" title="${esc(tip)}">${pct(v)}${notFy ? ' <span class="sch-stale">⚠</span>' : ''}</td>`;
  };
  const guideCell = (r) => {
    if (r.kind !== 'T12' || !r.cat) return '<td class="muted">—</td>';
    const gi = gr(r.cat.egi.bud, r.cat.egi.ref), ge = gr(r.cat.toe.bud, r.cat.toe.ref), gn = gr(r.cat.noi.bud, r.cat.noi.ref);
    const low = gn != null && G && gn < G.noiPct - 1e-9;
    return `<td class="gdash ${gn != null && gn < 0 ? 'gbad' : low ? 'gchk' : 'gok'} l"><b>NOI ${pct(gn)}</b><div class="muted" style="font-size:10.5px">inc ${pct(gi)} · exp ${pct(ge)}${r.n > 1 && r.nRef < r.n ? ` · ${r.nRef} of ${r.n}` : ''}</div></td>`;
  };
  function propRow(p, peers) {
    const r = rowData([p]), c = p.cmp || {};
    const sm = c.startMonth > 1 ? `${MONTHS[c.startMonth - 1]}-${String(d.year).slice(2)} – ${MONTHS[(c.startMonth + 10) % 12]}-${String(d.year + 1).slice(2)}` : String(d.year);
    const ov = c.overrides || 0;
    const annual = p.type === 'annual';
    return `<tr class="click" data-sumopen="${p.id}">
      <td class="l stick sumprop" title="Open the budget · ${esc(sm)} ${annual ? 'annual' : 'acquisition (UW Y1)'} · ${ov ? `${ov} override${ov === 1 ? '' : 's'}` : 'no overrides'}${c.savePoints ? ` · ${c.savePoints} save pt${c.savePoints === 1 ? '' : 's'}` : ''}"><div class="sumpropin">${bstPick(p.id, p.status)}<div><b class="plink">${esc(p.code)}</b> · <span class="plink">${esc(p.name || '')}</span>${p.stale && !FINAL_STATUSES.includes(p.status) ? ' <span class="sch-stale" title="Calculated on older formulas: recalc it">⚠</span>' : ''}<div class="muted" style="font-size:10.5px">${p.units ? `${xsNum(p.units)} units` : ''}${p.region ? ` · ${esc(p.region)}` : ''}${annual ? '' : ' · acquisition'}</div></div></div></td>
      ${annual && c.guide && c.guide.kind === 'uw' ? guideDashCell(c.guide).replace('class="gdash', 'class="l gdash') : annual ? guideCell(r) : '<td class="muted">—</td>'}
      ${cmpCells(r, annual && r.kind === 'T12', p, peers)}
      ${spCell(c.sp, c.spRef, r.units, p, peers)}
      ${cyCell(r.overCy, p.cyBudgetNoi != null ? { label: p.cyBudgetLabel, period: p.cyBudgetPeriod, months: p.cyBudgetMonths, noi: p.cyBudgetNoi, isFy: p.cyBudgetIsFy } : null)}
      <td>${c.coc != null && c.capital ? `${(c.coc * 100).toFixed(1)}%<div class="muted" style="font-size:10.5px">on ${money(c.capital)}</div>` : '—'}</td>
      <td class="muted">${p.updatedAt ? new Date(p.updatedAt).toLocaleDateString() : ''}</td></tr>`;
  }
  // a subtotal row; `key` makes it collapsible (click: hide / show the rows it adds up)
  function subRow(label, props, cls, key, note) {
    const r = rowData(props);
    const shut = key ? S.sumShut.has(key) : false;
    const caret = key ? `<span class="sumcaret">${shut ? '▸' : '▾'}</span> ` : '';
    return `<tr class="${cls}${key ? ' sumfold' : ''}"${key ? ` data-sumshut="${esc(key)}" title="${shut ? 'Show' : 'Hide'} the ${props.length} propert${props.length === 1 ? 'y' : 'ies'} in this subtotal"` : ''}>
      <td class="l stick">${caret}${esc(label)} <span class="muted" style="font-weight:400">· ${props.length} budget${props.length === 1 ? '' : 's'}${note ? ` · ${esc(note)}` : ''}</span><div class="muted" style="font-size:10.5px; font-weight:400">${xsNum(r.units)} units${r.cat && r.nRef < r.n ? ` · compare: ${r.nRef} of ${r.n} (${r.kind === 'T12' ? 'T12-based' : 'UW-based'})` : ''} <span class="bstcts">${bstCounts(props)}</span></div></td>
      ${guideCell(r)}
      ${cmpCells(r, r.kind === 'T12')}
      ${spCell(props.reduce((a, p) => a + ((p.cmp && p.cmp.sp) || 0), 0), props.some((p) => p.cmp && p.cmp.spRef != null) ? props.reduce((a, p) => a + ((p.cmp && p.cmp.spRef) || 0), 0) : null, r.units)}
      ${cyCell(r.overCy)}
      <td>${r.coc != null ? `${(r.coc * 100).toFixed(1)}%` : '—'}</td><td></td></tr>`;
  }
  const portOf = (code) => SUM_PORTFOLIOS.find((x) => x.codes.includes(String(code || '').toLowerCase()));
  // the figure a header sorts on: the heat map's (the $ per unit; % of GPR for LTL / concessions / vacancy)
  const sortVal = (p, key) => {
    const r = rowData([p]), c0 = p.cmp || {};
    if (key === 'code') return String(p.code);
    if (key === 'units') return p.units || null;   // the unit count (Troy 2026-12-03: "Add in a sort by unit count as well")
    if (key === 'upd') return p.updatedAt ? Date.parse(p.updatedAt) : null;
    if (key === 'guide') return r.cat && r.cat.noi ? gr(r.cat.noi.bud, r.cat.noi.ref) : null;
    if (key === 'sp') return c0.sp == null ? null : heatFig(SP_HEAT, p);
    if (key === 'cy') return r.overCy;
    if (key === 'coc') return c0.coc != null && c0.capital ? c0.coc : null;
    // the heat map's own figure, `heatFig` (Troy 2026-12-03: "It is sorting by %, not the $ amount"; "And thus why that
    // is what it should sort by"), in every view
    const col = SUM_COLS.find((x) => x.k === key);
    return col ? heatFig(col, p) : null;
  };
  const sortOn = S.sumSort && S.sumSort.k ? S.sumSort : null;
  const sorted = (list) => {
    if (!sortOn) return list;
    const dir = sortOn.dir === 'asc' ? 1 : -1;
    const vals = new Map(list.map((p) => [p, sortVal(p, sortOn.k)]));
    return [...list].sort((a, b) => {
      const x = vals.get(a), y = vals.get(b);
      if (x == null || (typeof x === 'number' && !Number.isFinite(x))) return y == null ? 0 : 1;   // blanks last
      if (y == null || (typeof y === 'number' && !Number.isFinite(y))) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
    });
  };
  // across every property: the grand total on top, then one ranked list (each row's heat still reads its own region)
  const regionProps = new Map(regions.map((rg) => [rg, d.properties.filter((p) => regionGroup(p.region) === rg)]));
  const allRows = () => sorted(d.properties).map((p) => propRow(p, regionProps.get(regionGroup(p.region)))).join('');
  const bodyRows = sortOn && S.sumSortAll ? allRows() : regions.map((rg) => {
    const props = d.properties.filter((p) => regionGroup(p.region) === rg).sort((a, b) => a.code.localeCompare(b.code));
    const rgKey = `rg:${rg}`;
    const row = (p) => propRow(p, props);
    // subtotals head their rows (Troy 2026-11-19: "Move subtotal rows on summary page to the top"): the region subtotal,
    // then each portfolio's subtotal over its properties, then the properties in no portfolio
    let html = subRow(`${rg} subtotal`, props, 'sub', rgKey);
    if (!S.sumShut.has(rgKey)) {
      if (sortOn) {
        // sorted: the portfolio subtotals stay on top, then every property in the region in the sort's order
        for (const pf of SUM_PORTFOLIOS) {
          const ps = props.filter((p) => pf.codes.includes(String(p.code).toLowerCase()));
          if (ps.length) html += subRow(pf.name, ps, 'sub psub', null, pf.note);
        }
        html += sorted(props).map(row).join('');
        return html;
      }
      for (const pf of SUM_PORTFOLIOS) {
        const ps = props.filter((p) => pf.codes.includes(String(p.code).toLowerCase()));
        if (!ps.length) continue;
        const k = `pf:${pf.name}`;
        html += subRow(pf.name, ps, 'sub psub', k, pf.note);
        if (!S.sumShut.has(k)) html += ps.map(row).join('');
      }
      html += props.filter((p) => !portOf(p.code)).map(row).join('');
    }
    return html;
  }).join('');
  // a sortable header: the arrow shows the column the rows are sorted on
  const sortArrow = (k) => (sortOn && sortOn.k === k ? (sortOn.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const sortAttr = (k) => ` data-sumsort="${esc(k)}"`;
  const body = (regions.length > 1 || (sortOn && S.sumSortAll) ? subRow('All properties', d.properties, 'grand') : '') + bodyRows;
  const foldKeys = [...regions.map((rg) => `rg:${rg}`), ...SUM_PORTFOLIOS.filter((pf) => d.properties.some((p) => pf.codes.includes(String(p.code).toLowerCase()))).map((pf) => `pf:${pf.name}`)];
  const anyShut = foldKeys.some((k) => S.sumShut.has(k));
  const modeBtn = (m, label, tip) => `<button data-summode="${m}" class="${mode === m ? 'on' : ''}" title="${esc(tip)}">${label}</button>`;
  const pp = (v) => `${+(v * 100).toFixed(2)}%`;
  const gTxt = G ? `income lines ${pp(G.incomePct)} or better; NOI ${pp(G.noiPct)} or better and not below the current-year budget; expense categories ${pp(expenseCeil(G))} or less, RE taxes ${pp(G.reTaxPct)} or less, payroll ${pp(payrollCeil(G))} or less, insurance $${G.insurancePerUnit}/unit or less; OpEx ${pp(expenseCeil(G))} or less and no more than ${Math.round(G.spreadMax * 10000)} bps over income growth; loss to lease, concessions and vacancy no bigger a share of GPR than the T12; the fee no faster than income` : '';
  const modeName = { pct: 'growth', dlr: 'Δ $', bud: 'budget $', ref: 'T12 / UW $' }[mode];
  el.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; flex-wrap:wrap">
        <h2 style="margin:0">Summary <span class="badge">${d.properties.length} budgets</span></h2>
        <div class="row" style="align-items:center; gap:8px; flex-wrap:wrap">
          ${viewSeg}
          <span class="edseg">${modeBtn('pct', 'Δ %', 'Growth of each subtotal over the T12 (UW Year 1 for acquisitions)')}${modeBtn('dlr', 'Δ $', 'Budget minus the T12 / UW, in dollars')}${modeBtn('bud', 'Budget $', 'The budget subtotal')}${modeBtn('ref', 'T12 $', 'The T12 (UW Year 1 for acquisitions) subtotal')}</span>
          <button class="btn sub sm" id="sum-fold" title="Collapse every region and portfolio to its subtotal, or open them all">${anyShut ? '▾ Expand all' : '▸ Subtotals only'}</button>
          <button class="btn sub sm ${S.sumHeat ? 'on' : ''}" id="sum-heat" title="Tint each property's cells by its $ per unit against the rest of its region: warmer = bigger per unit, cooler = smaller">${S.sumHeat ? '▣ Heat map on' : '▢ Heat map'}</button>
          ${sortOn ? `<span class="edseg"><button data-sumall="1" class="${S.sumSortAll ? 'on' : ''}" title="Rank every property in one list">All properties</button><button data-sumall="0" class="${S.sumSortAll ? '' : 'on'}" title="Rank the properties inside each region, under its subtotals">By region</button></span><button class="btn sub sm" id="sum-unsort" title="Back to the usual order (portfolios with their properties)">✕ Sort</button>` : ''}
          <button class="btn sub sm" id="sum-detail" title="Show or hide GPR, loss to lease, concessions, vacancy, the rent raises, utility and other income">${S.sumDetail ? '▾ Hide' : '▸ Show'} income detail</button>
          <label class="muted" style="font-size:12px">Budget year</label><select id="sum-year">${[...new Set([d.year, ...d.years])].sort((a, b) => b - a).map((y) => `<option value="${y}" ${y === d.year ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <button class="btn sub sm" id="sum-refresh" title="Reload from the budgets as they stand now">↻ Refresh</button>
          ${d.properties.length ? `<button class="btn sub sm" id="sum-email" title="An Outlook draft with this table as it shows now: the view, sort, open groups and heat map">✉ Email</button>` : ''}
        </div>
      </div>
      ${d.properties.length ? `<div class="sumwrap"><table class="sumtbl${S.sumHeat ? ' heat' : ''}">
        <tr class="grp"><th class="l stick"></th><th></th><th class="cmp1 c" colspan="${cols.length}">Compare to T12 <span style="text-transform:none; font-weight:400">(acquisitions: UW Year 1) · ${modeName}${mode === 'pct' ? `, ${unitTxt} under each %` : `, ${unitTxt}`}</span></th><th colspan="4"></th></tr>
        <tr class="sumsorts"><th class="l stick"${sortAttr('code')} title="Sort by property">Property${sortArrow('code')} <span class="sumunits" data-sumunits title="Sort by unit count">· Units${sortArrow('units')}</span></th><th class="l"${sortAttr('guide')} title="Exec-team guidance: growth over the T12 · click to sort on NOI growth">Guidance${sortArrow('guide')}</th>
          ${cols.map((c, i) => c.grp
            ? `<th class="${i === 0 ? 'cmp1' : ''} sgrp sgrph"${sortAttr(c.k)} title="${esc(c.t)} · click to sort · ${S.sumOpen.has(c.grp) ? '▾ condenses' : '▸ breaks out'} the group"><span class="sumgrpbtn" data-sumgrp="${c.grp}">${S.sumOpen.has(c.grp) ? '▾' : '▸'}</span> ${esc(c.h)}${sortArrow(c.k)}</th>`
            : `<th class="${i === 0 ? 'cmp1' : ''} ${c.in ? 'sin' : ''}"${sortAttr(c.k)} title="${esc(c.t)}${c.gp ? ' as a share of GPR' : ''} · click to sort">${esc(c.h)}${sortArrow(c.k)}${c.gp ? '<div class="sumsub">% of GPR</div>' : c.sub ? `<div class="sumsub">${esc(c.sub)}</div>` : ''}</th>`).join('')}
          <th${sortAttr('sp')} title="Special projects budgeted (7321-7499), $ per unit per year; hover for the totals and the T12's posted SP · click to sort">SP ${'$'}${sortArrow('sp')}</th>
          <th${sortAttr('cy')} title="NOI over the FY ${fyYear} budget (Jan–Dec ${fyYear}; the guidance: never below it). Hover a cell for the budget it reads · click to sort">NOI vs ${fyYear} bud${sortArrow('cy')}</th><th${sortAttr('coc')} title="Cash on cash · click to sort">CoC${sortArrow('coc')}</th><th class="l"${sortAttr('upd')} title="Click to sort">Updated${sortArrow('upd')}</th></tr>
        ${body}
      </table></div>
      <p class="muted" style="font-size:11.5px; margin:8px 0 0">Each property's latest ${d.year} budget. The compare columns are the compare card's subtotals with the same math, always against the trailing-12 for annual budgets (the guidance is growth over the T12, whatever a budget's own compare card is set to) and against UW Year 1 for acquisitions. <span class="gin-key">Green</span> = meets the 2027 guidance memo, <span class="gout-key">red</span> = misses it${gTxt ? `: ${esc(gTxt)}` : ''}. Hover a cell for the exact target and why. The colours stay on in every view. Inc vs T4 = total income over the last four months annualized (the last three at a new acquisition, whose closing month is one of the four: a T3). GPR raise / Net raise (with income detail) = GPR (market rent with HAP) / net GPR (after loss to lease) per unit per month, December over January, the same in every view; the heat map reads the growth and the raise themselves, a bigger raise shading warm. Numbers typed in a budget's own target boxes are not used here. Under each growth % is the budget's dollars per unit per year (a subtotal's dollars over its units); hover a cell for the T12 / UW and budget totals.${S.sumDetail ? ' In the income detail, loss to lease, concessions and vacancy read as a share of GPR: the budget’s, with the T12 / UW share under it (Δ $: the change in points); the heat map and the sort compare that share.' : ''} Each portfolio (Minot 4, Williston 2, Basin 2, Bismarck 4, Jamestown 2) and each region opens with a subtotal (above its properties) that adds its properties' dollars, its growth on those sums; click a subtotal to collapse or open it. NOI vs ${fyYear} budget reads each property's FY ${fyYear} budget statement (Jan–Dec). Click a property to open it. Click a header to sort every property by the figure the heat map reads: its $ / unit / year (the budget’s; the T12’s in the T12 $ view), % of GPR for loss to lease, concessions and vacancy; By region ranks them inside each region.${S.sumHeat ? ` Heat map: each property's $ per unit (${mode === 'ref' ? 'the T12' : 'the budget'}; % of GPR for loss to lease, concessions and vacancy) against ${S.sumSort && S.sumSort.k && S.sumSortAll ? 'all the properties together (sorted across every property)' : 'its region together'}, the same figure the sort reads, <span class="heat-g-key">green</span> = better than that benchmark (more income / NOI, less expense per unit), <span class="heat-b-key">amber → orange → red</span> = worse, darker the further off (deepest at 30%), every property tile shaded; in the heat map the cell text is plain, the guidance stays in the tooltip, the subtotals and the Guidance column; hover a cell for both figures.` : ''}</p>`
      : `<p class="muted">No ${d.year} budgets yet.</p>`}
    </div>`;
  el.querySelector('#sum-year').addEventListener('change', (e) => loadSummary(Number(e.target.value)));
  el.querySelector('#sum-refresh').addEventListener('click', () => loadSummary(d.year));
  el.querySelector('#sum-detail').addEventListener('click', () => { S.sumDetail = !S.sumDetail; store('bt-sumdetail', S.sumDetail ? '1' : '0'); render(); });
  { const em = el.querySelector('#sum-email'); if (em) em.addEventListener('click', () => {
    try {
      const { name, eml } = summaryScreenEml(el, d);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([eml], { type: 'message/rfc822' })); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { alert('Could not build the email: ' + e.message); }
  }); }
  el.querySelector('#sum-heat').addEventListener('click', () => { S.sumHeat = !S.sumHeat; store('bt-sumheat', S.sumHeat ? '1' : '0'); render(); });
  const saveSort = () => { store('bt-sumsort', JSON.stringify(S.sumSort)); render(); };
  const un = el.querySelector('#sum-unsort'); if (un) un.addEventListener('click', () => { S.sumSort = null; saveSort(); });
  el.querySelectorAll('[data-sumall]').forEach((b) => b.addEventListener('click', () => { S.sumSortAll = b.dataset.sumall === '1'; store('bt-sumsortall', S.sumSortAll ? '1' : '0'); render(); }));
  { const us = el.querySelector('[data-sumunits]'); if (us) us.addEventListener('click', (ev) => {
    ev.stopPropagation();   // the Property header around it sorts by code
    const cur = S.sumSort && S.sumSort.k === 'units' ? S.sumSort.dir : null;
    S.sumSort = !cur ? { k: 'units', dir: 'desc' } : cur === 'desc' ? { k: 'units', dir: 'asc' } : null;
    saveSort();
  }); }
  el.querySelectorAll('th[data-sumsort]').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.sumsort, first = k === 'code' ? 'asc' : 'desc', second = first === 'asc' ? 'desc' : 'asc';
    const cur = S.sumSort && S.sumSort.k === k ? S.sumSort.dir : null;
    S.sumSort = !cur ? { k, dir: first } : cur === first ? { k, dir: second } : null;
    saveSort();
  }));
  el.querySelectorAll('[data-sumgrp]').forEach((th) => th.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const g = th.dataset.sumgrp;
    if (S.sumOpen.has(g)) S.sumOpen.delete(g); else S.sumOpen.add(g);
    store('bt-sumopen', JSON.stringify([...S.sumOpen])); render();
  }));
  el.querySelectorAll('[data-summode]').forEach((b) => b.addEventListener('click', () => { S.sumMode = b.dataset.summode; store('bt-summode', S.sumMode); render(); }));
  const saveShut = () => { store('bt-sumshut', JSON.stringify([...S.sumShut])); render(); };
  el.querySelectorAll('[data-sumshut]').forEach((tr) => tr.addEventListener('click', () => {
    const k = tr.dataset.sumshut;
    if (S.sumShut.has(k)) S.sumShut.delete(k); else S.sumShut.add(k);
    saveShut();
  }));
  const foldBtn = el.querySelector('#sum-fold');
  if (foldBtn) foldBtn.addEventListener('click', () => {
    // subtotals only = every portfolio folded (regions stay open, so the portfolio and region subtotals all show)
    S.sumShut = S.sumShut.size ? new Set() : new Set(foldKeys.filter((k) => k.startsWith('pf:')));
    saveShut();
  });
  el.querySelectorAll('[data-sumopen]').forEach((tr) => tr.addEventListener('click', async () => { await openBudget(Number(tr.dataset.sumopen)); }));
  // the status pill: pick a status without opening the budget
  el.querySelectorAll('select[data-bst]').forEach((s) => {
    s.addEventListener('click', (e) => e.stopPropagation());
    s.addEventListener('change', async (e) => {
      e.stopPropagation();
      const p = d.properties.find((x) => String(x.id) === s.dataset.bst);
      try {
        await PUT(`/budgets/${s.dataset.bst}`, { status: s.value });
        if (p) { p.status = s.value; p.updatedAt = new Date().toISOString(); }
        // the Budgets tab reads S.state (Troy 2026-12-08: "Why arent status chips carrying over to Budgets Tab?")
        const sb = S.state && (S.state.budgets || []).find((x) => String(x.id) === s.dataset.bst);
        if (sb) sb.status = s.value;
        toastMsg(`${p ? String(p.code).toUpperCase() : 'Budget'}: ${bstLabel(s.value)}`);
      } catch (err) { alert(err.message); }
      render();
    });
  });
  wireView();
}

/* ---- the Review view (Troy 2026-11-12, the "Budget Review" workbook: "I would like the premise to be incorporated.
   Maybe add it as a different view"): one row per checklist rule, one column per property (grouped by region, like
   the workbook's columns by manager), Y / N / n/a with the workbook's kind of note ("Dec not Nov", "none last
   year", "also high Jul"). Checked by the server (shared/review.ts) on each budget and its trailing-12. Rules are
   edited under Settings -> Budget review checklist. ---- */
// the Review grid's column widths (Troy 2026-11-18: "Spacing is wonky, and panes need to be locked"): one even width per
// property, a fixed check column, the header rows and the check column frozen inside the grid's own scroll box
const RV_CHECK_W = 300, RV_PROP_W = 104;
function renderReview(el, d, viewSeg) {
  const regions = [...new Set(d.properties.map((p) => regionGroup(p.region)))].sort(regionSort);
  const props = regions.flatMap((rg) => d.properties.filter((p) => regionGroup(p.region) === rg).sort((a, b) => a.code.localeCompare(b.code)));
  const rules = d.reviewRules || [];
  const sym = { y: 'Y', n: 'N', na: 'n/a', info: '·' };
  const cellHtml = (res, p, r) => {
    if (!res) return '<td class="muted">—</td>';
    const code = String(p.code).toUpperCase();
    // marked n/a by hand (Troy 2026-11-18): who / when and what the check found, with Undo
    if (res.marked) {
      const m = res.marked;
      const tip = `${code} · ${r.gl} ${r.label}: marked n/a by ${m.by || 'someone'} on ${new Date(m.at).toLocaleDateString()}${m.note ? ` — ${m.note}` : ''}. The check found: ${(sym[m.was] || '')}${m.wasText ? ` (${m.wasText})` : ''}.`;
      return `<td class="rv rv-na rv-marked" title="${esc(tip)}"><b>n/a</b><div class="rvn">marked</div><button class="rb rvfix" data-rvna="${esc(r.id)}" data-rvcode="${esc(p.code)}" data-rvset="0" title="Put this check back on ${esc(code)}">Undo</button></td>`;
    }
    const tip = `${code} · ${r.gl} ${r.label}${res.text ? `: ${res.text}` : ''}`;
    const fixBtn = res.fix ? `<button class="rb rvfix" data-rvfix="${esc(r.id)}" data-rvid="${p.id}" title="Put ${esc(code)}'s ${esc(r.gl)} on this pattern (a save point first; hand-typed lines are left alone)">Fix</button>` : '';
    const naBtn = res.status !== 'na' && res.status !== 'y' ? `<button class="rb rvfix rvnab" data-rvna="${esc(r.id)}" data-rvcode="${esc(p.code)}" data-rvset="1" title="This check does not apply to ${esc(code)}: mark it n/a (kept for the property, next year's budgets too)">N/A</button>` : '';
    return `<td class="rv rv-${res.status}" title="${esc(tip)}"><b>${sym[res.status] || ''}</b>${res.text ? `<div class="rvn">${esc(res.text)}</div>` : ''}${fixBtn || naBtn ? `<div class="rvbtns">${fixBtn}${naBtn}</div>` : ''}</td>`;
  };
  const fixable = (i) => props.filter((p) => ((p.review || [])[i] || {}).fix);
  const misses = props.map((p) => (p.review || []).filter((x) => x && x.status === 'n').length);
  el.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; flex-wrap:wrap">
        <h2 style="margin:0">Summary <span class="badge">${d.properties.length} budgets</span></h2>
        <div class="row" style="align-items:center; gap:8px; flex-wrap:wrap">
          ${viewSeg}
          <label class="muted" style="font-size:12px">Budget year</label><select id="sum-year">${[...new Set([d.year, ...d.years])].sort((a, b) => b - a).map((y) => `<option value="${y}" ${y === d.year ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <button class="btn sub sm" id="sum-refresh" title="Reload from the budgets as they stand now">↻ Refresh</button>
        </div>
      </div>
      ${props.length && rules.length ? `<div class="sumwrap rvwrap"><table class="sumtbl rvtbl" style="width:${RV_CHECK_W + props.length * RV_PROP_W}px">
        <colgroup><col style="width:${RV_CHECK_W}px">${props.map(() => `<col style="width:${RV_PROP_W}px">`).join('')}</colgroup>
        <thead>
        <tr class="grp"><th class="l stick"></th>${regions.map((rg) => { const n = props.filter((p) => regionGroup(p.region) === rg).length; return `<th class="c rvgrp" colspan="${n}">${esc(rg)}</th>`; }).join('')}</tr>
        <tr class="ph"><th class="l stick">Check</th>${props.map((p) => `<th class="c" title="${esc(p.name || '')}"><span class="rvp" data-sumopen="${p.id}">${esc(String(p.code).toUpperCase())}</span><div class="muted" style="text-transform:none; font-weight:400">${p.units ? `${xsNum(p.units)} u` : ''}</div></th>`).join('')}</tr>
        </thead><tbody>
        ${rules.map((r, i) => `<tr><td class="l stick rvrule"><b>${esc(r.gl)}</b> ${esc(r.label)}${r.props && r.props.length ? ` <span class="muted">(${esc(r.props.join(', ').toUpperCase())})</span>` : ''}${r.kind === 'peak' ? ` <select class="rvmon" data-rvmon="${esc(r.id)}" title="The month this check (and every ${esc(String(S.region || 'nd').toUpperCase())} budget's default) lands in — change it here; budgets follow on their next recalc"><option value="">—</option>${MONTHS.map((m, j) => `<option value="${j + 1}" ${r.month === j + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>` : ''}${fixable(i).length > 1 ? `<div><button class="rb rvfix" data-rvfixall="${esc(r.id)}" data-rvi="${i}" title="Fix every property this check flags (${fixable(i).map((p) => String(p.code).toUpperCase()).join(', ')})">Fix all ${fixable(i).length}</button></div>` : ''}</td>${props.map((p) => cellHtml((p.review || [])[i], p, r)).join('')}</tr>`).join('')}
        <tr class="sub"><td class="l stick">To look at</td>${misses.map((n) => `<td class="c ${n ? 'rv-n' : 'rv-y'}">${n || '✓'}</td>`).join('')}</tr>
      </table></div>
      <p class="muted" style="font-size:11.5px; margin:8px 0 0">Each row is a known pattern from the budget review workbook, checked on every property's latest ${d.year} budget (by calendar month) against its own trailing-12. <span class="gin-key">Y</span> = the budget follows it, <span class="gout-key">N</span> = it does not (the note says how), n/a = the rule is kept to other properties, · = a reminder to check by eye. "None last year" = the trailing-12 has nothing on that GL. Hover a cell for the detail; click a property to open it. ${d.reviewDefault ? 'These are the built-in rules for this region' : 'This region\'s own rules'}: edit them under Settings → Budget review checklist.</p>`
      : `<p class="muted">${props.length ? 'No review rules for this region: add them under Settings → Budget review checklist.' : `No ${d.year} budgets yet.`}</p>`}
    </div>`;
  el.querySelector('#sum-year').addEventListener('change', (e) => loadSummary(Number(e.target.value)));
  el.querySelector('#sum-refresh').addEventListener('click', () => loadSummary(d.year));
  el.querySelectorAll('[data-sumopen]').forEach((x) => x.addEventListener('click', async () => { await openBudget(Number(x.dataset.sumopen)); }));
  // Fix / Fix all (Troy 2026-11-18): put the flagged lines on the check's pattern, then show what moved
  const runFix = async (rule, list) => openReviewFix(rule, list, () => loadSummary(d.year));
  el.querySelectorAll('[data-rvfix]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); const rule = rules.find((x) => x.id === b.dataset.rvfix); const p = d.properties.find((x) => String(x.id) === b.dataset.rvid); if (rule && p) runFix(rule, [p]); }));
  el.querySelectorAll('[data-rvfixall]').forEach((b) => b.addEventListener('click', () => { const rule = rules.find((x) => x.id === b.dataset.rvfixall); if (rule) runFix(rule, fixable(Number(b.dataset.rvi))); }));
  // a check's month, changed in place (Troy 2026-11-25): the region's checklist and every budget's default
  el.querySelectorAll('select.rvmon').forEach((s) => { s.addEventListener('click', (e) => e.stopPropagation()); s.addEventListener('change', async (e) => {
    e.stopPropagation();
    const m = Number(s.value); if (!(m >= 1 && m <= 12)) { render(); return; }
    const rule = rules.find((x) => x.id === s.dataset.rvmon);
    try { S.revRules = await POST('/review-rules/month', { id: s.dataset.rvmon, gl: rule ? rule.gl : '', month: m }); toastMsg(`${rule ? rule.gl : ''} now checks ${MONTHS[m - 1]}; budgets follow on their next recalc`); loadSummary(d.year); } catch (err) { alert(err.message); render(); }
  }); });
  // mark / unmark n/a (Troy 2026-11-18: "Need to be able to mark NA"); the grid keeps its scroll position
  // the cell flips at once and the grid redraws from what is already loaded — no Summary reload (that took ~1.5s a click)
  el.querySelectorAll('[data-rvna]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const w = el.querySelector('.rvwrap'); const pos = w ? { t: w.scrollTop, l: w.scrollLeft } : null;
    const set = b.dataset.rvset === '1';
    const i = rules.findIndex((x) => x.id === b.dataset.rvna);
    const p = d.properties.find((x) => String(x.code) === b.dataset.rvcode);
    b.disabled = true;
    await POST('/review-na', { ruleId: b.dataset.rvna, code: b.dataset.rvcode, na: set });
    if (p && i >= 0) {
      const cur = (p.review || [])[i] || {};
      p.review[i] = set
        ? { status: 'na', text: 'marked n/a', marked: { by: (S.user && S.user.username) || 'you', at: new Date().toISOString(), was: cur.status, wasText: cur.text, prev: cur } }
        : (cur.marked && cur.marked.prev) || { status: (cur.marked || {}).was || 'info', text: (cur.marked || {}).wasText || '' };
    }
    S.rvScroll = pos;
    (S.rvRerender || (() => renderReview(el, d, viewSeg)))();
  }));
  if (S.rvScroll) { const w = el.querySelector('.rvwrap'); if (w) { w.scrollTop = S.rvScroll.t; w.scrollLeft = S.rvScroll.l; } S.rvScroll = null; }
  // the property row freezes right under the region row: its offset is the region row's real height
  { const t = el.querySelector('table.rvtbl'), g = t && t.querySelector('thead tr.grp'); if (t && g) t.style.setProperty('--rv-h1', `${g.getBoundingClientRect().height}px`); }
}

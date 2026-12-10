# PROJECT MAP — nd-budget-tool

> Structural map so a new session can orient without re-exploring.
> **Keep this updated when the architecture changes.**
> Last updated: 2026-12-10, latest — **Contracts page Excel export** ("⬇ Excel" next to "⬇ CSV"; `GET /api/contracts/export.xlsx?year=`, src/contracts-xlsx.ts): every contract of the year in the region (not narrowed by search or the property filter), a Contracts sheet by market and property whose months read a Raw Data sheet (the register with the engine's months) and whose totals are SUM / SUBTOTAL formulas. Read-only, no save point. Earlier — **VGCO joins Copeka** (migration `023_copeka_vgco.sql`, copeka schema only, plus the seed list). Earlier — **Posted status** after Approved, a dark green chip (`BUDGET_STATUSES` in routes.ts and app.js); held like Submitted and Approved (`FINAL_STATUSES`: no older-formulas flag, left out of a bulk Recalculate unless ticked). Earlier — **Yardi CSVs on the dashboard Export menu** (`/api/export/csvs.zip`): each ticked budget's Yardi upload CSV, the same bytes as its own export.csv (`yardiCsvFiles`, shared with the All exports zip); one file downloads as the CSV, several as a zip by region. Earlier — **A status picked on the Summary shows on the Budgets tab** at once (the picker also updates `S.state.budgets`; before, the Budgets tab kept the old status until a reload). Earlier — **Type into any row the grid shows** (Troy: "Still not flowing through into SP totals or saving ... I need to be able to just type it into the grid"). The grid draws every special-projects GL (and any GL with history) even where the budget has no line, but `PUT /budgets/:id/lines/:gl` refused a GL with no line ("No line for GL …"), so an amount typed there never saved, on any budget, and on the linked TPNDC budget (whose lines are only what the build makes) every SP row but the shared ones. Now a detail GL of the chart gets its line on the first save (months or a note): an empty manual row is inserted and the edit lands on it as on any line. On TPNDC the typed line then feeds the build (SP review, CAM, NOI, TPND's fee). `linkedCompanionLines` now writes its missing cache rows in one statement.
> Before that, 2026-12-08 — **TPNDC's typed lines flow through to SP and everywhere else** (Troy: "TPNDC Changes are not flowing through to SP - make sure not happening anywhere else either"). An SP line typed on the linked TPNDC budget now stands in for every SP amount the formula put on its GL: `buildCompanion` swaps them for one `spParts` entry of source 'typed' (`formula` = what it replaced; CAM tick = the row's own, else the replaced part's, else D4), so the TPNDC tab's Special projects review (its TPNDC column, Plaza total, chips and totals) and the CAM pool all read what was typed. The review row says "✓ typed on the TPNDC budget (the formula: $X)"; a typed GL no TPND row shows gets its own row under "TPNDC only" (`kind: 'typed'`); a TPNDC-tab SP line on a typed GL shows 0 and points to it. A split GL typed there: the split check reads TPND + the typed line and names it (`CompanionSplit.onBudget`). TPND's fee now re-solves after ANY save of the linked budget's lines (`saveLines` → `resolveParentFee`: undo, save points, ties, imports, pastes), not just a one-line edit, and never once the book is removed. A linked budget is stamped on today's formulas when it loads (no "older formulas" banner or Summary ⚠: Recalc can't move it). Checked, already reading the typed lines: the Summary page (TPNDC's row, TPND's return), KPIs, exports, the TPNDC CSV and history comparison. Tests: test/companion-typed.test.ts.
> Before that, 2026-12-08 — **Copeka region** (Troy: "a new region toggle, just call it Copeka"): a third banner toggle, its own `copeka` schema (migrated and seeded on boot) with PS, RW, BVKS, FTKS, MYKS, CCKS, MPKS, SWKS, VWKS as placeholder sites, a purple banner rule, and the shared review rules as its defaults (Regions). Earlier — 2026-12-08, latest — **TPNDC is a real budget, linked to TPND** (Troy: "When I hit create budget for TPNDC, I do not see where the budget is made, nor am I able to make changes. It should show exactly like the normal grid once created"; he chose a real linked budget over a grid on the TPNDC tab). Build TPNDC (and, for a book built earlier, **Make TPNDC budget** on the tab, `POST /budgets/:id/companion/budget`) creates one `budgets` row for tpndc (`ensureCompanionBudget`, routes.ts: `inputs.companionOf` = TPND's id, its T12 = TPNDC's newest actual statement). `loadBudget` on it takes its lines from TPND's companion build (`linkedCompanionLines`), so linked lines never go stale; its stored rows are a cache (missing rows are added so any line can be typed). A line typed in its grid (override) is its own: `companionOf` reads those rows (`companionBudgetOf`) and `buildCompanion` takes them as `typed` (the formula kept as `driver.linked`, the label says "Typed on the TPNDC budget; the formula would be …"); CAM, income, NOI, the TPNDC tab, its CSV and TPND's fee and cash on cash all read them; unlock = back to the formula. `buildLines` never runs the engine on a linked budget (Recalc and every row tool leave its lines alone; the chip's formula menu is off there). A typed line re-solves TPND's fee (`resolveParentFee`). The Summary page lists TPNDC as its own row, so the Minot subtotals now include its NOI. The book removed on TPND: the linked budget keeps its lines as last saved. Tests: test/companion-typed.test.ts.
> Before that, 2026-12-08 — **TPND's fee bills on the TPNDC draft's income when TPNDC is not built** (Troy, after the 4% default gave about half the T12: "you literally have income in the TPNDC tab/draft, even if not generated"). Without a built book the fee basis was TPND's income alone, so 4% (less the 41.11% journal) came to about 48% of TPND's T12 6112. `loadBudget` now builds `companionDraft` (`companionOf` on `companionDefaults`, the TPNDC tab's draft before Build) when 6112 is split and no book is built; `solveFeeWithCompanion` uses the built book, else the draft, and marks the fee driver `feeExtraDraft` (the 6112 label says the income is from the draft). Only the fee reads the draft; cash on cash, the TPNDC tab and the CSV still treat TPNDC as not built. Checked locally: 4% on TPND + the draft lands within 0.5% of the built book's fee.
> Before that, 2026-12-08 — **The default fee % on a split fee is the matrix's base rate** (Troy: "What is going on with TPND's Management fee?? When reverted to default, shows as 8.44%"). The template's Q4 actual (ManagementFeeActual) is the posted fee ÷ the property's OWN income; TPND's posted fee bills on TPND + TPNDC income, so it read 8.44% for what is 4% of both. `defaultMgmtPct(tpl, alloc)` (shared/annual.ts): when 6112 is in the property's journal split, the fee matrix's lowest rate, else the Q4 actual as before. Used by `defaultAnnualInputs` (new budgets), the engine's fee fallback and `feeBasisOf`. The Assumptions hint says why, and flags (⚠) a budget that saved the Q4 actual as its fee %; nothing saved is changed (live TPND saved 8.44% at creation: type the fee % there). Tests: test/mgmt-default.test.ts.
> Before that, 2026-12-08 — **Only people ticked on the Payroll tab book to TPNDC** (Troy: "It is moving all wages over, even though not all employees are booked from TPND to TPNDC"). The staffing file carries its own TPNDC column (Plaza staff about 41% of their Plaza share, the shared Minot staff about 55%), and every person with it was counted at TPNDC. Now `applyPayrollSplits` (shared/payroll.ts, always run in `loadSnapshotPeople`) treats TPND + TPNDC as one Plaza share for each `PAYROLL_SPLITS` pair: not ticked, the whole share sits at TPND (`folded` records the file's TPNDC share, shown in the tick's tooltip); ticked, 41.11% of the whole share sits at TPNDC. So TPND's Payroll-tab wages rise by the un-ticked people's former TPNDC share (its wage lines pick that up on Recalc; a typed line stays), and TPNDC has no wages until people are ticked (the payroll vs T12 check flags that). Tests: test/payroll.test.ts.
> Before that, 2026-12-08 — **TPNDC wages follow TPND's budget** (Troy: "for TPNDC, wages should factor in what is budgeted for TPND, not just directly what is on the payroll sheet. This error is causing all payroll wages to be too high"). Each wage GL's TPNDC wages (the Payroll tab's people ticked to TPNDC) × TPND's line ÷ TPND's own Payroll-tab wages, month by month (`buildCompanion` `parentWages` = the parent's `RosterLink.monthly`, passed by `companionOf` in loadBudget, the preview, the summary page and the fee solve). So TPND's position vacancy and a hand-typed TPND wage line (the rover) carry to TPNDC in proportion; the burden lines follow the lower wages. A GL TPND has no line for, or a month with no TPND Payroll-tab wages, keeps the Payroll tab's figure. The label shows the factor (a ratio, no pay figures). Nothing on TPND or the Payroll tab changes. Tests: test/companion-own.test.ts.
> Before that, 2026-12-07 — **TPNDC lines that drifted from its own history** (Troy, after the month-by-month comparison: "There should not be nearly that much deviation from prior years without reason"; "Fix 1 … Fix 3"). `inputs.companion.ownHistory` (GL → growth) builds a GL from the companion's OWN T12, the same calendar month a year back × (1 + growth), in place of TPND × the split or TPND × the wage ratio. Default for TPNDC: 6604 electric + 3% (TPND's electric carries power the journal does not move, so the ratio ran ~6% over what TPNDC was charged), 6408 bonus and 6410 commissions as posted (TPND's are residential leasing pay). Without a TPNDC T12 on file they build as before and a check says so. A new check, **Payroll tab vs TPNDC's T12**, compares each wage GL from the Payroll tab with TPNDC's posted run rate (posted months annualized) and flags outside 0.75–1.25×, ratios only, no pay figures; the tool never changes the Payroll tab. `companionOf` now loads the companion's statements (`companionHistOf`) and passes `ownT12` to `buildCompanion` (also in the fee solve). Books saved before keep building as they did (no `ownHistory`). Tests: test/companion-own.test.ts.
> Before that, 2026-12-07 — **The TPNDC grid compares to history** (Troy: "I would like to be able to compare this budget draft to historical before generating. Ideally, add an exclusion toggle for the December, which would move any totals to T11. If it works better, we could use Dec '26 Budget instead as well."). The TPNDC statement grid (`renderCompanion` → `grid()`, app.js) carries the companion's T12 beside each line, with $ and % vs history (red at ≥10% and ≥$1,000), the totals, NOI and a Total special projects row. A **Compare to history** toggle: **T12** as posted | **T11** (the T12 less its December, against a *Budget less Dec* column; the budget's December column greyed out) | **T11 + Dec budget** (the T12's December swapped for the companion's budget's December after it; off until such a budget is on the Data page) | **Hide**; remembered on the computer (`localStorage.coHistMode`). With no companion T12 on file, a note at the top of the tab (`.co-hmiss`) says to load it on the Data page (a TPNDC Yardi template counts: its T12 and budget land as TPNDC statements). The unsaved preview is kept per draft AND per loaded budget view (`S.coPreview.bv`), so reopening the budget after an upload builds it again. GLs the history has and the budget doesn't show as italic rows, so the totals tie. **Month by month** (a tick, on by default, `localStorage.coHistMonths`; Troy: "I cant see any individual month"): a history row under every line and total, the same calendar month a year back (`histMonths`, `histMonthLabels`: drop leaves December blank, budget marks next December's budget). 5160 is compared inside 5161 (`CSV_FOLD`, as on the export). Display only. Pure: `companionHistCompare`, `histStmtOf` (shared/companion.ts); `companionView.histCompare` holds all three modes; statements from `companionHistOf` (routes.ts, replaces `companionStmtBy`). Tests: test/companion-hist.test.ts.
> Before that, 2026-12-07 — **5160 folds into 5161 on the Yardi CSV** (Troy: "Upon CSV Export, please consolidate all income from 5160 and 5161 into 5161 ... Old 5160 and Old 5161 should equal New 5161 upon export"). `CSV_FOLD` / `foldForCsv` (src/csv-export.ts) run inside `buildBudgetCsv`, so the budget CSV, the drafts / bundle zips and the TPNDC CSV all carry 5161 = 5160 + 5161 month by month and a 5160 row of zeros (the row stays: the full chart, same layout). The budget keeps both lines. The actualize rewrite (`reviseBudgetCsv`) still writes posted actuals 1:1 by GL. The PHND round-trip test now expects the real file with that fold.
> Before that, 2026-12-07 — **The guidance stays on the October T12** (Troy, after a Nov T12 upload: "the criteria is still based on Oct T12 ... Need to be able to see if we are hitting the criteria based on Oct T12", "ie October rental income"). `BudgetGuidance.t12Month` (default 10; Settings → Budget guidance, "Scored on the T12 through month"): the scorecard reads the T12 through that month of the year before the budget. The loader composes it when the T12 shown runs past it (`LoadedBudget.guideT12`, `guideT12Key`); `budgetGuide` (editor scorecard, summary email), the Summary page (`compareOf`) and the dashboard's state scorecard read it, so "March rental income vs Oct actual" compares to October's rental. The scorecard labels name the month ("vs October T12"). Everything else (T12 column, growth, ties, emails' T12 wording) stays on the T12 shown.
> Before that, 2026-12-07 — **The fee tier moves the 2nd month after its quarter** (Troy: "When management fee changes, it is still reflecting in the first month the next quarter (instead of 2nd month). This is different from new acquisitions"), ENGINE_VERSION 2026-12-07a. A quarter's return sets the rate on the income from the month after it ends; the fee bills a month in arrears, so fee month i takes the tier of the quarter before the one month i − 1 falls in (Q1's tier on budget months 5-7, Q2's 8-10, Q3's 11-12; January-April at the fee %), as `mgmtFeeRates` already did for a new acquisition's first-year rate (`generateAnnualLines` buildFee). A fee picked for a quarter (`mgmtQuarterPct`) still bills that quarter's own months. The 6112 chip, the Assumptions hint and the email say "2nd month after". **Submitted and Approved are held** (Troy: "I do not want to apply any recalculations to anything in 'Submitted', or 'approved' yet"): `holdFinal` (app.js) leaves them out of the dashboard's Recalculate… when nothing is ticked and out of the follow-up to a default-formula change, and names them; ticking one includes it. Stored lines only move on a recalc or an inputs save, so the engine bump alone changes no budget. A Submitted or Approved budget also says nothing about older formulas (Troy: "I dont want it to show in a banner for approved or submitted ... I dont want the summary to show a caution symbol either"): `staleShown` (app.js) hides the editor's ⚠ older-formulas bar and the Yardi-export "Recalc first" item, and the Summary page drops its ⚠ beside the property; the dashboard is unchanged.
> Before that, 2026-12-07 — **UW in place of the T12 at a new acquisition** (Troy: "CWND Summary Tab and email - Both are using T12, neither is using UW comparison in place of that"). A budget whose year runs on its acquisition plan has the `uw` ref (UW for the calendar year: 8/12 Year 1 + 4/12 Year 1 × the Year-2 trend for Bismarck 4); `uwCompareRef` (routes.ts) puts it in the T12's column of the budget's Summary panel and picture (header "UW 2027", GR% Over UW, `summaryOf` `refName`), the email (`refLab`: "over UW 2027", "UW 2027 return") and the workbook's Budget Comps panel (column C reads a UW block on Raw Data; `summaryLabelsOf`, `summaryBasisText`). Debt (interest, principal) stays the T12's, as in the T4 column. The Summary page already compared these to the UW (compareOf).
> Before that, 2026-12-07 — **A new acquisition's T4 is a T3** (Troy: "For new acquisitions, please make the T4 column in the summary based off of a T3 ... it is throwing those %'s off wildly"). When the closing month (`acquisition.start`) is one of the T12's last four months, the `ann4` ref is the last three months × 4 (`nMonths: 3`, loadBudget); Bismarck 4 / Jamestown 2 closed Aug 2026, so their T4 was Aug–Nov with the partial closing month. `nMonths` names it T3 everywhere the T4 shows: `summaryLabels(…, t4n)` ("Nov. T3 Ann."), summaryOf's `t4n`, the budget's Summary panel and its picture, the email (`t4Name`), the workbook's panel notes / Raw Data / account summary, the portfolio panel ("T4 / T3" when mixed) and Schedule head ("(T3: CWND, …)"), and the Summary page's Inc vs T4 (a subtotal holding both says T4 / T3).
> Before that, 2026-12-04 — **Summary: income vs T4 and the rent raise** (Riley: "add total income growth over T4 for the heat map"; "rent growth expectations per unit from January to December"). Two columns: Inc vs T4 = `cat.egi4` (the /summary route: the budget's Summary income over `t4`'s, 5070 + 5190), and Rent raise = `cat.rent` (`compareOf`: net GPR, categories 1 + loss, in the budget's first month as ref and last as bud; `rentMkt` = GPR alone for the hover), shown as (last − first) ÷ units, $ / unit / month; GPR raise (`cat.rentMkt`, the top line) sits beside it as its own column (Troy: "do it for both top line and net"); both show only with income detail on (Troy: "Only show it if the income detail is toggled on"). Both are `fig` columns in SUM_COLS: the heat and the sort read the growth / the raise itself (`figOf`), with `span` the gap to the group that takes full colour (3 points; $20); a bigger raise shades warm.
> Before that, 2026-12-04 — **Line notes: keep, replace or combine** (Troy: "Make it so that I can combine the notes too"). The review of lines that already carry a different note gives each line Keep / Replace / Combine (and all-at-once buttons), showing the note it ends up with. Combine = the note now, then the new one, the new "Line $X vs items $Y" check last (`combineNotes`, shared/domain.ts; an old check is dropped, the same text is not added twice). The server returns each replacing row's `combined` note; apply takes `combine` ("budgetId:gl") alongside `picks`.
> Before that, 2026-12-04 — **SP notes CSV dropped once on the Data page** (Troy: "make sure this sheet can just be dropped into one place as a CSV"). A CSV whose header names property, gl and note, dropped in Add data, opens the line-notes flow for every site (`openNotesPaste({ global })`; `POST /notes`): each row goes to its property's annual budget of the year in the file name (else the latest year). New notes go straight in, a line with a different note is listed before it is replaced, notes only, a save point per budget. The budget's ⤓ Paste and the Data page share `lineNotesRun` (routes.ts).
> Before that, 2026-12-04 — **Summary: vacancy in its own column, tied to the Budget Worksheet** (Riley: "make sure the heat map ties out with the budget worksheet ... ECND vacancy below is 3.86% but the worksheet is 3.98%"; Troy: "breakout vacancy into its own column"). The old "Vac / loss" column was all of category 3 (5031 vacancy plus delinquency, prior-period collections and admin / other loss) over GPR; the worksheet's vacancy % is 5031 alone over GPR + HAP. `compareOf` now adds `cat.vac` (5031, both sides from the reference's GL detail) and `cat.dq` (the rest of category 3); the Summary's SUM_COLS show **Vacancy** and **Delinq / loss**, each as a % of GPR (category 1 = 4994 + 4995 + 4996, the worksheet's base), with the same heat, sort and "no bigger share of GPR than the T12" guidance; Rental income sums them. A reference with no GL detail (an acquisition budget's UW) keeps the whole category in `vac` (`whole: true`).
> Before that, 2026-12-04 — **The TPNDC SP review** (Troy: "The SP review needs WAY more information and a way better way to review than it currently does. Please make sure the interface is very easy to understand and work."). The TPNDC view's Special projects section (`renderCompanion` → `sp()`, app.js) is one table: every TPND SP line with its treatment (`inputs.companion.spProjects[gl]`: 'none' TPND only | 'share' TPND's line is its 58.89% | 'project' split a typed Plaza total, TPND's gap shown with a **Set TPND to $X** button, the only TPND line this view changes and only on that click), when it lands, Plaza / TPND / TPNDC amounts, **Chevron pays back?** per row (CAM; D4 `spInCam` is the default, All yes / All no set every row), the TPND T12, TPNDC T12, TPND budget and TPNDC budget by GL, a status / to-do, ▸ month by month; then TPNDC-only typed lines, the D6 top-ups and D3 true-up, and GLs with history but no budget (+ Budget at TPNDC). Chips: TPND / TPNDC / Plaza SP, what Chevron pays back (+$/mo on CAM), TPNDC's net cost, rows to do. D3 / D4 / D6 moved into the section. The whole view now shows unsaved settings live (`POST /budgets/:id/companion/preview`, nothing saved) under a sticky Unsaved bar. Pure: `companionSpReview`, `spPlanOf`, `projectShare` (shared/companion.ts; `build.spParts` lists each SP amount by source and its CAM tick); history from `spHistoryOf` / `companionStmtBy` (routes.ts). Old `spSplit` books read as 'share'. Tests: test/companion-sp.test.ts.
> Before that, 2026-12-04 — **Line notes: readable, and pasted in from a breakdown by GL** (Troy: "fix the notes section so that it is actually readable past 4 words, and make sure you have a solid way to inject those notes in for when I send the breakdown by GL"). The grid's Note cell is a wrapping textarea (`field-sizing: content`, measured once where unsupported): the whole note shows and the row grows to it; Enter saves, Shift+Enter is a new line, Esc reverts. **⤓ Paste** in the Note header (`openNotesPaste`) takes pasted rows or a chosen file of GL, name, amount, what's in it: Excel, a markdown table, GL + text, or a CSV like "2027 SP notes by GL - ND.csv" (quoted cells; a 4-letter property code before the GL sends the row to that property's budget of the same year and type, latest edited, so one file fills every site). `POST /budgets/:id/notes` reads it with `parseNoteBreakdown` (shared/domain.ts) and returns each row grouped by property with the line's year as shown, the note now and the note it would take. No preview (Troy: "it should just be notes. Only review should be if it is overriding an existing note"): one click writes every note on a line with no note, or whose note differs only by the check; lines that already carry a different note (`replaces`) are listed after, and only the ticked ones are replaced. `apply: true` with `picks` ("budgetId:gl") writes notes only (no month, formula or lock moves), takes a save point "Before pasting line notes" on each budget first, and logs "paste line notes". When the line's year differs from the amount the note ends "Line $X vs items $Y" (`noteWithCheck`; a later paste replaces it, and the email's SP bullet strips it, `stripNoteCheck`). Tests: test/line-notes.test.ts.
> Before that, 2026-12-04 — **TPNDC built as an add-on to TPND** (HANDOFF_TPNDC_2027.md; Troy: "I would rather we do a pass off ... into the budget tool as an add on to TPND, that way we can link anything we need to"). `inputs.companion` on the TPND budget (no budget row of its own) and `shared/companion.ts` `buildCompanion`: TPNDC is rebuilt from TPND's saved lines on every read (`companionOf` in loadBudget), so nothing it links to goes stale. The editor's third view (Grid / Summary / **TPNDC**, `renderCompanion` in app.js) sets the lease, parking, own lines, SP and decisions D1–D6, and shows every line with how it is built, the checks and the Chevron billing block. Cash on cash, the summary list, the snapshot, the email and the quarters read the built NOI (`companionNoi.from = 'built'`; a typed `cocNoi` still wins, and the setup tick drops it). TPND's fee carries TPNDC's income at its fixed point (`solveCompanionFee`, on Recalc, on Save in the view and after a line edit; only 6112 moves). New: `PUT /budgets/:id/companion`, `GET /budgets/:id/companion.csv`, and the Excel TPNDC tab (split lines as formulas on the Budget Worksheet). See Journal split → Companion book.
> Before that, 2026-12-04 — **T12 picks never recalculate; Nov is the default, Oct lines are one-offs** (Troy: "I have complete budgets based on Nov financials ... correcting it forces an entire recalc that is changing finalized budgets"; "Just make it so that all labels default to Nov T12, and it should not be forcing a recalc when changed"). Every label, the email and the exports read the T12 shown (`valuesOnOf` is null). Values on / Compared to (PUT /budgets/:id with only T12 keys) re-store each GL's T12 against the new base (`rebaseT12`, shared/annual.ts) and save; no line is rebuilt, and a later rebuild gives the same numbers (checked both directions on budget 1, with full recalcs after). Only the whole-basis picker (`recalc: true`) rebuilds. A month import stores the lines as one-offs on the new month (`rebasedInputs`) instead of setting `t12CalcThrough`. `calc.prior` is the older T12 still in play (the base when behind, else the latest end a GL was left on); `t12Basis.onPrior` lists the GLs on it, and the chips, section toggle (now every line on the prior T12 in the section, % lines included), row menu and review read that. The review compares each GL to the window its own line is on (`linesCalOf`).
> Before that, 2026-12-04 — **Imported lines read as their closest formula** (Troy: "When I take an import line, It should get rid of all chips that are no longer applicable ... if it was flatlined in the excel file over a WAVG, it ideally shows Import chip and flatline. Also, if I adjust the total from an import line, I dont want it to show that it is hard coded"). `importShapeOf` (shared/domain.ts) reads a line's open months against flat, the formula the import replaced (`driver.imported.formula`, its months saved at Accept), the GL's T12 month by month and 1-2-1 weighted, within 2% of the average month. `budgetView.importShapes` lists it for each imported line the import took over (a fit, or no open month left from the formula = 'own'), read live from the months. The grid swaps the formula chip for that shape (FLATLINE / ZERO / SAME MO / WAVG / the formula's own tag without *) beside IMPORT, or IMPORT alone, and drops the chips about how the formula made the months (fit, smoothing, borrowed shape, timing, floors, T12 adjustments, the FIT button). A new year total on an imported line goes through `importScale` (line PUT): the months scale in shape and stay import cells.
> Before that, 2026-12-03 — **Summary heat follows the sort order** (Troy: "Why doesn't shading match the sort order?? ... It should not be all over the place in terms of colors when sorted"). `heatFig` is the one figure both read ($ / unit / year, % of GPR on LTL / concessions / vacancy). The shading measures it against ONE benchmark per column (`groupFig`, self included): all the properties when sorted across every property, else the region. So a sorted column runs as one gradient; checked monotone on every column in the Δ %, Δ $ and T12 $ views, across all and by region. Also a unit-count sort ("· Units" in the Property header, high → low → off; Troy: "Add in a sort by unit count as well").
> Before that, 2026-12-03 — **Summary heat: every tile shaded; sort = the heat figure** (Troy: "The heat map is supposed to be tied to the per unit number. Everything should be shaded ... And thus why that is what it should sort by"). No plain 2% band: every property tile is shaded by its per-unit gap; a line the rest of the region doesn't carry compares with every other property, one they carry at $0 reads as fully off; SP $ is shaded per unit too (more = worse). Sorting reads exactly the heat figure in every view: $ / unit / year (the budget's; the T12's in the T12 $ view), % of GPR for LTL / concessions / vacancy.
> Before that, 2026-12-03 — **Summary: % of GPR detail, $ sort, Email button** (Troy: "show as % of GPR for LTL, Conc, Vacancy. For those, map to the % compared to other properties"; "It is sorting by %, not the $ amount"; "add an email export button for the screen"). In the income detail, LTL / concessions / vacancy (`gp` columns, `gprShare`) show the budget's share of GPR with the T12 / UW share under it (Δ $ view: the change in points); their heat compares that share with the rest of the region's (its dollars over its GPR). Sorting reads the $ / unit / year (the budget's in the Δ % view), % of GPR on those three. "✉ Email" (`summaryScreenEml`, client side) downloads an unsent Outlook draft of the table as it shows (view, sort, open groups, heat), colours read in the light theme and written as plain hex, status menus as text.
> Before that, 2026-12-03 — **Summary: sort across every property; good/bad heat colours** (Troy: "sort across every property, not just within a region/portfolio"; "more varied and more vivid", "No green either", "use dark colors and invert the text color to light"). While sorted, an "All properties | By region" switch (bt-sumsortall, All by default): All = the grand total, then one ranked list of every property. The heat map is now a good/bad scale: better than the region (more income / NOI per unit, less expense or loss; `HEAT_UP_GOOD`) runs light → dark green, worse amber → orange → deep red; from 15% off the fill is dark with white text; within 2% plain. Heated cells use plain text (the guidance colour stays in the tooltip, the subtotals and the Guidance column).
> Before that, 2026-12-03 — **Summary heat map + sortable headers** (Troy: "Heat map the summary page off of per unit number compared to rest of the region. Also, make it possible to sort the headers out"). `renderSummary` (public/app.js): a "Heat map" toolbar toggle (localStorage bt-sumheat) tints each property cell by its $ / unit against the rest of its region (the other properties' dollars over their units; budget side, or T12 side in T12 $ mode): warmer = higher per unit, cooler = lower, full strength at ±30%; the cell tooltip gives both per-unit numbers and the % gap. Every column header sorts (numeric: high → low → off; Property: A → Z → off; saved in bt-sumsort; "✕ Sort" clears): growth in Δ % mode, otherwise $ / unit. While sorted, each region shows its subtotal and portfolio subtotals, then all its properties in order. Display only: nothing on a budget changes.
> Before that, 2026-12-03 — **Export menu: Values on / Compared to T12** (Troy: "toggle all of the T12 labels for (Oct T12 or Nov T12) ... prior to generating the email and export, I could say based on Oct T12 for values, but compared to Nov T12" → two picks). Two dropdowns at the top of the budget's Export menu (public/app.js), saved on the budget: **Compared to** = inputs.t12Through (the T12 column, every label, growth %, the email; the lines stay where they are, via t12CalcThrough), **Values on** = inputs.t12CalcThrough (every line rebuilt on that end; per-GL moves and the T12 review let go), never later than Compared to (later ends disabled). `valuesOnOf` (src/routes.ts): when the values are on an earlier T12, the draft workbook title reads "compared to T12 actuals <period> · values on the T12 <period>" and the summary email intro adds "The budget is built on the Oct. T12 and compared to the Nov. T12."
> Before that, 2026-12-03 — **Import catches a deleted imported number** (Troy: "a cell that previously held a value that has been deleted (meaning no $0, empty cell), the import is not catching it"). Repro: a month exported at $0, typed by the RM, imported, then emptied in the same workbook and imported again matched the export (Formulas sheet), so `draftChangedMonths` saw nothing while the budget kept the earlier import. `clearedImportMonths` (shared/domain.ts, tested): a month the file has at $0 / empty that an import set on the line (driver.imported.months) and that is not $0 now is a change; `draftChanges` (src/routes.ts) adds those months, its `change` for them is file less the budget now, so the $1,000 rule holds or applies them as usual. A month the budget moved on its own (formula, typed in the tool) is still not a change.
> Before that, 2026-12-03 — **IMPORT → ALL MO chip** (Troy: "an import line may need adjustment. I need a chip that only shows for items with an import which allows me to show those values for the entire GL" → "Repeat last imported month"). On a line with an IMPORT chip (driver.imported), a second chip `IMPORT → ALL MO` (public/app.js `importFillOf`, data-impfill) shows while any open month differs from the last imported month; a click PUTs every open month at that value (months locked to posted actuals stay) with `importFill: true`, and the line PUT route (src/routes.ts) adds those months to driver.imported.months instead of dropping them, so they keep the import colour. Undo puts it back.
> Before that, 2026-12-03 — **Yardi CSV: HAP out of GPR at the last posted month** (Troy: "In the csv export, HAP needs to be subtracted out of GPR based on most recent month of financials. Can be set equal to that month for entire year"). The live 2027 budgets carry 4996 at $0 (rule zero) and the whole UAD GPR, HAP included, on 4994; the books post 4994 net of HAP. `hapOutOfGpr` (shared/domain.ts, tested in test/hap-csv.test.ts): for each HAP line (4995 / 4996) that is $0 all year, the last posted month of the shown T12 (`lb.actualCal[gl][lastMonth − 1]`) goes on that line every month and comes off 4994 every month, so GPR + HAP and NOI are unchanged; a HAP line the budget already carries is left alone. Applied by `csvLines` in src/routes.ts to the single CSV export and the bundle zip only; the tool, the draft workbook and the email show the budget as built. Live sites it moves (2026-12-03): CWND 5,073, SPND 7,116 (Oct), TCND 1,120, CLND 1,101, ECND 1,050, BCND 827 a month.
> Before that, 2026-12-03 — **Held import reviews filter out small numbers** (Troy, on reviews held before the $1,000 rule: "Old import reviews are still messed up … Just filter out small numbers"). `liveReviewRows` (src/routes.ts) drops any held row whose months move the budget's year by IMPORT_REVIEW_MIN ($1,000) or less either way (its note with it) unless a month was typed in the review; nothing is applied by the filter. It runs everywhere held rows are read (the card, the dashboard count, Apply decisions, a later import), so old reviews shrink at once (live 2026-12-03: LHND 95 → 40, CWND 28 → 13, RRND 18 → 7, NRND 3 → 2, DRND 3 → 3); a filtered row is let go at the next Apply.
> Before that, 2026-12-03 — **Import review: only what the workbook changed, over $1,000; a GL total (or %) spread in the same shape; All on new T12 moves every line** (Troy: "It is adding additional items to the review that WEREN'T changed in the workbook … I want the items the excel file saw changed, so long as those items are over a threshold"; threshold $1,000, "Apply by default" below it; "Within a review, allow for me to change the total of any GL, and apply it by month maintaining the same shape. For ex, 5% example increases all months by 5%"; "setting all to New T12 should SET ALL to new T12, not just flagged items"). `draftChanges` (src/routes.ts) gives each GL `change` = file minus what it was exported with over the months that change the budget; `holdDraft` holds only GLs over `IMPORT_REVIEW_MIN` ($1,000) either way and applies the rest at once as accepted GLs (applyDraftRows: typed cells, IMPORT chip, note; save point "before import small changes …"), listed under the review (`importReview.smallApplied`, hover list; the import alert and the bulk dialog say how many). `followsInWorkbook`: a fee (mgmtPct) or % of GPR line whose changed months are still the workbook's formulas on the line's own rate (parser `glFactor`, column D) moved only because what it reads moved, so it is not listed. `importReviewView` shows the file's number only in the months the file changed; every other month (and the Revised year, Δ vs model, the subtotals) reads the budget as it is now, so a line changed in the tool since never looks like it is going back. Revised (Excel) is now a box on every row: a total or a % (5%) → PUT /budgets/:id/import-review/row {gl, total | pct} → `scaleKeepShape` (shared/domain.ts, tested) scales the open months by one factor, closed months kept; each month then reads as set in the review (`setReviewMonth`, shared with the month-box route). T12 review "All on new T12" → POST /budgets/:id/t12-review/all-new (`t12AllNew`): save point, t12CalcThrough / t12GlThrough / t12GlPrior / t12Review let go, lines rebuilt on the T12 shown (hard codes, flat fees, corporate rates keep their numbers). A review held before this keeps its rows (they carry no `change`); importing the workbook again applies the threshold to it.
> Before that, 2026-12-03 — **Summary view: Per unit is yearly; the toggled columns box like the draft** (Troy: "Per Unit per Month - Change here so it is just Per Unit. Also, please fix the formatting for toggled columns"). The Show toggle and column read "Per unit": the draft ÷ units for the year (was ÷ 12 more). The toggled columns (`ext` in `summaryPanelHtml`, public/app.js) now carry the row rules of the T12 / T4 / draft columns: double underline under Total Other Income and Rehab / Replace, double top on Total Expense (`xc(k, o)` passes the line's dbl / dtop), a 2px rule under Return and Return after SP, and the special-projects box top (`.xs-ret / .xs-boxtop / .xs-thintop td.xs-x`, styles.css). The email picture and workbook keep the fixed layout.
> Before that, 2026-12-03 — **Exports and the summary email follow the T12 shown again; no Guidance section in the email** (Troy, on the TCND 2027 summary email reading "Oct. T12" throughout with 59 lines on the Nov T12: "Please change this so it correctly reflects Nov T12 in all spots. Also, remove all guidance section of email export"; asked how to decide: "Nov unless I pin it back"). The as-built switch below (`loadAsBuilt`, `opts.t12At`, `GET /budgets/:id/summary-as-built`) is reverted: every export and the email read the T12 the budget shows. To send a budget out on an earlier T12 (CLND on Oct), pin its whole basis back with the T12 end picker; the app then shows that T12 too. `budgetEmail` no longer has a Guidance section (`guide` and `spreadNetOfFee` removed; the Guidance panel in the app is unchanged).
> Before that, 2026-12-02 — **New T12 for a whole section; small review lines move by themselves** (Troy: "I need to be able to quickly apply New T12 to entire sections. Also, the items under $1K skipped on review should just be moved to New T12 by default"). While the lines are on an earlier T12 than the one shown, each grid section header (once per section, on its own header) carries **T12 New to <shown> | Prior to <lines'>** for its lines whose own trailing-12 moved (and any already on the new one), "n/m new" when mixed (`secT12Html` / `setSecT12Basis`, public/app.js). It posts `/budgets/:id/t12-gl` with `{ gls, basis, section }`; the route's work is now `setT12Basis()` (one GL or many; a save point first when many). A GL put on the prior T12 (row menu, section, or Deny in the review) is remembered in `inputs.t12GlPrior`. `t12ReviewBuild` (now exported) first moves every line whose year changes by $1,000 or less and whose own T12 moved (`t12ReviewRows` small entries carry `follows`) onto the T12 shown (a save point first; never one in `t12GlPrior` or denied), saves the rebuilt lines, then lists the rest; the review shows them as moved (`smallMoved`, hover for the list) and any left on the prior T12 by hand. Checked on local CLND with its lines put on Sep 2025 (restored after): 44 small lines moved (largest $900), 43 rows left to decide; Utilities to New moved 10 GLs, back to Prior remembered them and a rebuilt review left them there.
> Before that, 2026-12-02 — **What goes out is on the T12 the budget was built on** (REVERTED 2026-12-03, above) (Troy, on the live CLND 2027 summary email whose headers read "T12 Actuals (Dec 2025-Nov 2026)", "Nov. T4 Ann.": "Everything in this budget was done and formulated off of October financials"). `loadAsBuilt(id)` (src/routes.ts): when the lines are on an earlier T12 than the one shown (`calc.through` < `t12Basis.used`, i.e. Import with no recalculation), it reloads with `loadBudget(id, { t12At: calc.through })` — the T12 end set for that load only, nothing saved. The property export, the summary email (text and workbook), drafts.zip, bundle.zip and portfolio.xlsx use it, so the T12 column, T4, CY budget, labels and the month formulas off the T12 all read October; the email's Summary picture comes from the new `GET /budgets/:id/summary-as-built`. The app itself keeps showing the latest T12 (the grid's Δ% <shown> / Δ% <prior> columns). This narrows the earlier rule that emails follow the shown T12. A GL moved onto the later T12 in the T12 review shows the earlier T12 in these files. Checked locally by putting CLND's lines on Sep for one run (restored after): the email workbook read "T12 Actuals (Oct 2024-Sep 2025)", "Sep. T4 Ann.".
> Before that, 2026-12-02 — **GPR and vacancy as input cells on the Budget Worksheet; lease expirations; a 2026 Budget column; the email workbook in the template's plain look** (Troy: "fix them in the export so they take input cells which flow through. Those %'s in each month should be added and flow through accordingly"; "Make sure the input boxes in orange for vacancy are correct and flow through. Add lease expirations in"; "all of the formula colors still carry over. They need to match. No colorful highlighting. Add in a 2026 budget column ... You can keep hard code conditional formatting"). Any annual property workbook (`template` in `addReviewSheets`): the header rows above the rent lines carry inputs, as the template's Budget Worksheet does — 4993 row **GPR % change** per month (Feb–Dec), 4994 = prior month × (1 + %), January's GPR the typed base; 5030 row **Vacancy %** per month, 5031 = −% × (4994 + 4995 + 4996), with the year's effective % in R; 4992 row **Expirations** per month and the year (the engine's precedence: typed on the budget, else the UAD leases, else the template's — `reviewArgs` passes `expirations`). The %s are the ratios implied by the tool's months, so every formula reproduces its month exactly and survives `settleMonthFormulas`; the upload ignores header rows, so they never come back as lines. **2026 Budget** column (V, % over T12 moves to W) from `lb.fyBudget` when it is a different statement from the CY budget reference (`sameAsRef`); the email's standard Summary uses that FY budget for its "2026 Budget" column too. Email workbook only (`std`): the Budget Worksheet loses every formula-source fill and coloured font (hard-coded / review / grey codes), Tahoma from the header row down, header row Aqua accent 5 +60%, inputs (GPR/vacancy %, January GPR, typed D factors) in the template's orange Input style (FFFFCC99, navy text); months at least 10.43 wide (no ####); the bold-red "changed here" conditional format stays. Troy's own export keeps its legend colours, inputs blue. `settleMonthFormulas` also clears the fill of a D factor it empties. Checked in Excel on local CLND: Jan vacancy 4% → Jan 5031 and the year move, Apr GPR +2% carries through Dec, rental income, NOI and Summary G9/G40 follow.
> Before that, 2026-12-02 — **The summary email's workbook carries the standard Yardi Account Summary** (an approver's feedback on a 2027 draft: "what happened to the normal summary page? ... I like seeing the budget vs. budget comparison. And the per unit breakdown and comparison"; "I'd prefer the standard summary sheet"; Troy: "The formatting is the bigger thing. Make sure colors match. This template only needs to be in the email export"). Only the workbook attached by `summaryEmailRoute` (`standardSummary: true` → `std` in `buildReviewWorkbook`) has Budget Worksheet · Payroll (hidden) · **Summary** · **Budget Comps** · Raw Data / Formulas (hidden); every other export keeps the panel as its Summary. Formatting is the template's, cell for cell (checked by a style diff against GCMO's file: 392 cells, only K27–K30 differ, where the tool shows this budget's quarterly fee rate): Arial 10 body, Calibri labels, the budget column theme Aqua accent 5 +80%, goal inputs Olive accent 3 +40% with navy text, medium-rule boxes, columns A/C and rows 5–7 hidden, zoom 90 (theme colours referenced; exceljs writes the same Office theme). Summary = `fillStandardSummary` (src/xlsx-export.ts), row for row the 2027 template's Summary: 4 months annualized | trailing 12 | CY budget | this budget by category with a % change row under each; the increase over the T12 per month and per unit (income); per unit vs the MIMG average with its 1 & 4-year change (expenses; `MIMG_AVG`, the template's published figures; total = sum of the categories); goal amounts; management fee (the template's QT4 rate and override, then this budget's 6112 ÷ income by quarter); financing (original loan amount, weighted rate, annual D.S., I/O end, from the template's mortgage detail); special projects, interest, mortgages, cash flow, capital (C53), COC and COC after SP; this budget's return by quarter. The history columns are typed on Raw Data ("Summary sheet — inputs") and read from there; the budget column reads the Budget Worksheet totals. Not carried: the template's distribution history and prior-quarter actual return. Troy's T12 / T4 / Draft panel moved to the Budget Comps tab; capital is typed once on Summary!C53 (the panel's C5 and the Budget Worksheet's C4 read it; the upload finds it by its label, reading the Summary from A1 because exceljs declares this sheet's range as C3:L63). Verified locally on CLND: Summary NOI = panel NOI = Budget Worksheet; quarters sum to the year's cash flow.
> Before that, 2026-12-02 — **Δ% Nov T12 first, Δ% Oct T12 second** (Troy: "The 1st T12 column should be Nov T12, and the second should be Oct T12. The basis is now Nov T12 in the comparison, so it is the one that matters. Oct T12 is a reference point"). While the lines are split across two T12s the grid's growth columns are named by month: Δ% <shown> T12 (the comparison), then Δ% <prior> T12 for every line, whichever T12 it is figured from (a reference point; `t12Basis.priorByGl`, which replaces `basisByGl`); the T12 amount column reads "<shown> T12". Unsplit budgets keep "Δ% T12" / "T12". Verified locally on CLND (Nov applied, 6116 on new): 6116 +6.8% Nov / +10.7% Oct, 6402 +1.8% / +3.5%.
> Before that, 2026-12-02 — **The T12 chip is the switch; Δ% basis T12 (since made Δ% <prior> T12, above); Overall in dollars; Grid | Summary with a review open** (Troy: "If the review is applied, just toggle the newly added chip to change the basis. Also, add a column after Change in T12 that has New Basis T12 Delta. Also, when overall is showing the same % as a T12 change, have it show the dollar amount instead"; "If review shows I cant switch"). While the lines are figured from an older T12 than the one shown (`t12Basis.calc`): a line on the new T12 carries a NEW T12 ⇄ chip, a line still on the prior one whose own T12 moved by more than $1,000 a PRIOR T12 ⇄ chip; a click flips it (`setGlT12Basis` → `POST /budgets/:id/t12-gl`, shared with the row menu's Calculated on). `t12Basis.basisByGl` = each GL's T12 on the basis its line is figured from (the prior window, or its own world's once moved); the grid's **Δ% basis T12** column (after Δ% T12, hideable, only while the basis is split) is the line's growth over it, subtotals over the rolled-up basis T12s, live while typing. **Overall** shows a growth over the same T12 as Δ% T12 as its dollar change (the % in the title); ratio, per-unit and RE-tax growth bases keep their %. The editor's Grid | Summary switch now has its own class (`.edseg.edview`): the reviews' Accept / Flag / Deny buttons are `.edseg` too, so with a review on the page the switch was never added. Verified locally on CLND (Nov applied, review held, 6116 on new): switch both ways with the review open; 6402 reads +1.8% vs the T12 shown and +3.5% on its basis, moving it to new gives +3.5% / +3.5% and back restores it exactly; 37 PRIOR chips, 1 NEW.
> Before that, 2026-12-02 — **T12 review: a dropdown per line, and only changes over $1,000** (Troy: "dropdowns that compare to what is currently in there, and showcase changes in T12s. Also, only flag items that change by over $1K either way"). `t12ReviewRows` lists a line only when its year moves by more than `T12_REVIEW_MIN` ($1,000) either way (`opts.min`); the rest go to `small` [{gl, change}], stay on the prior T12, and are named in the card's footer (hover list; any one can still move from its row menu, Calculated on). Each row now carries the GL's two T12s by calendar month (`t12FromM`, `t12ToM`); the view adds `start` (the budget's first month). Each review row has a ▸ dropdown (`S.trOpen`, "Open all" button): the budget now, built on the new T12, the budget change, then the GL's prior T12, new T12 and the T12 change, each T12 month under the same calendar month of the budget (hover gives month and year). Verified locally on CLND with a next-month drop: 32 lines listed (smallest change $1,090), 89 under $1,000 held back, dropdowns render.
> Before that, 2026-12-02 — **Each GL picks the prior or the new T12** (Troy, after applying Nov on live CLND: RE taxes grew "3%" by formula on the prior T12 but 1.3% against the T12 shown; "I want it on each GL for selection"). While the lines are built on an earlier T12 than the one shown (`calc`), every GL's row menu has **Calculated on: Prior T12 / New T12** (back and forth); a line on the new T12 carries a NEW T12 chip. `POST /budgets/:id/t12-gl` { gl, basis: new | prior }: new = `t12GlThrough[gl]` = the T12 shown (same as accepting it in the review); prior = removed and listed as denied, so the review leaves it out; the review row goes either way; lines rebuilt, only that GL moves plus what is figured from it (e.g. the fee), reported as `t12GlResult.alsoMoved`. The T12 review's buttons now read New T12 / Flag / Prior T12 (All on new T12, Section on new T12…). Verified locally on CLND after Apply: 6116 to New = 3.00% over the T12 shown, only 6116 moved; back to Prior = exactly as before; 5020 moves the fee with it and says so; x-Fix still ties everywhere.
> Before that, 2026-12-02 — **NOI x-Fix ties everywhere** (Troy: "NOI x-fix seems to be wrong … it needs to tie out everywhere, including property summary, workbooks, and emails"; "Adjust x fix so that it no longer includes insurance"; "tie to an adjusted budget with november '26 dropped in"). The dashboard's NOI x-Fix is now the property summary box "NOI Growth Excluding RE Tax & MGMT FEE (T12)" (workbook G34, the online panel, the email picture, the email's "RE tax and management fee adjusted"): `compareOf` returns `cat.noix` = { ref: the reference NOI, bud: the budget NOI with the change in RE tax 6116 and the fee 6112 taken out } (`NOI_XFIX_GLS`); before, NOI + insurance + fee + RE & PP taxes on both sides, measured over that stripped figure. A box with insurance out as well was tried and removed at Troy's request (no insurance figure on the Summary or in the email). Two older gaps fixed on the way: the workbook payroll "Ratio used" now gives way to the other side's ratio when a GL has no history on one side, as the engine does (CLND 6416 came out $0 in the workbook, so its budget NOI ran $365 over the panel); and a tax GL accepted in the T12 review floors on its own window's T12. Verified locally on CLND (before Nov, Apply with the review held, every line accepted): dashboard = panel = workbook (stored value and its formula re-worked) = email, and workbook budget NOI = panel.
> Before that, 2026-12-02 — **The T12 shown vs the T12 the lines are built on; a line-by-line T12 review; the CY budget follows the T12** (Troy: "review similar to the import function … flags each line in the budget that changes for review and apply. Maybe use different shading"; "make sure that Import no Recalc changes the headers, emails, reports, and all other T12 labels … with a way to change the entire basis back along with labels"; "'25 Budget needs to be changed as well, including any and all labels"; "Hover labels should be included"). **Two bases** in `loadBudget`: everything shown (refs, T12 column, labels, growth over T12, summary labels, emails, reports, hovers) reads the T12 at `inputs.t12Through` (else the latest); the lines may be built on an earlier end, `inputs.t12CalcThrough` → `LoadedBudget.calc`, read only by `buildLines` through `engineView`. GLs accepted onto a later end (`inputs.t12GlThrough` { gl: ym }) are built in their own engine run on that window (`calc.worlds`) so an accepted line equals the number the review showed (a % of GPR line reads GPR from the same window). The seller fill for new acquisitions (FHND/PHND, Bismarck/Jamestown) runs per window (`fillWin`). **CY budget follows the T12 year**: the budget statement compared against is the year the shown T12 ends in (never later than the year before the budget); the engine reads the one for the lines' year; on the usual basis nothing changes (`t12Basis.budgetFy`, warned when that year is not on file). **Month drop**: Import = save the month, every budget shows the new T12, its lines stay on the end they had (a whole-basis pin gives way to `t12CalcThrough`); Apply = Import + a T12 review held on each ticked budget. The Data-page review lost the full budget compare: per budget, lines that change / follow / protected kept, NOI if every line is accepted. **T12 review** (`inputs.t12Review`, `t12ReviewRows` in shared/annual.ts, replaces `monthOnlyChange`): rows where the lines built now and on the shown T12 differ; own GL T12 moved = Accept / Flag / Deny, else `follows`; protected GLs (monthKeepReason) listed as kept. Endpoints `POST /budgets/:id/t12-review/build` (hold or refresh, flags and denials kept), `POST /budgets/:id/t12-review` { decisions } (save point first; accept → `t12GlThrough`; reports lines that moved with them, e.g. the fee), `DELETE /budgets/:id/t12-review`. Budget page card under the import review, teal shading (grey rows follow); budget list badge `dash.t12Waiting`; Data sources → T12 ends notes where the lines are, offers "Review the lines", and picking an end puts the whole basis (lines and labels) on it, clearing the line pins and review. Verified locally on CLND: carry-out moved 0 lines while every label moved to Dec 2025–Nov 2026; accept 2 / deny 1 / flag 1 moved exactly the 2 (as reviewed) plus the fee (reported); whole basis back restored every line; with a 2024 budget on file a Dec 2024 basis showed "2024 budget" and labels "Dec. 24 T12".
> Before that, 2026-12-02 — **Stored month-actuals reviews, a line-by-line compare, and protected lines** (the compare and the monthOnlyChange guard since replaced by the T12 review, above) (Troy: "I need a better way to compare in more depth. I also should be able to drop in, leave the page or look at one specifically, then come back and not have to redrop and redo the report"; "Make sure it is not overwriting any hard codes, flat rates, corp formulas, or items of that nature either"). A drop is computed once and stored as an `uploads` row of kind `month_actuals_review` (payload `{period, comparison, review, actions, ticks, computedAt}`; a new drop of the same period replaces an open one). Endpoints: `GET /month-actuals/reviews`, `GET|PUT|DELETE /month-actuals/reviews/:id` (PUT saves actions + ticks as they change), `POST /month-actuals/reviews/:id/refresh` (recompute against the budgets as they are now, choices kept). Apply reads the comparison from `mappings.reviewId`; held properties stay in the row, which is deleted once nothing is held. The old `/month-actuals/held*` endpoints are gone (legacy `month_actuals_hold` rows open as reviews). `monthActualsPreview` also returns detail-GL maps (month, year-ago, T12 before/after; per budget `byGl.now/after`). UI: Compare ▸ per property — chart order with `clientRollup` total rows; Month | T12 | Budget (year) each with Δ; a budget picker; "only lines that change". Per budget: open ↗, lines changed, kept count. Data page card "Month actuals in review" (Open / discard). **Guard** `monthOnlyChange(saved, without, withMonth)` in shared/annual.ts: a budget taking the month gets only the month's difference (with − without) on top of its saved lines, so unrelated drift isn't pulled in; lines `monthKeepReason` names (override / hard-coded cells, import revisions, corporate rate or suggestion, flat fee, per-unit / per-occupied rates, contract, debt, rent-roll charges, Yardi upload, payroll roster, fixed annual, RE tax inputs, zero / dropped / review) keep their months and are listed as kept with what the month would have moved. Verified locally on CLND: drop → list → save choices → reopen → refresh → carry out: 125 lines changed as previewed, 0 of 6 protected lines moved.
> Before that, 2026-12-02 — **Month-actuals review with actions** (held reviews since replaced by stored reviews, above) (Troy: "Prior to applying those actuals, I should have some form of a review, as well as a set of actions … apply changes, hold, import no recalculation, and no import"). The Data-page preview is now a review: per property the month's NOI (income/expense/GPR in the tooltip), the same month a year earlier that leaves the T12, T12 NOI before → after, and per annual budget a DRY RUN (`loadBudget(id, { extraActual, latest: true })` + `buildLines`, nothing saved): income / expense / NOI now → after. An action per property (`mappings.actions`): **apply** = save the month and rebuild the ticked budgets (save point first; a ticked budget's pin is cleared so it takes the month), **import** = save the month and pin every not-rebuilt budget to the T12 end it had (no recalculation; switch to Latest later), **hold** = nothing saved, kept as an `uploads` row of kind `month_actuals_hold` and listed on the Data page ("Held month actuals": Review / discard; `GET /month-actuals/held`, `POST /month-actuals/held/:id/review`, `DELETE /month-actuals/held/:id`), **skip** = nothing. Under apply, budgets not ticked are pinned too. Verified locally on CLND: hold → review the hold → import only (0 lines changed, pinned) → apply (rebuilt on Nov 2026, the earlier drop replaced).
> Before that, 2026-12-02 — **One published month for every budget + the T12 end** (Troy: "drop in a 1 month property comparison for all budgets and have the T12 for the specific month added in & replaced … the ability to regress back to Nov '25 for calculations, T12 basis, etc so that we can toggle where it is advantageous"). Data page: a one-period Property Comparison (`Period = Nov 2026`, Actual/Budget per property) is detected as upload kind **`month_actuals`** (a period RANGE stays a comp set). `monthStatement` (shared/annual.ts, pure) turns each property's Actual column into a one-column actual statement on the chart's detail GLs, `data.source='month'`. Preview (`monthActualsPreview`): per property the rows kept, off-chart GLs, whether the month is on file, and each annual budget's T12 end now → after plus the months the new window has no statement for; budgets are ticked by default only when for a later year, not Submitted/Approved, and with no gap. Apply replaces an earlier drop of the same month, then rebuilds the ticked budgets (save point "Before <month> actuals" first). `composeT12` order: month drops newest first, then the linked statement, then the rest, so the published month wins. **T12 end**: `inputs.t12Through` ('YYYY-MM'; unset = latest) caps `trailing12(…, { through })`. It moves the T12 column, `lastMonth`, T3/T4 and the prior-year windows; the Summary's trend columns stay on the latest. The budget view carries `t12Basis {through, used, latest, ends[{ym, period, latest, missing}]}`; the editor's data-sources panel has a "T12 ends" select (`t12EndPickHtml`). Verified locally on CLND: pinning back rebuilt all 336 lines identical to before the drop.
> Before that, 2026-12-02 — **Rovers book to 6407** (Troy: "Regional Maint rovers are rovers, and their payroll should flow to the correct GL. The rest of the % allocations should be unchanged"): `POSITION_GL` now maps any title with "rover" to 6407 MAINT. ROVER GROSS WAGES, ahead of the office rule (so "Regional Maint Rover" is not office), and `wageGlOf(p)` lets a rover title win over the detail report's booked GL (the support-staff "Maintenance Rover" seats with no detail match had been landing in 6404). Only the GL moves: each rover's property split is untouched, so it is 6404 → 6407 net zero per property. `isRmPosition` no longer flags rover / maint titles (no pay mask, no 70% rescale). "Roving" office titles stay 6402. Test in test/payroll.test.ts.
> Before that, 2026-12-02 — **Management fee picked by quarter** (Troy, on FHND: "I should be able to select it for each quarter. The tool completely lost the 3% fee in first year"; he had typed 3/3/4/4 into the quarterly RETURN boxes, which read as returns and all landed in the 4% tier): `inputs.mgmtQuarterPct` (4 quarters, null = Auto) sets the fee billed in that quarter's own months and wins over the first-year rate, a return's tier and the fee % (`buildFee` in annual.ts; `driver.picked`, `driver.autoRates`, `driver.rates`, which the server's final prior-month-income pass already honours). UI: a dropdown per quarter in the 6112 popup (`feeQuarterChoices`: Auto · what it would be, the fee %, the first-year rate, the matrix tiers, 3%) and in Assumptions ("Fee by quarter"); the multi popup can now hold a `<select>` (`p.options`). Chip `%INC·QTR`; the Andy email says "with the fee set by quarter (Q1 3%, ...)". The first-year rate still comes only from the First-year fee % box or the property's acquisition budget; FHND's 12/02 draft had neither, so its fee ran 4% flat.
> Before that, 2026-12-02 — **Position vacancy on the wage rows** (Troy: "Please add to the wages line via an input box for 'Position Vacancy'"): `inputs.positionVacancy[gl]` (0-1) per wage GL (6402/6404/6405/6407). The annual engine (`vacate` in the payroll block) and the acquisition engine take it off that GL's months whatever built them (roster, model, own history, a row shape) before the burden lines read wages, so taxes and benefits follow; `driver.posVac {pct, gross}` drives a `VAC n%` chip. `withoutHandVacancy` (domain.ts) leaves a hand-typed wage line alone. The box is the row's Fx input (`paramFor` wraps `paramForBase`: alone on roster rows, beside the raise / increase % in the popup otherwise; none on UW-plan rows). The Assumptions Wages line says "less position vacancy (…)" instead of "every seat filled". ENGINE_VERSION unchanged (no output change until a % is typed).
> Before that, 2026-12-01 — **IMPORT chip for import revisions** (Troy: "Please make import revisions a notation chip with its own formatting"): accepting a GL in the import review (`applyDraftRows` with `src`) records `driver.imported {file, by, at, months}` on the line: the months the file set (not ones typed over in the review). The grid shows an `IMPORT·n MO` chip (`drv-imp`, blue) and those cells in blue with a dotted underline (`td.m.hard.imp`; hand-typed stays magenta). Typing over an imported month by hand (line PUT) takes it out of `imported.months`; unlock / reset drops the marker; recalc keeps it. Imports accepted before this have no marker.
> Before that, 2026-12-01 — **Import review subtotals mirror the budget** (Troy: "Subtotals should mirror the budget. I should be able to see change to income, expenses, NOI"): the per-section sums of the listed GLs are replaced by the chart's own total rows, rolled up over the whole budget with `clientRollup` as the grid does (`irTotalsCalc`): current model vs every listed change in, Prior T12 from the budget's actual ref, the change, each month. Placed in chart order after the GLs above them; shown where the import moves them, and always Total income, Total expense and NOI (`IR_ALWAYS`). A typed month on a flagged GL redraws them all.
> Before that, 2026-12-01 — **Subtotals in the import review** (Troy: "Add subtotal lines to the import review"): each chart section in the held-import card closes with a subtotal row (`irSubCells`, `tr.irsub`) adding up the GLs listed there: Prior T12, current model, revised (Excel, with months typed on a flagged GL), Δ and each month. Typing a month on a flagged GL redraws its section's subtotal in place.
> Before that, 2026-12-01 — **Status pill left of the property; six statuses** (Troy: "move the status pill dropdown to the left of the property name. Also, add a status for Pending Revisions before draft, and change in review to TS Review, and add RC Review after TS Review"): `BUDGET_STATUSES` is now Pending revisions, Draft, TS Review (key `in_review` kept so saved budgets keep it), RC Review, Submitted, Approved. On the Summary the pill sits in the property cell before the code (`td.sumprop`), the Status column is gone, and subtotal counts ride on the subtotal's units line (`.bstcts`).
> Before that, 2026-12-01 — **Budget status on the Summary** (Troy: "Please make the summary page include a status indicator"): `budgets.status` (always "draft" until now, nothing set it) gets four values, `BUDGET_STATUSES` in routes.ts and app.js: Draft, In review, Submitted, Approved. The Summary's Status column is a coloured pill that is also the picker (`bstPick`; PUT `/budgets/:id {status}`, validated, logged as "budget status"); subtotal rows count their budgets by status (`bstCounts`). The budgets list and the property pages show the same pill (`bstPill`). Set by hand only.
> Before that, 2026-12-01 — **Payroll source chip on the payroll rows** (Troy: "Can you just add it as a new chip to those GL's?"): on a plan-run budget every payroll-category row carries a SRC chip (`drvMeta` extra with `paysrc`): SRC: UW on the plan, SRC: PAY TAB (or OWN) off it. Clicking opens `openPaySrcChip`: this line or all payroll lines to the UW plan or the Payroll tab, written to `inputs.offPlan`. Replaces the OFF PLAN chip on those rows; the Assumptions picker stays and shows the same state.
> Before that, 2026-12-01 — **Payroll: UW plan or the Payroll tab on a plan-run budget** (Troy: "For NRND, Payroll is pulling as being derived from UW, even though there is a payroll schedule. I should be able to select/move between the 2 formulas"): on a budget run off its acquisition plan, Assumptions → Wages from offers "UW plan" next to the Payroll tab and own history. `payrollPlanMode` / `payrollSourceInputs` (public/app.js) move every payroll-category (P-code 10) GL in or out of `inputs.offPlan` together; off the plan the wages come from the roster (or own history) and the other payroll lines are % of wages, their gap to UW on the compare card. Rows taken off by hand alone show as "mixed" and are left as they are. Nothing moves until it is picked.
> Before that, 2026-11-30 — **Reset to engine formula clears the row's formula pick** (Troy: "Cant reset the formula for Management fee if changed"): a shape picked on the 6112 row (`baseline.glShape`) kept the fee on that shape; Reset only cleared the hand-typed flag. Reset now sends `reset: true` on `PUT /budgets/:id/lines/:gl`, which also runs `clearRowFormula` (shared/annual.ts): the row's shape, fit to T12 / toward flat and borrowed curve (`shapeFromGl`) go; its typed % and rounding stay. Any line, not only the fee.
> Before that, 2026-11-30 — **Payroll splits on show; TPND people ticked to TPNDC** (Troy: "For Payroll ONLY on TPND, 41.11% of specific people get allocated to Corp tenant. On payroll, I cant even see the splits"; he picks the people): the Payroll tab's Based-at cell lists every property a person is allocated to in the region viewed (two decimals; others as "+n elsewhere"). `PAYROLL_SPLITS` (shared/payroll.ts: TPND to TPNDC 41.11%) offers a per-person tick (admins, `PUT /payroll/splits/:key`, table `payroll_splits`, migration 022); `applyPayrollSplits` moves that share of a ticked person's TPND allocation to TPNDC inside `loadSnapshotPeople`, so wages, gift-card heads, the tab and its export all read it; budgets pick it up on Recalc. Nobody is split by default. (Since 2026-12-08 the staffing file's own TPNDC share folds into TPND unless the person is ticked: see the top.)
> Before that, 2026-11-30 — **Every guidance item in the email to Andy** (Troy: "touch on all of the guidance line items in the email to Andy... look at expense growth over income growth as net of Management fee increase"): the summary email (src/budget-email.ts) ends with a Guidance section listing each item of the budget's Guidance panel (`budgetGuide` in src/routes.ts, shared with the budget view) as "label: value (guidance: target)", a miss carrying a yellow [[reason]] to fill in. In the email only, expense growth over income growth is `spreadNetOfFee`: the fee's dollar increase comes out of expenses before measuring growth over the T12. The Guidance panel still shows the gross spread.
> Before that, 2026-11-30 — **Rounding-only moves fold away in the reviews** (Troy: "a bunch of previously applied WAVG formula cards carrying the old mrounds. That shows as a 'change' when I reset it"): `roundingOnly` in shared/domain.ts flags a `recalcReview` row whose driver is the same but its rounding multiple (old $50-$300 → $10, or the same multiple re-rounded to keep the year) and whose months move by no more than the multiple; key order is ignored at any depth (jsonb reorders keys). The Recalc review, Recalculate many and the section-copy preview (`recalcRowsHtml` → `recalcRowsTable`) list real changes first and fold these into a "Rounding only" group; the counts (`lines`, `rounding`) keep them apart. Row-tool WAVG / T12C replays hold an old multiple to $10.
> Before that, 2026-11-30 — **Fee tier starts the month after its quarter** (Troy: "if I go from 11% in Q1 to 13% in Q2, then the increased management fee should begin to take effect in July"): in `buildFee` (shared/annual.ts) a quarter's return sets the 6112 rate from the first month after that quarter ends (Q1's tier on budget months 4-6, Q2's on 7-9, Q3's on 10-12); months 1-3 run at the fee %, a Q4 return is next year's. The chip, row editor, Assumptions help and the summary email say so. Engine 2026-11-30b.
> Before that, 2026-11-30 — four changes from one note of Troy's. (1) **Section copy previews first** ("it should preview before I apply it"): `openCopyFormulasOut` (public/app.js) has one primary button, Preview changes; Apply shows only once a preview of the current ticks is on screen, and any tick change clears it. The `POST /budgets/:id/copy-formulas` dry run now returns each budget's moving lines (`recalcReview` rows, `histRefs`, month labels), drawn with the Recalc review's `recalcRowsHtml`. (2) **Rounding to the nearest $10, year kept** ("not $250 ever... 3% growth should result in T12 3% growth"): `mroundKeep` in shared/domain.ts rounds months to the multiple with the year landing on the raw year to the nearest multiple (largest remainder), used by `annualBaseline`, `tiltMonths`, `foldCredits`, `fitToT12` and standing `applyRounding`; `ruleMround` caps a formula-set / budget-wide multiple at $10 (`MAX_RULE_MROUND`); a multiple picked on the row is taken as picked. T3 avg and the Bulk MROUND / Minot prompts default to $10. Engine 2026-11-30a. (3) **Title bar pinned** ("undo button/headers locked when scrolling"): the budget's title row (`.bhead`: Undo, Recalc, More, Export) sticks under the top bar; the grid and side pane size to `--bhead-h`. (4) **One Summary layout everywhere** (the workbook Summary as Troy laid it out): `summaryOf` adds `basis`, `companion` and `quarters`; the online panel (`summaryPanelHtml`) and the email picture (`summaryPanelPng`) draw the T12 basis line, a companion NOI row, Special Projects / Cash Flow after SP / Return after SP in their own outline (always, no longer a toggle) and the quarterly returns in a box of their own; the workbook's quarter rows (src/xlsx-summary.ts) moved into their own box with labels right-aligned beside the draft.
> Before that, 2026-11-30 — **Budget summary email ties to the Summary boxes** (Troy: "NOI Growth & mngt fee NOI growth over T12 still does not tie out in the email to the box on the bottom of the summary"): the email's "RE tax and management fee adjusted" NOI figure (now two decimals, as the box) and the expense one use the box formulas, `noiGrowthExTaxFee` / `expenseGrowthExTaxFee` in src/budget-email.ts: the budget less the tax and fee change, over the T12's own NOI / expense. Before, the T12 base also had tax and fee stripped out, so the email ran low on NOI.
> Before that, 2026-11-30 — **Import review flags only real changes** (Troy: "A lot of items being flagged that are not changing at all"): a month is flagged only when the file differs from what it was exported with AND from the budget as it stands now (`draftChangedMonths` / `stillChanging` in shared/domain.ts, `liveReviewRows` in src/routes.ts). Reviews already held are re-checked on view, Accept and the dashboard count.
> Before that, 2026-11-30 — **The GL dropdown on the review screens** (Troy: "For reviewing changes from recalc or import, I would like to have the option of the same dropdown as in the budget, where I can see what the distribution and amounts looked like prior as well as on T12"). Shared helpers in public/app.js: `glRefSeries(gl, hist)` (the grid's reference series: prior T12, CY budget), `distCell` / `distRowHtml` (each month's amount with its share of the year under it, plus the year). Recalc review and Recalculate many: a line's months view is now rows (Now, After recalc, Change, then the T12 / CY budget reference rows, hatched as in the grid). Recalculate many gets them from `/budgets-recalc` dryRun `refs` (`histRefs(lb, gls)` in src/routes.ts: the budgetView `hist` months, only for the GLs that move; null on an acquisition). Import review card: a ▸ on each GL (or the "Model & T12 under every GL" chip) unfolds Current model, the revised file's share of the year, Prior T12 and CY budget under the GL (`S.irOpen` / `S.irAll`).
> Before that, 2026-11-30 — **Recalc review** (Troy: "I need a good way to review what all changes are being made before a recalc"): the budget's ↻ Recalc… and the "older formulas" bar's ↻ Review & recalc no longer save straight away. They open `openRecalcReview` (public/app.js), which calls `POST /budgets/:id/recalc { dryRun: true }` (pure `recalcReview` in shared/domain.ts: every GL whose months move, before / after, formula before / after; income / expense / NOI before / after) and lists every line that moves (formula chip before → after, year now → after, change; click a line for its 12 months, changed months highlighted), plus "Formula updates since this budget was built" from `ENGINE_CHANGES` / `changesSince` (shared/annual.ts). "Recalculate & save" then saves as before (one Undo). Dashboard Recalculate… (`openRecalcMany`) uses the same line table per budget (click a budget). Tests: test/recalc-review.test.ts.
> Before that, 2026-11-30 — **Import several edited Budget Drafts at once** (Troy: "Also need a way to drop in / import multiple budgets at the same time … Like draft workbooks"). Dashboard Export ▾ → ⇪ Import edited drafts… (`openImportDrafts`, public/app.js): pick or drop any number of draft .xlsx files, the drafts .zip the same menu exports, or an all-sites workbook. `POST /import-drafts` (multer `files`, up to 60) opens zips (lock files / __MACOSX skipped), reads every site with `parseReviewDrafts` (src/importers.ts: one entry per Budget tab, each with its own prefixed Formulas and Summary tabs; `parseReviewDraft` is now its first site), and matches each to a budget by the property in the sheet title (else the file name) and the year (file name, else title). `dryRun=1` lists the matches with the GLs / months / notes / capital each would hold and the GLs already waiting; nothing is saved. The dialog lets Troy change or untick each target, then `assign` holds the ticked ones through `holdDraft` (shared with the single import), which puts them on that budget's existing import review. Nothing is applied until he accepts GLs there. A site whose property differs from the budget picked for it is refused. The dashboard row shows "⇪ n GLs to review" under the status while a review is held (`dash.importWaiting` on /state).
> Before that, 2026-11-25, latest — **Vacancy on GPR + HAP; locked vacancy months; Enter applies rent growth** (Troy: "Notate w formatting & maybe a lock icon for hard coded vacancy amounts. Also, when adjusting rents growth, I should be able to hit enter instead of Apply and regen"; on Kara's "GPR + HAP" note: "Likely needs to be adjusted to account for HAP"), ENGINE_VERSION 2026-11-25b. The annual engine's vacancy (5031) is now a % of GPR + HAP (4994 + 4995 + 4996): on a UAD base that is the roll gross, off the last actual month 4994 + the HAP lines at their last month (or row shape). The last-actual anchor, the T12 default %, and the flat-fee occupancy estimate use the same base, as do the VACANCY % OF GPR row and a typed month (already). Before, the formula ran on 4994 alone, so on a HAP site the row read lower than the input (local CLND: 2.51% vs 2.52%). The driver carries `hapBase` (the HAP dollars in the base). The client follows: Overall column, the % under the 5031 figures, the economic vacancy row, the defaults review's T12 vacancy %, and the chip text "% of GPR + HAP". Existing HAP-site budgets keep their saved vacancy %, so their vacancy dollars rise by that % × HAP on the next recalc. On 5031, a month typed as a % (inputs.vacancyMonthPct) or as dollars gets the hard-coded look plus a 🔒 badge (`td.vlock`), with a hover saying which and how to release it; the typed % box under it is bold in the same colour with the lock. Enter applies in the rent boxes: Assumptions (GPR base, % increase in each month) = Apply & regenerate, and the 4994 row popover = Save & regenerate. The category % boxes still hop on Enter.
> Before that, 2026-11-25 — **The "Claude Budget Tool Notes" thread (Kara Garrison / Riley Combs, 2026-11-23/24)**, ENGINE_VERSION 2026-11-25a. Built: trash reimbursement (5169) is in no recovery group, so trash income is never cut to 90%; a typed recovery target per utility group (row menu on a reim line: "Recovery target % of the sewer expense…", last year's own ratio offered; `inputs.utilRecovery`, chip RECOVERY n%); the fee by quarterly return runs in arrears (a quarter's rate on the fee months that bill that quarter's income; January on the fee %); one-time timing moves only the largest spike (a second event in the history stays), the defaults come from the region's review checklist (`timingDefaultsFromRules`, Settings → Budget review checklist), a shape picked on the row keeps its own months unless the month is typed (row menu "When it lands…"); a row shape wins over a formula set's zero-out; collection fees = a typed % of 5110 with the chain off (row menu on 6309); loss to lease has a "% of GPR" method (`ltl.mode = 'pct'`, `ltl.pct`); a January GPR typed in the first 4994 cell (or the steps popover) sets `gpr.month0` and the steps run on from it, a first month typed on a % of GPR line (PEP, concessions) becomes its % of GPR, a first month typed on a Flatline line flatlines the year; the FIT chip can lean toward flat instead of the T12 months (`baseline.glFitTo`); vacancy anchor switch (Assumptions "starts from the last actual month"; `inputs.vacancyStart = 'steady'` scales every month with the average); Formula for lines takes a % over T12 and an "Other income: flat + 3%" preset and lists set-zeroed lines; the import review has per-section Accept / Flag / Deny; principal from the template's debt schedule lands on each loan's own GL (`debt.principalByGl`), the principal rows stay visible while interest is budgeted and the export check warns when principal is $0; % of GPR shows under the T12 / CY budget / year figures of loss to lease, concessions and rental-loss lines and on the compare card's contra rows, with an economic-vacancy (5031–5034) reference row under 5034; Reset to engine formula on 5003 / 4994 clears a typed first month. **Checklist months in one click** (Troy: "Make it easier to adjust the checklist for rebates and other things"): the 1X chip on a line (and the row menu's "When it lands…") opens a popover with this budget's month and the region's checklist month for the GL; the Review view's "high in a month" checks carry an inline month select; both call `POST /review-rules/month {id|gl, month}` (any signed-in user, logged, adds a peak check for a GL without one). See "Budget tool notes thread" below.
> Before that, 2026-11-24 — **Change log (admin) + FLATLINE fill** (Troy: "Make flatline formatting include cell fill, and keep a log of changes under more, with notes about who made them, and if they came from an import. This should not slow down the tool, and can be done in batches. Admin only insight"). FLATLINE lines (row tool flatlines, T12 ÷ 12 flat, a flat "curve" with no seasonal curve) get their own chip and cell colour `drv-flat` (maroon), in the grid only; the Excel export is unchanged (Troy picked grid only). The change log is in `src/change-log.ts`: `logChange` queues entries, saved in one insert per region every 3 s (or at 200 queued, before a shutdown, and before the log is read). Requests never wait on it. Entries carry `budget_ids` and `source` 'import' (migration 021 adds both and tags older entries). Each request runs in a change context opened by `h()`. `saveLines`, and the single-line edit route, record which GLs moved: year before → after, months changed, note, formula, lock. The request's entry carries those, and lines saved with no named action log as "lines saved (route)". More → Admin → Change log… (`GET /budgets/:id/changes`, requireAdmin) shows 100 at a time: when, who, what, From (Import + file, or In the tool), and the lines moved. It can filter to imports only or one person.
> Before that, 2026-11-24 — **Import review: flagged GLs are editable** (Troy: "if flagged, I would like for user to be able to make manual adjustments within those boxes for the GL in each month before accepting/applying the changes to the budget"): a flagged row (saved as flagged, or set to Flag on the card) shows its months as boxes, except months closed to actuals. A typed month saves at once to the held review (`PUT /budgets/:id/import-review/cell` {gl, i, value}); the file's own months are kept in `fileMonths`, the typed ones in `edited` (blue). A month typed back to the model's number (within $0.50) leaves `typed`, so Accept doesn't pin it; any other month joins `typed`. Accept and Apply work as before, on the edited row. The year and Δ cells update as you type; Apply waits for pending saves.
> Before that, 2026-11-24 — **Gap Fill → T12 billing smoothing** (Troy: "Gap Fill shouldnt just jam a number in there - it should auto smooth the GL, especially for utilities"): `fillBillGaps` (which plugged the neighbours' average into a missed month, so a missed bill plus the double one after it was budgeted twice: GRKS sewer Nov $0 / Dec $8,708) is replaced by `smoothBills` (shared/annual.ts), the row tool's gentle smoothing run on the T12 in TIME order before the formula reads it. Credits are netted against the nearest high months; a catch-up bill's excess goes back to the low months within 3 months (months before it first); a month still at nothing is brought up to the months around it from the other months in proportion. The T12 total is always kept, so no money is added. On by default for `GAP_FILL_GLS` 6604 / 6608 / 6614 / 6620 / 6622, never on a contract GL; `inputs.gapFill[gl]` true/false per row (row menu "Auto-smooth T12 billing"). Driver `billSmooth` {spread, credits, filled, refill}, chip SMOOTHED, listed under Defaults in use.
> Before that, 2026-11-23 — **Summary page**: the $/unit columns (Income, OpEx, NOI, Δ NOI, Δ EGI) and the $/unit/mo · /yr · Total $ toggle are gone; each compare cell's growth % has the budget's $ per unit per year under it (`renderSummary`, `.sumsub`).
> Before that, 2026-11-23 — **Small T12 lines** (Troy: "zero out any T12 item under $200 in total, or move all of those balances into another GL (or multiple)"): More → Costs & adjustments → ⊘ Small T12 lines (`openSmallT12`) lists every operating line with a posted T12 under the limit (`inputs.smallT12Limit`, default $200; contract GLs left out). Each row: leave / zero out / move to a same-side GL; "Zero out all" and "Move all expense (income) lines to" set every row at once. Saved as `inputs.smallT12` {gl: 'zero' | target}; `applySmallT12` (shared/annual.ts) runs right after the one-time items in `generateAnnualLines`: a moved line's T12 (and CY budget) months are added to the target's history so the target's own formula budgets them (driver `movedIn`, chip +n MOVED); every picked line is `{ method: 'zero', small: {to, t12} }` (chips ZERO·SMALL / MOVED→gl), set early and re-asserted at the end. Newly picked hand-typed lines are released (PUT /budgets/:id). Formula sets skip these zeros.
> Before that, 2026-11-23, later — **UAD only** (Troy: "it must be a Unit Availability Detail w correct formatting, not a rent roll"): rent uploads go through `parseUad` (src/importers.ts), which refuses anything that is not Yardi's Unit Availability Details exported as is — the title row, an As Of date, Showing Pre-Leased: Yes, Showing Occupied: Yes, Group By: None and a Lease To column — and says what to fix (422 on `/uploads/parse?kind=rent_roll`). `parseRentRoll` (Yardi summary / unit detail / lease charges, OneSite) stays for its tests only. New snapshots carry `data.report = 'uad'`; older ones count as a UAD when their upload file name is UnitAvailabilityDetails…, else the Data tab shows "Rent roll (old upload — use a UAD)" and the link lists add "· old rent roll". Wording across the app (Data tab, new budget, Assumptions, chips — ROLL is now UAD / UAD−HAP / UAD+HAP —, errors, review-workbook notes) says UAD instead of rent roll; the lease-charge lines (CHG) keep "rent-roll charges" since a UAD has none. Earlier that day — **First-month LTL resets** (Troy: "there is no way to reset that field to default"): on the 5003 row a blank or 0 in the first month takes `ltl.month0` off (back to the formula's own start) instead of pinning 0; the row popup's Month 1 $ box shows blank when not typed, emptying it clears it, and a "↺ formula start" link beside it does the same (generic `reset` on a `blank` multi box). Earlier, 2026-11-20, later — **Summary view toggles** (Troy: "add in columns like budget from Current Year, Subtotal maint exp growth, returns, etc. Make them toggles"): a Show bar over the per-budget Summary panel — Current-year budget (+ GR% over it), Δ vs T12 ($), Per unit / month, GR% over T4 as columns between the draft and GR% over T12; Maintenance subtotal and Special projects / Cash Flow after SP / Return after SP as rows (`SUM_OPTS`, localStorage `bt-sumopts`; `summaryOf` now sends `cy`, `cyLabel`, `sp`). The email picture and the workbook keep the fixed layout. Earlier that day: **More menu in groups (Share & save, Formulas, Costs & adjustments, View; `.rm-grp-head`). Budget summary email v2: cc Troy too; sections (return + NOI on top, NOI's T12 growth bold; Income; Expenses; Special Projects; no cash/accretion bullet); inline-styled lines for Outlook's spacing; the Summary panel drawn by the browser (`summaryPanelPng`, canvas) POSTed as `png` and embedded under the text (multipart/related, cid). GET still works without the picture.** **Budget summary email (More → "✉ Budget summary email (.eml)"; `GET /budgets/:id/summary-email.eml`): Riley's "<Property> <Year> Budget Summary" note to Andy (model: South Pointe 2026, Dec 2025) built by `src/budget-email.ts` off `summaryOf` (T12 / T4 / budget SummaryCols), the KPI cash-on-cash, the FY budget NOI, the latest quarterly DistHist (paid Oct = Q3) and the SP lines; an unsent draft (X-Unsent: 1) to Andy, cc Riley + Kara, with the budget workbook attached as "<Property> <Year> Budget Summary.xlsx" (an export save point is taken). Cash at year end and missing SP stay yellow placeholders.** **Prior-year distributions under the CoC row (gridHtml, `tr.returns.dist`): the template's DistHist in the 12 months before the budget start, each quarterly distribution in its budget quarter at its recorded annualized %; year = the quarterlies' $ ÷ capital; specials on hover only.** **Management fee by quarterly return (Troy): `inputs.mgmtReturns` [q1..q4] annualized (budget quarters; null = the fee %), typed in Assumptions ("Returns by quarter") or on the 6112 row's multi button (like LTL). `mgmtFeeFromMatrix` reads the template's ManFeeMatrix the template's way (a column covers returns above the column before it: CLND 4% · 5% over 12% · 6% over 16%); the quarter's fee months take that rate (`mgmtFeeRates` takes a per-month regular). Driver `byQuarter`, `noMatrix`, `rates` (per-month rates; the final-income refollow in routes.ts and the workbook export's 6112 formula use them). Chip %INC·RET.** **FLATLINE chip (was T12/12): the row menu's Flatline group holds T12 ÷ 12 × growth, $ per month, $ per year (driver `{method:'flatline', per, amount}` on an override line), the current one marked; grid formula chips carry a ▾ caret (`.drv-has`) to show they open options.** **LTL market growth off the rent roll GPR (ENGINE_VERSION 2026-11-19e; Kara / AGMO): the per-lease model (and flat mode's deepening) took its growth factor from 4994 = roll − flat HAP, so a +0.5% roll step read as +0.66% on every lease at AGMO. `mktGrowth` = gprGross[m] / gprGross[0] (falls back to 4994 when GPR is row-shaped).** **Summary subtotals head their rows (Troy: "Move subtotal rows on summary page to the top"): All properties first, then each region's subtotal, each portfolio's subtotal over its properties (renderSummary `bodyRows`); folding unchanged.** **Import review, GL by GL (Troy: "When I import/upload a Excel file, I would like for it to go through a GL by GL review covering all changes made ... notes, T12 revised, prior T12, Current Model T12, with columns in red where changes were made on excel ... accept, flag for review, or deny"): `POST /budgets/:id/import-draft` no longer applies anything. `draftChanges` (routes.ts) lists per GL the months the file changed (vs the Formulas sheet / export save point, closed months skipped) and a changed note, held on `inputs.importReview` {file, at, by, base, capital, rows[{gl, months, typed, note, status pending|flagged}]}; a later file replaces the same GLs and keeps the rest. `budgetView.importReview` (`importReviewView`) adds the current model months, the T12 (budget order) and the year totals. Editor card `importReviewHtml` (above the KPI tiles): Notes, Prior T12, Current model, Revised (Excel), Δ vs model, the file's 12 months with changed cells red (`td.irchg`), Accept / Flag / Deny per GL (+ capital), Accept / Flag / Deny all, "Apply decisions". `POST /budgets/:id/import-review` {decisions, capital}: a save point, accepted rows via `applyDraftRows` (typed cells + note, as before), denied dropped, flagged (and undecided) stay held. Only the budget draft import; the Apply-tab upload keeps its own preview.** **5157 = the 2027 template formula (Troy: "swap the non-admin formula and default to $150"; ENGINE_VERSION 2026-11-19d): projected new move-ins × the setup fee (`ADMIN_SETUP_FEE_DEFAULT` 150, typed in Assumptions / the line card as turnFees[5157]) + VCR admin fees = the template's new `VcrAdmin` sheet (parsed into `template.vcrAdmin`: counts by calendar month, current fee, cap) × (fee + `inputs.vcrFeeIncrease`, held to the cap). Replaces the T12 ÷ move-ins default and the seed rule (PY same month); a row shape or hand-typed line still wins. perTurn driver with `admin` + `vcr`; chip SETUP+VCR / SETUP. Templates pulled before the final release have no VcrAdmin: VCR part 0, chip says to re-upload.** **Summary tab: FY budget, $ per unit, portfolio subtotals (Troy: "Change budget column in summary page to be based off of 2026 FY Budget, as opposed to T12 Nov '25 - Oct '26 ... add a toggle to show per unit per year or month ... Add Portfolio Subtotal ... Make the subtotal rows collapsible"): `LoadedBudget.fyBudget` = the calendar year before the budget's (2026 for 2027): the linked CY budget statement when it is Jan–Dec of that year (`isFyBudgetStmt`, shared/annual.ts), else the newest budget statement on file that is; none = the linked one (`isFy` false, ⚠ on the cell). A new acquisition's pre-closing months come from the T12 as in budgetRefCal. It feeds `summaryOf` cyBudgetNoi (Summary tab "NOI vs <FY> bud", per-budget Summary panel, Excel Schedule via `ReviewArgs.fyBudget`) and every guidanceCheck "NOI vs current budget" (editor, Summary, /state). The engine still reads the linked `budgetCal`; nothing is built from fyBudget. Summary tab: a "$/unit/mo | $/unit/yr | Total $" toggle (`S.sumUnit`, localStorage `bt-sumunit`, default per unit per month) on Income / OpEx / NOI / Δ NOI / Δ EGI / SP and the compare columns in the $ modes; a subtotal divides by its own units; totals on hover. `SUM_PORTFOLIOS` (app.js): Minot 4 (CLND SPND TPND+TPNDC TCND; WYND stands alone), Williston 2 (ECND BCND), Basin 2 (FHND PHND), Bismarck 4, Jamestown 2, each closing with a lighter `tr.psub` subtotal inside its region. Every portfolio and region subtotal folds on click (`S.sumShut`, localStorage `bt-sumshut`); "Subtotals only" / "Expand all".** **Per-move-in income follows turnover (Troy: "It should follow turnover, and starting point should equal t12"; ENGINE_VERSION 2026-11-19c): 5105 / 5152 / 5157 default $/move-in = T12 ÷ the STARTING move-ins (the template's expirations, else the rent roll's, × (1 − the template renewal %)), not ÷ this year's move-ins (which cancelled, so the total never moved); a renewal % or expirations typed on the budget now move the year. A typed $/move-in always applies (over a row shape or a formula-set rule; a typed 0 = zero line). New acquisitions: a `perTurn` line is off the acquisition-plan overlay (`picked`), so the plan no longer freezes it at its level; its gap to UW shows. Driver adds startTurns / t12 / typed.** **ButterflyMX moved to 6324 (Troy: "Move butterflyMX to 6324"): the six 6324 rows in data/contracts/nd/2027.csv are now vendor ButterflyMX; a new `mode=remove` row (amount blank; `RepoContractRemove`, parsed into `removes`) takes a vendor off a GL on every deploy — review-workbook / budget-list rows on it are deleted, page rows stay and are reported. Six remove rows take the review's 6331 ButterflyMX copy off at CWND LHND NRND RRND DRND MWND; SmartRent / Salto / Luxer / Parcel Pending stay in 6331. A re-apply of the review workbook would put it back until the next deploy.** **Missed ND East contracts in data/contracts/nd/2027.csv (Troy: "Just cover items that were missed, skip adjustments"; swept against the 11/12 contract review): Nova sprinkler / backflow inspections (6921, April, on top of the line) CWND $3,500, LHND $1,350, NRND $1,120, RRND $1,715; NRND Midco bulk internet (6619) $1,224/mo Mar-Dec, on top. Fire (6917), pest (6918) and mats (6922) were already carried by the drafts; RRND flood (6110) not changed (Troy). Open: the six "6324 renewal" rows are ButterflyMX intercom (6331), already in 6331 via the review contracts.** **6324 licenses renewals for the six ND East sites in data/contracts/nd/2027.csv (Troy: "whole line"): annual, current + 5%, in the expected billing month — NRND $2,142 / LHND $3,748.50 Aug, RRND $4,599 / CWND $8,442 / MWND $2,552 / DRND $5,648 Oct (DRND Oct-Nov billed all in Oct); replace, whole_gl; $27,131.50.** **No smoothing or fit on a contract line (Troy: "If there is a contract, smoothing should not apply, nor should line fit"; ENGINE_VERSION 2026-11-19b): `buildLines` releases smoothing laid on a GL that carries a contract (an override with nothing typed; typed months stay), so the line rebuilds from its contracts; the generator's baseline takes no fit on such a GL (an add-contract's formula keeps its own months; fitLine already skipped contract lines); the Smooth tool is not offered on a contract line and refuses one; a formula set's smoothing replay skips them.** **TPND review (Troy: "TPND still showing a lot of incorrect info" / "Make sure export is correct too"; ENGINE_VERSION 2026-11-19a): (1) cash on cash counts the companion NOI by default — typed on the journal split, else the companion's newest actual statement (`companionT12Noi`, `LoadedBudget.companionNoi` {amount, from typed|t12, to, period}); the KPI tile says when it is missing; the export's Summary carries it on T12 / T4 / draft alike (Return incl. TPNDC NOI) and the Budget Worksheet T4; (2) `capUtilityRecovery` tests a split property's reimbursements against the bill grossed back up (`split`), so TPND's sewer / water recovery is no longer cut to 90% of its 58.89% share; (3) a default "last month, flat" line whose last month had no bill budgets the T12's own months (`lastEmpty`; TPND 6104 auto insurance was $0); (4) the RE tax from the bill carries `mfShare` and the labels say A / B are the whole property's.** 2026-11-18 — **Raw Data and Payroll tabs hidden on export (Troy: "Hide raw data tab and payroll tab on export"); a property workbook opens on Budget Worksheet | Summary, the hidden tabs still feed the formulas and the upload (right-click a tab, Unhide).** **Property workbook Summary = the budget-comps panel (Troy: "Summary tab formatting is not correct ... Should look like this, plus any additional data points of importance"): the Yardi-style `fillTemplateSummary` is gone; in a property's own workbook the Summary sheet is filled by the Budget Comps code (`fillSummaryPanel`, its fills / borders / formats), capital in C5 (Budget Worksheet C4 = Summary!C5; the upload finds "Capital Contribut…" by label), plus `PanelSpec.extra` from row 36 in the same style: a companion NOI counted in the draft's Return (TPNDC on TPND), 7500 Special Projects (T12 / T4 / draft, GR%), Cash Flow after SP, Return after SP, and the draft's return by quarter (annualized). Checked in Excel (rendered to PNG through COM).** **Budget Worksheet column V "% over T12" (Troy: "There needs to be a column for growth % over T12 in the export"): =IF(T=0,"",(R-T)/ABS(T)) on every row ("% over UW" on a Year-1 acquisition budget); blank, with the header saying so, when the T12 is not a full year of the property's own history (`ReviewArgs.histMonths`, the review's YoY rule).** **Budget Worksheet: column C (how each line is built) and row 2 (drift factors) hidden (Troy: "Jus thide column C" / "Row 2 needs to be hidden"); units and capital stay in C3 / C4 for the formulas and show in B3 / B4 ("Units: 341", "Capital: $…").** **Download-all zips by region (Troy: "If I download all, I want 3 folders broken down by regional"): `regionFolder` (routes.ts, same groups as app.js REGION_GROUPS: Minot, Williston-Watford, Bismarck-Jamestown, else the market or Other); /export/bundle.zip = <region>/<year> Yardi Uploads + <region>/Budget Drafts, /export/drafts.zip = <region>/<file>.** **Notes round trip (Troy: RMs edit and send back; "I dont need notes for budget upload at all"): Budget Worksheet column Z is "Notes" = the line's own note only (no automatic "REVIEW: +$X vs the T12 and no note" flags); the hidden Formulas tab keeps each note as exported (column Z, header Note); `parseReviewDraft` returns `glNotes` / `exportedNotes`; the upload sets a line's note when column Z differs from the export (a cleared note clears it; a line with no months gets one to hold the note) and reports them in `importResult.notes`. Capital is found by its Summary label (C51).** **Speed (Troy: "Changes are getting extremely slow"; Railway showed ~1s per contract edit and ~1.5s per Summary load): `saveLines` writes a budget's lines in one multi-row INSERT (500 a statement, was one INSERT per line, ~340 round trips per save) with ON CONFLICT DO UPDATE and duplicate GLs folded (the budget_lines_pkey clashes in the log); the Summary loads its budgets five at a time (`mapLimit`); an N/A mark / undo flips the cell and redraws the grid from what is loaded instead of reloading the Summary (`S.rvRerender`).** **Review grid: mark N/A by hand + YoY only on a full year (Troy: "Need to be able to mark NA" / "make sure % comparisons YoY are actually applicable and not based on 5 months of data"): migration 020 `app_meta.review_na` (rule id -> property code -> by / at / note; per region, for the property so it carries to next year), `POST /review-na {ruleId, code, na}`; a marked cell reads n/a ("marked", hover = who / when / what the check found, Undo) and leaves the To-look-at count; N/A button on every N / check-by-eye cell. The % over the T12 checks (pctOverT12 / nearT12 / maxOverT12) run only when the property has 12 months of its own history (min of the statement's live months and, for an acquisition, the months since closing via `postedSinceClosing`); else "only N months of history — no YoY %". RE tax on the bill / current accrual keeps its check.** **Review grid layout (Troy: "Spacing is wonky, and panes need to be locked"): fixed even columns (`RV_CHECK_W` 300 / `RV_PROP_W` 104 via colgroup), its own scroll box (`.rvwrap`, max-height to the window) with the region and property rows (thead, sticky; the second row offset by the first's measured height, `--rv-h1`) and the check column frozen; "Fix all" under the check name. A peak month that is the year's high but under 1.5x reads "Feb only 1.2x the other months (needs 1.5x)" instead of "Feb not Feb".** **Corporate formulas never take a curve (Troy: "Curve should not ever be applied to corporate formulas"; ENGINE_VERSION 2026-11-18e): `CORP_FORMULA_METHODS` (corpRate, suggested) join SHAPE_SKIP (another property's curve, `applyShapeFrom`, in the generator and the routes' final pass) and FIT_SKIP (fit to T12); the client's SHAPE_SKIP_M mirrors it.** **November gift cards + Fix preview (Troy: "November gift cards should be allocated at $500 per employee * allocation for november. Also, need better insight when hitting fix into what it is changing in what month for which properties, with ability to exclude some of the fixes"; ENGINE_VERSION 2026-11-18d): 6318 = its own months with last year's gift-card spike out + November $500 (`GIFT_CARD_PER_EMPLOYEE`, `inputs.giftCards` {perEmployee, month} / false) x the employees the Pay-rates roster allocates to the property, each at its allocation (`RosterLink.heads`, `src.staffHeads`; chip GIFT·NOV); no roster = the spike moves to November. `POST /review-fix` takes `dryRun`: per budget the months that change on the check's line and every line it moves along (the fix's own effect = a fresh build with vs without it), NOI before / after, how many other lines a stale budget's save also recalculates, and `recalcMain` when the fix is already the default; the Review tab's Fix / Fix all open that preview (`openReviewFix`) with a tick per property and Apply to the ticked ones.** **Review-checklist defaults + Fix buttons (Troy: "likely worth adjusting default formulas for some of the specific lines based on the checks, or at least making it adjustable from there. If one time, I would like for it to say in which month"; ENGINE_VERSION 2026-11-18c): `TIMING_DEFAULTS` / `inputs.timing` — 5178 rebates January, 6324 dues February, 6318 gift cards November, 6421 401(k) match February ('once': `spikeShare` of the GL's T12 moved to that month by `retimeOnce`, the rest on the line's own pattern, total kept; chip 1X·MON, no chip when the T12 has no spike), 6408 bonuses the same each calendar quarter (`evenQuarters`, chip QTR =); applied before the fee, never on contracts / review / hand-typed / plan lines. `FIXED_DOLLAR_GLS` (5117 5126 5155 5168 5140 5110) take no category / section / template growth, only a row %. 5110 = T12 flat (`RECOVERY_FLAT_GLS`); the delinquency chain is opt-in (`inputs.recoveryChain` or a typed recoveryPct). `GAP_FILL_GLS` 6614 / 6622 (`inputs.gapFill`): a missed month of a monthly bill (>= 9 of 12 billed) filled from the months either side before the formula reads it (`fillBillGaps`, chip GAP FILL). Review: 6934 passes when 6924 carries the Legend contract (Minot snow), 6102's quarterly Yardi bills are not "also high" (`alsoOk`), a plan line shows "UW plan · …" instead of N; `REVIEW_FIX_KINDS` cells carry `fix` (not on hand-typed lines, not on a one-time check with nothing one-time in the T12) and `POST /review-fix {ruleId, ids}` applies it (timing / glGrowth 0 + recovery off the chain / gapFill; a dropped line is budgeted again; plan lines come off the plan) after a save point; Review view: Fix per cell, "Fix all N" per row.** **No conjoined workbooks; the property workbook in the Yardi 2027 budget file's layout (Troy: "I do not want conjoined budgets like this" / "way too many extra tabs ... make it closer to the budget export workbook. Add the summary items"): the dashboard Export → "Budget Draft workbooks (one per property)" gives one budget's own workbook, or `GET /export/drafts.zip` (one file per property, standard names) for several; /export/portfolio.xlsx is no longer offered. A property's workbook (`template` in addReviewSheets: no prefix, annual) = Budget Worksheet | Payroll | Summary | Raw Data | Formulas (hidden): no Budget Comps or T12 tab. The T12 by month sits on Raw Data H..V row for row with the Budget Worksheet (`'Raw Data'!J20*(1+$D20)`); drift factors moved to D2 / E2:P2; row 4 = the template's monthly averages; R3/T3 Cash on Cash after SP. Summary = `fillTemplateSummary`: account summary (4 mo annualized, T12, CY budget, this budget, increase over T12 per month and per unit / month, % change rows), SP, AM fee, interest, mortgages, cash flow, capital (C51, the Budget Worksheet's C4 reads it), COC / COC after SP; side panel goal amounts, NOI (minus SP), management fee, financing, expected returns by quarter. The upload reads "Budget Worksheet" and finds Capital Contributions by its label. The all-sites builder keeps the older layout. **TPND cash on cash counts TPNDC's NOI**: `allocOut.cocNoi` (typed in the Journal split dialog), `companionNoiOf`, `kpis(lines, capital, companionNoi)` adds it to the cash flow for CoC only (KPI tile, returns row, dashboard, compare, export T4 / Summary).** **% increase over contract cost (Troy: "show a % increase to increase over contract cost in same months"): `inputs.contractPct[gl]`, an inline % box beside every CONTRACT chip; each month = that month's contract cost x (1 + %), billing months kept, 'add' lines raise only the contract part (`contractLine` 5th arg; driver `pct` + `cost` by month; items carry `months` / `byMonth`). Every contract line now has the CONTRACT·RV look (teal chip, teal months, hover = what bills that month and the %). Excel: contract months = ROUND(cost x (1 + D), 2), split after. ENGINE_VERSION 2026-11-18b.** **Review workbook export shows the math (Troy: "the cell references to the hard coded values make it hard for anyone to adjust to understand what is happening. that tab is a reference point, so should be hidden and not referenced"): Budget months are the line's own arithmetic on visible cells — `'T12'!E10*(1+$D10)` (same month / T12÷12 / last month / 1-2-1 weighted, MROUND, the within-year drift factors in E4:P4 off D4), `$C$3*$D/12` corporate rates, `ROUND(prior-month 5500*$D,0)` fee (TPNDC income and the split in the formula), `4994*$D` % of GPR with the rate worked out on the T12 sheet. Column C = notes (how the line is built), D = Increase Factor (blue input), as the FHND workbook. New visible `T12` sheet (history by month in the budget's order, row for row). Every formula is checked before the file is written (`settleMonthFormulas`: each one worked out with the tool's numbers pinned for what it reads, `fillCachedResults` `pinned`) and kept only if it gives the tool's number to the cent; anything else (rent roll, contracts, RE tax, drift-rescaled same-month lines, fits / smoothing) is the tool's number as a value. The Formulas sheet is hidden and read only by the upload and the bold-red rule (per row: differs from it by ≥ $0.01).** **TPND / TPNDC (ENGINE_VERSION 2026-11-18a): the TPND split default adds 6924 (the Oct-26 statement splits the Legend contract exactly 58.89 / 41.11); `allocOut.feeIncome` puts the companion's income (TPNDC / Chevron, with an optional calendar-month step) in the management-fee basis, so TPND's fee is the agreement rate (4%) on TPND + TPNDC income and the split then takes 41.11% of it (replaces the 8.44% stand-in); `mgmtFeeOnIncome` now keeps the split and the companion income (it was rebuilding TPND's fee at the full rate) and the hand-edit re-follow counts the companion income. Editor: More → Journal split… (companion income, step month / amount, fee %). Verified: history lines on the split GLs post net (Oct-26 statement).** **Elevator service (GL 6916) for the six acquisitions in data/contracts/nd/2027.csv: LHND / MWND / DRND $525/month, RRND / NRND $350, CWND $700; every month, replace, whole_gl.** **Corporate guidance stays off the acquisition plan (Troy: accounting fees overwritten on UW-plan budgets): `corpGuidanceLine` (corporate rates, BudgetSuggestions lines such as 6102 accounting / 6350 / 6315 / 6331, template zero-outs, and 6108 insurance at a normal site) joins `picked` in buildLines, so the plan never lays over them; an elevated UW insurance rate (`uwInsuranceRate`, CWND / RRND) stays on the plan.** **Formula sets carry everything a budget was built with (Troy: CWND did not transfer to RRND): `FormulaSet.lines` (row-tool lines: WAVG / T3 / seller line / Minot $/unit / T12 curve as their drivers, links to another GL, smoothing on top of a formula line, whose formula is now saved too), `assume` (vacancy % average and by month, % of GPR lines incl. DQ, collections / recovery / fee %, utility recovery, acquisition-plan fit, compare-card targets; Apply dialog checkbox, on by default) and `ties` (compare-card ties on plan-run budgets as keys + target, re-solved on the receiving budget's own UW; the tie route records `acqTieKeys`). Applying a set releases formula overrides (`formulaOverride`) on the GLs it covers, then the browser replays the lines / smoothing / ties on the receiving property's own data (`replayFormulaSet`, `fcReplay`) and reports what carried and what did not; a new budget started on a set replays it too (GET /formula-sets/:id). Hand-typed lines are never touched. The acquisition plan chip is now just "UW PLAN" ("· TIED"); the pace / fit explanation moved to its hover in plain words.** **Summary is the main page (opens first, first tab). Its compare columns condense: Fixed (insurance + mgmt fee + RE tax) and Maint (R&M + rehab) each show one column and break out on a header click (`grp` / `in` on SUM_COLS, saved per browser as bt-sumopen; a group is green when every member meets its own guidance); NOI x-Fix = NOI with the fixed lines added back; SP $ column (compareOf `sp` / `spRef`, budget dollars in every view, T12 posted on hover); the Budget column is gone (period / overrides on the property hover).** **2027 special projects for all 15 ND sites in data/contracts/nd/2027.csv from "ND 2027 SP by GL 11.18.2026": one annual row per site and SP GL (vendor "2027 SP: <GL name>"), billed in December, whole_gl, the review items in the note; $2,316,179 ties to the SP review total.** 2026-11-17 — **Landscaping (GL 6924) for all 15 ND sites in data/contracts/nd/2027.csv from Troy's "ND 2027 Landscaping Budget by Contract" workbook (Minot Legend contract, Williston 2026 billing, Bismarck Lang's, Jamestown placeholders; +3% where no 2027 contract), with the new `whole_gl` column: the file's rows are the whole GL for that site, so review-workbook / carried-over contracts on 6924 are removed (page rows stay, logged).** **Contracts register: one table per region (migration 019) is the source of every budget's contracts; a Contracts page edits it row by row (each change recalculates that property's budgets); the per-budget dialog and the review workbook write into it; data/contracts/<region>/<year>.csv loads on every deploy (a row changed on the page keeps the page's version).** **Gutter contracts bill in March (spring) and November (fall) on every budget (`gutterSchedule` in contractMonths). ENGINE_VERSION 2026-11-17b.** **Seasonality from another property: one step for the whole budget (More → Seasonality from another property…, ECND preselected) or a section; the curve is laid on at the end of the build so no formula undoes it; on a budget with months it does not have (PHND / FHND) only those months follow the curve, at the property's own level; formula sets and copy-formulas carry the picks. ENGINE_VERSION 2026-11-17a.** **Editor grid when zoomed / scrolled: the GL code column is exactly 52px (border-box; it was 44px, so scrolled months showed through an 8px strip beside the pinned name), section header labels stay put (`.secstick`), distribution rows pin their first cell, a shadow marks the pinned edge; tighter grid / tiles below 1600px and 1350px CSS width, side pane under the grid below 1450px, KPI tiles share one row.** 2026-11-16 — **Audit rules 7 and 1: a new acquisition's recurring line never budgets a $0 month (`fillDeadMonths`, seasonal index from a comparable GL); utility reimbursements tested by group and reset to 90% of their expense when over 100% (`capUtilityRecovery`). ENGINE_VERSION 2026-11-16e.** **Budgets page by region (Minot, Williston / Watford, Bismarck / Jamestown; `regionGroup`), % against each budget's target instead of dollars (NOI / Income / OpEx vs UW for new acquisitions, growth over the T12 for the rest, guidance colours), property name opens the budget; Summary and its Review view in the same region order.** **Vacancy % typed for any month: a VACANCY % OF GPR row of boxes under 5031 in the grid (`inputs.vacancyMonthPct`, `vacancyMonthOverride`) sets that month to % × GPR over every formula, fit and the plan. ENGINE_VERSION 2026-11-16d.** **The % of income management fee is rebuilt on the final prior-month income as the last step of every annual build (`mgmtFeeOnIncome`); a new acquisition's collection rate falls back to the T12, then the plan, when the posted months collected nothing. ENGINE_VERSION 2026-11-16c.** **Export ↔ upload round trip: formula months link to a new Formulas sheet (still formulas in Excel), a typed number turns bold red (conditional format), and an upload hard-codes only the cells that differ from what was exported — every other line stays on its formula; Budget sheet column widths are Troy's.** **New acquisitions: current DQ defaults to the UW's vacancy + DQ share of GPR (Year 1 / Year 2 blended by months) less the budget's vacancy (`uwDqBundle`), so prior period collections follow a DQ every month; a typed DQ % is of GPR and a cleared box returns to the default; the compare card's UW basis shows the blend for the year; the 2026 budget reference carries Jan–Aug from the T12 (seller actuals by GL) (`budgetRefCal`, `fillCalMonths`). ENGINE_VERSION 2026-11-16a.** 2026-11-13 — **Taxes never go down: every tax line (6113 / 6116 / 6117) budgets at least its trailing-12 × 1.03, whatever built it (`taxFloor`, last step of buildLines on annual budgets; FLOOR T12+3% chip). ENGINE_VERSION 2026-11-13g.** **Plan-run acquisitions: typed DQ / collection / recovery / fee % win over the posted rates; compare-card ties work (category plan lines scaled, `inputs.acqTie`); formula sets carry the source's off-plan lines and plan-line fits. ENGINE_VERSION 2026-11-13f.** **Plan-run acquisitions: a % or formula picked on a row / section takes that line off the plan (`inputs.offPlan`, OFF PLAN chip, row-menu toggle).** **Assumptions dialog reorganised into collapsible sections (most-changed first, explanations on hover, method-only fields hidden).** **2027 change spec: exports store what every formula computes + full calc on load; payroll sheet months = the engine's; part-year CY budgets annualized; T12 basis printed; RE tax from the bill (Riley's inputs, all 12 sites on the spec table); fee off the acquisition plan; months from another property's curve; pest fee per occupied unit. ENGINE_VERSION 2026-11-13e.** **RE taxes = the current monthly accrual (latest month that repeats) × (1 + %), flat, on every budget; formula-set increase %s no longer pull a plan-run acquisition's lines off the plan (CWND taxes 264k → ~408k). ENGINE_VERSION 2026-11-13b.** **The saved ND review workbook applies itself to a site's budget the moment that budget is made (no budget needed when it is dropped).** **Grid "Overall" column: what each line and subtotal comes to on its own basis (vacancy % of GPR, fee % of income, burden % of wages, insurance $/unit, net DQ % of GPR, growth for the rest), hand-typed cells included.** **New acquisitions: DQ / collections / recovery / collection fee built from the posted months (DQ every month, collections on the prior month, no recovery without bad debt); "Most recent month, flat" back on the formula menus; cash-on-cash row moved under total interest expense. ENGINE_VERSION 2026-11-13a.** **Returns row under NOI: cash-on-cash annualized by month or quarter, distinct green row in the grid.** **Plan-run acquisitions: fit to T12, smoothing and section formula / % picks work and show again (fit keeps the plan's year total). ENGINE_VERSION 2026-11-12h.** **Review workbook rows already applied as REVIEW lines can be re-filed under Contracts & known costs (`POST /review-apply/refile`, Data page "Re-file contracts").** **Plan-run acquisitions: a formula picked on a row (shape, increase %, borrowed % of wages) is no longer laid over by the plan — the line keeps its numbers and its own chip. ENGINE_VERSION 2026-11-12g.** **New acquisitions' T12: the months before closing are the seller's actual dollars (seller T12 saved with the 2026 acquisition budget) split over our GLs by that budget's same-month mix; posted months as posted.** **New acquisitions with a rent roll: GPR and loss to lease are no longer laid over by the plan — the roll × the monthly steps (the February increase flows through), the gap to UW shows as variance. ENGINE_VERSION 2026-11-12f.** **Delinquency chain: PPC follows Current DQ whatever its formula, bad debt recovery = T12 rate × debt uncollected after 60 days, collection fees = 50% of recovery; NET DELINQUENCY subtotal row in the grid. HAP back on its own line (4994 = roll − HAP, 4995 / 4996). Plan-run acquisitions show UW chips and no T12 formulas / fits / badges. ENGINE_VERSION 2026-11-12e.** **New acquisitions: the compare card is no longer 0% everywhere — the fit % now moves each category's LEVEL toward its pace since closing (posted ÷ UW-expected for those months, held to 75–133%), not just the GL mix; the T12's pre-ownership months follow the seller T12's pattern instead of a flat average; a "seller T12 by category" chip shows the seller's months under each grid subtotal. ENGINE_VERSION 2026-11-12d.** **HAP is GPR: 4994 carries every unit at market rent with HAP inside it, the HAP lines (4995 / 4996) budget $0, and the T12 / CY budget / acquisition-plan columns fold HAP into 4994 too (`foldHapLines` / `foldHapCal`). ENGINE_VERSION 2026-11-12c.** **New acquisitions' calendar year rebuilt: each category's level is n1/12 of the Year-1 plan + n2/12 of it on the UW Year-2 trend (the plan's months are no longer copied); months are shaped by the property's own history (posted since closing + the seller T12) for utilities, utility / other income, admin and marketing; the Year-1 NOI check counts completed months as actuals. ENGINE_VERSION 2026-11-12b.** **Review checklist: ND carries the ND 2027 Budget Review sheet's checks (gift cards, concessions / vacancy never positive, bad-debt recovery ≈ T12, fixed fees ≤ +3%, software ≥ $275/mo, sewer / water monthly, fire inspection, pest fee; ND consulting no longer $425).** **ND review apply files contract rows under Contracts & known costs (inputs.contracts, CONTRACT·RV lines that survive a recalc) instead of locked lines; the acquisition plan never overrides a contract line. New acquisitions are scored against UW (uwCheck: NOI / income / expenses vs UW for the year, Year-1 NOI, CoC weighted Y1/Y2 by months, NOI posted since closing vs plan) instead of the annualized T12.** Earlier the same day: **Dashboard is ONE table (Troy: "why is this two different tables?"): `renderDash` lists every property for the budget year picked with its budget's figures on the same row (Income, OpEx, NOI, Δ NOI / Δ EGI, Guidance, CoC, status, updated), the reports pill (click → the reports on file), Open / + Start; not-started properties keep a row. Export / Recalculate with nothing ticked act on the year's budgets. Insurance: only an ELEVATED UW rate is kept (`elevatedInsuranceRate`, > 10% over the $275 guidance: CWND / RRND $360); the $285 sites go to $275.** Earlier the same day: **Review apply + guidance follow Troy's corrections: trash (5169) and pest (5158) never fold into 5170; a site is never cut below its own UW insurance rate (CWND / RRND $360, LHND / NRND / DRND / MWND $285) — in the apply plan, the guidance check, the compare card and the Summary.** Earlier the same day: **The ND budget review workbook is dropped ONCE on the Data page and saved; the Data page's "ND budget review workbook" card shows which sites it has gone into and opens Preview & apply from the saved copy (no re-drop; the dashboard Export entry is gone).** Earlier the same day: **ND 2027 Budget Review workbook → Apply: previews the workbook's Apply tab (set / floor / add / reclass / rate) on each site's budget, applies ticked changes after a save point; applied months show a REVIEW chip, bold teal, hover = the review row behind each number. `shared/reviewApply.ts`, `/review-apply/preview|apply`.** Earlier the same day: **UW basis vs actuals: the UW book importer reads how each category was underwritten (Year 1 / Year 2: per unit, % of GPR / EGI, % increase, Ryan estimate); new acquisitions' compare cards show it under each category plus a Posted (since closing, annualized) column coloured against the UW. Re-upload the UW books to pick it up. See "UW basis vs actuals on the compare card".** Earlier the same day: **Budget review checklist: the Summary tab has a "Numbers | Review" switch; Review checks every budget against per-region rules taken from Troy's "Budget Review" workbook (January rebates, April accounting fee, November gift cards, bonuses each quarter, snow removal, KC-only Healthy Homes...), Y / N / n/a with notes. `shared/review.ts`, `app_meta.review_rules` (migration 018), Settings → Budget review checklist.** Earlier the same day: **Payroll lines can borrow their % of wages from other properties PER LINE, pooled across several or a whole region (`inputs.burdenFromGl`, row menu "% of wages from other properties…"); see "Payroll ratios from another property".** Earlier the same day: **New acquisitions: the whole calendar year now runs off the acquisition (Year-1) plan — Year-1 months from the plan, later months the plan's same months × the UW Year-2 trend, rows fitted to posted actuals within each category (`inputs.acqFit`, default 50%), turn lines on the turn curve; category totals, Year-1 NOI and calendar NOI stay on UW. The Compare card, Summary and dashboard compare these budgets to "UW <year>" by default; ties on them scale the category's plan lines (2026-11-13f; see "The whole year from the acquisition plan"). ENGINE_VERSION 2026-11-12a.** Earlier the same day: **Compare card: "Tie to T12 | T3" toggle (Troy: "Need an option of which to tie to, T3 or T12. It can be a toggle"). `inputs.tieBasis` ('t3' or unset), saved by `POST /budgets/:id/tie-basis` (no recalculation). On T3 the Target column is growth over the T3 annualized, kept in `inputs.growthTargetsT3` (T12 targets untouched); `POST /tie-growth { basis: 't3' }` turns it into the same dollar subtotal (T3 sub × (1 + %) as growth over the reference) and ties with the usual mechanics; refusals quote the T3 basis. On T3 the boxes carry no guidance numbers and "fill blank" hides (guidance is over the October T12); a typed target colours Δ% T3, Δ% T12 keeps the guidance colours. Target boxes and "fill blank" now save through `POST /budgets/:id/targets` WITHOUT recalculating (they used PUT /budgets/:id, which rebuilt every line — on a budget built on older formulas, typing a target moved numbers).** Earlier the same day: **Compare card: a "Δ% T3" column after "Δ% T12" (budget vs the T3 annualized, `t3DeltaCell` in tieGrowthHtml; display only, guidance and ties stay on the T12; shown only when a T3 is on file).** Earlier the same day: **Guidance colours are direction-aware, pegged to the 2027 memo: income numbers are floors (above = green), expense numbers ceilings (below = green), with derived targets for every row that has no number of its own (GPR / other income at the income floor, contra lines by share of GPR, the fee no faster than income). New settings `expenseMax` 3.5% / `payrollMax` 4% (the memo's top of range). Same rules on the Summary tab, the compare card and `guidanceCheck` (dashboard scorecard, export check). Summary growth now on the signed reference like the card.** Earlier the same day: **(1) Summary tab rebuilt as ONE table in the dashboard Budgets layout (no per-region cards): property, budget, income / OpEx / NOI, Δ NOI / Δ EGI, guidance, then every compare-card subtotal (income detail behind a toggle), NOI vs CY budget, CoC, status, updated; a subtotal row closes each region and an all-properties row closes the table; view toggle Δ% / Δ$ / budget $ / T12 $; cells green inside the exec-team guidance, red outside (same numbers as the tie card's empty target boxes), always vs the T12 for annual budgets (UW Y1 for acquisitions). Server: `compareOf` in routes.ts on GET /summary (computeTieout, same as the compare card) + `guidance`. (2) Smooth catches sudden DROPS too (`smoothGentle` step 3). (3) Saved formula sets carry "Zero out row" (an override with driver zero, all months 0) and the increase %s as picked (`FormulaSet.row.glGrowth` on every formula line + `row.secGrowth`); sets saved earlier need re-saving.** Earlier the same day: **Payroll: (1) a Regional Manager's rate is never reset from the payroll detail report (that report carries only the properties' 70% of the check, so RM pay and the raise on it were 65-70% of full); the workbook's full Annual stays, and the 70/30 MI split is applied once, on the allocations. (2) Open positions (name Open / Vacant / TBD / New hire, `isOpenSeat`) budget at `OPEN_SEAT_PCT` = 75% of full wages, in the roster wages (`annualWagesByGl` / `monthlyWagesByGl`) and the Wages-sheet model (name in column C; `openRows` counted). (3) Raise re-point matching gains a SEAT pass: an unmatched raise follows a unique same position + same property split onto a genuinely new row (`how: 'seat'`), shown separately in the preview.** Earlier the same day: **Raises survive a re-dropped payroll sheet: re-pointing a cycle (PUT /payroll/cycles/:id with staffingSnapshotId) now previews first (`dryRun`) and carries every raise. Same key as-is; a changed key (Prism ID added, grid vs roster format, "Last, First") is re-matched by a unique name (`matchRaiseKeys` / `personNameId` in shared/payroll.ts). A person whose home region moved gets their raise copied into the new region's open iteration. Unmatched raises are kept and listed, never deleted. Raise-workbook imports match keys the roster no longer has by the Employee column (`resolveRaiseKeys`). "↻ Use latest staffing" shows the preview in a confirm. Tests: test/raise-carry.test.ts.** Earlier the same day: **Saved formula sets now carry T12 FIT on engine-built lines (% of GPR, corporate rate, …) as `FormulaSet.fit` (history lines keep it on `rule.fit`), and the row picks the rules cannot carry: payroll 64xx and 6350 shape / raise % / MROUND as `FormulaSet.row`. applyFormulaSet restores both, and copy-formulas hands engine-line fit in the copied sections to budgets and sets. Before this, those picks were dropped when a set was saved, and applying a set wiped them. Sets saved earlier need re-saving.** Earlier the same day: **Editor side pane is resizable: drag the grip on its left edge (300px to 70% of the window, saved per browser as `bt-side-w`; double-click resets to 400). A hand edit to an income line now re-follows a live % of income management fee (`refollowMgmtFee` in shared/annual.ts, called from PUT /budgets/:id/lines/:gl after the dependent passes): each month keeps its own fee rate on the new prior-month income, January stays fixed when it runs on the CY budget's December. Before this, NOI on the KPIs and the Compare card lagged until a recalc.** Earlier the same day: **Monthly trend: quarterly breakdown under the chart (`trendQuarterHtml`) — for each series picked in the legend, a row per year shown (this budget, the T12 / CY-budget reference, each prior-year T12), Q1–Q4 $ with the share of the year, quarters in the budget's month order. Prior-year T12s now carry income and expense too (`priorT12[].income/expense`), drawn dotted for every picked series, not just NOI**; 2026-11-11 — **Quarter shift never moves fixed-schedule lines: insurance (P6), the fee (P7), RE & PP / franchise taxes (P8), payroll (P10), corporate rates and suggestions (`qShiftLeverOk`, shared/annual.ts; mirrored in `openQShift`). A saved shift that picked one simply leaves it alone**; **One flat option: "Flat + growth over T12…" (T12/12). Annual budgets no longer offer MAN "Flat — annual $", "Flat — $ per month", "Start $/mo + growth" (a hard-coded cell is the override), "Average of active months" or "Last actual month, flat" (`RETIRED_SHAPES`: lines already on them keep them, labelled retired); the seasonal-curve choices (CURVE, T12C) show only on GLs with a real curve (`glHasCurve`), and a "curve" line on a GL without one shows T12/12, which is what it is**; **FIT chip on every fit-able grid row (`fitChipHtml` / `openFitChip`): faint dashed "FIT" when off, "FIT n%" when set; click → 0/25/50/75/100 or a typed % — the same `baseline.glFit` as the row menu and the section box**; **Unit Availability import counts every unit's market once, whatever its status: pre-leased units listed only by an Applicant / Future row were dropped (CLND 11/9: 8 units, $12,325/mo; GPR $477,985 instead of $490,310). Both 11/9 and 11/11 reports now give the same market total for all 15 sites**; **GPR base is ALWAYS the linked rent roll's market total (all units): `loadBudget` sets `inputs.gpr.baseMonthly` from the roll on every load, so a relink moves GPR with loss to lease / HAP / lease ends; the base box is read-only while a roll is linked; an override is a hard-coded cell on the 4994 row (Troy: "rent rolls only")**; **Loss to lease: month 1 is the rent roll (market − rent − HAP, no re-pricing before it is shown); a lease re-prices the month AFTER it ends, at that month's market, so leases ending between the roll and the start re-price in month 2 (`ltlModelCore`, domain.ts)**; **Compare card: an empty target box ties to its guidance number (tie shows only when the row is outside it; NOI, a floor, still needs a typed number); the tie button shares the Target cell and the table scrolls rather than clipping it**; earlier: **prior-year T12s as dotted NOI lines on the trend chart; guidance as single numbers + fill blank targets; quarter shift recommends lines and can phase in the increases**; **HAP inside GPR (GPR + HAP = rent roll GPR, LTL excludes HAP); typed first LTL month runs on; formula chips beside every choice**; **quarter shift: move NOI share between quarters on picked lines, year totals kept** (see "Quarter shift"); **HAP subsidy held out of the loss-to-lease burnoff** (it was being counted twice; see "HAP is not loss to lease"); fit to T12 on any GL; guidance in the tie card's target boxes; **2027 exec-team guidance scorecard** + Total Rental Income / Total Income ties with a picked lever + template-first New budget dialog again (see "2027 budget guidance" below); **2027 Budget notes pass** (contracts & known costs, one-time items out of the T12, flat-fee package schedule, TPND→TPNDC journal split, required lines, 6108 $275, snowContract curve; see "2027 Budget notes pass" below); **regions: North Dakota / KC East toggle in the banner, each region's data in its own Postgres schema** (see "Regions" below); GL-based row options (own T12 actuals, T12 total on a curve, weighted average) use the row's own GL with no picker on annual budgets; Shift-click picks another line (`S.pickOther`); 2026-11-10 — hard-coded CELLS (the months typed by hand, `driver.hard`) show bold in one dedicated colour in the grid and the Excel exports; no negative budget months on history-based lines (`foldCredits`); Smooth rounds to $5, never leaves a negative month and shows as a SECOND chip beside the line's formula chip; "Formula for lines…" applies one formula (incl. the turn curve) to ticked lines in bulk; RE taxes grow 3% by default (`RE_TAX_DEFAULT_PCT`); dashboard "Recalculate…" re-runs many budgets with a before/after preview (`POST /budgets-recalc`); section formulas: one pick on a section header sets how every history-based line under it is built, and More → "Copy section formulas to other budgets…" gives chosen sections' formulas to chosen budgets / saved sets with a preview (`sectionFormulaSource` / `copyFormulas`, `POST /budgets/:id/copy-formulas`); Year-1 plan inside the annual budget: a new acquisition's calendar-year budget takes the months still inside ownership Year 1 from its Y1 (UW-tied) budget on every line through NOI (`applyY1Plan` / `y1Check`, `inputs.y1Plan`); every export formula now carries a stored value so nothing is blank in Protected View (`src/xlsx-calc.ts`); the budget-comps panel is in the Excel exports (`Budget Comps` sheet per property, `Portfolio Comps` + `Schedule` in the all-sites workbook, live formulas + the workbook's colour scale; `src/xlsx-summary.ts`), on-screen Schedule gets the colour scale and drops trend windows nobody has on file; Summary tab (Schedule table by region) and a per-budget Summary view in the budget-comps workbook's formatting, with renameable column headers; payroll ratios and monthly shape can be borrowed from another property (`inputs.burdenFrom`); section increase % boxes on the grid's section headers (`baseline.secGrowth`); Payroll tab opens on All regions with finalize-all; raise import skips zeros and reads a typed New rate as a raise (RM files import in any order); 2026-11-09 — "Flat + growth over T12" (any row-chosen shape) now works on every line, engine-driven ones included; first-year management fee for the first 12 months of ownership, start-up months of a new acquisition left out of its history; saved formula sets (picked when a budget starts; GRKS rules are no longer a silent default), within-year cost drift on expense lines; reviewability pass (dropped lines, chip key, formula-version stamp, defaults-in-use card, export check), vacancy on a carry-over curve from the last actual month, prior-period collections capped at delinquency; loss to lease: market growth deepens every lease and a reset burns only the burnoff share (`ltlModel` growth); vacancy is an annual average shaped by lease expirations (`vacancyByMonth`); roster raises start in the cycle's effective month (editable on the Payroll tab); Δ% T12 column; annual budgets take wages from the Payroll tab by default (roster + raise entries, drafts included; `src/payroll-data.ts`, `inputs.wageSource`); 6310 corporate rate follows the budget year (2027 workbook rev2: $58.17/unit/yr + $513/mo), Minot sites are subjects with the role editable in Settings; editor view pass (quarterly % rows on totals, trend chart axis fitted to the data instead of zero, T3-annualized reference column after the T12 in the grid and the compare card, whole-dollar cell display); flat-fee utility billing (reimbursement income = last actual month × budgeted occupancy, `utilities.billing`), Enter on an assumption box moves to the next row; payroll template tie-out (a Payroll Budget Workbook property sheet imports as a reference: rows under the payroll GLs, Δ rows under 6470, toolbar chip); 2027 template release reviewed (TEMPLATE_2027_REVIEW.md: take/skip per GL, payroll workbook imports as a staffing report, 2027 HRIS titles mapped); payroll burden ratio applied month by month, employee rent carries its last actual month; multi-input Fx chips open a GPR-style popover (LTL renewal % + burnoffs; corp rates, interest); 2026-11-05 engine fixes (RE tax off T12, typed category % precedence, roll as-of date for pre-start leases).
> Earlier: 2026-09-10 — actualized months (partial-month rule; section above Exports); 2026-08-20 (initial build + seller-T12 shapes + monthly comp sets
> w/ per-unit basis + ND payroll model).

## What this is

> 2027 budget season: `TEMPLATE_2027_REVIEW.md` is the per-GL take/skip review of Monarch's
> 2027 template release (instructions + payroll workbook) and what still needs a real Yardi pull.

Budgeting web app for Monarch properties. Replaces the FHND/PHND Excel budget workbooks for
**new acquisitions** (Bismarck 4: cwnd/lhnd/nrnd/rrnd, Jamestown 2: drnd/mwnd), with an
**annual-budget mode planned** (phase 3). Node + TS + Express + Postgres; vanilla-JS SPA;
Railway deploy. Local dev: Postgres 17 `budget_tool` DB, `npm run dev` on port 3100.

```
Browser (public/app.js, single file, no framework)
   │  fetch /api/*  (session cookie)
   ▼
Express (src/server.ts) ── static: public/
   ├── src/auth.ts        shared-password login; admin = ADMIN_USERS env allowlist
   ├── src/routes.ts      ALL /api endpoints (async errors → JSON 500)
   ├── src/change-log.ts  change_log: queued + batched writes, per-budget tags, line diffs (admin log under More)
   │     ├── src/importers.ts    xlsx parsing: UW book / rent roll (2 formats) / comparison
   │     ├── src/csv-export.ts   Yardi Voyager budget ETL CSV (byte-exact, tested vs real file)
   │     └── src/xlsx-export.ts  review workbook (Budget grid w/ formulas, Summary, Raw Data)
   ├── src/db.ts          pool, query, tx
   ├── src/migrate.ts     migrations/*.sql in order on boot (_migrations table)
   └── src/seed-if-empty.ts  first-boot: seed/coa.json (385 GL accounts) + ND portfolios/properties
shared/domain.ts          ALL business math (pure, unit-tested): rollup, curves, allocation,
                          generation, regenerate, rebalance, tie-out
shared/review.ts          budget review checklist rules + their check (pure, test/review.test.ts)
shared/companion.ts       the companion book built on its parent (TPNDC on TPND): lines, recoveries, billing, fee fixed point (pure, test/companion*.test.ts)
```

## Regions — ND, KC East and Copeka (Troy 2026-11-11; Copeka 2026-12-08)

Copeka (`copeka` schema; ps, rw, bvks, ftks, myks, ccks, mpks, swks, vwks; vgco 2026-12-08 via migration 023, since the seed only fills an empty region) was added like KC East: one line in
`REGIONS`, its seed portfolio (names = codes, 0 units until a rent roll / Settings fills them), `REGIONS_UI`, a purple
banner rule, and review defaults = the shared `COMMON` rules (`DEFAULT_REVIEW_RULES.copeka`). A new region is those five spots.

"A fork of the budget tool for KC East… a toggle between ND and KC… the data for each separate."
One app, one deploy, one login; **each region is its own Postgres schema** holding the full table
set. ND stays in `public` (nothing moved); KC East (agmo, fpmo, pwmo, trmo, wlmo) lives in `kc`.

- `src/db.ts`: `REGIONS` (key → label, schema), one pool per region; a non-public pool pins
  `search_path` to ONLY its schema, so a query can never fall through to the other region's tables.
  `query`/`tx` pick the pool from an AsyncLocalStorage (`inRegion`, `currentRegion`; default 'nd').
- The region comes from each request: `X-Region` header (the SPA's `api()` sends it) or `?region=`
  (download links, via `rUrl()` in app.js). `regionOfRequest`; unknown/missing → 'nd'.
- Both routers' `h()` wrappers run the handler inside `inRegion(regionOfRequest(req))`, NOT a
  middleware alone — multer's stream callbacks lose the async context. A new route MUST go through
  `h()` (or call `inRegion` itself) or it will silently read/write ND.
- `src/migrate.ts` runs every migration once per region (`create schema if not exists kc`, its own
  `_migrations`). Keep migrations schema-unqualified (no `public.`). ND-specific data migrations
  (010 Minot) are harmless no-ops in `kc`.
- `src/seed-if-empty.ts` seeds each region (COA + its own portfolios). KC sites seed with name =
  code and 0 units until a rent roll / template drop or Settings → Properties fills them.
- Sessions stay on the ND pool (`public.session`), so one sign-in covers both regions. `app_users`,
  `app_meta` (title, default formulas), formula sets, payroll cycles, uploads: all per region.
- Client: `S.region` per TAB (localStorage `bt-region` only picks the next load's default), so two
  tabs on different regions never cross-write (budget ids overlap between schemas).
  `switchRegion()` drops the open budget, undo stack, payroll working set and upload preview, then
  reloads `/state`. KC gets a blue banner rule (`body[data-region=kc]`).
- Hard-coded ND rules (FLAT_FEE_PROPERTIES, Minot comps, ND payroll regions) key on property codes
  or uploaded data, so they don't apply to KC sites. Corporate rates and the GRKS rule file are shared.

## Quarter shift (Troy 2026-11-11: "shift some of the NOI share from one quarter to another, ie, aggressive Q4 and conservative Q1")

- Rule on the budget: `inputs.qShift = { targets: [Q1..Q4 share of the year's NOI, null = absorbs the
  rest in proportion], gls: [picked expense GLs], vacancy: bool, floor?: 0.5 }`. Re-solved on every
  build (`quarterShiftSolve`, shared/annual.ts, called at the end of `generateAnnualLines` after the
  journal split), so Recalc keeps the shares; nothing is hard-coded.
- Levers are only what Troy ticks: operating-expense lines (6101–7069, not the fee, contracts, debt,
  zero / dropped / typed lines, and never insurance, RE & PP taxes, payroll or corporate rates — their
  months follow a schedule) and/or vacancy timing (5031 on the vacancy formula). Each lever keeps
  its year total penny-exact. Method: one % change per quarter shared by every lever, each lever then
  renormalized to its own year total — a $0 quarter stays $0 and each line keeps its seasonality
  (an earlier per-lever allocation blocked the whole shift on any line with an empty quarter). No
  lever's quarter goes below `floor` (half) of its formula amount: bisection finds the largest share
  of the move that fits (`lam`); short of 100% the driver says `capped`. When vacancy moves, the fee is
  rebuilt (`buildFee`, it follows prior-month income) and the split re-applied (`allocLine`); passes
  re-measure NOI until it lands. Year NOI is unchanged with expense levers; vacancy can move it by the
  fee on December's income (billed next January).
- `POST /budgets/:id/qshift {targets, gls, vacancy, apply?, clear?}` → `report {before, after, moved[],
  lam, capped, targets, landed}`. Apply is refused (400, nothing saved) when capped, when nothing could
  move, or when the shares do not land after typed lines / the Year-1 plan months are laid on.
- UI (in the existing place, not a new pane): the NOI total's "% of year by quarter" row (More → %
  distribution on totals — by quarter) has a share box per quarter and "shift…"; More → "Shift NOI
  between quarters…" opens the same picker (`openQShift`): quarter shares, vacancy timing, expense
  lines by section, Preview (before / after NOI by quarter, per-line moves), Apply, Remove shift.
  Moved lines carry driver `qShift {lam, capped, targets}` → chip Q-SHIFT (·cap) and the Excel note.
- Note for Troy's use: the exec-team guidance asks for an aggressive Q1 and no hockey stick; a
  conservative Q1 shows up in the tie card's March-vs-October and rental-income-by-quarter lines.
- **Less manual (Troy 2026-11-11: "should not require so much manual input… look at expenses that are
  furthest… below and above historical data, and recommend shifting those items. Or… not applying expense
  increases as heavily in Q1 as Q2")**:
  - ★ Recommend lines (`recommend` in `openQShift`): each candidate line's quarters vs its own T12 quarters
    scaled to its year; a quarter needing MORE NOI scores lines budgeted above history there, one needing
    less scores lines below it; ticks the best until they cover 1.5× the move (max 25), then previews.
    Typing shares on the NOI row and opening the picker with nothing ticked recommends + previews by itself.
  - Phase in the expense increases (`qShift.increases`): the lever is only each history-based expense
    line's increase over its own T12 month (`Lever.fixed` = the T12 part, never moves; floor 0, so a
    quarter can carry none of the increase but never drops below T12). Preset "Phase in: half of Q1's
    increase" sets Q1's share up by half of the Q1 increase over T12 and previews.

## 2027 budget guidance (exec team, Troy 2026-11-11)

"The ones we MUST more or less adhere to are rental income, total income, total expenses, and any
specific changes called out. NOI targets are the most important of all." Source: the exec team's
2027 Budget Guidance memo (income 3.0–3.25% over October T12; expenses 3.0–3.5%, at most 50 bps over
income growth; NOI +2.5%+, never below the 2026 budget; March rental income 1.5–2% over October;
insurance $275/unit; RE taxes +3% unless documented; payroll 3–4%; SP ~2% of capital).

- `guidanceCheck` (shared/annual.ts, pure, tested): budget lines vs the October T12 (`lb.actualCal`,
  always, whatever the tie reference) and the CY budget (`lb.budgetCal`). Items carry a status
  ok / check / bad / info and `must` (the exec team's must-hold lines). NOI first. Rental income =
  rollup 5070, total income 5500, expenses 7279, NOI 7280, SP 7500. Insurance / RE tax read the gross
  before a journal split. Also rental income by calendar quarter + Q4 vs Q1 (hockey stick, shown only).
- ONE number per target (Troy 2026-11-11: "the targets are ranges right now, whereas they should just
  be a number"): `incomePct` 3.0, `expensePct` 3.0, `noiPct` 2.5 (at least), `marchVsLastPct` 1.5 (at
  least), `payrollPct` 3.5, `reTaxPct` 3.0, `insurancePerUnit` 275, `spreadMax` 0.5, `spPctCapital` 2,
  `tolerance` ±0.25 pt = on target. `normalizeGuidance` folds settings saved as ranges (low end; payroll
  the middle). Per region: `app_meta.guidance` (migration 017); `PUT /guidance` (admin); Settings →
  Budget guidance. `/state.guidance`; `lb.guidance`.
- Tie card: the grey number in an EMPTY target box is the guidance number for that row (rental / total
  income / utility + other income → income %, every expense category and OpEx → expense %, RE taxes,
  payroll, insurance as the $/unit rate over the T12 category). **fill N blank** (`guidanceFill`) writes
  those numbers into the empty boxes only — typed boxes and NOI are left alone, nothing ties until tie.
- Editor: guidance lives IN the tie card's Target column (Troy 2026-11-11: "there is literally a target
  box, why would you create a whole new pane" — never a separate card). An empty target box shows the
  guidance range as its placeholder (Total Income, Total OpEx, NOI, RE & PP taxes, Payroll) and Δ% is
  green inside it / red outside until a target is typed; a typed target still wins and drives "tie".
  Only while the card compares to the T12. The checks with no row of their own (NOI vs the 2026 budget,
  expense spread, March vs October, insurance, SP, rental income by quarter) are one line each under
  the table (`guideNotesHtml`). Must-hold misses join the pre-export check (`exportIssues`). Dashboard: Guidance column (NOI / income / expense growth, red =
  NOI down or below the current budget, amber = a range missed; `b.dash.guide` built in `/state`).
- Ties: the tie card's Total Rental Income (`rental`) and Total Income (`income`) rows now take a target.
  `POST /budgets/:id/tie-growth {pcode, pct, lever}` — Troy picks the lever each time (popover):
  `vacancy` scales the monthly vacancy % (shape kept), `gpr` solves the market-rent steps. Secant
  passes on the measured response. A target the lever cannot reach is REFUSED (400, nothing saved):
  with loss to lease following GPR (per-lease burnoff) most of a market-rent change lands in loss to
  lease, so GPR alone often cannot move rental income (verified on clnd: +3% unreachable by GPR,
  reached by vacancy in 2 passes). The lever used is remembered in `inputs.tieLevers`; "tie all" uses it
  and skips a total that has never been tied by hand. Never automatic.

**New budget dialog is template-first again** (Troy 2026-11-11: "Why do I still need to upload the T12
statement and T12 Budget when the budget template has them? We already fixed this once"). d5ebf92 made
it template-first; 9a80730 (next day) put the two statement pickers back on top, called the template
"optional", and pre-picked any separate statement, which then REPLACED the template's own T12 / budget.
Now: the template is the one file; the statements sit in a collapsed "No template?" fallback and are
never pre-picked when the property has a template. The dashboard property checklist shows ONE required
item (the template, with its T12 and budget periods) when a current template is on file; the two
statement items only appear without one. Server side (POST /budgets fills both from the template via
`stmtsForTemplate`) was already right. Don't re-add statement pickers above the template.

## 2027 Budget notes pass (Troy 2026-11-11, "agreed on all")

From a review of the KB page `Sources/2027 Budget notes.md` against the engine. All annual-mode,
all in `shared/annual.ts` (pure, tested in `test/annual.test.ts` "2027 notes pass"), `ENGINE_VERSION`
2026-11-11a. Every piece is opt-in per budget except the three data fixes and the TPND default.

- **Contracts & known costs** (`inputs.contracts`, `Contract` in domain.ts; `contractMonths`): vendor,
  GL, kind `monthly` (per month or season `total` over ticked months) | `annual` (one invoice in
  `billMonth`) | `perUnit` ($/unit/yr over the billed months), optional escalator (`stepMonth` +
  `stepPct`), `mode` replace (default: the contracts ARE the line) | add (on top of the formula),
  `source`. Applied after every other formula and BEFORE the management fee (a commercial lease is
  in the fee basis). Driver `contract` (chip CONTRACT / CONTRACT+). Year-1 plan months still win.
  Editor: More → Contracts & known costs… (`openContracts`; client mirror `contractCal`, keep in step).
- **One-time items out of the T12** (`inputs.t12Adjust` [{gl, month 1-12, amount, note}];
  `applyT12Adjust`): removed from the posted month at the top of `generateAnnualLines`, so shapes,
  growth, % of GPR / wages and the flat-fee base all read the normalized history. The grid's T12
  column still shows what posted; the line's driver carries `oneTime` (second chip −1X). Editor: More →
  One-time items out of the T12… (`openOneTime`).
- **T12 billing smoothing** (`smoothBills`, `inputs.gapFill` {gl: true | false}, defaults `GAP_FILL_GLS` = the utility
  bills 6604 / 6608 / 6614 / 6620 / 6622; not on a contract GL): a monthly bill's T12 (8+ billed months) is read in time
  order. Credits are netted, catch-up bills give their excess back to the missed months before them, and a month still
  at nothing is brought up to its neighbours from the other months. Total kept. Runs inside `baseline()` before the
  shape / wavg; driver `billSmooth`, chip SMOOTHED; toggle in the row menu. Replaced `fillBillGaps` (2026-11-24).
- **Small T12 lines** (`inputs.smallT12` {gl: 'zero' | target GL}, `inputs.smallT12Limit` default $200;
  `applySmallT12`): picked lines are budgeted at zero; a moved line's history is added month by month to the target
  before any formula reads it (target chip +n MOVED, source MOVED→gl, zeroed ZERO·SMALL). Editor: More → Small T12
  lines… (`openSmallT12`). A hand-typed target keeps its typed value (the dialog warns).
- **Flat-fee package schedule** (`inputs.utilities.feeSchedule` {fees by bedroom, units by bedroom,
  onFlatPct, convertFrom}; `flatFeeFromSchedule`): income per occupied unit = share × F + (1 − share) × R,
  F = unit-weighted package fee, R = what a RUBS unit paid in the last actual month (backed out of
  onFlatPct), share ramps as leases (rent-roll `leases`) end from `convertFrom`; × budgeted occupancy;
  split across the reimbursement GLs by the last actual month's mix. Chip FEE SCHED. Without a
  schedule the old last-month rule stands. Editor: More → Flat-fee package schedule… (saving turns
  `utilities.billing` to flat).
- **Journal split** (`inputs.allocOut` {to, pct, gls}; `ALLOC_OUT_DEFAULTS` tpnd → tpndc 41.11% on
  6604 6614 6620 6622 6108 6112 6116 6924; `allocOutFor`): the property keeps (1 − pct) of ENGINE-built lines
  on those GLs (`ALLOC_ENGINE_METHODS`: corpRate, mgmtPct, contract, suggested). History-based lines are
  left alone because the recurring journal already posts them net (verified 2026-11-18 on the Oct-26
  TPND / TPNDC comparison: 6108 6112 6116 6604 6614 6622 6924 split exactly 58.89 / 41.11).
  `feeIncome` {monthly, stepMonth, stepTo} (`allocFeeIncome`): the companion's income in the 6112 basis
  (driver `feeExtra` / `feeExtraFrom`), only when 6112 is a split GL; the fee % is then the agreement rate. Driver `allocOut` {to, pct, gross, out}, second chip.
  `inputs.allocOut: null` turns it off. Editor: More → Journal split….
- **Companion book (TPNDC on TPND, 2026-12-04, HANDOFF_TPNDC_2027.md)**: `inputs.companion` (`CompanionInputs`,
  shared/companion.ts) on the TPND budget; `buildCompanion` builds TPNDC from TPND's saved lines on every read
  (`companionOf`, routes.ts; the Payroll tab's TPNDC wages from `rosterWagesFor('tpndc')`). Pure. Since 2026-12-08 TPNDC also
  has its own linked budget (`inputs.companionOf`): the grid, with lines typed there fed back in as `typed` (see the top).
  - 5118 = the lease (`monthly`, `stepTo` from calendar `stepMonth`; 2027 = $1,099,093.71, step in Aug); 4994 = rent and
    5003 = −rent (Kara's template); parking flat on 5160 or 5161 (accounting moved it to 5161 in Oct-26; default 5161).
  - Split GLs: TPNDC month = TPND month × pct / (1 − pct), engine- or history-built alike (TPND's line is what TPND keeps),
    so TPND + TPNDC = gross by construction. An engine-built TPND line typed over after its split is flagged with its
    formula's gross. Confirmed on TPND's 2026 Yardi budget: 6116 $157,006.11 → $109,603 = the $9,133.58/mo tax estimate.
  - Payroll (D5): the Payroll tab's people ticked to TPNDC (`payroll_splits`), the non-wage payroll lines at TPND's
    ratio to wages; or `share` = a % of the Plaza's payroll (TPND + TPNDC), TPND's gap shown, never changed; or none.
  - Own lines (`lines`, typed in the view: annual + flat / quarterly / one month). The default 6920 is the handoff's
    clean run rate (Kevin's PM $7,137.50/qtr + 3%, $5K heat-pump allowance, $2.4K Butler), visible before Build.
  - 5183 CAM = recoverable opex without RE tax ÷ 12, flat; 5185 = 6116 ÷ 12, flat. Not recoverable: admin 6301–6398,
    marketing 6501–6569, a line ticked off. D1 `camBasis` 'gl' (Kara) | 'pool' (+ pct × TPND's `COMPANION_POOL_DEFAULT`:
    6914 6917 6918 6919 6921 6928 6936 6818 6934, 15% of 6922). D4 `spInCam`: TPNDC SP (not 7490) in the pool.
  - D2 `reTaxTotal`: TPNDC 6116 = pct × the Plaza total, flat; the check names TPND's share and its line's gap.
  - SP below the line (the SP review): `spProjects[gl]` per TPND SP GL — 'none' | 'share' (TPNDC = TPND's line × pct /
    (1 − pct); the old `spSplit` list reads as this) | 'project' (TPNDC = pct × `total` in TPND's line's months, December if
    none; `projectShare`; TPND's line should be (1 − pct) × total, gap shown, changed only by the row's button); `cam`
    per row (default D4 `spInCam`). Typed `sp` lines (`cam` too), D6 `spMinimums` 'own' (`SP_MINIMUMS` 7430 $10K, 7338 $10K,
    7325 $5K, topped up in December; the top-up takes its GL's tick) | 'plaza'; D3 `trueUp` on 7490 (+ refund paid; never
    in CAM). `build.spParts` = each SP amount by source; `companionSpReview` = the review's rows (tpnd / own / minimum /
    trueUp / history), totals and to-dos, with history columns by GL (`spHistoryOf`: the budget's own T12 and last
    year's budget reference columns, `companionHistOf`: the companion's newest T12 and budget statements).
  - History comparison (display only): `companionHistCompare` per mode 'keep' (T12) | 'drop' (T11 vs the budget less its
    December) | 'budget' (T11 + the companion budget's December after the T12's; null without one), detail GLs of income,
    opex and SP (subtotal rows skipped), `fold` = `CSV_FOLD` on both sides, totals by `rollup` (5500 / 7279 / 7280 / 7500).
  - Fee: TPND 6112 = rate × (TPND + TPNDC prior-month income); TPNDC's CAM carries its share of that fee, so
    `solveCompanionFee` iterates `mgmtFeeOnIncome` with `driver.feeExtra` = TPNDC's income until the fee moves < $1
    (2–4 passes). Runs last in the build (after taxFloor), on Save in the view, and after any line edit; a typed fee is
    left alone. `feeCheck` = check 4 (TPND + TPNDC fee vs rate × combined income).
  - Outputs: `companionNoi {from: 'built'}` → CoC everywhere; `budgetView.companionBook` {build, cfg, labels, fee, solved}
    and `companionSetup` {defaults, typedNoi}; the Excel TPNDC tab (`addCompanionSheet`); `companion.csv`; the billing
    block (runs of equal months). Labels: `companionDriverLabel` (server-side for both the view and Excel).
- **Required lines** (`app_meta.required_lines`, per region, migration 016; ND seeded with 6917 annual
  fire inspection): `/state.requiredLines`, admin `PUT /required-lines`, Settings card. A zero line
  shows under Defaults in use and in the pre-export check (`missingRequired`).
- **Data fixes** (migration 015 + seeds): 6108 insurance $275/unit/yr from 2027 (`CORP_RATES_2027`,
  client `corpDefaults`; Nov–Dec 2027 renewal not priced, same rate); 6934 SNOW REMOVAL CONTRACTOR on the
  new `snowContract` curve (flat Nov–Apr; 6818 keeps `snow`); 6381 renamed ANNUAL REGIONAL/PORTFOLIO
  EVENTS; CLND property units 340 (budgets keep their saved units).
- Settings → Properties: names are now editable too (admin, Enter saves) — needed for the KC East sites.
- Excel export: `driverLabel` names contracts, one-time removals and the split.

## The domain model (how a budget is built)

- **gl_accounts** — canonical Monarch chart of accounts. Generated by `scripts/gen_coa_seed.py`
  from the real Yardi upload CSV (order, the 335 uploadable posting accounts) + the FHND budget
  workbook (names, display order, 26 total + 23 header rows). Each detail account carries a
  **pcode** (UW category: 1, loss, 2–14) and a **curve** (flat/snow/heat/electric/summer/turnover).
  Total rows are NEVER stored — `rollup()` computes the whole Monarch total chain
  (5004→5070→5500→7099→7280 NOI→9000) from detail lines by numeric code range.
- **uw_snapshots.data** — parsed UW book sheet: `y1` ($ per pcode), egi/toe/noi, assumptions
  (vacancy %, LTL %, mgmt % of EGI…), unit mix, T12 panel (seller GLs w/ pcodes). Parsing is
  **label-driven, never fixed rows** (Cottonwood's sheet is offset +20 rows). Income labels are
  matched before EGI, expense labels only after (so "Utilities" ≠ "Total Utility Income", and
  "Less: Loss to Lease" matches by substring).
- **comp_sets.data** — property-comparison rows; per-GL totals across the comp set become
  **allocation weights** inside each category.
- **rent_snapshots.data** — marketMonthly / inPlaceMonthly / units per property.
- **budgets.inputs** (jsonb, `BudgetInputs`) — everything generation needs: GPR base+growth,
  LTL ramp, vacancy % by month, concession/rental-loss/mgmt %, loan/rate/capital, startMonth,
  and **uwAbs** (the $ targets for categories 4,5,6,8–14). Defaults derive from the UW snapshot
  via `defaultInputs()`; edits regenerate.
- **budget_lines** — one row per GL: 12 months (jsonb), driver, override flag, note.

### Generation rules (shared/domain.ts `generateLines`)
| Category | Rule |
|---|---|
| GPR 4994 | rent-roll market $/mo × cumulative monthly growth (anchors to rent roll, NOT UW) |
| LTL 5003 | linear ramp from actual (market−in-place) gap to UW % × GPR over rampMonths |
| Concessions (2), Rental loss (3) | UW % of **budget** GPR; vacancy 5031 gets its own monthly %; the cat-3 remainder goes to bad-debt GLs |
| Utility/Other income (4,5), expenses (6,8,9,10,11,12,13,14) | UW Y1 $ **exactly** (uwAbs), split across detail GLs by comp-set weights (fallback GL per category), spread monthly by each GL's curve — penny-exact largest-remainder everywhere |
| Mgmt fee 6112 (7) | % × monthly total income (recomputed from generated income) |
| Interest 7300 | loan × rate / 360 × days-in-month |
| startMonth > 1 | all generated months before it are zero (mid-year acquisitions) |

**Seller T12 statements** (`t12_snapshots`, upload kind `seller_t12`): monthly operating
actuals per property (seller GL rows `nnnnnn-nnn`, 12 month cols; `-000`/`-999` rows skipped).
**Used ONLY for monthly seasonality, never dollar levels** — Troy's explicit guidance: these are
the old owner's financials; levels will change and land closer to the Minot comps. When a budget
links a T12, `t12CategoryShapes()` (seller GL → pcode via the UW book's coded T12 panel) replaces
the generic curves for categories 4,5,6,8,9,10,11,12; categories 13/14 keep per-GL curves because
they mix opposite seasonalities (snow vs turnover) that the blended category shape would smear.

**Monthly comp sets & the per-unit basis**: the comp-set upload auto-detects the Yardi
*12 Month Budget* / *12 Month Statement* export (Monarch GLs, monthly cols) vs the annual
*Property Comparison*. Monthly comp sets contribute per-GL monthly shapes; comp sets store total
units (Minot 4 = 712). Spread priority per line: Minot per-GL shape > seller-T12 category shape
(cats 4–12) > named curve. Each abs category has a level **basis** (`inputs.catBasis`): `'uw'`
(default, hard tie) or `'perUnit'` (comp $/unit × subject units, UW as variance) — toggled per
category in the tie-out panel; rebalance targets follow the basis.

**ND payroll model** (`payroll_models`, upload kind `payroll`): parses the "North Dakota
Payroll - Ongoing" workbook's Wages sheet. **RESTRICTED-DATA GUARD — the importer aggregates the
roster to property-level totals by wage GL (position→GL: admin-ish→6402, grounds→6405,
rover→6407, rest→6404) and returns ONLY those; names/rates/rows are never stored** (uploads.payload
holds the aggregates, not the file). When linked, wage GLs come straight from the model (spread by
the Minot per-GL cadence); the rest of category 10 (taxes/benefits/fees) follows the basis —
under 'uw' the remainder is allocated so cat 10 still ties exactly (floored at 0 if wages exceed UW).

**Tie-out policy (Troy, 2026-08-20)**: NOI must tie **100%** to UW — `tieNoiToUw()` scales the
non-overridden lines of the flex categories (`DEFAULT_NOI_FLEX` = 9 admin, 11 marketing, 13 R&M,
14 rehab) at (re)generation (`inputs.tieNoi`, default true) and via the "tie NOI" button.
**Total Income also ties at generation** (`inputs.tieIncome`, default true; "tie income" button):
GPR stays anchored to the rent roll at the start month, `tieIncomeToUw()` adjusts loss-to-lease
(spread ∝ GPR) so EGI hits the (prorated) UW EGI. Category totals only need to be *in line* —
they show variance, they are not forced. Payroll benefits/bonuses = **Minot ratio × subject wage
total** (`burdenRatio` driver); cat 10 floats vs UW (UW-remainder fallback without a comp set).

**Ownership year (the core frame, Troy 2026-08-20)**: a budget IS UW Year 1 — 12 months starting
at `inputs.startMonth` of `inputs.year` (Aug 2026 → Jul 2027 for an August close). Month index 0 =
the start month; seasonal calendar shapes are rotated into ownership order (`rotate12`), interest
day-counts are calendar-aware, GPR anchors to the rent roll in month 0. **The full window ties to
UW Y1 100%** (income via LTL, NOI via flex) — no proration anywhere. Yardi uploads are CALENDAR
slices of the one plan (`calendarSlice`): `export.csv?calYear=2026` → Aug–Dec (a Revision that
replaces the seller budget), `?calYear=2027` → Jan–Jul (an Upload; Aug–Dec 2027 stays zero for the
normal fall budget cycle). Grid columns are labeled Aug-26…Jul-27 (`monthLabels`). startMonth=1
degenerates to a plain calendar year.

**Row quick tools** (the "Fx" chip on every detail row): zero out, flat annual, flat $/mo,
start-$ + %/mo growth fill, Minot $/unit × units with its seasonal shape, reset to engine.
All write overrides via PUT /budgets/:id/lines/:gl.

**Editor UX (2026-08-21)**: every detail row shows a colour-coded **Fx chip** naming its formula
(drvMeta in app.js), and the month cells carry the same fill — green rent-roll/income, amber UW
tie, blue Minot comps, violet payroll, teal %-of-income, gray interest, pink manual override —
with a legend above the grid. Tie-out panel lists Total Income (EGI) as an income subtotal
(after Other Income), TOE/NOI at the bottom. **Dark mode** via CSS variables on
`[data-theme=dark]` (topbar 🌙 toggle, localStorage `bt-theme`). **Column picker** (▦ Columns)
hides/shows Fx, each month, Year 1, $/Unit, Note (localStorage `bt-hidecols`; cell edits are
hidden-column-safe — months come from line data, only the edited index changes). **Undo** (↶):
client keeps up to 25 pre-mutation snapshots per budget; POST /budgets/:id/restore writes a
snapshot back verbatim (no regeneration, no ties).
**Inline formula boxes (`paramFor` in app.js, 2026-11-09):** a chip's single input sits on the row
(`input.fxp`, Enter → PUT inputs → regenerate). A formula with several inputs gets the GPR
treatment instead: `paramFor` returns `{ title, summary, multi: [{k, short, unit, label, value, patch}] }`,
the row shows a summary button (`button[data-multi]`, e.g. "renew 65% · burnoff 75% / 100%") and
`openMultiParams` opens a `.rowmenu.multi` popover with one labelled box per input, Cancel and
Save & regenerate (Troy: "if there are multiple inputs, I should not need to go into settings…
should look like the GPR section"). Save folds only the changed boxes into one PUT, re-deriving
each patch against the inputs-so-far so the last patch carries every change (the server merges
inputs shallowly). Multi today: **LTL 5003** — renewal %, burnoff on renewal %, burnoff on move-in %
(flat mode: start $/mo; ramp: start, target %, months; method + "follows GPR" stay in Assumptions),
**corpRate** ($/unit/yr + $/mo), acquisition **interest** (loan $ + rate %). The LTL chip label
names the method in use.

**Loss to lease (Troy, 2026-08-21)**: per-lease burnoff (`ltlMonths` in domain.ts) — each lease's
LTL changes only in its turnover month; renewals keep `1-burnoffRenew` (default: burn HALF), new
move-ins burn `burnoffNew` (default all). Which expiring leases renew is chosen by `renewalPct`
(default 70%), sorted so the LARGEST-LTL leases renew first (deep discounts renew; GTL/low-LTL
leave). Needs per-lease data: the unit-level rent-roll parser now stores `leases` [{m, r, e}] on
rent snapshots (summary rolls have none → linear-ramp fallback, `inputs.ltl.mode`). The income tie
now SCALES the LTL row (shape preserved) instead of spreading additively. PUT /budgets/:id also
accepts snapshot ids (rentSnapshotId etc.) to relink data without recreating the budget.

**HAP is not loss to lease (Troy 2026-11-11: "a very critical issue with the way this is dealing with
HAP rent")**. On a HAP unit the roll's `rent` charge is only the resident's share; the housing
authority's share is the `subsidy` charge, budgeted on 4996 HAP VOUCHER RENT (charges × 12). The unit's
market − rent gap is therefore mostly subsidy. Before this fix the per-lease model burned that whole
gap at renewal / turnover (and, being the largest gaps, HAP units renewed FIRST) while 4996 still
budgeted the subsidy: income counted twice — about $126k/yr across BCND CLND CWND ECND SPND TCND on the
stored rolls (SPND ~$51k, CWND ~$44k). Now each lease carries `s` (its subsidy, `Lease.s`; the
lease-charges parser stores it, and keeps a fully-subsidized $0-rent unit as a lease); `ltlModel`
holds `s` out of the burnable gap (burnable = market − rent − s). Rolls stored before the fix have no
`s`: `withHap` places the property's subsidy total on the lowest-rent leases, each up to its gap
(driver `hapEst`; re-uploading the roll gives exact per-unit HAP). LTL driver carries `hap` / `hapEst` /
`hapUnplaced`; chip LTL·HAP. Both engines (annual and acquisition) use it.
**HAP is rent, inside GPR (second pass, Troy 2026-11-11: "HAP + GPR should equal rent roll GPR. HAP
should basically be treated as GPR/Rent. It should not be offset by LTL.")**: loss to lease is ONLY the
burnable gap (the first pass posted burnable + s, offsetting HAP). When the GPR base is the rent roll
(`inputs.gpr.baseMonthly` > 0), 4994 = the rent roll GPR (× the steps) less the HAP lines 4995 + 4996,
so 4994 + HAP = the rent roll GPR every month (annual: `hapEarly` before the %-of-GPR lines, then
`squareGpr` to the final HAP lines after contracts; acquisition: less the roll's subsidy charge). A
base off the last actual month is already net (the books post 4994 net of HAP). Driver `gpr.hap` /
`gross`; chip ROLL−HAP. Verified on clnd: 4994 488,149 + 4996 1,101 = 489,250 = the roll. Income
totals are unchanged by the presentation; the burnoff no longer touches HAP. 4995 HAP CONTRACT RENT
stays on the last actual month. GPR / rental-income ties work on the gross (4994 + HAP).
**HAP is GPR (third pass, Troy 2026-11-12: "HAP Rent is still causing issues. HAP rent should be treated as GPR.
Really, you could back out HAP, just combine all of the market rents, and just look at it from the perspective of
GPR")**: every budget now carries HAP INSIDE 4994. `foldHapLines` (shared/annual.ts) is the last step of
`buildLines` (both engines): the HAP lines 4995 / 4996 move into 4994 (`driver.hapIn` = $/mo moved, chip
ROLL+HAP) and go to zero (`driver.hapInGpr`, chip IN GPR); with a rent-roll base 4994 = the roll's market total
(CLND Jan 489,250). `foldHapCal` folds the reference calendars the same way so 4994 compares like for like: the
trailing-12 (`lb.actualCal`), the CY budget (`lb.budgetCal`) and the acquisition plan (`y1Plan.lines`). Loss to
lease (market − rent − subsidy), vacancy and income totals are unchanged. Locked HAP lines or a locked 4994 are
left alone. The Yardi CSV puts the whole GPR on 4994 and $0 on 4995 / 4996. ENGINE_VERSION 2026-11-12c.
> **Reversed later 2026-11-12** (Troy: "Add HAP rent back in too" → "Separate 4996 line again"): `foldHapLines` /
> `foldHapCal` are no longer applied; 4994 = the roll less HAP and 4995 / 4996 carry HAP again (the second-pass
> rules above), the T12 / CY budget columns show 4996 on its own. The functions stay in shared/annual.ts, unused.

**Overall % column (Troy 2026-11-13: "I need a column that shows the overall percentage of whatever that line is compared
to ... I should be able to see that Vacancy overall is 2.7%, even though the input says 2%, due to hard codes and manual
adjustments. For other lines, we want the % the box is tied to" + "Net DQ should show as % of GPR. Other sub categories and
lines should take the dominant comparable ... % Growth for most lines, per unit for others, % of GPR for rental loss sub")**:
grid column "Overall" right after the year (counted with the reference columns; column chooser key `overall`).
`overallOf` (app.js), from the months on screen, hand-typed cells included: vacancy = % of 4994 + 4995 + 4996 (GPR + HAP, 2026-11-25); LTL / pctGpr-of-gpr = % of 4994;
DQ (pctGpr of net) = % of net rental; pctGpr of netgpr = % of GPR less LTL; collections = % of the prior month's DQ;
recovery = % of the 60-day uncollected; collection fee = % of 5110; mgmtPct = % of total income; burdenRatio = % of wages;
utility recovery = % of utility expense; corpRate / perUnit / 6108 insurance = $/unit; everything else growth over the
reference (T12, UW on a plan-run acquisition; "new" when it had none). Subtotals (`overallTotalOf`): 5029 concessions and
5049 rental loss = % of GPR, 7070 rehab = $/unit, the rest growth; NET DELINQUENCY = % of GPR.

**A new acquisition's delinquency from what has posted (Troy 2026-11-13: "Something is wrong with DQ for Newer
acquisitions. Not pulling any DQ though, and collections is all in one month, with no dependency on prior month ... we
should not have bad debt recovery if we do not have bad debt")**: the plan carries no 5035, so the chain had nothing to
follow (CWND: DQ $0, PPC only January, recovery only Jan / Feb). `acqDelinquency` (shared/annual.ts) runs after each
overlay on a plan-run budget (`acqDq` in buildLines, live months = posted since closing less the start-up month):
5035 = posted DQ ÷ posted net rental (GPR, HAP, LTL, concessions, 5031–5034) × each month's net rental (driver pctGpr,
basis 'posted'); 5036 collections = a live month's collections ÷ the previous live month's DQ (CWND Oct 4,806 ÷ Sep 6,371
= 75%), January on the last live DQ; 5110 recovery = posted recovery ÷ posted 60-day uncollected, else the plan's 5110 ÷
the budget's uncollected, else 0 — no uncollected, no recovery (December's collections before the year = the rate × the
last DQ); 6309 = 50%. Then `dqChain`. Locked lines never move. ENGINE_VERSION 2026-11-13a.

**Most recent month, flat is back on the menus** (Troy 2026-11-13: "I also do not have an option to base any line off of
most recent month, such as MTM"): `last` is in `SEC_SHAPES` (section / default formulas) and `SHAPE_LABELS` (row menu,
"Most recent month, flat × factor (e.g. month-to-month)"), no longer in `RETIRED_SHAPES`. The engine always supported it.

**Returns under NOI (Troy 2026-11-13: "Under NOI line, I need to be able to see what returns we are making per quarter
or month (Annualized accordingly). Line should be distinct")**: the grid draws a green-bordered **CASH-ON-CASH
(annualized)** row (`tr.returns`, code "CoC") under 7315 TOTAL INTEREST EXPENSE (moved there 2026-11-13: "move cash on cash
to below interest expense / total interest expense"; under 7280 when the budget has no interest): each month (NOI − 7315 interest − |3080–3091 principal|)
× 12 ÷ capital, or each quarter × 4 (mo / qtr switch in the Fx column, `S.cocView`, localStorage `bt-cocview`); the year
column is the year's cash-on-cash (= `kpis.coc`; CLND 11.87%). Live with every edit (client totals). Capital =
`bv.returnsCapital`: the budget's Capital, else the UW capital to close (new acquisition), else none ("no capital on
file").

**Taking a line off the acquisition plan (Troy 2026-11-13: "Adjusting CWND formulas is basically impossible")**: the
overlay's skip list is now `inputs.offPlan` (+ rent-roll GPR / LTL, taxes, the fee, borrowed payroll ratios, contracts and
locked lines) — not every `glShape`. PUT /budgets/:id on a plan-run budget puts a GL on `offPlan` when its row shape or
row % changes (clearing both takes it back off the list) and every line under a section whose % changes; a formula SET
(its own route) never does, so copied %s do not pull lines off. Row menu: "Use this line's own formula (off the UW
plan)" / "Put back on the UW plan" (`offPlan` sent explicitly, no diff); off-plan lines carry an OFF PLAN chip. A fit %
stays on the plan (it already leans plan months); typed cells and row tools (WAVG, T3, …) lock the line as before.

**The contracts register (Troy 2026-11-17: "I need a significantly better way to alter contract expenses per year that
you can push data directly into, as can I without doing a whole upload and overwrite")**:
- Table `contracts` (migration 019, per region schema): id, property_code, year, gl, vendor, `data` (the Contract the
  engine reads), origin (ui | repo | review | migrated), repo_hash, ui_edited, updated_by / _at. The migration moved every
  budget's own `inputs.contracts` in once (latest budget per property and year; id = `<prop>:<year>:<contract id>`).
- Reading: `loadBudget` sets `budget.inputs.contracts` from the register for the budget's property and year
  (`contractsFor`), so the generator, the review planner and the per-budget dialog all see the register. The copy left on
  `budgets.inputs` is no longer read.
- Writing (src/contracts.ts): `saveContract` / `deleteContract` (one row), `syncContractList` (a budget's whole list:
  the per-budget Contracts dialog via PUT /budgets/:id, which also recalculates the property's other budgets that year;
  the review apply and re-file), `syncRepoContracts` (the repo file).
- API (routes.ts): GET /contracts?year= (the year, every property, each row with its year total and months via
  `contractMonths`), POST /contracts, PUT /contracts/:id, DELETE /contracts/:id, POST /contracts/bulk { rows }. Each
  change recalculates every budget of that property and year (`recalcContractBudgets`, also exported for boot).
- Repo file: `data/contracts/<region>/<year>.csv` (nd / kc; columns in data/contracts/README.md; parsed by
  shared/contractsFile.ts, header aliases like "Bill Month", "Step %"). Loaded on every boot after the migrations
  (server.ts `loadRepoContracts`): a row's identity is property + year + GL + vendor (case and punctuation ignored); a
  matching row is updated unless it was changed on the page since (`ui_edited`); unchanged file rows are skipped;
  a row with `whole_gl` = yes makes the file the whole GL for that property and year (contracts on it with origin
  review / migrated are removed on every deploy; page rows stay and are logged as notes); a row with `mode` = remove
  (amount blank) takes that vendor off that GL the same way (ButterflyMX filed on 6324, its review copy off 6331)
  (`repo_hash`); a repo row the file no longer lists is removed (never a page-edited one); bad rows are logged and
  skipped; the budgets of every property / year that changed are recalculated. This is how Claude pushes contract data:
  edit the CSV, commit, push.
- Contracts page (top bar → Contracts, `renderContracts`): the year's rows by region and property (with each property's
  total), search, property filter, + Contract (a draft row until it has property / GL / amount), each field saves its row
  on change, ✕ removes, "⬇ Excel" downloads everything on the page for the year (`/contracts/export.xlsx`,
  src/contracts-xlsx.ts: Contracts sheet grouped by market / property, months = 'Raw Data'!cells, SUM across, SUBTOTAL per
  property and overall; Raw Data = every register field plus contractMonths), "⬇ CSV" downloads the year in the repo file's columns, "From" says page / repo file / review
  workbook / from the budget (and "edited"). Gutter rows note that they bill in March and November. The per-budget
  dialog (More → Contracts & known costs) edits the same list for its property and year.
- Build: src/contracts.ts, src/contracts-xlsx.ts and shared/contractsFile.ts are in package.json's esbuild list. Checked against the local
  database (migration move-in, repo load / reload / page-wins / removal, the dialog's list, validation) and in the
  browser (an edit saved its row and recalculated CLND's budget).

**Gutters in March and November (Troy 2026-11-17: "March and November for gutters")**: `gutterSchedule` (shared/annual.ts),
applied inside `contractMonths`, so every path that builds a contract line (the Contracts dialog, review-workbook contracts,
re-filed review lines) gets it: a contract on 6808 or with "gutter" in its vendor / review item bills a January–June month
in March and a July–December month in November (an annual contract's billMonth; a monthly / total contract's months, one
payment per season). A gutter contract billed every month is left alone.

**Seasonality from another property, fixed and faster (Troy 2026-11-17: "I need to be able to apply the curve from other
properties more quickly. I dont think that applying a curve from another property even copies over from formulas. Half the
formulas break it. The shape is needed mostly for PHND and FHND, and it is meant to account for seasonality for the 7 months
we do not have.")**:
- `applyShapeFrom` (shared/annual.ts) is the one pass, run near the end of buildLines (after the plan overlay, the
  dependent passes, ties, rounding and the fit; before the vacancy override, the DQ chain, recovery, the fee and the tax
  floor). The generator no longer lays it on (routes passes `shapeGl: {}`): before, utility recovery, the acquisition plan
  and the dependent passes rebuilt months after it, and every locked line was skipped.
- A locked line with `driver.hard` keeps its typed months and spreads the rest on the curve; a smoothed line counts as
  nothing typed; a locked line with no record, contracts, review lines, zero-outs, the DQ chain, the fee, debt / interest
  and quarter-shifted lines are left alone.
- A budget whose T12 has fills (`t12Dead` + `t12Startup`, e.g. PHND / FHND bought in April): only the missing months move —
  level = the property's own months ÷ the curve's share of them, missing month = level × the curve (a winter-sized
  January, not the summer average); its own months stay; `driver.shapeMissing` lists them. A full-year budget re-spreads
  the year total as before.
- One step: the dialog (row menu → Monthly shape from another property…, or More → Seasonality from another property…)
  applies the picked properties to this line, every seasonal line in its section, or every seasonal line in the budget
  (categories 2, 4, 5, 9, 11–14 with dollars; not contracts, review, zero, the chain, the fee, debt); ECND is preselected
  for the whole-budget pick; "Clear for the scope" removes them.
- `FormulaSet.shapeFromGl` (saved with the set, only GLs the source budgets) replaces the receiving budget's picks when the
  set is applied; copy-formulas hands the copied sections' picks to budgets.

**Editor grid when zoomed and scrolled (Troy 2026-11-17: "it is impossible to zoom in and still see all pertinant
info/columns. The summary tiles also do not show everything needed when zoomed in, and need to be scrolled. There is some
weird stuff with formatting if I scroll budgets side to side as well, such as the coloring showing behind GL name cells as
it is scrolled, and category headers not being locked")**: (public/styles.css, end of file; gridHtml in public/app.js)
- The pinned GL code column is exactly 52px (`* { box-sizing: border-box }` made the old `min-width: 44px` the whole
  cell, while the name column is pinned at left: 52px — an 8px strip of scrolled months showed through).
- Section headers: the full-width header cell is no longer the sticky element (a cell spanning the row cannot stick);
  its label sits in `.secstick` (sticky, left 52px) so it stays beside the code column.
- The "% of year" / seller / quarter rows start with a `td.code` (they had a plain cell, so the strip left of the name
  scrolled), and the pinned columns end with a visible shadow.
- Zoom: every zoom step shrinks the CSS width, so media queries do the work — below 1600px and 1350px the grid font,
  month boxes, name column (th.acct min-width, was inline 200px) and KPI tiles tighten; below 1450px the side pane moves
  under the grid (its cards side by side); KPI tiles share one row (`flex: 1 1 0`); the grid's max height is the window
  less the top bar (one scrollbar for the rows); side-pane cards scroll sideways instead of clipping. At ~175% (1100px)
  GL, name, Fx, the 12 months and the year total fit without scrolling.

**Audit rules 7 and 1 (Troy 2026-11-16, from another analysis of RRND 2027 — "Push, then 7 and 1")**:
- Rule 7, `fillDeadMonths` (shared/annual.ts), in buildLines on annual budgets whose T12 has months filled from before
  closing (`y1Plan.t12Filled`, the new acquisitions): a line in categories 4, 5, 9, 11–14 that posted in EVERY month since
  closing (two at least) and has $0 budget months gets them filled on a seasonal index — `DEAD_FILL_COMPARABLE` (vacants /
  corp / commercial lines on their common line: 6606 → 6604, 6610 → 6608, …), else the GL's chart curve, else its
  category's budget pattern, else flat. A history line keeps its months and adds the missing ones at its own level (the
  year rises); a plan line (driver.acq) keeps its year total, re-spread on the index. Not touched: lines posted once or
  twice (repairs), locked lines, contracts, zero-outs, a line $0 for the whole year, engine-built lines (DEAD_FILL_SKIP).
  Chip FILLED n MO. RRND 6606 was Sep / Oct only.
- Rule 1, `capUtilityRecovery`: groups water 5174 ÷ 6622, sewer 5167 ÷ 6614, trash 5169 ÷ 6620, gas 5171 ÷ (6608 + 6604
  + 6606), and the whole (every reim incl. 5170 / 5172 ÷ every group's expense). A group over 100% has its unlocked reim
  lines scaled (months kept) to 90% of the expense; locked lines never move (an all-locked group is only flagged). A
  flat-fee billing property (`flatFeeBilling`) has ONE group (`RECOVERY_GROUPS_FLAT_FEE`, Troy 2026-11-16: "All would be
  bundled into Util Reim, and we can make money on trash and pest, hence why they are broken out. The rest is compared to
  aggregated expense for remaining utilities"): 5170 + 5174 + 5167 + 5171 + 5172 against 6622 + 6614 + 6608 + 6604 + 6606;
  trash (5169) and pest (5158) are not tested. Chip RECOVERY 90%. Both run before the fee rebuild (reims are income).
  ENGINE_VERSION 2026-11-16e.

**Budgets page and Summary by region, %s not dollars (Troy 2026-11-16: "Organize the budget page to be sorted by region.
Also, revisit the numbers showing. If target is UW, it should show NOI vs UW target. If it is T12 target, then it is growth
over T12. I dont care about the $ values for income/opex/NOI per se, I'd rather see a summary of change %'s or comparisons
to targets. Think simplified high level version of the 'Summary' page. ... Go Minot, Williston/Watford, Bismarck/JT.
Reorder the summary page too to follow that order. For budgets page and summary page, I should be able to click a property
name and get into the budget")**:
- `REGION_GROUPS` / `regionGroup(market)` / `regionSort` (public/app.js): Minot; Williston / Watford; Bismarck /
  Jamestown; any other market (KC East) keeps its name and sorts after. Used by `renderDash`, `renderSummary` (region
  subtotals are now the groups: Bismarck + Jamestown add together) and `renderReview`.
- `renderDash`: a region header row per group; columns Target (UW <year> for a budget scored against UW — `guide.kind
  'uw'` — else T12), NOI / Income / OpEx as % (`dash.guide.growth`, the same numbers the old Guidance cell showed),
  coloured like the Summary (UW: income and NOI at or above, OpEx at or below; T12: the guidance — income ≥ incomePct,
  NOI ≥ noiPct, OpEx ≤ expenseCeil), Guidance = "n to look at" / "✓ on target" (hover lists them), CoC (vs UW CoC on a
  new acquisition). The $ income / OpEx / NOI and Δ NOI / Δ EGI columns are gone (dollars on hover). The Open button is
  gone: the property name (`td.popen[data-open-b]`) opens the budget, the Reports pill still unfolds the reports on file.
- Summary property names are styled as links (the whole row already opened the budget) and show the market.

**Vacancy % typed for a month (Troy 2026-11-16: "Vacancy is just messed up. The 'historicals' make it so that I basically
need to hard code. I would like an option to input a % for any given month, and have it override the formula.")**: the grid
draws a VACANCY % OF GPR row under 5031 on annual budgets (`tr.vacpct`): each month's vacancy ÷ GPR (4994 + HAP) in a box;
typing a % saves `inputs.vacancyMonthPct[i]` (fraction, budget month order, PUT /budgets/:id → rebuild) and shows bold;
clearing it saves null (the formula again). `vacancyMonthOverride` (shared/annual.ts) sets those months of 5031 to −% × that
month's category-1 GPR on the built lines, whatever built them (the expiration curve, a T12 fit, the acquisition plan, a
hand-typed line — the month leaves `hard`); other months stay as built; `driver.vacMonths` lists them (chip VAC·n TYPED).
buildLines applies it after each acquisition-plan overlay (before the DQ chain, so the UW DQ default reads the typed vacancy)
and again after the fit pass. The flat-fee utility billing still reads the formula's occupancy.

**Collections and the fee on new acquisitions (Troy 2026-11-16: "NRND now just has 1.7% DQ w no budgeted collections" /
"Also, Management fee needs to be adjusted to prior month income")**:
- `acqDelinquency` collection rate: typed → the posted months' collections ÷ the month before's DQ, only when above zero →
  the trailing-12's Σ5036 ÷ Σ|5035| (the seller's months before closing included) → the acquisition plan's own 5036 ÷ 5035
  (`planCollect`, from buildLines) → none (the chip says so: type a % in the box). Capped at 100%. `driver.basis` says
  which; `postedRate` records the posted 0. A zero last posted DQ leaves January on the budget's own first DQ (dqChain).
  NRND: the UW default gave DQ 1.7% but nothing collected since closing, so the rate was 0.
- `mgmtFeeOnIncome` (shared/annual.ts), the last step of buildLines on annual budgets before the tax floor: a % of income
  fee (method mgmtPct, priorMonth, not locked) = each month's rate (`mgmtFeeRates`: the first-year rate for the 12 months
  from closing, then the regular rate) × the PRIOR month's final total income (5500); the first month on the CY budget's
  month before the year, else its own; a standing MROUND kept. The generator built the fee on its own income; the
  acquisition plan, the DQ chain and ties all change income afterwards. ENGINE_VERSION 2026-11-16c.

**Export → edit → upload keeps formulas (Troy 2026-11-16, his CLND 2027 Budget Draft TS 11162026: "When I export a budget,
make changes, and then reupload it, it needs to upload formulas back into the system, not hard coded values. Also, the
conditional formatting should bold and red any value in the workbook that is revised to a hard coded number. I also would
like export to have the same changes made to width of columns so that everything can actually be read.")**:
- Export (`addReviewSheets`, src/xlsx-export.ts): every Budget month a line's formula sets (not payroll, which reads the
  Payroll sheet; not a hard-coded cell) is written as `=Formulas!E<row>` with its value stored. A new **Formulas** sheet
  (`<prefix>Formulas`, last tab per site, grey, HIDDEN since 2026-11-18) holds each detail line's months at export, row
  for row with the Budget sheet, GL in column A, plus the formula text. No Budget cell reads it any more (2026-11-18:
  month cells are the line's own arithmetic on the T12 sheet / column D / the income row, else plain values — see the
  Last updated note). Conditional format per detail row: bold red when a month differs from the hidden sheet by
  ≥ $0.01, `ABS(N(E10)-N('Formulas'!E10))>=0.01` (typed over, or moved by a changed Increase Factor).
- Budget sheet widths are Troy's from that file (B 29.86, E 12.43, F 10.43, G 13.71, H 10.43, I 10.86, J 7.86, K–Q 11.57,
  R 13, S 1.43, T–U 13, V–W 1.43, X–Y 9.43, Z 26). The other sheets already matched. (He had also hidden column A; not
  copied.)
- Upload (`POST /budgets/:id/import-draft`, `parseReviewDraft` now returns `glFormula` and `exported`): each detail month
  is compared with what the file was EXPORTED with — its Formulas sheet; for an older export, the save point named in the
  file name ("… Budget Draft TS 11162026" → "exported TS 11162026"), else the latest "exported …" save point, else the
  budget as it stands. Only months that differ are written, exactly like typing in the grid: the line keeps its formula
  (`revised`), `hard` = those months, override on; every other line stays on its formula and is rebuilt. Months closed
  to actuals are skipped. Before: any line that differed at all (a recalc since the export was enough) became a whole-line
  'imported' override. A formula Troy writes in a cell comes back as its value (hard-coded); the engine cannot read Excel
  formulas.
- Import review card (since 2026-11-19 the upload is held in `inputs.importReview` until each GL is accepted, flagged or
  denied; `POST /budgets/:id/import-review` applies the decisions). A flagged GL's months are editable boxes
  (2026-11-24): `PUT /budgets/:id/import-review/cell` rewrites one month of the held row (`edited`, `fileMonths`, `typed`
  kept in step; closed months refused), so the edit is what Accept applies.
- What counts as a change (Troy 2026-11-30: "A lot of items being flagged that are not changing at all"): a month is
  flagged only when the file differs from what it was exported with AND from the budget as it stands now
  (`draftChangedMonths` / `stillChanging`, shared/domain.ts; test/import-review-months.test.ts). Before, only the first
  test ran, so a budget that moved after the export (a recalc, an earlier import accepted, a line typed in the tool)
  showed months the file shared with it, and Accept hard-coded them. Rows held earlier are checked again on the review,
  on Accept and in the dashboard's waiting count (`liveReviewRows`, src/routes.ts); a row left with nothing to change
  and no note drops out.

**New acquisitions' delinquency from the UW, and a whole-year 2026 reference (Troy 2026-11-16: "Did we ever fix the prior
period collection issue on the Bismarck and JT new acq budgets? CWND still showing as $5700 for only January. Also, Vacancy
and DQ are bundled in the UW, meaning that if 5% was budgeted there for Y2, and I had 4% [vacancy] in the budget, default
value for DQ should be 1%. Targets should be blended based on how many months covered as well." / "I would like for those
brand new properties to have Jan-Aug pulled into the 2026 budget comparison/reference per line")**:
- CWND's PPC was only January because a 0% sat in its DQ box (`inputs.pctGpr['5035'] = 0`, most likely saved from the row
  menu's "% of GPR" prompt while the line still showed 0); since 2026-11-13f a typed rate wins, so DQ was $0 every month and
  collections had only October's DQ to collect in January (80% × 7,125).
- `uwDqBundle(uw, n1)` (shared/annual.ts): the UW's category 3 (vacancy, delinquency & other loss) as a share of GPR — the UW
  basis when it is % of GPR, else category 3 $ ÷ GPR $ — Year 1 and Year 2 blended by the budget year's months in each
  (n1 = the plan's Year-1 months; no Year-2 column = Year 1 throughout).
- `acqDelinquency` 5035 precedence: a typed % (now of GPR, as the box says) → UW bundle − the budget's vacancy (5031 ÷ the
  category-1 lines, HAP included) of GPR every month (basis 'uw', chip DQ·UW−VAC with the math; never below 0) → the posted
  rate of net rental. buildLines passes `uwBundle` from the plan.
- The 5035 row box on a plan-run budget shows DQ as a positive % of GPR; clearing it (empty + Enter) removes the typed value
  and the default comes back (`clear()` on the param, honoured by the single-box handler).
- Compare card UW basis label: a category built the same way both years shows the blend for the budget year
  ("UW 5.5% GPR → 5% GPR · 5.13% GPR for 2027"). The UW target column itself was already blended (n1/12 Year 1 + n2/12 on
  the Year-2 trend).
- The CY budget REFERENCE (`lb.budgetRefCal`: the CY budget column, compare card / ref when refSource 'budget', history rows,
  exports via refs) of a new acquisition fills the CY months before the budget's first month from the trailing-12, GL by GL
  (`fillCalMonths`; the seller's actuals before closing split over our GLs) when the T12 ends in that calendar year; period
  reads "Jan–Aug 2026 actuals (seller before closing) + …" and nMonths becomes 12 (no part-year annualizing). The engine
  still reads the plain `budgetCal`. ENGINE_VERSION 2026-11-16a.

**Taxes never go down (Troy 2026-11-13: "Taxes should have a minimum 3% increase over T12. It should never
decrease.")**: `taxFloor` (shared/annual.ts) runs as the last step of buildLines on annual budgets, after the acquisition
plan, the DQ chain and rounding. Every non-locked tax line (`TAX_FLOOR_GLS`: 6113 personal property, 6116 RE, 6117
franchise) whose year is under its trailing-12 (`lb.actualCal`, the T12 column) × (1 + `TAX_FLOOR_PCT` 3%) is scaled up to
it: the monthly pattern kept (flat stays flat), months rounded UP to the line's MROUND so the year never lands under. The
driver keeps its own formula and gains `taxFloor { t12, floor, was, pct }` (FLOOR T12+3% chip). Hand-typed lines are
never moved; no T12 (or a net credit) = no floor. On the 2027 ND budgets as they stood: ECND (bill rule 196,920 on a T12
of 245,737, Riley's lower 2026 value) → 253,109 and FHND (350,131 on 356,286) → 366,975; the other 12 already clear it.
ENGINE_VERSION 2026-11-13g.

**Plan-run acquisitions: typed DQ rates, category ties, sets that carry the plan picks (Troy 2026-11-13: "Why cant I
change CWND's DQ assumptions at all" / "or tie any categories to UW" / "Fairly sure not everything is being copied from
UW models formula sets")**:
- `acqDelinquency` takes the budget's typed rates (`typed` arg from `acqDq`): `inputs.pctGpr['5035']` (DQ % of net
  rental, any sign → a loss; basis 'typed'), `inputs.collectPct`, `inputs.recoveryPct`, `inputs.collectionFeePct`. Each
  replaces the posted rate; the chain stays connected (dqChain). A typed rate works with nothing posted yet. The row boxes
  for 5110 (recovery %) and 6309 (% of recovery) are new; 5035 / 5036 already wrote these inputs. A saved 0 is honoured
  (zero DQ).
- Compare card "tie" works on plan-run budgets: `POST /tie-growth` scales the category's PLAN lines by one factor
  (`inputs.acqTie[pcode]`, secant on buildLines) until the category = UW × (1 + target); `scalePlanLines` applies it in
  the overlay, only to lines the plan laid over (off-plan, contract and locked lines keep their numbers, their gap stays
  variance). opex / noi scale every expense category but the fee; rental / income with the vacancy lever scale category 3;
  rent-roll GPR (category 1 with a roll, or the GPR lever) still solves the monthly steps. "untie" (`{ clear: true }`)
  drops the factor. Plan chips show ·TIED.
- Formula sets saved from a plan-run budget carry its `offPlan` list (`FormulaSet.offPlan`, only GLs the source budgets)
  and `applyFormulaSet` gives it to the target; a set without one (saved from a budget not on the plan) leaves the
  target's own list. Copy-formulas hands the source's off-plan picks in the copied sections to budgets and sets. The plan
  fit pass reads `glFit` else the rule's `fit` (the engine's order), so plan-line fits travel with a set. Sets saved
  before this (CWND, id 5) need re-saving. ENGINE_VERSION 2026-11-13f.

**Assumptions dialog, reorganised (Troy 2026-11-13: "assumptions page is a fucking disaster")**: `annualInputsHtml`
rebuilt as collapsible sections (`details.asec`, open state in localStorage `bt-asec`), each header showing its current
values: Property, fee & returns (units, capital, ownership began, fee %, first-year %, debt, utility billing) · Rent: GPR
& loss to lease (Start $/mo and Ramp target shown only for the flat / ramp methods) · Rental loss · Payroll · New
acquisition (only when relevant) · Per move-in income & corporate rates · Advanced (history formula defaults, category
%s, ties). Explanations moved to hover (ⓘ). Every field keeps its id, so the save is unchanged (checked: Apply with no
edits round-trips the inputs).

**2027 change spec (Troy's 11/13 draft review, `nd-budget-tool 2027 change spec 2026-11-13.md`)** — ENGINE_VERSION 2026-11-13e.
- **1.1 Cached = recalculated**: `fillCachedResults(wb, { recompute: true, onDiff })` (src/xlsx-calc.ts) works out EVERY
  formula from its own inputs and stores that result (a formula it cannot read keeps its value); the workbook carries
  `calcProperties.fullCalcOnLoad`. The export logs `[xlsx] N formula value(s) written differently…` when a written value
  disagreed (caught: the Budget Comps T4 column's interest row written 0 while its formula follows the T12).
- **1.2 Payroll sheet = the engine**: a burden row's month = `$Ratio used × month factor × that month's wages`; the factors
  (cols Z..AK, `PC.fac0`) = the engine's month ÷ (the ratio the "Ratio used" cell computes × wages), so the sheet gives the
  engine's months to the cent and typing a new ratio still scales the row. Local CLND / GRKS / portfolio exports: 0 diffs.
- **1.3 Portfolio labels** (annual sets): "T12 (Oct)", "Δ vs T12", and the CoC row "<year> Budget Cash on Cash" (it is the
  budget's own cash flow ÷ capital, not a T12 figure).
- **1.4 Part-year CY budgets annualized**: the CY budget ref carries `nMonths` (months with NOI); the Schedule's growth
  column, Raw Data row and the budget view's `cyBudgetNoi` use NOI × 12 ÷ n (header names the sites), as does the guidance
  check "NOI vs current (2026) budget (annualized, n mo)".
- **1.5 T12 basis** under each Budget Comps title (`t12BasisText`): "T12 = Nov 2025–Oct 2026", "T12 = Jan–Oct 2026 ×
  12/10 (Nov–Dec 2025 excluded)", or "… posted + seller actuals (… from the seller T12)".
- **1.6 Driver notes**: plan lines say what the plan did (`acqLabel`: the n/12 split, trend, pace, where the months come
  from); 6108 shows the $/unit it comes to; the fee shows its first-year rate and through-month; a line > $25K off its T12
  with no note gets "REVIEW: …" in red in the Note column (flag only).
- **2 RE tax from the bill** (`reTaxFromInputs`, `RE_TAX_INPUTS` seeded from Riley's RMC 06.07.2026 ND Tax Analysis and the
  06.30.2026 UW books; a budget's `inputs.reTax` wins): A = Riley's year-before estimate × 1.03; a sale not on the 2026 roll
  (FHND, PHND) B = (market × 0.905 × the 2025 ad valorem rate × 0.95 + specials) × 1.03, max(A, B); TPND × 0.5889; ND East
  = UW Taxes tab Ryan PP Year 2. ÷ 12 flat; on the plan skip list. All 12 sites match the spec's Expected table within $5
  (3,835,252). No inputs for the year = the accrual rule (`taxYearBase`) with `taxNoInputs` (chip ⚠ACCRUAL). ND East
  stress values are stored (`stress`), never applied (BLOCKED).
- **3 Management fee**: the fee is never laid over by the acquisition plan (the plan grew it on the UW Year-2 trend, +38%:
  that was the ~3.94% under a "3%" label). 3.1 / 3.2 are INPUTS (Assumptions: Mgmt fee % 4, first-year % 3, Ownership
  began 2026-04 FHND / PHND, 2026-08 ND East). 3.3 / 3.4 BLOCKED.
- **4 Months from another property's curve** (`inputs.shapeFromGl { gl: [codes] }`, `reshapeToCurve`, `lb.shapeGlSrc`):
  donors' composed T12 for the GL after their own `t12Adjust`, pooled; the line's own total re-spread on the donor's share,
  MROUND kept, December absorbs the rounding; after the line's formula / fit, before the fee and the quarter shift; never a
  locked / contract / zero / review line. Chip SHAPE·ECND; row menu "Monthly shape from another property…" (`openShapeFrom`).
- **5.2 Per occupied unit** (`perOccupiedMonths`, method `perOccupiedUnit`): rate × units × (1 − vacancy %), × the flat-fee
  conversion share where the package schedule runs; `PER_OCCUPIED_DEFAULTS` bcnd / ecnd 5158 = $5; `inputs.perOccupiedUnit`.
- The rest of §5 are inputs (5.1 BCND fixed fees 0%, 5.3 BCND 6604 one-time −19,946 on Sep, 5.4 ECND gutters contract,
  5.5 SP, 5.6 GPR steps, 5.7 burden donors); §6 BLOCKED.

**RE taxes from the current accrual, every format (Troy 2026-11-13: "revisit taxes as a whole for all formats. Cottonwood
taxes are beyond fucked based on how you did it")**. Two causes at CWND: a formula set (BCND 2027) had copied 28 increase %s
onto the budget and the "row pick wins" rule treated them as picks, so 6116 left the plan for the seller-blended T12 × 1.03
(the seller's −45,255 December true-up in it): 264,420 against UW 405,772. And on every site the T12 total mixes last year's
lower accrual into the base (WYND accrues 41,728 against a 446k T12; CLND 42,020 against 488k).
- `taxAccrual(cal, lastMonth)` (shared/annual.ts): the most recent posted month that equals the month before it (±1%) — a
  one-off true-up is skipped; none = null. In `generateAnnualLines` 6116 (FIXED_ANNUAL_GLS), unless a formula was picked on
  the row (`glShape`), = accrual × (1 + the RE tax %), flat (driver `accrual`, chip ACCRUAL); no steady month = T12 ÷ 12 as
  before. GRKS lands on RMC's own typed annual (103,355) × 1.03; local CLND 43,085 × 12 × 1.03 = 532,532 (T12 had 485,592).
- Checked on all 17 live 2027 budgets (Troy: "Check on multiple sites, not just one"). WYND's accrual stepped in April
  (33,149 → 41,728, a catch-up rate), so × 12 overshot (515,760 vs its 460k 2026 budget). The base is now this year's cost,
  `taxYearBase`: posted Jan..last month + the rest at the accrual (driver `taxYear`), × (1 + %). Same as accrual × 12 where
  the rate stepped in January (CLND 519,372; TPND 161,716; TCND 176,334; SPND 226,847; KC FPMO / WLMO / TRMO / PWMO / AGMO,
  each ~3% over its 2026 budget); WYND 489,249; flat sites unchanged (FHND, BCND, ECND, PHND); a property bought this
  calendar year = accrual × 12 (CWND 407,583, DRND 327,257, LHND 213,819 ≈ UW).
- Plan-run acquisitions: increase %s (row `glGrowth`, section `secGrowth`) are no longer picks (a formula set copies them);
  6116 built on the accrual is on the overlay's skip list, so taxes are the accrual there too (CWND 32,976 → ~407.6k).
- The seller's insurance / tax months in a new acquisition's T12 (`SELLER_EVEN_PCODES` 6, 8) are the seller's year spread
  evenly, not its true-up months.
- The guidance check ("RE taxes vs the current accrual"), the review checklist's 6116 % rule (`reviewCell` `base`) and the
  Overall column measure taxes against the accrual × 12. ENGINE_VERSION 2026-11-13b.

**The review workbook goes in when a budget is made (Troy 2026-11-13: "Why do I need a budget to populate for a property?
It should all be stored and then applied accordingly when I make that budget")**: `applyReviewToBudget` (routes.ts) is
the one apply path (Preview & apply picks, or `want` null = every change but a hand-typed line). `POST /budgets` (annual)
calls `autoApplyReview`: the saved workbook (newest `review_apply` upload) for that site, when the budget's year is the
workbook's (`reviewYear`: the year in its name, else next year) — save point "Before ND review apply when the budget was
made (file)", contracts into Contracts & known costs, recorded on the workbook's `applied` with `auto: true`. Data card:
◷ = no budget yet (goes in automatically), ○ = budget not applied, ✓ = applied. Tested locally: a new CLND 2027 budget took
6108 / 6331 / 6808 as five contracts on creation.

**Re-file applied review rows as contracts (Troy 2026-11-12: "Before you push, all new contract items need to be
incorporated")**. The workbook went into 10 budgets before contract rows were filed as contracts (0adf214), so its set /
at-least / add rows sat on locked REVIEW lines and every budget had 0 contracts. `refileReviewLine` (shared/reviewApply.ts)
turns one REVIEW line's own rows (driver.rev.rows, read from the saved workbook) into contracts (`rowContracts`) and
rebuilds the line with `contractLine` exactly as a fresh apply would (set / at-least replace, add on top of the line
without the add rows); a line that also carries a rate / reclass row stays REVIEW. `POST /review-apply/refile`
({ uploadId?, budgetIds? }, default every budget in `applied`): save point "Before re-filing review contracts (file)" per
budget changed, lines saved not locked, `inputs.contracts` updated (earlier review contracts on those GLs replaced,
typed contracts kept). Data page review card: "Re-file contracts" button (confirm, then a per-site summary).

**Delinquency chain (Troy 2026-11-12: "Need subtotal line for combined Current DQ and Prior Period Collections. Need
these to stay connected even if formula is changed ... Collection fee is 50% of bad debt recovery. Bad debt recovery is
based on uncollected debt over 60 days, which stems from Current DQ and Prior Period Collections")**. `dqChain`
(shared/annual.ts) runs first in `applyDependentPasses` (every build and every hand edit; the line-edit route re-saves
lines on methods collections / badDebtRecovery / collectionFee) and again after the acquisition plan overlay:
5036 (driver `collections`) = rate × |5035| of the previous month (January: `startDq`, the last actual month), whatever
formula 5035 is on; 5110 (driver `badDebtRecovery`) = rate × max(0, |5035| two months back − 5036 one month back), the
last actual DQ / PPC standing in before the year; rate = T12 5110 ÷ (|T12 5035| − T12 5036), NOT capped (recoveries
also come off older written-off balances: CLND $13,977 on $574 uncollected → budget $12,589), `inputs.recoveryPct`
overrides; 6309 COLLECTION FEES (driver `collectionFee`) = `COLLECTION_FEE_PCT` 50% × 5110 (`inputs.collectionFeePct`).
The engine builds 5110 / 6309 this way over a default / formula-set history formula, but not over a formula picked on
the row (`glShape`), a contract, a review line or a zero; a typed (locked) line never moves. Chips REC·60D, 50% REC.
Grid: a computed **NET DELINQUENCY (5035 + 5036)** row under 5036 (`tr.netdq`, months, year, Δ% vs the reference,
reference columns). ENGINE_VERSION 2026-11-12e.

**A plan-run acquisition shows no T12 machinery (Troy: "CWND still has references all over for T12 that mean
nothing")**: `acqRuns()` in app.js (annual + `y1Plan.on` + `y1Plan.acq`): lines carrying `driver.acq` get a UW chip
(`acqChip`: UW / UW·HIST / UW·TURNS plus the level move, e.g. UW·HIST·+3%, hover = the n/12 split, trend, pace, fit and
where the months come from) instead of "Y1+T12/12"; no FIT chips, no section formula / % / fit-to-T12 boxes, no
dropped-lines chip; the header shows "Acquisition plan · UW <year>" and the months posted since closing instead of the
"T12 … N mo annualized" badges.

**Typed first LTL month (Troy 2026-11-11: "if I manually adjust the first month of LTL, it flows
through the rest of the months off of the new LTL")**: typing ONLY month 1 of 5003 on its live formula
saves `inputs.ltl.month0` (negative $) instead of hard-coding the row; every mode starts there and runs
on — flat / template burnoff / ramp use it as the start, per-lease scales every lease's burnable gap by
k (secant on month 0, `ltlModel` opts.month0; HAP never scaled). Typing other months still overrides as
before. The LTL popover has a "Month 1 $" box (0 = the formula's own start); chip LTL·START.

**Formula chips beside every choice (Troy 2026-11-11: "colored chips … next to different formula options
when picking out")**: `SHAPE_CHIP` (one table) gives each shape its tag — SAME MO, WAVG, T12/12, CURVE,
AVG≠0, LAST, TURNS (curve and active-months both used to read SAME MO). The row shape menu and the row
quick tools (`TOOL_CHIP`: the chip each tool leaves — MAN, ZERO, MINOT, T3, SLR, CY BUD, T12C, LINK,
SMOOTH, WAVG, CORP, %GPR, ENGINE…) show the real chip; `<select>` pickers (section header, Formula for
lines, Default formulas) carry the tag and the chip's colours on each option (`shapeOpt` / `chipStyle`).

**Rent-roll formats** (`parseRentRoll`, 3 branches): Yardi multi-property SUMMARY ("Rent Roll" /
"For Selected Properties" with a `Property` header row); **Yardi multi-property UNIT-LEVEL**
(same title block but a `Unit`/`Unit Type`/`Market Rent`/`Actual Rent`/`Lease Expiration` header —
`parseYardiUnitLevel`: property sections are delimited by "Current/Notice/Vacant Residents" /
"Future Residents/Applicants" markers and closed by a `Total | Property Name(code)` row, which
supplies name + Yardi code; occupied = `t…` resident ids; VACANT/MODEL/ADMIN count as units but
carry no lease; $0-actual resident rows count occupied but stay OUT of `leases` — they'd fake a
full-market LTL; only Current-section rows feed totals; NO charge codes in this format); OneSite
single-property "RENT ROLL DETAIL" (has Lease Rent + charge columns). Fixture
`rentroll-unit-level.xlsx` = the real 8/21/26 all-ND roll (15 properties, 3,305 units, ties to its
own summary block). `POST /uploads/apply {kind:'rent_roll', relink:true}` (UI checkbox, default
on) also points every existing budget of a mapped property at its new snapshot and regenerates —
inputs untouched (GPR base stays), overrides/MROUNDs kept, per-lease LTL activates itself.

**Editable Year-1 totals (2026-08-21)**: the Year 1 column on detail rows is an input — typing a
new annual total rescales the months proportionally (distribution flows backwards from the total;
flat spread if the line was zero), penny-fixed on the largest month, saved as driver
`{method:'setTotal'}` (TOTAL chip). WAVG picker fix: seller-actuals rows sort first, comp rows
display the per-unit-scaled total they'll actually produce, and the MROUND prompt previews the
resulting annual total.

**Formula copier (2026-08-21, "⧉ Copy formulas…" in the editor)**: replays another budget's named
formulas onto the open budget. The formula *recipes* transfer; every one re-evaluates against the
TARGET property's own data — WAVG/Seller-line sources re-match the target's seller T12 by line
name (truncation-aware), T3/Minot recompute from the shared comp set at the target's unit count —
so no source-property references survive. Recomputable drivers copy (`wavg`, `t3avg`,
`sellerLine`, `perUnitComp`) plus standing MROUND multiples (optional, grouped POST /round) AND
**zero-outs** (driver `zero`) — a zero-out is the structural part of the recipe that kills a GL's
engine share; skipping them left the target's engine allocations (commercial ≈ half of cat 5)
alive under the copied values and inflated the category ~2-3× (2026-08-21 PM bug). Dollar values
(`manual`, `setTotal`, flats) are listed as "NOT copied". The copy finishes with a recalc so
ties/rounding/inactive exclusions land consistently.
Preview dialog shows each formula's recomputed Year-1 total before applying; one Undo snapshot
reverses the whole copy. Implementation: shared pure helpers `fc*` in app.js (fcMinot, fcT3avg,
fcSellerLine, fcFindSeller, fcWavgRows, fcWavg) now power BOTH the row quick tools and the copier
— edit them in one place.

**Utilities (Troy 2026-08-21)** — `buildUtilityModel` in domain.ts: cat-12 expense levels come
from the SELLER statements (exception to shapes-only — utilities are property-physical and the UW
itself used T12×growth), each seller line keyword-mapped to its closest Monarch GL
(UTIL_EXPENSE_MAP / UTIL_INCOME_MAP) at the same calendar month × growth. Cat-4 utility income =
**recoveryPct × the PRIOR month's total utility billing** (RUBS in arrears; month 0 recovers the
pre-start month from seller actuals), split across income GLs by the seller's own mix; recoveryPct
null ⇒ derived from the seller income/expense ratio. `inputs.utilities {source, growthPct,
recoveryPct}` — source 'uw' reverts both cats to UW allocation. UW shows as tie-out variance.

**Charge-driven other income (Troy 2026-08-21)** — the unit-level rent-roll parser also captures
ancillary charge-code monthly totals (PETRENT, GARAGE, PARKING, STORAGE…, occupied units only) on
the snapshot; `chargeGlMonthly` maps them to Monarch GLs (pet→5165, garage/parking→5160,
storage→5136…) and those lines take charge × 12 (driver `charges`), with the cat-5 UW remainder
allocated over the other GLs. Needs unit-level rolls (summary rolls carry no charges).

Manual cell edit ⇒ `override=true`; if the line had a formula driver the identity is KEPT with
`revised:true` (chip shows `WAVG*` etc., "cells hand-revised") — only lines with no formula
history become driver `manual` (purple, 🔓 clears). Y1-total edits on a formula line dictate as
`setTotal` with `of:<method>` ("TOTAL on a WAVG shape"). **Overrides audit** (🔓 chip in the
editor legend, "overrides: X formula · Y fixed"): lists every overridden line; MAN lines whose
months all sit in exact $ multiples are flagged as leftovers of the old bulk-MROUND that LOCKED
lines instead of setting standing multiples (RRND's "138 manual overrides" were these) —
"Release" = standing MROUND at the detected multiple + unlock + one recalc, single Undo.
`regenerate()` recomputes only non-overridden lines. `rebalanceCategory()` (the tie-out panel's
"tie" button) scales a category's non-overridden lines so the total hits the UW-derived target,
keeping overrides — with a penny-fix on the largest line.

**Actualized months — the partial-month rule (Troy 2026-09-10)**: after the first
(partial) month of ownership closes, that month is budgeted 1:1 to what posted, so
Yardi's variance reports stop comparing a full-month plan to a part-month of
actuals. Editor button **✓ Actualize month…** → upload the month-end Yardi *Property
Comparison* (Book = Cash, ONE period, Actual/Budget column pairs per property;
`parseComparisonActuals`). `actualizeFromComparison()` (domain.ts, pure) turns the
budget's own Actual column into upload-chart amounts: every detail GL with a
`csv_order` is mirrored; **5006 TENANT RENT → 4994** (`ACTUAL_REMAP` — a new
acquisition's first-month rent posts to 5006, which is not in the chart); sections
`principal` (3080–3091 loan proceeds) and `below_noi` (depreciation/amortization)
are excluded, as are balance-sheet rows (<4000) and the report's subtotal rows —
every exclusion is listed back to the user, never dropped silently. Result lives on
**`inputs.actuals["YYYY-MM"]`** (`ActualizedMonth`: period, book, source, glMonths,
summary); **budget_lines stay the pure plan**. `effectiveLines(lb)` =
`applyActuals()` overlays each in-window actualized month on read (budgetView, all
exports) so the other 11 months stay live on their formulas and the locked month
shows as honest tie-out variance. A **pre-start closing month** (close mid-Aug, plan
starts Sep — the Bismarck/Jamestown case) is outside the 12 plan columns:
`injectPreStartActuals()` writes it into its calendar column of the calendar-year
CSV slice only (+ the Raw Data sheet of the review workbook). Grid: locked columns
get a ✓ header and the `drv-act` fill; an edit inside a locked month corrects the
POSTED figure (PUT lines writes to inputs.actuals, no override); plan edits never
absorb a locked month's shown value. "Release" (in the dialog) deletes the key —
the plan takes the month back. A save point is captured before apply/release; one
Undo reverses (undo snapshots carry `planLines`, never the overlaid view).
Verified end-to-end: the rrnd Sep-start plan + the real Aug-26 ND Cash comparison
reproduces Troy's hand-built "rrnd 2026 Budget Revision TS 09102026.csv" to the
penny (fixture `comparison-northda-aug26.xlsx`).

**Off the Yardi CSV (Troy 2026-09-10 PM — "changes are sometimes made in Yardi; make
sure not to undo them")**: the same rule runs off the budget AS IT SITS IN YARDI
instead of the tool's plan. Dashboard **✓ Actualize from Yardi CSVs…** → one Property
Comparison + N budget CSVs (exported from Yardi, or the files last uploaded).
`parseBudgetCsv` keeps every token verbatim and reads the PROPERTY FROM THE FILE's
header record (never from the UI) — and a Yardi export can hold SEVERAL budgets in one
file (the ND six-site export is 6 × 338 lines): `parseBudgetCsvBlocks` splits at every
`//Budget:` header and each block is revised with its OWN property, then re-emitted in
order as one complete file (a block that cannot be revised goes out unchanged, flagged).
The 2026-09-10 "Meadows" incident was the single-block parser applying MWND's August to
all six budgets; `parseBudgetCsv` now refuses multi-budget files. `reviseBudgetCsv`
(csv-export.ts) rewrites only
the closed month's Amount column — the file's own decimal format is kept, the
description is restamped `<INI> mmddyyyy` (Upload → Revision), and posted chart GLs
with no row are appended — tested byte-for-byte against Troy's hand-built RRND
revision. `POST /actualize-csv` (multer fields `comparison` + `csv[]`) returns every
revised CSV (the client downloads them) and records the actualized month on the
matching budget (same property; CSV year = start year or start year + 1; save point
first). `adopt=1` (dialog default ON) also copies the CSV's other in-window months
onto plan lines that differ (override, driver `yardiCsv`, YARDI chip) so a later
export from the tool cannot undo Yardi-side edits. Fixtures:
`rrnd-budget-yardi-export-2026.csv`, `rrnd-budget-revision-aug26-hand.csv`.

## Annual (non-acquisition) mode — `shared/annual.ts` (2026-10-01)

`budget_type='annual'` (`inputs.mode='annual'`): a calendar-year budget for an existing
Monarch property. **Reference = the property's own statements, methodology = the Yardi
budget template** (`budgetYSR<year>_budget_<id>.xlsm`). Tables: `stmt_snapshots`
(kind actual|budget; `{monthCal, monthYear, rows[{gl,name,months,total}]}` — columns land on
calendar months via `stmtCalendar`, the T12 is Jan–Oct this year + Nov–Dec last year exactly as
the template's PriorFinancials anchors say) and `template_snapshots` (`TemplateData`: debt
schedule, mgmtFee {actualPct, matrix}, utilForecast gl→%[12], suggestions gl→$[12] + notes,
leaseGoals/leaseExpirations, renewalPct/burnoffs/gprPct/vacancyPct, mortgage, distHist,
softwareFixedMo, moveOuts {scheduled, unscheduled} from the 2027 template's MoveOuts sheet,
lastActual, pyYears). Budget FKs: `py_stmt_id`, `cy_budget_stmt_id`,
`template_id`. `routes.ts`: `loadBudget` builds `actualCal/budgetCal/lastMonth/template`,
`ref` (= `refFromCalendar` of T12 / CY budget / typed targets per `inputs.refSource`) and
`refs` (`refColumn`: annual $ by GL + Monarch totals for T12, CY budget, 4-mo annualized);
`refOf(lb)` is what every tie / tie-out / rebalance uses in place of the UW. `buildLines`
branches to `generateAnnualLines` / `regenerateAnnual` (shared `mergeFresh`). Uploads:
`POST /uploads/parse-many?kind=yardi_template|statement` (multi-file) → `/uploads/apply`
creates the statements + template (and the property if new), optional relink of the
property's annual budgets. `parseYardiBudgetTemplate` never reads "Paste Payroll Here".
2027 template draft (Nov 2026): 6331's fixed cost is read from column D of its row (0 = actuals;
the 2026 "$275/month" note still works), MoveOuts is carried as a reference (settings page
under the expirations input, Raw Data in the export), and 6112 is % of the PRIOR month's total
income — January on December's CY-budget income (its own income when no budget is linked).

**Foundation rules**: `seed/annual-rules.json` (gl → `{method same|wavg|flatT12|last|engine…,
mround, factor, noThreshold}`) extracted from the GRKS 2026 RMC draft by
`scripts/extract-annual-rules.mjs`; loaded by `src/annual-rules.ts` (`loadAnnualRules`, cached) and
passed as `AnnualSources.rules`. `generateAnnualLines` → `baseline()` precedence: per-GL inputs
(`baseline.glShape/glGrowth/glMround`) → rule → built-in sets (`LAST_MONTH_FLAT_GLS`,
`FIXED_ANNUAL_GLS`, `TEMPLATE_GL_PCT`…) → `baseline.shape` / `growthPct`. Conservice forecasts
apply only with `baseline.useUtilForecast`. Driver carries `rule` for the chip label.
**Factor precedence (2026-11-05 fix):** `glGrowth[gl]` → a category % the user TYPED
(`baseline.growthPct[pcode]`; blank box = unset, `defaultAnnualInputs` stores `{}` and migration
009 strips untouched defaults) → the rule's factor → `TEMPLATE_GL_PCT` → typed `'*'` →
`TEMPLATE_CAT_PCT`. Before this the GRKS factors outranked the Assumptions boxes (R&M +25% moved
cat 13 by 4%). **Real estate taxes (6116)** = trailing-12 total ÷ 12 flat (`FIXED_ANNUAL_GLS`, rule
`fixedAnnual` maps to the same), never October × 12 — the template's rule put clnd's 2026 taxes at
407k vs 471k T12 / 517k loaded. Remaining `last`-shape lines get `driver.lastDev` (chip ⚠LAST) when
the last month is >25% off the T12 average (`LAST_DEV_WARN`).

Drivers added: `baseline {src, pct|pcts, shape actual|wavg|flat|curve|last|avgnz, mult, base, rule}`,
`pctGpr {pct, of gpr|netgpr|net, basis last|t12}`, `recapture`, `perTurn {amount, turns, startTurns, t12, typed}`,
`suggested`, `corpRate {perUnitYr, flatMo}`, `debtService {kind interest|principal}`. Inputs
added: `baseline {source, growthPct by pcode ('*' default), glGrowth, glShape, shape, mround}`,
`pctGpr`, `expirations[12]`, `turnFees`, `corpRates`, `suggestionGls`, `refSource`, `targets`,
`ltl.followGpr`. Rule tables live at the top of annual.ts (`CORP_RATES`, `LAST_MONTH_FLAT_GLS`,
`TEMPLATE_GL_PCT`, `TEMPLATE_CAT_PCT`, `TURN_GLS`, `FLAT_T12_GLS`, `AVG_NZ_GLS`,
`DEFAULT_SUGGESTION_GLS`, `BASELINE_SKIP_SECTIONS`). Client: `annualInputsHtml` /
`applyAnnualInputs` / `openShapeMenu` / `renderAnnualUploadPreview` (end of app.js); grid ref
columns `ref1/ref2`; tie card reference picker; `drv-base` / `drv-corp` fills. Workbook:
`ReviewArgs.annual/refs/template` — Budget tab's UW/comp slots hold T12 Actuals / CY Budget,
Summary keeps rows A–H (Portfolio tab compatible) + columns I–L (CY budget, Δ, 4-mo
annualized, % change). Tests: `test/annual.test.ts`.

## Exports

- **CSV** (`src/csv-export.ts`): reproduces the real Yardi ETL format byte-for-byte
  (test: round-trip vs `test/fixtures/phnd-revision.csv`). Always the full uploadable chart in
  csv_order, including zero rows. `?cutoff=N` zeroes months 1..N for mid-year revisions.
- **XLSX** (`src/xlsx-export.ts`): Budget sheet re-creates the total chain **as live formulas**
  (range totals + composite totals + NOI/NIBD/NPL), Summary = tie-out vs UW, Raw Data = inputs,
  UW categories, nonzero lines with drivers (org rule: show the work).

## API surface (src/routes.ts)

`POST /login /logout`, `GET /auth/status`, `GET /state` (coa+properties+lists),
`POST /uploads/parse?kind=uw_book|rent_roll|comparison` (multer, returns preview),
`POST /uploads/apply` (mappings → snapshots), `POST /budgets` (create+generate),
`GET/PUT /budgets/:id` (PUT inputs ⇒ regenerate), `PUT /budgets/:id/lines/:gl`,
`POST /budgets/:id/recalc { dryRun? } | /rebalance {pcode}` (dryRun = the Recalc review, nothing saved), `DELETE /budgets/:id` (admin),
`GET /budgets/:id/export.csv?cutoff= | export.xlsx`, `POST /budgets/:id/companion/preview {companion}` (the view built on unsaved settings; nothing saved), `PUT /budgets/:id/companion {companion | null, replaceTypedNoi?}` (saves `inputs.companion`, re-solves only the fee), `GET /budgets/:id/companion.csv?calYear=&cutoff=` (the companion's Yardi upload),
`POST /budgets/:id/actualize` (multer: one-period Property Comparison → inputs.actuals), `DELETE /budgets/:id/actualize/:key` (release),
`POST /actualize-csv` (bulk; property from each CSV header → revised CSVs + recorded months),
`POST /budgets/:id/import-draft` (multer), `POST /import-drafts` (multer `files`; several drafts / a zip / an all-sites workbook → each budget's import review; `dryRun`, `assign`), `POST /properties` (admin upsert), `PUT /gl/:code` (admin: pcode/curve/active),
`GET /budgets/:id/changes?limit=&before=` (admin: the budget's change log, newest first; flushes the queue first).

**Change log (2026-11-24)**: every `logChange` (routes.ts and payroll.ts both import it from src/change-log.ts) is queued
and written in batches. Budget-scoped actions are tagged from `detail.id` (the `BUDGET_ID_ACTIONS` list) or
`detail.budgets` / `detail.ids`; pass a 4th argument to name them explicitly. A NEW budget action whose detail `id`
is the budget must be added to `BUDGET_ID_ACTIONS`, or its entry will not show in that budget's log (its saved lines
still will, as "lines saved"). A route that writes `budget_lines` without `saveLines` must call
`noteLineDiffs(id, diffLines(old, new))` itself, as `PUT /budgets/:id/lines/:gl` does.

## Tests (vitest, `npm test`)

Real-file fixtures in test/fixtures (gitignored): Bismarck UW must parse to portfolio
EGI 11,918,258.14 / TOE 4,612,425.47 / NOI 7,305,832.67 (+ per-property, + offset Cottonwood);
Jamestown NOI 2,945,260.70; rent roll → 6 properties, 848 units, cwnd 433,530/mo;
Minot 4 comparison → clnd/spnd/tcnd/tpnd/tpndc; CSV byte round-trip; domain: penny-exact.
Companion book: test/companion.test.ts (lease step, split identity, recoveries, D1–D6, fee fixed point, 2026 real
figures), test/companion-export.test.ts (TPNDC CSV layout, Excel TPNDC tab formulas), test/companion-sp.test.ts (the SP
review: share = old spSplit, project share and TPND's gap, CAM per row, history rows, totals), test/companion-hist.test.ts
(the grid's history comparison: T12, T11 like for like, T11 + next December's budget, the 5160 fold, month by month, no
line changed), test/companion-own.test.ts (ownHistory GLs off TPNDC's T12, the Payroll-tab run-rate check, the fallbacks)
allocation, rollup chain, category tie-outs, rebalance-preserves-overrides, startMonth zeroing.

**Commercial-rent contamination (2026-08-21 PM)**: the Minot comp set carries **$1.07M
COMMERCIAL RENT (5118)** + COMM CAM/TAX recoveries (5183/5185) — roughly half the cat-5 weight —
which comp-weight allocation kept assigning to subject properties with no commercial space
(re-filled on every regenerate once the zero-overrides were released). Fix: `categoryItems`
excludes GLs with `active=false`; Settings → COA now has an admin **Active** checkbox (weight
re-spreads over active GLs, category still ties to UW; CSV still exports inactive GLs as zero
rows). Deactivate 5118 + the COMM recovery GLs for the ND subjects. **Deactivation is FINAL**:
`regenerate()` zeroes an inactive GL even when overridden, and the grid never hides an inactive
row that still carries dollars ("inactive — recalc to zero" badge) — stale values can't inflate
totals invisibly. The overrides-audit "All" button skips zeroed lines (releasing one would let
the engine refill it); zeroed rows are labeled in the dialog.

## Pay-rates tab — raise cycles (2026-10-29, Troy)

RMs enter raise %'s per employee-seat off the webpage; approved numbers flow into the
budgets' wage GLs. Modeled on the per-property sheets of the Payroll Budget Workbook.

- **Per-seat pay IS stored** (Troy sign-off 2026-10-28 — supersedes the aggregate-only rule
  FOR THIS AREA ONLY; the old `payroll` upload stays aggregate). Tables (008):
  `staffing_snapshots` (roster: key/name/position/payMethod/payRate/benefits/allocations),
  `raise_cycles` (label, `effective` 'YYYY-MM', snapshot), `raise_iterations`
  (**per REGION** = `properties.market`, Troy 2026-10-29 — each region drafts/finalizes/
  starts its next iteration independently; unique (cycle, region, num); `prop_status` jsonb),
  `raise_entries` (iteration × person → pct, stamped `updated_by/at`). `app_users.sites`
  jsonb scopes non-admins to their properties (admin-set in the tab).
- **Access, three layers** (`src/payroll.ts`, mounted at `/api/payroll` ahead of the main
  router): app login → **payroll password** (`PAYROLL_PASSWORD` env; session
  `payrollAuthed`) → **RM-pay masking**: seats in Regional positions (`isRmPosition`) are
  stripped of every pay figure server-side for anyone outside `RM_PAY_USERS` (env, default
  Troy Steiss + Riley Combs — auth.ts `canSeeRmPay`); masked viewers get per-property
  `hidden` aggregates per iteration so totals still reconcile. Note a lone RM allocation at
  one property is arithmetically recoverable from the subtotal — accepted (Troy saw the
  mockup note).
- **Staffing data** — `parseStaffingReport` (importers.ts) reads TWO shapes: the HRIS
  roster export ("Dictionary of Employees" columns + optional "Allocated Employee Data"
  split sheet, .xlsb payroll budget workbook included), and **THE staffing report (Troy
  2026-10-30): "North Dakota Payroll - Ongoing.xlsx"** — the Splits/Wages grid (rows =
  position | name, columns = MIMG + per-property allocated annual $, Hourly/Annual rate
  cols; allocation % = each property's $ share; Splits sheet preferred as current-year).
  Parsed AND stored in ONE call — `POST /payroll/staffing` (admin, behind the gate) — so
  no API response ever carries the roster back out; the same drop also refreshes the
  wage-aggregate `payroll_models` row when the file carries a Wages-style sheet, so the
  one workbook is never uploaded twice. The generic Data-page parse 400s 'staffing' and
  points at the Payroll tab. Off-portfolio rows are dropped at store time; coverage is
  ALL tracked properties, comps included (the Minot sites are budgeted for payroll).
- **Salaried staff — the TITLE rule, final (Troy 2026-11-02: "All PMs are Salary")**:
  `isSalariedPosition` — Regionals, PMs (Property / Area / Dual-Site) and the LMS are
  salaried; assistants and site staff are hourly. (A check-history heuristic was tried and
  REVERTED — leave/partial periods make salaried checks vary; don't bring it back.)
  `normalizePayBasis` enforces the rule when snapshots are READ (loadSnapshotPeople), so a
  rule fix reaches already-loaded data with NO re-upload — Troy explicitly doesn't want to
  re-drop the reports for every fix. Hourly↔Salary conversions ×/÷2080 (= the workbook's
  ×40×52). payMethod Salary stores the ANNUAL as the rate; salaries keep the exact raise %
  (no 25¢ MROUND — that's hourly only).
- **RM corporate share** (Troy 2026-11-02): MI (corporate) covers 30% of every Regional
  Manager's pay — `normalizeRmCorporateShare` (RM_CORPORATE_SHARE = 0.30) rescales an RM's
  property allocations to total exactly 70%, mix preserved, applied on READ beside
  normalizePayBasis (no re-upload). The ⇄ tooltip on RM rows notes "MIMG corporate 30%".
- **Payroll detail report** ("_PayrollReports_Detail_…", one row per PROPERTY SLICE of
  each check — a person's true check gross is the SUM across properties at one check
  date): dropped WITH the ND workbook or later on its own. `parsePayrollDetail` takes each
  person's canonical Job Title, Booked-To GL, check-history basis and `lastGross`;
  `applyStaffingDetail` (shared, pure; `sameName` tolerates middle names/short forms/
  parenthetical notes) folds them on — titles replace the terse ones, `StaffingPerson.gl`
  beats the position mapping in annualWagesByGl, hourly↔salary flips convert the rate
  (×/÷2080), and **a salaried person's CURRENT pay = latest check × 26** (bi-weekly;
  `PAY_PERIODS_PER_YEAR`) so promotions beat the workbook's stale annual.
  `POST /payroll/staffing` takes `files[]` (≤4); detail-only drops enrich the LATEST
  snapshot into a new one. Unmatched people (OPEN seats, renamed staff) keep workbook data.
- **Wage GLs by title**: office → 6402 ADMIN wages, maintenance (housekeepers, grounds
  included) → 6404 MAINT wages, rovers → 6407 MAINT. ROVER wages (Troy 2026-12-02; this
  reverses the 2026-11-02 "rovers are maint" call). A rover title wins over the detail
  report's booked GL (`wageGlOf`); everyone else keeps their booked GL. Nothing maps to 6405;
  apply writes a ZEROED base over all four wage GLs so a stale payroll-model figure
  can't double-count underneath.
- **Math** in `shared/payroll.ts` (pure, test/payroll.test.ts, synthetic fixtures ONLY):
  `POSITION_GL` (moved from importers — one source), `seatMonthly` (2080 hrs/yr),
  `raisedMonthCount` (proration from the effective month), `annualWagesByGl` → the
  `inputs.wages` map, `maskPeople`, `hiddenAggregates`, `marginalBurdenPct` (grid's
  burdened-Δ ESTIMATE — FICA+SUTA+WC; real taxes stay with the engine).
- **Lifecycle**: iteration 1 per region at cycle create → entries upsert (finalized ⇒ 409;
  RM seats allowlist-only; non-admins only at their sites) → finalize (admin, stamps) →
  next iteration copies entries and is compared against its base in the UI ("was X%").
  **Apply** (admin, finalized): per property, `annualWagesByGl` → merge into that year's
  budget `inputs.wages` → regenerate (burden ratios/bonuses follow the engine). Targets the
  latest budget of `cycle.effective`'s year per property.
- **Client**: `renderPayroll` + `pay*` helpers in app.js (mirrors shared/payroll math —
  keep in step), region chips → iteration tabs → guardrail cards (3–4% guidance, vs the
  property's budgeted income growth derived client-side from `/state` dash
  `income/(income−egiVar)`) → ONE region table, **each person exactly once** (Troy
  2026-10-30 — pooled staff were repeating under every property), **grouped by the payroll
  workbook's own sections in its own row order** (`StaffingPerson.group`/`ord`, captured by
  parseSplitsGrid from the label column; primary-site fallback when a roster has no
  sections). Snapshots predating group/ord: re-drop the workbook and use the cycle's
  "↻ Use latest staffing" repoint (PUT /payroll/cycles/:id — entries key by person, raises
  carry over). Payroll styles at the end of styles.css.
- **HOME REGIONS (Troy 2026-10-30 — "Shayne should only be on one of the regions")**:
  `homeRegionsOf` (shared/payroll.ts, unit-tested) gives each person ONE region — their
  workbook SECTION's members vote with their allocations (so Minot Support Staff stay
  Minot even when their own split leans elsewhere); sectionless people vote alone.
  ALWAYS compute homes from the FULL roster — a region-scoped subset skews the vote (a
  real bug: the LMS exported in two regions). A person renders/edits ONLY in their home
  region's chain (entries PUT and imports 409/skip elsewhere); other regions read their
  raise via each iteration's `foreignRaises` (pct only — no pay data crosses scopes) so
  property cards and apply stay whole. Apply merges: home people from the applied
  iteration, foreign-home from their own region's latest chain.
- **"All regions" view** (region chip `*`): everyone once, workbook sections, each row
  editing its own home-region latest iteration (per-row lock when that region is
  finalized); no finalize/apply/status there. Cycle-wide Excel:
  `GET/POST /payroll/cycles/:id/export.xlsx|import` (each region's latest iteration;
  import routes each row to its home chain).
- **Excel round trip** (`src/payroll-xlsx.ts`, layout = Troy's own draft 2026-11-02):
  workbook = **Combined first** (its Raise % cells are `='<RM sheet>'!J<row>` cross-refs),
  then **one sheet per RM** — the Regional with the biggest allocation in each region;
  regions sharing an RM share a sheet named by their FIRST NAME (Holly / Brittanee / Gail),
  ordered like the source workbook — then Raw Data. Columns A–K match his draft (Raise %
  stays the J input, green); added: **L Adj %** (the raise actually paid), M Δ wages/mo,
  N Δ burdened/yr, **O Annual wages / P New annual**. **Hourly new rates MROUND to 25¢**
  (`newRate`/`adjustedPct` in shared/payroll — the APP's math too: grid, cards,
  annualWagesByGl, hidden aggregates). J4 = **weighted-average increase** (Σ Δ wages ÷ Σ
  wages; every totals row shows it in the Adj % column), per-REGION totals rows + grand
  total, every formula carries a cached result. `assembleRaiseExport` (payroll.ts) feeds
  both export routes. **RM pay is masked on EVERY export and RM rows refused on EVERY
  import, allowlist or not — files travel**; masked slices ride as per-region aggregate
  rows. Import reads Key + Raise % from EVERY sheet, typed values beating Combined's
  cached formulas; "no entry yet" counts as 0% so re-imports don't restamp authors.
- **All regions is the landing view (Troy 2026-11-10)**: `S.pay.region` starts at `'*'` and
  `loadPayCycle` falls back to it; the All regions pill is first. The view shows each region's
  latest iteration and state, and admins get **Finalize the N draft regions** →
  `POST /payroll/cycles/:id/finalize-all` (finalizes every region's latest un-finalized
  iteration; already-final regions untouched). Apply / start-next-iteration stay per region.
- **Import rules from the first real RM round (2026-11-10)** — `parseRaiseImportDetailed`
  (payroll-xlsx.ts) returns `{ pairs, zeroSkipped, fromNewRate }`; both import routes report the
  two counts. (1) **A 0 / blank Raise % is "not filled in"** and is left out: every exported file
  carries 0 for everyone and each RM fills only their own sheet, so importing one RM's file used
  to write the other RMs' people back to 0. To set someone back to 0%, type it in the app.
  (2) **A New rate typed over its formula is read as a raise**: with Raise % at 0, raise % =
  New rate ÷ Current rate − 1 (4 dp); a typed Raise % still wins. Hourly rates still MROUND to
  25¢ when used, so a rate typed off the quarter lands on the nearest one. Precedence per person:
  typed Raise % → typed New rate → Combined's cached formula. The three RM files can be imported
  in any order through the "All regions" import.
- **The WHOLE app wears the Monarch skin** (Troy 2026-10-30 — he wants nothing of the old
  chrome): `body.monarch` in index.html rescopes the theme vars app-wide (cream page, Lato
  + Aleo from Google Fonts, deep-green topbar with gold rule/active nav, blue headings;
  green-tinted dark palette). The old `:root` palette survives only as the fallback under
  the overrides — don't restyle against it.
- Remember `src/payroll.ts` + `shared/payroll.ts` in the esbuild entry list (done).

## Flat-fee utility billing (Troy 2026-11-09)

BCND bills residents an in-house flat utility fee per occupied unit; PHND and FHND moved off
Conservice RUBS to the same model in fall 2026 (KB case 2026-08). On such a property the
reimbursement income (pcode 4: 5164–5174, not 5122 HAP) is not history-shaped: set
`inputs.utilities.billing = 'flat'` (Assumptions → "Utility reimbursements") and each line =
the most recent actual month × (1 − budgeted vacancy that month) ÷ that month's actual
occupancy (|5031| ÷ 4994, floored at 50%), flat, no GPR link — so it ties to the vacancy
assumption. Driver `flatFee {base, lastMonth, occLast, pct}`, chip FLAT FEE; the row's box is a
fee-increase % (`baseline.glGrowth`). **Site default** (`FLAT_FEE_PROPERTIES`, `flatFeeBilling()`): BCND, PHND and FHND are flat-fee unless the budget's `utilities.billing` says otherwise; every other site is RUBS / history. `budgetView.flatFeeSite` lets the Assumptions select show which is the default.

**Enter on an inline assumption box** (`input.fxp`) applies the value and lands on the next
row's box (`focusFxpAfter`); an unchanged value just moves on. The Assumptions dialog's
category % boxes hop the same way.

## Editor view pass (Troy 2026-11-09)

- **% by quarter**: More → "% distribution on totals — by quarter" (`S.showQDist`, localStorage
  `bt-qdist`) adds a `tr.dist.qdist` row under every total: one cell spanning each quarter's
  visible months (the % is the whole quarter's even when a month column is hidden). Independent of
  the by-month row (`S.showDist`). Quarters are the budget's own month order (Q1–Q4 on a calendar
  year, "Aug-26–Oct-26" style on an ownership year).
- **Prior-year T12s on the trend chart** (Troy 2026-11-11: "drop in prior year T12's, and have them map
  out to the NOI comparison chart as a different colored dotted line"): drop the older 12 Month
  Statements on the Data page; `loadBudget` composes the T12 windows ending 12 / 24 / 36 months before the
  current one (`composeT12(..., back)`, only windows with every month on file — no gap filling) into
  `lb.priorT12` → `summary.priorT12` (budget-month order). `trendSvg` draws each as a dotted NOI line in its
  own colour (purple / orange / teal) with a legend; they share the axis. Uploading an OLDER actual
  statement with "relink" never repoints a budget off its newer T12 (`/uploads/apply` compares ends).
- **Trend chart axis** (`trendSvg`): fitted to the plotted values on round gridlines (1 / 2 / 2.5 /
  5 × 10ⁿ steps), NOT anchored at zero — this reverses the earlier "always includes zero" rule at
  Troy's request. A zero gridline, when in range, draws solid.
- **T3 annualized**: `loadBudget` adds ref `ann3` (`annualizedFromCal(actualCal, lastMonth, 3)`,
  period "Aug–Oct actuals × 4", plus `cat {y1, egi, toe, noi}` from `refFromCalendar`). Grid column
  "T3 ann" right after T12 (`cols.ref3`, column-picker key `ref3`; `refBlank` fills the reference
  columns on rows without figures); compare card column after the reference (`table.t3` tightens
  the card). Reference only — ties and Δ% still run against the chosen reference. Annual budgets
  only (acquisition budgets have no own T12). `ann4` (4-mo, the workbook Summary) is unchanged.
- **Property role** (`properties.role` subject | comp) only drives client lists: the dashboard
  Properties card, the New budget dialog's property picker and the payroll-model preview. Nothing
  server-side reads it (comp sets are uploaded data). Migration 010 made the Minot sites (clnd,
  spnd, tcnd, tpnd, wynd) subjects — they are budgeted here as well as being the comp set; tpndc
  (0-unit commercial) stays a comp. Admins change a role under Settings → Properties (select,
  saves on pick via POST /properties). Keep migration files ASCII: the local dev database is
  WIN1252 and rejects other characters.
- **Corporate rates by year** (`corpRatesFor(year)`, shared/annual.ts; client mirror `corpDefaults`
  in app.js — keep in step): the 2026 constants (`CORP_RATES`) plus `CORP_RATES_2027` from 2027
  on. 6310 = $58.17/unit/yr + $513/mo per the Payroll Budget Workbook 2027 rev2 (6451 folded
  in); 2026 budgets keep $43.14 + $483. A rate typed on a budget (`inputs.corpRates`) still wins.
  The Assumptions dialog no longer saves a box left at the year's default (it used to pin every
  default onto the budget); migration 011 strips the pinned 2026 6310 default from 2027+ budgets.
- **Δ% T12 column** (blended increase, Troy 2026-11-09): right after the year total, every detail
  and total row shows (year total − T12) ÷ T12 (`cols.refpct`, picker key `refpct`, `pctCell` /
  `t12PctText`; signed reference like the compare card; "new" when the line has no T12). Bold in
  the override colour on a hand-adjusted line. It updates LIVE while a row's months or its year
  total are being typed (`liveT12Pct`, before the row saves), so a manual change shows what % it
  comes out to. Annual budgets only.
- **Whole dollars**: month cells and the year-total box DISPLAY rounded dollars; stored months keep
  cents (CSV / workbook unchanged). Display never writes: only a typed change dirties a row, so
  nothing gets overridden or locked by the rounding.

## Payroll template tie-out (Troy 2026-11-09)

Seth Russell's **Payroll Budget Workbook <year>.xlsb** builds a per-property payroll sheet
("Budget Section", or the macro's copy of it: "<Name>: FY 2027 Payroll Budget", property code
in B6, §1/§2 employee lists, §3 the GL × month paste table rows 58–77). The tool uses that
sheet as a **check, not an input**: `parsePayrollTemplate` (importers.ts) reads ONLY §3 — the
header row "GL Code | GL Name | 12 dates" — and never the employee sections (individual pay).
Upload kind `payroll_template` (Data page; `detectUploadKind` picks it ahead of the roster
check since the same workbook carries the HRIS dictionary; one file may yield several property
sheets). Apply stores a `stmt_snapshots` row of kind `payroll_template` for a KNOWN property
only (never creates properties, never relinks); `loadBudget` picks the latest one for the
budget's property + year (`data.year`) into `lb.payrollTpl`, served as `hist.payroll`. Editor:
a reference row under every payroll GL the sheet carries (zeros included), two rows under
**6470 TOTAL PAYROLL EXPENSE** (template by month, Δ budget − template with %), and a toolbar
chip "payroll template Δ" that unfolds the payroll GLs. The budget is never changed by it.
`TEMPLATE_2027_REVIEW.md` §2 documents how the workbook builds each GL.

## Wages follow the Payroll tab by default (Troy 2026-11-09)

"Payroll wages should be coming off of the Payroll tab, with the raise % tied to the payroll
sheet by default." Before this, roster wages reached a budget ONLY through the admin Apply on a
finalized iteration; everything else ran on own trailing-12 wages × a flat 3.5% from March.

- `src/payroll-data.ts` (new; holds the loaders moved out of payroll.ts — `loadSnapshotPeople`,
  `regionOf`, `marketOfCode`, `latestIterByRegion` — so routes.ts and payroll.ts share them
  without importing each other). `rosterWagesFor(code, year)` → `RosterLink | null`: the latest
  raise cycle whose `effective` falls in the budget year, its staffing snapshot, and each
  person's raise from their HOME region's latest iteration — **drafts included** (Troy's call) —
  through `annualWagesByGl` (prorated from the effective month). Returns only wages by wage GL
  (all four present, 0 where the roster books nothing) + cycle label / effective / `draft` /
  per-region iteration state. Null when no cycle is effective that year or nobody is booked to
  the property → the budget falls back to the payroll model / own T12 × `payrollRaisePct`.
- `loadBudget` sets `lb.rosterLink` for every annual budget; `buildLines` uses it unless
  `inputs.wageSource === 'manual'` (decided from the inputs it is GIVEN). Live roster wages
  replace the payroll model and supersede an applied snapshot in `inputs.wages`
  (`wagesFromRoster`); a wage typed on the budget (inputs.wages without that flag) still wins.
  Nothing is written by the link — stored lines move on the next regenerate / Recalc.
- Engine (`AnnualSources.wagesLive`): roster wages get no March step and ignore
  `payrollRaisePct`; driver `{ method: 'payrollModel', roster, live, cycle, effective, draft }`
  (chip PAY, or PAY·draft while a feeding region is un-finalized). A wage GL the roster reports
  as 0 is a SET zero, so the trailing-12 fallback cannot refill it (this also closes that gap
  for the older Apply path).
- Client: Assumptions → "Wages come from" (`#in-wagesrc`: Payroll tab default / own history),
  with the cycle and each region's iteration state; the raise % box is labelled as the fallback.
  `budgetView.rosterLink`. Acquisition budgets are unchanged (payroll model). The Apply button
  still works but is no longer needed for wages to flow. Dashboard: `/state` carries `rosterYears`
  (`rosterCoverage()`: per budget year, the cycle + each property code the roster books staff
  to, with a draft flag — no pay data); `propertyReports`' "Payroll wages" item is on file when
  that covers the property for the budget's year (budget or not yet, unless `wageSource` is
  'manual'), else it falls back to the old test (applied roster / linked payroll model).

- **Raise timing is FIXED (Troy 2026-11-09: "Half of the increase should hit in Feb, and then
  full increase in effect for March. Always.")**: `RAISE_PHASE` / `raisePhase(effective, year)`
  in shared/payroll.ts — January at the old rate, February with half of each person's increase,
  March–December in full. Only the YEAR of the cycle's `effective` matters (later years carry the
  raise all twelve months, earlier ones none); the month on the cycle is ignored. Both
  `annualWagesByGl` (so the Apply path too) and `monthlyWagesByGl` use it; `RosterLink.monthly` →
  `AnnualSources.wagesLive.monthly` and the engine lays wages on that shape — never the annual
  total spread flat (a typed / overridden wage total rides the shape, scaled, penny-fixed on
  December). Burden lines follow each month's wages. Payroll-MODEL wages (no roster) phase
  `payrollRaisePct` the same way in the annual engine. NOT changed: acquisition budgets
  (domain.ts still steps the full raise in March) and wage GLs on the trailing-12 fallback
  (T12 ÷ 12 × (1 + raise), flat). `PUT /payroll/cycles/:id { effective }` exists server-side but
  has no UI — the month no longer drives anything. If the raise entries are 0 there is nothing
  to phase and wages are flat.

## Loss to lease: month 1 is the rent roll (Troy 2026-11-11)

"It should come from the damn rent roll." The per-lease model used to re-price every lease ending between the
roll date and the budget start, every month-1 expiration and the first MTM slot INSIDE month 1, so CLND's
January opened about a fifth below the roll's own loss to lease (local copy: roll −27,446, January −20,805).
Now each month is read before that month's resets: a lease pays its current rent through its end month and
re-prices from the next month, at that month's market (a January end renews into the February step). MTM
leases spread over months 1–11 so each re-prices inside the year. A lease ending in month 12 burns next year.

## Loss to lease: market growth and the burnoff share (Troy 2026-11-09)

Troy, on clnd 2027 (renew 100%, burnoff 0% / 95%, GPR +3% in Feb): "How would LTL get burnt off
if 100% renewal rate and no burnoff?" It did: the annual engine added the market-growth
deepening only on leases that had NOT reset yet (`openMarket`), so every renewal wiped the
growth part of its gap whatever the burnoff %. Fixed in `ltlModel` (domain.ts): `opts.growth`
(GPR[m] / GPR[0]) — each lease keeps its RENT between resets, its gap is measured against the
grown market every month, and a reset burns only the burnoff share of that whole gap (the rent
is re-priced to market − kept gap). So 0% burnoff holds the gap all year, step included; a lease
that reset before a later increase is below market again after it. `openMarket` is still
returned but the annual engine no longer uses it; acquisition budgets pass no growth (unchanged).
The no-leases template path already behaved (burn share × remaining).

## Vacancy: an annual average on a carry-over curve (Troy 2026-11-09)

The input (`inputs.vacancyPct`, one value) is the ANNUAL AVERAGE; the year's 5031 always equals
average × GPR. Where it lands by month is `vacancyByMonth(pcts, exp, gpr, weight, { startPct,
lastMonth })` (shared/annual.ts, tested). The first cut copied the expiration curve 1:1 and Troy
rejected it the same day: "very extreme… not 1:1 correlated. It normally hits the month after,
and vacancy tends to compound and get spread across further when heavy periods are around… if we
just posted 23K in vacancy cost most recently, we likely are not going to fill up over winter all
the way down to 7K." So it is a carry-over chain:

    vacancy[m] = vacancy[m-1] × carry[m] + k × move-outs[m]

- move-outs[m] = the expirations of the month before (the turn-cost lag);
- `VACANCY_CARRY` (calendar months) = the share of last month's vacancy still vacant: 0.85
  Nov–Feb, 0.75 Mar–Apr and Sep–Oct, 0.65 May–Aug. **Judgment values** — the one place to tune;
- the chain starts at the LAST ACTUAL month's vacancy % (|5031| ÷ (4994 + 4995 + 4996) posted, GPR + HAP since 2026-11-25) and runs through
  the months before January; with no actual it uses its own steady state;
- k is solved so the GPR-weighted average equals the input; an average below what the carry-over
  alone leaves keeps the decay shape, scaled.

With a normal starting point Q1 runs lighter than Q4 (clnd roll, 2.5% average: 1.7% in May to 3.4%
in December). When the last actual month is far above the average, January starts high and the
rest of the year must run low to hit the average — raise the average if that looks wrong.
`inputs.vacancyExpWeight` (default 1; 0 = flat) blends the curve with the flat average
("Vacancy follows move-outs & carry-over %" in Assumptions). Twelve DIFFERENT values = typed by
month. Guard: fewer than nine months with expirations (`VACANCY_MIN_EXP_MONTHS`) → flat. Driver
`{ method: 'vacancy', avg, shaped, pcts, weight, startPct }`, chip VAC·EXP. Annual engine only.

## Prior-period collections follow the previous month's delinquency (Troy 2026-11-09)

"Prior period collections should be based on the previous month's DQ. Higher DQ = higher potential
collections in future months" — and never more than that delinquency ("where would that money
come from??"). 5036[m] = collection rate × |5035[m−1]|; January collects against the LAST ACTUAL
month's delinquency. Rate = trailing-12 collections ÷ trailing-12 delinquency, capped at 100%
(`inputs.collectPct` when typed — the row's box). Driver `{ method: 'collections', pct, startDq,
capped?, t12Rate? }`, chip %PRIOR DQ. With no delinquency budgeted it falls back to the old T12
ratio to net GPR (`pctGpr`). Growth ties no longer scale 5036 directly; it follows 5035.

## ND 2027 Budget Review workbook → Apply (Troy 2026-11-12)

The "ND 2027 Budget Review" workbook (built off the KB, contracts and Troy's 11/12 corrections) has an **Apply** tab —
one row per site + GL + item, 2027 months, an action, push Y/N, firmness, basis, source, contracts row, history note,
target GL — "for Claude Code to push into the budgets", with an **Apply Rules** tab. Troy picked "upload + preview +
apply", then (same day): "I need to be able to drop it into data once, not redrop the same sheet into a property
level hidden menu". So it is a **Data page** upload: `detectUploadKind` → `review_apply` (an "Apply" tab headed
row_id / site / gl / action / push); `/uploads/parse?kind=review_apply` reads it; "Save to Data" stores the rows as
the upload's payload (`uploads.kind = 'review_apply'`). The Data page's **ND budget review workbook** card
(`reviewStoredHtml`, `GET /review-apply/stored`) names the newest saved copy, its sites (✓ applied / ○ not yet, with
when, who and which GLs from `payload.applied`), and **Preview & apply…** (`openReviewApply`) plans the SAVED copy
(`POST /review-apply/preview` with no file; `/apply` with `uploadId`, rows read server-side). Drop a newer copy to
replace it. Row text is cut to WIN1252 at read time (arrows → "->", "≈" → "~"): the local database is WIN1252 and
the rows are stored in the upload and on line drivers. The dashboard Export entry is gone.

- `parseReviewApply` (importers.ts): reads the Apply tab by header name. `planApply` (shared/reviewApply.ts, pure,
  test/reviewApply.test.ts) plans ONE budget: reclass → set → at_least (floor per `compare_pool`, shortfall added in
  proportion to the rows' months, never a reduction; pools already over are listed as `floorsMet`) → add → rate
  (6112 re-priced on the fee line's own prior-month base: old fee ÷ its rate × the new rate; first-year months keep
  their own old rate). Never push = N / check rows, payroll 6400-6470, or income lines (reclass excepted) — those
  are `skipped` with why. Flags: > 25% vs the T12, nothing in the T12, replaces a hand-typed line (starts unticked),
  the workbook's history note. Each change records `cells` (month → row ids) and the plan carries `rows` info.
- **Contracts go into Contracts & known costs** (Troy 2026-11-12: "You also did not push contract lines into the entire
  section made for contracts and known costs"): set rows, at_least rows where the floor binds, and add rows become
  `inputs.contracts` entries (`rowContracts`: one `monthly` contract per distinct monthly amount, billed in the months
  the row names; set / floor = `replace`, add = `add`; id `rv-<row>`; `Contract.review` = the row, for the hover).
  The GL is built by the engine's own `contractLine` (factored out of generateAnnualLines): not locked, chip
  CONTRACT·RV in the review teal, the billed months bold teal with the row on hover (grid `revFromContracts`, Excel
  `revOf`). A recalc rebuilds it identically. Typed contracts on the GL stay; an earlier review apply's contracts on it
  are replaced. Only reclass and the fee rate are still written as REVIEW lines. The acquisition plan's overlay never
  moves a CONTRACT line (a known cost wins over the plan).
- **Troy's corrections (2026-11-12), enforced whatever the workbook says**: "Trash and Pest are both separate GL from
  utilities reimbursement" — `NEVER_RECLASS` (5169, 5158) is never folded into 5170 at any site (flat fee or
  rolling out; BCND is already on flat fee); the other reimbursements still are. "CWND and RRND have elevated
  insurance rates in the model, so don't suggest changing things like that" — `planApply(..., floors)`: a set may
  not take 6108 under the site's own UW insurance $/unit × units (`uwInsuranceRate(lb)`: the UW basis, else the UW
  insurance category ÷ UW units — only when ELEVATED, > 10% over $275 (`elevatedInsuranceRate`): CWND / RRND $360;
  the $285 sites LHND / NRND / DRND / MWND are normal, not in a flood zone, and go to $275); the guidance insurance check
  (`guidanceCheck(..., insurancePerUnit)`, the compare card's target, the Summary colour, the dashboard scorecard)
  uses the higher of $275 and that rate. Gutter rows in the workbook are 2 cleans × Ken's quote building line × 85%
  (an unsigned 3-yr bid); the only executed price is the one-time fall 2026 clean ($59,344, full quote, carports in).
- `POST /review-apply/preview` (multipart `file`, `year`): each site's latest annual budget for the year, its plan,
  NOI before / after. `POST /review-apply/apply` { rows, picks [{ budgetId, gls }] }: re-plans on the budget as it
  stands, `captureSnapshot` "Before ND review apply (<file>)", writes the picked GLs as locked lines, change log.
- **The REVIEW mark** (Troy 2026-11-12: "use another chip, as well as a unique color and bold text to notate where
  these values apply to... hover over these numbers and also see a note about what they are tied to"): driver
  `{ method: 'review', from, rev: { cells, rows, kinds, file, at, by }, hard: [] }`. Grid: chip REVIEW (`drv-rev`,
  deep teal `--rev`), the months the review set are bold teal (`td.m.rev`), hover = row id · action · item, firmness —
  basis, source (Contracts row). A cell typed over later is hand-typed (magenta) instead. Line note "ND review: A022,
  A023". Excel Budget sheet: `REVIEW_FONT` teal bold + a cell note per review cell; driver column names the rows.

## Budget review checklist — the Summary tab's Review view (Troy 2026-11-12)

From Troy's "Budget Review" workbook (Sheet1: one row per known pattern, one column per property grouped by
manager, Y / N / n/a with a short note): "Some of these items will not apply to ND (Ex KC Healthy Homes). Either
way, I would like the premise to be incorporated. Maybe add it as a different view."

- **Rules** (`shared/review.ts`): `ReviewRule { id, gl, label, kind, month?, amount?, pct?, props? }`. Kinds:
  `peak` (the month stands out: ≥ 1.5× the median of the other eleven; notes "Dec not Nov", "flat, no Feb spike",
  "also high Jul"), `every`, `quarterly` (≤ 4 months, 3 apart), `quarterlySame`, `zero`, `present`,
  `monthlyAmount`, `perUnitMonth` (amount × units in the month), `pctOverT12`, `notPositive` (no month above zero),
  `nearT12` (year within ± pct of the T12), `maxOverT12` (year at most pct over the T12), `monthlyAtLeast`
  (at least amount every month), `note` (check by eye). `props` = the
  properties it applies to (else n/a); blank = all. "none last year" when the GL's trailing-12 is empty; nothing
  is said about last year when no T12 is on file (acquisition budgets).
- **Defaults per region** (`DEFAULT_REVIEW_RULES`): both get credit approval zero, January vendor rebates, April
  accounting fee, RE taxes +3% over the T12, November gift cards (6318), February association dues,
  bonuses the same each quarter, February 401k match, snow removal budgeted, SP time clocks (reminder). ND: cable
  revenue share every month (Minot; Midco 4% at BCND / ECND), plus the ND 2027 Budget Review "ND Review" sheet's
  checks (2026-11-12, Troy: "Did not add checks for things like gift cards"): concessions 5024 and vacancy 5031
  never positive; bad-debt recovery 5110 within ±5% of the T12; convenience / insurance non-compliance / NSF /
  transfer / lease-termination fees (5117 5126 5155 5168 5140) at most +3% over the T12 (fixed dollars, not grown
  at the rent rate); pest fee 5158 present at BCND ECND FHND PHND; software 6331 at least $275 every month; sewer
  6614 and water 6622 every month; fire inspection 6917 budgeted; reminders for one-time items backed out of the
  T12, the real RE tax bill, and lender corrective items. ND consulting is the corporate rate, so the $425/mo rule
  is KC only. Saved rules (Settings) replace the defaults, so a region that saved its own list keeps it ("Use
  built-in rules" picks these up). KC: consulting $425/mo, cable quarterly, Healthy Homes $20/unit in December (PWMO WLMO FPMO
  TRMO), the rover reminder. Left out as not applying to either tool region: Zillow and the monthly sewer /
  water rule (their sites are not in KC East).
- **Stored** per region in `app_meta.review_rules` (migration 018; null = defaults). `GET /review-rules` (rules,
  isDefault, kinds, defaults); `PUT /review-rules` admin ({ rules } or { reset: true }). Settings → **Budget review
  checklist** (`reviewRulesSettingsHtml` / `wireReviewRules`): edit GL / wording / check / month / $ / % /
  properties, add, remove, "Use built-in rules". Cached in `S.revRules` (cleared on region switch).
- **Checked** in `GET /summary` (`review` per property, `reviewRules` on the response): each rule on the budget's
  effective lines laid out Jan..Dec, against `lb.actualCal`. **View**: Summary tab "Numbers | Review"
  (`S.sumView`, localStorage `bt-sumview`; `renderReview`): rules × properties grouped by region, a "To look
  at" count per property, click a property to open it. A checklist only: nothing is changed by it.

## Summary tab + per-budget Summary view (Troy 2026-11-10)

> **2026-11-12: the Summary TAB is no longer the Schedule table by region** (Troy: "should look more like the
> 'Budgets' screenshot... all of the items we look at in the property level 'compare to' section, with
> conditional formatting based off of the budget guidance sheet. I do not want different panes, I just want
> different subtotals for each region that act as separators. Make sure all numbers pull through correctly").
> `renderSummary` (app.js) draws ONE `table.sumtbl`: per property (latest budget of the year) the dashboard
> columns (property + units, budget period / overrides / save points, Guidance)
> then the compare card's subtotals (`SUM_COLS`: GPR, LTL, Net GPR, concessions, vacancy [income detail, behind
> "Show income detail"], Total Rental Income, Other + Utility, Total Income, the nine expense categories incl.
> the fee, OpEx, NOI), NOI vs the CY budget, CoC, Status, Updated. A **"<region> subtotal"** row closes each
> region (`properties.market`), **"All properties"** closes the table: dollars summed, growth on the sums;
> a subtotal adds like with like (T12-based annual budgets, else UW-based ones; "n of m" shown when mixed).
> View toggle Δ% / Δ$ / Budget $ / T12 $ (`S.sumMode`, localStorage `bt-summode`; detail `bt-sumdetail`). Dollars are
> always $ per unit per year; in Δ% each compare cell carries the budget's $/unit/yr as subtext (`.sumsub`) (Troy
> 2026-11-23: the Income / OpEx / NOI / Δ NOI / Δ EGI columns and the $/unit/mo · /yr · Total $ toggle were removed).
> Colours: `gin` green = meets the 2027 guidance memo, `gout` red = misses it (`sumGuide`). **Direction-aware**
> (Troy 2026-11-12: "If we are above rental income, it should be green, not red. Reverse is true for expenses...
> If there is not a direct category number, you should easily be able to derive one"): income numbers are
> FLOORS, expense numbers CEILINGS. Rental / total income ≥ incomePct; GPR, net GPR, utility, other, other + util
> ≥ incomePct (derived); loss to lease / concessions / vacancy: share of GPR ≤ the T12 share (derived); mgmt fee
> growth ≤ the row's own income growth (derived); insurance ≤ the $/unit rate as % over the T12 category; RE tax
> ≤ reTaxPct; payroll ≤ `payrollMax` (4%); other categories ≤ `expenseMax` (3.5%); OpEx ≤ min(expenseMax, income
> growth + spreadMax); NOI ≥ noiPct; NOI vs CY budget ≥ 0. `GUIDE_EPS` (0.05 pt) is rounding only. The ceilings
> are new guidance settings `expenseMax` / `payrollMax` (the memo's top of range; Settings → Budget guidance);
> `expensePct` / `payrollPct` stay the fill / tie numbers. The compare card uses the same rules (its GR is
> floor / ceiling; rows with no number of their own use `sumGuide`), and so does `guidanceCheck` (atLeast /
> atMost). Growth is on the SIGNED reference, as on the card (a contra loss that grows reads +). Typed
> per-budget targets are NOT used for the Summary colours. Data: GET /summary adds `cmp`
> (`compareOf`, routes.ts: computeTieout vs `refFromCalendar(actualCal)` for annual — always the T12, whatever
> the budget's refSource — or the UW for acquisitions; KPIs on effective lines; guide scorecard) and the
> region's `guidance`. Verified 2026-11-12: every `cmp` subtotal equals the budget's own tieout to the cent.
> The Schedule table / colour scale / region average panel below now live only in the Excel exports
> (`src/xlsx-summary.ts`) and the per-budget Grid | Summary view.

Modelled on Troy's "Minot 2025 Budget Comps" workbook: its per-property / "Minot Avg." sheet
(the panel) and its "Schedule" sheet (the table). Formatting is copied from the workbook — light
blue `#DDEBF7` for the T12 column and growth over T12, light green `#E2EFDA` for the
T4-annualized column and growth over T4, bold labels, medium outer borders, double rules under
Total Other Income and Rehab / Replace — and is kept in dark mode (`.xsum` forces its colours).

- **Data** (`summaryColumn`, `sumSummaryCols`, `summaryLabels` in shared/annual.ts; `summaryOf`
  in routes.ts → `budgetView.summary`): three columns — T12 (`refs.actual`), last four months
  annualized (`refs.ann4`, carrying the T12's interest as the workbook does) and the budget.
  Rows: 5070, 5190, Total Income; "Fixed Admin Less RE TAXES & MGMT FEE" = 6170 − 6116 − 6112;
  6116; 6112; Admin = 6370 + 6399; 6470; 6570; 6670; 6770; 6870; 6970; 7070; Total Expense; NOI;
  7300; 3080 / 3090 (principal, shown negative); Cash Flow = NOI − interest − principal;
  Return = Cash Flow ÷ capital. The right-hand notes are the workbook's column-G formulas.
- **Per budget**: a `Grid | Summary` switch in the editor header (`editorViewToggle`,
  `S.edView`, localStorage `bt-edview`) swaps the grid for the panel (`summaryPanelHtml`).
- **Toggles** (2026-11-20): a "Show" bar above the panel (`SUM_OPTS` in app.js, remembered per browser in
  localStorage `bt-sumopts`, passed as `opts.cols`). Columns slot between the draft and GR% over T12: the
  current-year budget (`summary.cy` — the FY budget on file, else the CY budget reference; its label `cyLabel`;
  gold fill) with GR% over it, Δ vs T12 in dollars, the draft per unit (yearly; was per month until 2026-12-03), GR% over T4. Rows: a Maintenance
  subtotal (In-House + Exterior/CAM + Contract + Rehab, with its growth) under Rehab, and Special Projects (7500 per
  column, `summary.sp`) with Cash Flow after SP and Return after SP under Cash Flow. The Capital, Unit Count and
  Return rows fill only the current-year column. `summaryPanelPng` (the email picture) and the workbook panel
  (`xlsx-summary.ts`) keep the fixed layout.
- **Column headers**: default "Oct. 26 T12" / "Oct. T4 Ann." / "Draft #1" from the T12 window's
  last month; click a header to rename it (`POST /budgets/:id/summary-labels` →
  `inputs.summaryLabels`, no recalculation) — e.g. to note which T12 is being compared to.
- **Summary tab** (nav, `renderSummary`, `GET /summary?year=`): every property's latest budget
  for the year, grouped by region (`properties.market`), each region as the Schedule table
  (`scheduleTableHtml`): unit count, property, three "T12 NOI Trend" columns, the year's NOI
  budget, growth over each T12, NOI growth over the current-year budget, income growth over T4,
  and "NOI Increase Tax and MGMT Fee Adjusted" per T12; an Average row (sums for $, growth on the
  sums, averages for the two single-column growths). The trend columns are the trailing-12 windows
  that ended 2 / 1 / 0 months before the last posted month (`trailing12(…, { back })`,
  `lb.noiTrend`) — blank where a window is not fully on file. Each region has a collapsible
  "average breakdown" = the panel on the summed columns. Clicking a property opens its budget in
  Summary view.
- **Excel exports** (`src/xlsx-summary.ts`: `fillSummaryPanel`, `fillSchedule`, `PANEL_ROW`;
  wired in `addReviewSheets` / `buildPortfolioWorkbook`): every annual budget's workbook leads
  with a **`<prefix>Budget Comps`** sheet = the panel, same cells as the workbook (labels B, T12 C,
  T4 D, budget E, GR% F, notes G; rows in `PANEL_ROW`). C reads the Budget sheet's T12 column (T),
  E its annual column (R), D a "Budget Comps sheet — inputs" block on Raw Data (four months
  annualized by summary line); everything else is the workbook's formulas. The all-sites workbook
  leads with **`Portfolio Comps`** (the property panels added together, live) and **`Schedule`**
  (one block per region, each row reading that property's panel; the earlier trend windows and the
  current-year budget NOI are Raw Data cells). Conditional formatting is the workbook's: a 3-colour
  scale (min `63BE7B`, 50th percentile `FFEB84`, max `F8696B`) down each growth column over the
  property rows only; a one-property region gets none. The sheet is named "Budget Comps", not
  "… Summary" / "… Budget", so `parseReviewDraft` never mistakes it for an importable sheet.
- **Stored formula values** (`src/xlsx-calc.ts`, `fillCachedResults`, run just before both
  workbooks are written): ExcelJS writes a formula with no value unless one is supplied, and Excel
  does not calculate in Protected View (how every download opens) or in Outlook / Teams previews —
  so the Budget sheet's totals and the whole Summary sheet were empty boxes until "Enable Editing".
  The pass evaluates every formula that has no stored value (SUM, AVERAGE, MIN, MAX, ABS, ROUND, IF,
  IFERROR, SUMIF, INDEX/MATCH, arithmetic, cross-sheet references) and stores the result; formulas
  stay live, and one it cannot read is left untouched. Any NEW function used in an export formula
  must be added there (the XML-level test in `test/xlsx-export.test.ts` fails if a formula is
  written without a value). Note `cell.value` hides a stored 0 / "" — read `cell.model.result`.
- **Schedule columns**: a trend window is a column only when at least one property in the region
  has it on file; the Average row's growth for a window is on the summed dollars of the properties
  that have that window (on screen and in Excel — `SUMIF(trend,"<>",noi)`).
- Not carried over from the workbook: the yellow "TPNDC … Budgeted NOI" row (Minot-specific),
  the hidden RE-tax / fee increase columns (still used in the adjusted growth), and the side
  boxes (historical distributions, cash position, per-unit costs, UW comparison).

## Payroll ratios from another property (Troy 2026-11-10)

"For payroll % allocations for non wage GLs, I need to have an option to take the % and monthly
curve shape from another property." `inputs.burdenFrom` (a property code; blank or the budget's
own code = own history). `loadBudget` builds `lb.burdenSrc { code, actual, budget, period, found }`
from that property's statements — its trailing-12 composed from every actual statement on file,
plus its latest budget statement (property-level GL totals only) — and the engine
(`AnnualSources.burdenSrc`) reads BOTH the annual ratio and each calendar month's own ratio from
it, per the usual basis (T12 / CY budget / mix). Wages stay the budget's own; employee rent and
row-shaped payroll lines are unaffected; a burden GL the donor has and this property never
posted is now budgeted. Driver gains `from`, chip `%WAGES·CLND`. Assumptions: "…ratio and
monthly shape taken from" (properties with an actual statement on file); a donor with no
statements falls back to own and says so. Saved formula sets carry it. Workbook: borrowed-ratio
rows are written as values (their ratio cannot be rebuilt from that sheet's own T12 columns).
Known gap, older than this: the Payroll sheet's live formula is annual ratio × monthly wages,
while the engine has used same-month ratios since 11-09, so those rows only match until Excel
recalculates them.

**Per line, pooled (Troy 2026-11-12: "I should be able to take the ratio from Minot or BCND/ECND to calculate the
FHND pre-acquisition months for 401K contributions, as sites like Minot will have annual spikes reflected,
whereas FHND wont").** `inputs.burdenFromGl { gl: [codes] }` — one payroll line's % of wages and monthly shape
from one property, several, or a whole region. `loadBudget` builds `lb.burdenGlSrc[gl]` by POOLING the donors'
composed trailing-12s (and latest budget statements) — wages GLs + that GL added month by month — so the ratio
and its monthly shape (annual true-ups) are the group's; donors with no actual statement are left out and named
(`missing`). Label = the region name when the donors are exactly that region's other properties, else
"CLND+TCND". Engine: `AnnualSources.burdenGl[gl]` wins over `burdenSrc` for that line only. Row menu on payroll
lines (not wages, not 6413): "% of wages from other properties…" (`openBurdenFrom`): properties by region, a
region box ticks them all; saving drops a row shape on that GL and recalculates. Saved formula sets carry it
(`settings.burdenFromGl`). Chip `%WAGES·MINOT ND`. View: `bv.burdenGlSrc`.

## Section increase % on the grid (Troy 2026-11-10)

"Need to be able to put an increase % into the column subcategory and have it flow through to make
much quicker. Should not overwrite overwritten formulas." Each section header row in the editor
(other income, fixed admin, admin, corporate events, marketing, utilities, in-house maintenance,
exterior / CAM, contract services, rehab — `SEC_PCT_SECTIONS`) carries an "increase __ %" box
(`secPctBoxHtml`, `input.secpct-in`) → `inputs.baseline.secGrowth[section]` (the chart's
`section`). Engine precedence in `pctFor`: a % typed on the row (`glGrowth`) → **section %** →
category % → the formula set's factor → template defaults. So a row with its own % keeps it, a
hand-typed (override) line is never touched, and lines on their own formula (corporate rate,
fee, suggestion) ignore it; the box's caption counts how many lines follow and how many keep
their own. Blank = unset. `applyFormulaSet` clears `secGrowth` along with the per-GL choices.

## A shape chosen on the row works on every line (Troy 2026-11-09)

"Flat + growth over T12 needs to be an option for all lines." `baseline.glShape[gl]` (+
`glGrowth[gl]`) used to matter only on lines that were history-based anyway. Now
`generateAnnualLines` runs a first pass over every detail GL with a chosen shape and builds it
from the property's own history (`userShaped`); GPR, loss to lease, vacancy, delinquency, wages,
the fee and interest then leave an already-set line alone (the other formulas already checked
`isSet`). GPR on a chosen shape feeds the % of GPR lines and vacancy; a wage GL on a chosen shape
still feeds the burden ratios; a payroll line with no growth typed takes the raise %. A chosen
shape is literal — no cost drift, no $1,000 drop. Lines with no history keep their formula.
Row menu (annual, any line with T12): **"Flat + growth over T12…"** (prompts the growth %, sets
`glShape = 'flat'` + `glGrowth`, clears an override) and **"Back to this line's own formula"**.

## Year-1 plan inside the annual budget (Troy 2026-11-10)

"We made Y1 Budgets for Bismarck and Jamestown. We need to incorporate those NOI's so that we have
made promised returns by Y1." Troy's picks: the Y1 NOIs go **into the 2027 budgets**, measured
against the **UW Y1 NOI**.

- The Y1 (acquisition) budget is 12 ownership months tied 100% to the UW NOI (Aug-26..Jul-27). The
  property's calendar-year annual budget covers the tail of that window. `applyY1Plan`
  (shared/annual.ts): for those calendar months (`y1MonthsIn`), every detail GL that feeds NOI
  (`feedsNoi`: 4994-5189, 6101-7069) takes the Y1 plan's amount; a GL the plan lacks is zero there,
  a GL only the plan has is added. Months after Year 1 stay on the annual formulas. Interest,
  principal and SP are untouched. **Locked lines are never moved** (shown as variance).
- `buildLines` (routes.ts): `clearY1Plan` -> overlay -> dependent passes (fees / recoveries after
  Year 1 read the plan's bases) -> ties -> MROUND -> overlay again (Year-1 months end exactly on
  the plan). `lb.y1Plan` = the property's latest non-annual budget when its startMonth > 1 and its
  year + 1 = this budget's year (lines + the UW snapshot's NOI). Only for startMonth-1 budgets.
- Default ON when such a budget exists; `inputs.y1Plan === false` turns it off (Assumptions
  "Year-1 months"). Lines carry `driver.y1` (month indexes): chip `Y1+<tag>` / `Y1`, export driver
  column "Jan-Jul from the Year-1 budget; then ...".
- `y1Check` -> `budgetView.y1Plan` { months, planNoi, planBefore, planIn, budgetIn, y1Noi, uwNoi,
  variance, locked, on }: Year 1 = the plan's months before this year + this budget's Year-1
  months, vs the UW NOI. Shown on the defaults-in-use card (warns when it does not tie). The months
  before this year are the PLAN, not actuals: there is no catch-up for a short start.
- Existing budgets change on their next recalculation (ENGINE_VERSION bumped), not on their own.

### The whole year from the acquisition plan (Troy 2026-11-12)

"The new acquisition properties who already have budgets on record for 26 into most of 27 are NOT being
incorporated into new budget runs at all. It is just annualizing an extremely small sample size... We basically
want to adjust the rows we budgeted for to better fit actual financial postings. We want turn curves and other
ratios. The main thing is making sure targets align to UW" + "Y1 formulas should carry through the trend to the
rest of the year as well." Troy's picks: Sep-Dec = plan × UW Year-2 trend; fit within categories; compare to UW.

> **Rebuilt later on 2026-11-12** (Troy, after re-uploading the UW books: "it still does not feel like it is
> considering past financials in any way. Everything is dead flat, and it shouldnt be. Also, it should not just map
> to Y1, as part of Y1 was already completed"). The plan's months are no longer copied.

- `acqCalendarPlan` (shared/annual.ts, pure, tested): every NOI line (`feedsNoi`), all 12 calendar months.
  **Level** per category (pcode), never from history: n1/12 of the plan's WHOLE Year-1 category total in the
  Year-1 months of the calendar year, n2/12 of it × (1 + the UW book's `years.y2[p] / y1[p] − 1`) in the months
  after (no Year-2 column = flat, `trendFrom: 'none'`). So NOI for the year = n1/12 × Year 1 + n2/12 × Year 2,
  the same weighting as the CoC; the plan's category choices (elevated insurance, contracts) carry.
  **Shape** (when the money lands): utility income, other income, admin, marketing, utilities
  (`ACQ_HISTORY_PCODES` 4 5 9 11 12) follow the property's own history (`acqHistoryShape`): months owned as
  posted (`postedSinceClosing`), the seller T12's months for the rest scaled by posted / seller over the owned
  months, `smoothShape` when it smells of missed / catch-up billing; `shaped[p]` = 'posted+seller' | 'seller' |
  'posted'. Turn GLs (`TURN_EXPENSE_GLS`) follow the turn curve (expirations + 1 month); a GL with its own
  seasonal COA curve (snow) keeps it; rent / LTL / concessions / vacancy / insurance / fee / taxes / payroll and
  flat-billed GLs (`builtinShape` flat / last) keep the plan's own monthly pattern. No history = plan pattern.
  **Mix**: each GL's share of its category = (1 − fit) × its Year-1 plan share + fit × its share of the POSTED
  months since closing; a GL posted but not planned joins; a category with a line on the other side of zero
  keeps the plan's mix. `target` = fit 0 (the UW reference), `cal` = with the fit. Whole dollars on a running
  total per GL per segment, the category's rounding on its largest month.
  History source (`acqHistoryOf` in routes.ts): `y1Plan.seller` = the acquisition budget's linked seller T12
  (`t12_snapshot_id`) summed by category through its UW snapshot's coded T12 panel (`uw.t12`), calendar months;
  posted = the annual budget's trailing-12 (`lb.actualCal`) on the owned months.
- **Rent-roll GPR keeps its months** (Troy 2026-11-12: "items like GPR still need to make sense. A feb increase should
  flow through"): with a rent roll linked (`inputs.gpr.baseMonthly` > 0) the overlay skips every category 1 and loss GL
  (`applyPlanSlice(..., skip)`, `rollGls` in buildLines): 4994 / HAP lines = the roll × the budget's monthly steps,
  5003 = the per-lease model. The plan's target still carries them, so their gap to UW shows on the compare card.
  ENGINE_VERSION 2026-11-12f.
- **Fit, smooth and section picks on a plan-run acquisition** (Troy 2026-11-12: "Need to still be able to fit to curve,
  smooth, etc"): the FIT chips, section formula / % boxes and dropped-lines chip show again. A fit % (`baseline.glFit`)
  on a plan line leans its months toward its own T12 (seller actuals before closing, posted after) after the last
  overlay, year total kept (`fitToT12`, driver `fitT12`). A section formula / section % (`baseline.secGrowth`) puts the
  section's history lines on the skip list like a row pick. Smoothing locks the months as before; the line keeps its UW
  chip with SMOOTH beside it. ENGINE_VERSION 2026-11-12h.
- **A row pick wins over the plan** (Troy 2026-11-12: "The UW chip applied seems to overwrite everything else. For
  example, if I use a Minot % of Wages, it does not show that line as changed"): `picked(ls)` in buildLines adds to the
  overlay's skip list every GL with a row shape (`baseline.glShape`), a typed increase % (`baseline.glGrowth`), a
  per-line borrowed % of wages (`burdenFromGl`), or a `burdenRatio` line borrowing (`driver.from`, or the budget-wide
  `burdenFrom` from another property). Those lines keep their own months and chip; their gap to UW shows on the compare
  card. ENGINE_VERSION 2026-11-12g.
- **Pace / level fit** (later 2026-11-12, Troy: "The comparison chart also still makes no sense. It just says
  everything is 0% from UW"): `pace[p]` = posted over the LIVE owned months (start-up month left out, `y1Plan.t12Filled`)
  ÷ what the plan expected for those months (the plan's Year 1 × the category's history pattern, else the plan's own
  months), held to `ACQ_PACE_BAND` 0.75..1.33 (two or three months carry start-up noise). `cal` levels move
  `fit` × (pace − 1) from UW; `target` (fit 0) stays on UW, so the compare card shows each category's gap. Needs 2+
  live months. CWND on the live data: GPR / vacancy / insurance / fee / taxes ≈ 1.00, utilities 1.15, R&M 1.22,
  payroll 0.90, admin and rehab ~2 (start-up spend, held to 1.33). Shown as "pace vs UW" in the Year-1 plan note.
- **T12 = the seller's own dollars before closing** (later 2026-11-12, Troy: "There are indeed T12 numbers that you very
  easily could make work very well ... the UW workbooks ... have all of the prior year seller financials in there. You
  also have the prior year financials saved down already - that would be from the 2026 budget, which is already tied
  out"): `sellerFillT12(cal, filled, seller, pcodeOf, planCal)` fills the months before ownership and the start-up month
  with the seller T12's ACTUAL dollars for the category that month (the seller T12 saved with the 2026 acquisition
  budget, coded through the UW book), split over our GLs by that budget's mix IN THE SAME CALENDAR MONTH (snow only gets
  R&M dollars in snow months); every category the seller carried, every GL the 2026 budget has. Posted months stay.
  T12 label "N mo posted + the seller's actuals before closing". (An uncommitted "remove the T12 on these budgets"
  change was rejected: "T12 is not the issue" — it sits in a git stash.) The pattern-only fill below is now the fallback
  when no 2026 budget lines are on file.
- **T12 for a new acquisition** (Troy: "T12 actuals on Bismarck and Jamestown still flat and confusing"):
  `sellerFillT12` fills the months before ownership (and the start-up month) on the seller T12's month-by-month
  pattern at the posted level for categories 4 5 9 11 12 13 (`SELLER_FILL_PCODES`); rent / contra / insurance / fee /
  taxes / payroll stay on the flat average. T12 label "N mo posted; the rest on the seller T12's pattern".
- **Seller T12 by category in the grid** (Troy: "I need to be able to see seller trends for entire subcategories"):
  `bv.hist.seller` = `y1Plan.seller` (the acquisition budget's seller T12 summed by UW category); the grid chip
  "▸ seller T12 by category" (`S.sellerRows`, localStorage `bt-seller-rows`) adds a seller row + "% of the seller's
  year" under the subtotal holding each category (`SELLER_AT`: 5190 ← 4+5, 6170 ← 6+7+8, 6370 ← 9, 6470 ← 10, 6570 ←
  11, 6670 ← 12, 7098 ← 13+14, rent rows under 5004 / 5029 / 5049). Reference rows only.
- **Year-1 check** (`y1Check(..., actual)`): Year-1 months already completed and posted count as ACTUALS
  (`actualMonths`, `actualNoi`, `planForActual`); y1Noi = plan before this year − plan for the posted months +
  posted + this budget's Year-1 months. A shortfall shows as variance; nothing is moved to cover it.
- `inputs.acqFit` (0..1, default `ACQ_FIT_DEFAULT` 0.5) — Assumptions "Fit rows to posted actuals" beside the
  Year-1 plan select ("the whole year from the Year-1 budget" / "this budget's own formulas" = `y1Plan: false`).
- `buildLines`: `acqPlanOn(inputs, y1Plan)` → `applyPlanSlice(lines, coa, acq.cal, ALL12, meta)` before the
  dependent passes and again last (replaces the Year-1-months-only `applyY1Plan` overlay, which tests still
  cover). Lines carry `driver.y1` (all months) + `driver.acq { trend, fit, turns, after }`. Locked lines never
  move. `y1Plan.uw` = the acquisition budget's whole UW snapshot (was NOI only).
- **Compare card**: new reference `uw` = "UW <year>" (refs key 'uw', `lb.refKey` / `bv.refKey`), the DEFAULT
  while the plan runs the year (`inputs.refSource` unset); T12 / CY budget stay selectable. Every row's number
  is 0% over UW (income / NOI floors, expense / loss ceilings). Ties scale the category's plan lines
  (`inputs.acqTie`, since 2026-11-13f; they were refused before, since the plan undid formula moves), with an
  "untie" button beside a tied row.
- Summary tab (`compareOf`) and dashboard Δ NOI / Δ EGI (`/state`) compare these budgets to the same UW target.
- ENGINE_VERSION 2026-11-12b (was a): existing budgets change on Recalc only.

### UW basis vs actuals on the compare card (Troy 2026-11-12)

From the Bismarck / Jamestown "UW (AGM) BOOK MODEL 06.30.2026" books ("This essentially covers how different Seller
GL's map to our expenses... the subtotal by category is what we should aim to measure to... You should be able to
fully tell how these were budgeted for... and adapt it based on where actual expenses have hit"). Troy picked
"UW basis vs actuals" (not: returns targets, targets following the UW method, re-anchoring to the posted run-rate).

- How the books are built (all six sites, one template): GPR = rent roll ± a site adjustment, then +2–3.6%; LTL /
  concessions / vacancy % of GPR; utility & other income T12 + 3%; insurance $285 or $360/unit; fee 3% of EGI Year 1,
  4% Year 2; RE taxes the Ryan estimate, then +5–8%; admin / payroll / marketing / R&M per unit by site (the "Minot
  ratios"); utilities T12 + 3%; reserves $350/unit. The seller's T12 by seller GL (cols AL..AZ, category in BA) sits
  beside each sheet. The 06.30.2026 numbers equal the fixture books the tool already holds.
- `parseUwBook` now reads `UwSnapshotData.basis[pcode] = { y1, y2, t12 }` from cols L/M (Year 1) and O/P (Year 2):
  `UwBasis` kinds perUnit / pctGpr / pctEgi / increase / estimate. Uploads before this have no basis: re-upload the
  books on the Data page; `lb.uwBasisLatest` takes the basis from the property's newest UW upload that has it, so
  budgets stay linked to the snapshot they were built on.
- `uwBasisView(lb)` → `budgetView.uwBasis` for an acquisition budget and for a new acquisition's annual budget (plan
  on): basis, units, posted since closing by category annualized (annual: `postedSinceClosing`; acquisition:
  actualized months' `glMonths`), `postedMonths`, `postedLabel`. Display only.
- Compare card (both kinds, `uwBasisParts`): a grey "UW $1,900/u → +3%" line under each category, a **Posted** column
  (annualized), red where it runs > 2% worse than the UW target on the row (expense above / income below); hover shows
  posted vs budget vs UW in the UW's own measure ($/unit, % of GPR, % of EGI) and warns under three posted months.

## New acquisitions in annual budgets: first-year fee, start-up months (Troy 2026-11-09)

- **First-year management fee** — "If Management fee is 3% for first year, it should be 3% for
  first 12 months. It should not use 4% flat from the start." `mgmtFeeRates(year, startMonth,
  regular, { pct, start })` (shared/annual.ts): the first 12 months of ownership earn the
  first-year rate, later months the regular `inputs.mgmtPct`. The fee bills in arrears, so the
  rate follows the INCOME month (ownership from Aug-26 → in a 2027 budget the fees posted Jan–Aug
  are first-year, Sep on regular). Sources: `lb.acquisition { start, firstYearPct }` — start =
  the Yardi template's `acquisitionDate`, else the property's acquisition budget (year +
  startMonth); firstYearPct = that acquisition budget's `mgmtPct` (the UW Y1 rate). Typed on the
  budget: `inputs.mgmtFirstYear { pct, start }` (Assumptions "First-year fee %" / "Ownership
  began"; only stored when it differs from what is on file; pct null = none). A property with no
  acquisition budget has no first-year rate until one is typed. Driver gains `firstYear { pct,
  months, through }`, chip %INC·Y1.
- **Start-up months** — "for new acquisitions with only a partial year, we should be excluding
  the first month, and being very careful about the second and potentially even 3rd month of
  ops." `trailing12(stmts, { excludeStartup })` → `annualizeDead`: when the window opens with
  pre-acquisition (no-GPR) months, the first `excludeStartup` months of operations (default
  `STARTUP_EXCLUDE_DEFAULT` = 1; `inputs.startupExclude` 0–3; at least two live months are always
  kept) are left out exactly like the dead months — filled with each GL's average over the
  remaining months. `Trailing12.startup` names them; `Trailing12.early` names months 2–3 of
  operations that are still IN the history. Editor: badges "start-up Aug 2026 left out" and
  "⚠ review Sep 2026, Oct 2026 (month 2-3 of operations)"; Assumptions "Start-up months left out
  of the history" (shown only for a new acquisition); the defaults list and the export check
  carry the review warning. Months 2–3 are flagged, not altered. `PUT /budgets/:id` now saves
  the inputs and reloads before building, because this input changes what is loaded.

## Saved formula sets — no silent GRKS default (Troy 2026-11-09)

> 2026-11-12 (Troy: "zeroing rows is not applied from saved formula set" / "Same thing w increase %'s"):
> `formulaSetFromBudget` checks a zero-out BEFORE skipping hand-typed lines — "Zero out row" saves as an
> override with driver `zero`; it travels as `{ method: 'zero' }` unless it was typed over (`revised` or any
> non-zero month). Increase %s: a rule's `factor` is the resolved %, but on the receiving budget a category %
> from the set's settings outranks a rule factor and section %s were wiped, so row / section %s came back as
> the category %. The set now carries `row.glGrowth` for every formula line and `row.secGrowth`;
> `applyFormulaSet` restores both (the target's own section %s are replaced). Client: `zeroedLine` in the
> save / copy-section counts. Sets saved before this need re-saving to pick these up.

"We should not be using GRKS defaults. I need to be able to save all property formulas applied
minus hard codes with a name. Instead of just picking something random, it should prompt to pick
out a previous presave."

- **What a set is** (`FormulaSet`, shared/annual.ts): per-GL rules — each non-overridden
  history-based line's shape / increase factor / MROUND (`formulaSetFromBudget`; shapes the old
  rule table could not express ride as `{ method: 'custom', shape }`), deliberate zero-outs
  (`{ method: 'zero' }`) — plus the formula settings: category factors, cost drift, LTL mode and
  renewal / burnoff %, vacancy curve weight, burden basis, wage source, fallback raise %.
  **Left out (the hard codes):** hand-typed lines and totals, every dollar amount (GPR base, LTL
  start, $ per move-in, corporate rates), GPR steps, the vacancy average, expirations.
- **Storage**: `formula_sets` (migration 013; unique name, `source` = "clnd 2027"). Routes:
  `GET/POST /formula-sets` (POST `{ name, budgetId, overwrite? }` derives the set server-side),
  `DELETE /formula-sets/:id` (admin), `POST /budgets/:id/formula-set { formulaSet }`. `/state`
  lists them (`formulaSets`).
- **A budget carries a COPY**: `applyFormulaSet` writes `inputs.rules` + `inputs.rulesFrom
  { id, name, at }` and clears the budget's own `baseline.glShape / glGrowth / glMround` (the set
  replaces them); overrides and data inputs stay. Editing or deleting a set never moves a budget.
  `buildLines` uses `inputs.rules ?? loadAnnualRules()` — the GRKS table is now ONLY the fallback
  for budgets created before sets existed (the Defaults card flags them "none picked").
- **Picking is required**: the New budget dialog (annual) has a "Formula set" select with no
  default — saved sets, "Template defaults only" (`rules = {}`), or "GRKS 2026 draft (the old
  default)" as an explicit choice; Create refuses until one is picked. `POST /budgets
  { formulaSet }`.
- **Editor**: More → "★ Save formulas as…" / "☆ Apply a saved formula set…" (one Undo reverses an
  apply; admins can delete sets there).
- Note: a GL that was DROPPED (<$1K) on the source budget carries no rule, so on the target it
  falls to the built-in same-month default and is budgeted.

## Section formulas: set a whole section, copy it to other budgets (Troy 2026-11-10)

"I need to be able to change entire sections of formulas for all templates at once w ease. For
example, Contractor uses T12/12. This is an awful formula to base that on, which is how all of my
budgets are set up." Priority: "being able to selectively apply one set of changes to other
templates". (Clicking into a saved set to edit its items directly is NOT built yet.)

- **Set a section** (grid, annual): the section header carries a `formula:` select beside the
  increase % box (`secShapeHtml` / `setSectionShape`, `SEC_SHAPES`). Picking a shape writes
  `baseline.glShape[gl]` for every non-overridden `baseline`-driven line of the section and
  recalculates (one Undo). "clear row choices" removes them. Hand-typed lines and lines with their
  own formula (corporate rate, fee, suggestion) are not touched.
- **Copy to others**: More → "⇉ Copy section formulas to other budgets…" (`openCopyFormulasOut`):
  tick sections of this budget, tick annual budgets (nothing pre-ticked; "all <year>" link) and
  saved formula sets, optional "Also copy the increase %", **Preview** (dry run: formulas changed,
  lines that move, NOI before / after per budget) then Apply.
- **Engine** (shared/annual.ts, pure): `sectionFormulaSource(rules, coa, sections)` = the source's
  own rule per formula-driven GL in the sections (`formulaSetFromBudget`), plus, when a section is
  built ONE way, that formula for the section's other GLs (`fill`), so lines the source has no
  history on change too; a mixed section hands over only its own lines. `copyFormulas(target, src,
  gls, sections, { pct, fallbackRules, fill })` writes those rules into the target's
  `inputs.rules` (starting from the GRKS fallback table when the budget has no set, so other GLs
  keep it), drops the target's `glShape` / `glMround` on those GLs so the rule governs, and never
  lets a fill replace an engine-type rule (corpRate, suggested, payroll...). Without `pct` each
  line keeps the factor it had; with it the factor, the row % and the section % box come along.
- **Route** `POST /budgets/:id/copy-formulas { sections, budgetIds, setIds, pct, dryRun }`: per
  target a save point "Before formulas copied from <CODE> <year>", inputs + lines saved with a full
  build; saved sets get the rules merged into `data.rules`. A target that was due a recalculation
  is flagged `stale` (its NOI change then includes the engine update). Overridden lines are left
  alone and counted (`locked`).
- Totals can move, not only the monthly spread: a different shape reads the history differently
  (edge months, the $1,000 drop rule).

## No negative months, Smooth, bulk formula, RE-tax default, recalculate-all (Troy 2026-11-10)

- **No negative budget months** ("We can not be budgeting negative numbers"): `foldCredits(months,
  sign, mult)` (shared/domain.ts) runs at the end of `baseline()` in the annual engine. An expense
  GL (code >= 6000) is never negative; an income GL keeps the side its own total is on (contra
  lines stay negative). Wrong-side months become 0 and the rest are scaled so the line's total is
  unchanged (MROUND kept); an expense whose whole year nets to a credit is not budgeted. The driver
  carries `folded: n` and the chip label says so. Only history-based lines: engine lines (GPR, LTL,
  payroll, fee) and hand-typed cells are not touched.
- **Smooth** (row tools, client `smoothMonths(months, { gl, round: 5 })`): after the 1-2-1 passes,
  no month against the line's sign, then every month MROUND $5 (the total can move a few dollars).
  The line keeps its formula driver and gains `driver.smooth { passes, mult }` -> `drvMeta().extra`
  renders a second SMOOTH chip (`drvExtraHtml`); the export driver column appends "missed-bill
  smoothed". Lines smoothed before this change still show the single SMOOTH chip (their original
  formula was not kept); smoothing them again does not restore it.
- **Formula for lines...** (More menu, annual; `openBulkFormula`): pick a formula (turn curve
  preselected), tick lines across sections ("Turn lines" ticks `TURN_GLS`), writes
  `baseline.glShape`. The turn curve = T12 total x factor on lease expirations lagged ONE month
  (`lagMonths(exp, 1)`: a June expiration is a July invoice, December rolls into January).
- **RE taxes 3%** ("3% growth by default on RE taxes. It should not be $0"): `TEMPLATE_GL_PCT['6116']
  = RE_TAX_DEFAULT_PCT`. A saved set's factor of exactly 0 on 6116 is ignored (it only recorded the
  old default); a % typed on the row / section / category still wins, including 0.
- **Hard-coded numbers stand out, per CELL** ("All hardcoded numbers should be in bold and unique
  color" / "highlight the cell, not the row"): `PUT /budgets/:id/lines/:gl` records the month
  indexes a hand edit changed in `driver.hard` (union across edits; reset when the line was not
  already fixed). Grid: only those month cells get class `hard` (bold 800, `--hard` #c2185b, 2px
  underline). An `override` line with NO `driver.hard` = a tool rewrote the whole line (typed
  total, import, flat fill) or it was fixed before cells were recorded: every non-zero
  month and the year total are marked. A SMOOTHED line is not hard-coded ("a formula still drives it versus a random value"): no cell is marked until one is typed on it. Posted-actual months keep their own look. Excel:
  `isHardCell` + `HARD_FONT` on the Budget and Payroll sheets, legend on row 5.
- **No GL re-pick** (Troy 2026-11-11: "I still am having to repick the GL when I pick an option that
  is GL based"): on annual budgets `openSellerMatch`, `openT12CurveMatch` and the WAVG source use
  the row's own statement line (`String(r.gl) === gl`) straight away - the growth % (and the curve
  choice for T12-on-curve) is all that is asked. The picker still opens when the GL has no history
  of its own, or on Shift-click (`S.pickOther`, set by the row-tool dispatcher) to borrow another
  line. Acquisition budgets still pick: their source rows are the SELLER's chart, where the same
  code is not reliably the same account; a same-code row is listed first.
- **The template is the source** (Troy 2026-11-11: "The budget template has T12 data in it... Same
  with budget numbers"): annual `sellerRows` = `ownT12Rows(stmtActual, actualCal)` - one row per GL
  of the COMPOSED trailing-12 (the grid's T12 column), not only the linked statement's rows, so
  every GL with T12 is its own source. A GL with no T12 offers its own current-year budget with one
  yes/no (`fcOwnSource` -> `fcBudgetRow`, from `hist.budget.cal`); the picker is left for a GL with
  neither, and Shift-click. Row menu: **"CY budget × growth (this GL)"** (`ownBudget`). Budget-based
  drivers carry `basis: 'budget'` (`sellerLine` chip CY BUD, `t12curve`, `wavg`); the formula
  copier replays them on the TARGET line's own current-year budget.
- **Default formulas** (Troy 2026-11-11: "If I am able to change default curves used, it is entirely
  too difficult to find... those changes should flow through into anyone using default templates"):
  ONE shared per-GL table, `app_meta.default_rules` (migration 014), edited on the **Default formulas**
  screen (`openDefaultFormulas`; dashboard button, budget More menu, and the last option of every
  section's formula pick). Per GL: default formula + seasonal curve (`gl_accounts.curve`); one pick per
  section sets them all; search box. `GET/PUT /default-formulas` (PUT admin). `effectiveRules()` lays
  the table over the base rules of every budget NOT on a named saved set (`followsDefaults`: no set,
  "Template defaults", old GRKS). A named set is a deliberate copy and is untouched. Above the table:
  `baseline.glShape` (row / section / Formula for lines) and `inputs.rulesOwn` (GLs given by Copy
  section formulas). Engine-built GLs are never taken; the line keeps its own factor and MROUND.
  Saving recalculates nothing: the screen opens Recalculate (NOI before / after) for those budgets.
- **Section formula pick**: "Turnover curve (lease expirations + 1 month)" is shape `turns`; `dropped`
  lines take a section pick too; a pick that changes no line says why; no expirations = a warning.
- **Smooth is gentle** (Troy 2026-11-11: "too aggressive for many adjustments"): `smoothGentle` moves
  only credit months and local spikes (> 1.5x the typical month AND both neighbours), excess into low
  months within 3, filled to the typical month. **Drops too** (Troy 2026-11-12: "Smoothing only looks for
  spikes, not massive drops", 5140 lease termination with two months at 325 / 565): a run of 1-3 months each
  under 35% of the typical month and under 35% of the average of the months either side (those at half the
  typical month or more) is filled to that side level (capped at the typical month), taken from every other
  month in proportion; total kept. Seasonal tapers (gas, pool) and long off-seasons (snow) do not qualify. Nothing wrong = asks before one half-strength pass.
  The old multi-pass `smoothMonths` remains for the "smoothed seller months" curve shape only.
- **Fit a curve to T12** (Troy 2026-11-11: "apply a turnover curve, and then fit it closer to T12
  historical expenses"): `baseline.glFit[gl]` (0..1; saved sets carry `rule.fit`) on shapes `turns`
  and `curve`. `annualBaseline` blends the curve's normalized weights with the GL's own T12 months
  (credit months = 0): 0 = pure curve, 1 = the T12 months; the year total is unchanged. Driver
  `fit`, shown in the chip and the Excel note.
  **Any GL, any category (Troy 2026-11-11: "Why is RR the only category that has a fit to T12
  function??? It should be usable for any GL and any category")**: `fitToT12` (shared/annual.ts) is a
  general step in `generateAnnualLines` after every formula (before the fee; 6112 after it): the
  line's own months are blended with its rotated T12 months by `glFit[gl]` (else `rule.fit`), year
  total kept penny-exact, MROUND re-applied. Curve / turnover baselines keep their in-shape blend (no
  second fit). Skipped: contracts, debt / interest, zero / dropped / manual lines, and GLs with no T12.
  Driver `fitT12` → second chip "FIT n%" and the Excel note. UI: the "fit to T12 %" box is on EVERY
  section header that has a fittable line (`secFitLines`: any non-typed line with T12 history), the
  row menu has "Fit to T12 %…" on any such line, and Formula for lines applies the % with any formula.
  Saved formula sets carry it for history lines only (engine lines have no per-GL rule).
  Not on the Default formulas screen yet.
- **Recalculate many** (dashboard Export menu -> "Recalculate..."; `openRecalcMany`, `POST
  /budgets-recalc { ids, dryRun }`): preview of lines that move and NOI before / after per budget
  (the dry run returns every moving line, `rows`, plus income / expense and month labels; click a budget
  for its lines, a line for its months: the same `recalcRowsHtml` table as the budget's own Recalc review),
  then save with a save point "Before recalculating all". This is how a changed default reaches
  every budget; nothing recalculates on its own.
- **Recalc review** (Troy 2026-11-30): the budget's ↻ Recalc… / the stale bar's ↻ Review & recalc open
  `openRecalcReview`: `POST /budgets/:id/recalc { dryRun: true }` → `recalcReview(saved, built)` rows (each
  with `driverBefore` / `driverAfter` so the grid's chips show before → after), income / expense / NOI,
  `calcVersion` / `engineVersion`, `changes` = `changesSince(calc_version)`. Nothing saves until
  "Recalculate & save". Not routed through it (they recalc right away as before): unlock 🔓, row menu
  "reset to engine", and the Save & recalculate buttons of the input dialogs.

## Within-year cost drift (Troy 2026-11-09)

"Apply a very small gradual increase to expense items, as things will tend to get more expensive
over the course of the year. Should not be massive, but should make a difference in
distribution." `tiltMonths(months, drift, mult)`: a straight-line tilt so December runs `drift`
above January, **year total unchanged** (cent fix on December; MROUND re-applied). Default
`COST_DRIFT_DEFAULT` 3% (`inputs.baseline.costDrift`; 0 = off; Assumptions "Cost drift within
the year %"). Applies to history-based (`baseline`) lines in categories 9, 11, 12, 13, 14; not
to "last month" (contract-flat) lines, real estate taxes, payroll, corporate rates or the fee.
Driver gains `drift`. The existing engine tests run with drift OFF (`baseInputs` in
test/annual.test.ts) because they assert the template's / GRKS draft's own monthly cells.

## Reviewability pass (devil's advocate 2026-11-09, day-one fixes)

`DEVILS_ADVOCATE_2026-11-09.md` is the review. Built from it:

- **Budget reference label** — `budgetRefLabel(period)`: a calendar year reads "2026 budget";
  the template's T12-window budget reads "budget Nov-25–Oct-26" (it was labelled "2025 budget"
  on 2027 budgets). Grid header "Bud Nov-25–Oct-26"; the compare-card option uses the same label.
- **Dropped lines** — a `flatT12` line at or under $1,000 of T12 now carries driver
  `{ method: 'dropped', t12, limit }` (still zero). Chip `<$1K`; legend chip "N lines dropped
  under $1K · $X" → `openDroppedDialog` (tick lines → `baseline.glShape[gl] = 'flat'`); the row
  menu has "Budget this line". A shape chosen on the row bypasses the threshold.
- **Chips** renamed: RR→ROLL, T12→SAME MO, RATE→$/UNIT, RATIO→%WAGES, TURN→T12·TURNS,
  PAY·draft→PAY·prelim; 5035 / 5036 read %NET RENT / %NET GPR. `TAG_KEY` + "? chip key" lists all.
  Percent boxes on rows carry a % sign (`.fxu`).
- Undo carries `calcVersion` in its snapshot and the restore route puts it back (null for older snapshots), so undoing a recalc does not leave the newer stamp.
- **Formula version** — `ENGINE_VERSION` (shared/annual.ts; BUMP IT when a formula or default
  changes results, and add its plain-words line at the top of `ENGINE_CHANGES`: the Recalc review lists
  them, and test/recalc-review.test.ts fails if the two disagree). `saveLines(id, lines, true)` on every full build stamps
  `budgets.calc_version` / `calc_at` (migration 012); `budgetView.engineVersion`; the editor
  shows a "calculated on older formulas — Recalc" bar when they differ.
- **Defaults in use** (`defaultsInUse` / `defaultsCardHtml`, annual) — NOT in the side panel (Troy: its placement was in the way): a small "defaults · N to check" chip beside the chip key opens it in a dialog (`defaultsChipHtml` / `openDefaultsDialog`). It lists: increase factors, loss
  to lease, vacancy, GPR start vs last posted, wages, management fee (warns when the template's
  tier table reads a different % at the budget's cash-on-cash), corporate rates, taxes, dropped
  lines, special projects — each tagged default / set. "I have reviewed these" →
  `POST /budgets/:id/ack-defaults { hash }` stores `inputs.defaultsAck { by, at, hash }` WITHOUT
  regenerating; a changed fingerprint reads "changed since reviewed".
- **Export check** — `okToExport`: a confirm listing stale formulas, preliminary raises,
  unreviewed defaults, fee-tier and special-project warnings before a Yardi CSV / All exports.
- KPI tiles: "Cash flow · no SP budgeted" / "Cash flow before SP"; cash-on-cash tooltip says what
  it leaves out.
- **WAVG row tool** (annual): uses the row's own statement line without asking for a source; the
  picker only opens when the GL has no history. Acquisition budgets still pick (seller vs Minot).

Still open from the review: management-fee tier (needs Troy's answer), turn costs never taking
the "turns" shape while GRKS rules are loaded, full-staffing wages, 6310 vs what posts, January
GPR step not reaching LTL, burden-ratio cap, expirations frozen at the template's counts.

## Payroll flow into the budget worksheet (Troy 2026-11-03)

Modelled on the "2025 Payroll Budget Draft Revision KC ND Final" workbook's per-property tabs
(rows = payroll GLs × months, budget total / T12 / difference / % change; historicals below)
and its Summary tab. Nothing from that workbook's roster is read — only its layout.

- **Engine** (`shared/annual.ts` payroll block): wage GLs come from the payroll model
  (`inputs.wages`); when `inputs.wagesFromRoster` is set — the Pay-rates **apply** sets it —
  the engine adds NO March step, because `annualWagesByGl` already prorates each person's
  raise from its effective month (before this it double-raised: roster raise + 3.5% in
  March). Every other payroll GL (taxes, WC, 401k, medical, bonus, commissions, OT, …) =
  the SAME-MONTH ratio × that month's budgeted wages (2026-11-09, Troy: "monthly, not
  annualized" — each calendar month's own % of wages, so quarterly NOI bonuses, summer
  commissions and Q1 tax front-loading keep their shape; a flat line guarantees a variance
  both ways every month. A month with no wages in the history falls back to the annual
  ratio; driver carries `sameMonth: true, ratios[12]` calendar-indexed). Lines that are
  not a function of wages skip the ratio: `BURDEN_LAST_GLS` (6413 employee rent → last actual
  month flat, no raise) and any payroll GL whose row shape menu set `baseline.glShape`.
  The ratio comes from `inputs.burdenBasis`: `'t12'` (default,
  T12 actual % of wages), `'budget'` (CY budget % of wages) or `'mix'` (average of the two,
  falling back to whichever side exists). Driver: `{ method: 'burdenRatio', ratio, basis,
  t12Ratio, budgetRatio }`. Settings dialog: "Other payroll lines … = % of wages from".
- **Excel** (`src/xlsx-export.ts`): every annual budget gets a **`<prefix>Payroll` sheet**
  right behind its Budget sheet — GL rows in COA order, months C..N, O budget total, P T12,
  Q CY budget, R Δ, S %, U T12 % of wages, V CY budget % of wages, **W Ratio used** (yellow
  input: `=U` / `=V` / `=AVERAGE(U,V)` per the basis — type a % or any formula), X how.
  Wage rows are typed values (lilac); a **TOTAL WAGES** row sits under the last wage GL
  (`WAGE_GLS`, the engine's ratio base); every burdenRatio row is `=$W{r}*{col}{wagesRow}`;
  manual/other rows stay values. TOTAL PAYROLL EXPENSE, largest increase/decrease
  (INDEX/MATCH on R), then the T12 and CY-budget calendars by month (`ReviewArgs.payrollHist`
  from `lb.actualCal` / `lb.budgetCal`). **The Budget sheet's payroll rows are live
  references** into the Payroll sheet (driver column "→ Payroll sheet · …"), so a change on
  the Payroll sheet flows through the Budget, Summary and Portfolio tabs. Portfolio
  workbook: a **Payroll Summary** tab behind Portfolio — one live row per property (budget,
  T12, Δ, %, largest movers) + total. Every formula carries a cached result.
  `addReviewSheets` returns the `PayrollSheetInfo` the summary needs. Tests:
  `test/xlsx-export.test.ts` (seed COA needs `active: true` stamped on — the DB does that).

## Dashboard property list, full-width editor, GPR month steps (Troy 2026-11-03)

- **Properties card** (`propertyListHtml` / `wirePropertyList`, app.js) above the Budgets
  table: every subject property (plus any comp that owns a budget), the budget for the
  chosen year (`S.dashYear`, default next year) or **Not started** (with "has 2026" when
  another year exists), and a reports pill. Click a row → `propertyReports(st, code,
  budget, year)`: trailing-12 actual statement + CY budget statement are REQUIRED (a Yardi
  template built for that budget year carries both); the template, a rent roll and the
  payroll apply (`inputs.wagesFromRoster` or a payroll model) are recommended. Year-aware:
  a statement whose period ends before `year-1`, or a template for another budget year,
  reads as **stale**, not on file. Buttons: Open budget / **+ Start {year} budget** (presets
  `S.nb = { prop, year }` for `newBudgetDialog`) / Upload data (the Data view).
- **Row buttons (Troy 2026-11-09)**: each property row ends with **Open** (the chosen year's
  budget, `data-rowopen` → `openBudget`) or **+ Start** (`data-rowstart` → the New budget dialog
  preset to that property and year) — no need to unfold the row first. The unfolded detail keeps
  its own buttons.
- **See everything at once**: the editor and payroll views add `.wrap.wide` (no 1340px cap);
  `table.grid` pins the GL and Account columns (`th.l` / `td.code` / `td.name` sticky-left,
  row backgrounds carried); side pane 400px, month inputs 64px.
- **GPR increases in SPECIFIC months**: `inputs.gpr.growthPct[i]` is the % applied IN month
  i (compounding). Assumptions shows a Jan..Dec grid (`gprStepsGrid` / `readGprSteps`, live
  cumulative %); the 4994 row's Fx chip opens the same grid in a popover (`openGprSteps`);
  the driver label reads "GPR — steps: Mar +3%, Sep +2%" (`gprStepsSummary`). The income
  growth tie (`/tie-growth` key '1') calls `gprStepsForTarget` (shared/annual, tested): the
  step pattern on file scales by one factor so the months keep their places; only a budget
  with NO steps falls back to a uniform monthly rate.

## Per-GL history rows (Troy 2026-11-04)

Click a GL's name in the editor to unfold, right under it, the property's prior trailing-12
actuals and current-year budget by month — reference only, never part of the budget.
`budgetView` sends `hist: { t12: { label, period, cal }, budget: {...} }` (annual only; the
calendars rotated to the budget's month order). `gridHtml`: `histFor(code)` lists the sources
with data, `histOpen(code)` = `S.histAll || S.histOpenSet` (persisted in localStorage
`bt-hist`); rows render as `tr.hist` with the hatched background, italic dim text and the
dashed REFERENCE tag (`.histtag`), with the annual and per-unit columns filled and the
reference columns blank. The name cell carries `data-hist` + a ▸/▾ chevron; the toolbar chip
`#hist-all` unfolds every GL at once (clicking one GL while "all" is on narrows back to it).

## Unit Availability Details (UAD) → expirations, LTL burnoff, turn costs (Troy 2026-11-04)

- **The UAD is a rent-roll source.** `parseUnitAvailability` (importers.ts; `parseRentRoll`
  dispatches on the "Unit Availability Details" title, `detectUploadKind` → `rent_roll`)
  reads every unit per "Property (code) - status group" section: units from the "Total for
  <code>" line (else distinct units), market = every unit's Unit Rent, in-place and
  `leases {m, r, e}` from the occupied statuses (Current / Notice / Eviction; Future /
  Applicant rows are the same unit again, Past is history), lease end = "Lease To", as-of
  from the header. Resident names are never read. Output is `source: 'unit_level'`, so the
  Data page mapping, `rent_snapshots`, relink, the per-lease LTL burnoff and
  `expirationsFromLeases` all work unchanged. Date cells are noon-shifted before taking
  the day (xlsx hands back local-midnight Dates).
- **Expiration precedence** (engine): typed `inputs.expirations` → rent roll / UAD leases
  → the Yardi template's count. (Was template before leases.)
- **Roll as-of date (2026-11-05 fix):** `loadBudget` reads `rent_snapshots.as_of` →
  `lb.rollAsOf` → `AnnualSources.rollAsOf` / the last arg of `generateLines`/`regenerate`
  (`ltlModel`/`ltlMonths` `opts.asOf`, `expirationsFromLeases` `{asOf, startMonth}`). A lease ending
  BETWEEN the roll and the budget start has already turned: `ltlModel` resets it in month 0 with
  the renewal mix, `expirationsFromLeases` counts its renewal twelve months on. A lease already
  expired at the roll (or undated) is month-to-month: one twelfth resets each month in BOTH
  functions (expirations used to pile them all into January — 126 on bcnd off the 9/30 roll).
  On the 9/30/26 roll this moved 2027 income +36k clnd / +41k bcnd / +53k ecnd. `dateKey` /
  `leaseEndIndex` (domain.ts) parse ISO and M/D/YYYY. Assumptions shows "roll as of …".
- **Turn costs follow expirations + 1 month**: `TURN_EXPENSE_GLS` (6702 appliance parts,
  6704/6912 blinds, 6706/6908 carpet cleaning, 6726 locks, 6728 paint, 6905 appliance
  repair, 6926 painting, 7002/7006/7010/7015 RR appliances/carpet/blinds/painting) default
  to shape `'turns'` whenever the budget has expirations: T12 total × factor spread on
  `lagMonths(exp, 1)` (December rolls into January); any GL can pick or drop the shape in
  its row shape menu ("T12 total on lease expirations, +1 month lag"); driver tag TURNS,
  `driver.turns` = expirations counted. Tests in annual.test.ts / importers.test.ts (174).

## Budget tool notes thread (Kara Garrison / Riley Combs, 2026-11-23/24)

Troy forwarded the "Claude Budget Tool Notes" email thread (four emails) and asked for every worthwhile change; the rest
of the list is recorded in that session's reply (already possible / done another way on purpose). ENGINE_VERSION
2026-11-25a: existing budgets change on their next Recalc only.

- **Trash income is never capped** (Kara: "we are allowed to make income on trash per legal"): `RECOVERY_GROUPS` has no
  trash group and 5169 / 6620 are out of "all"; the flat-fee group already left trash and pest out.
- **Recovery target per group** (Kara: sewer "capping at 90% ... some properties are above 90%"): `inputs.utilRecovery`
  {water | sewer | gas | 'flat fee (all but trash and pest)': share of the expense}; `capUtilityRecovery(..., { targets })`
  scales the group's unlocked reim lines to target × expense in either direction (driver `recoveryTarget`, chip
  RECOVERY n%); a group with no target keeps the over-100% → 90% reset. Row menu on a reim line: "Recovery target % of
  the <group> expense…" (`recoveryGroupUi` / `recoveryRatios` in app.js mirror the groups — keep in step) shows the
  budget's ratio now and last year's own ratio (the T12 on file) as the default. Listed under Defaults in use.
- **Fee by quarterly return, in arrears** (Kara: the change "is getting implemented in the first month of the quarter"):
  fee month i bills income month i−1, so `regular[i]` = the quarter of month i−1's rate; month 1 = the fee %.
- **One-time timing** (Kara: licenses "locked on putting it all to February which is not correct for AGMO", rebates
  "largest in March not Jan", employee relations "higher amount in August and Dec"): `spikeIndex` / `spikeShare` /
  `retimeOnce` move only the LARGEST spike; other spikes keep their months. `timingFor(inputs, gl, defaults)` takes the
  region's defaults, built by `timingDefaultsFromRules` from the review checklist ('peak' + month → once, 'quarterlySame'
  → quarters) in `loadBudget` (`lb.timingDefaults` → `AnnualSources.timingDefaults`); a region edits the month in
  Settings → Budget review checklist. A row-picked shape (`baseline.glShape`) and corporate lines skip the default
  unless `inputs.timing[gl]` is typed; row menu "When it lands…" (month, 0 = own months, blank = the region default).
- **A row shape wins over a set's zero** (Kara: a set saved with a zeroed category refused "T12 / 12 × growth"): the
  userShaped pass runs on a GL whose only setter is a formula-set `zero` rule (not a small-T12 zero). Formula for lines
  lists such lines too.
- **Collection fee without the chain** (Kara): `inputs.collectionFeePct` typed → 6309 = % × 5110 whatever built 5110
  (driver `of`); row menu on 6309 "= % of bad debt recovery (5110)…" / back to its own formula (pct null).
- **LTL % of GPR** (Riley: "isn't calculating off GPR"): `ltl.mode = 'pct'`, `ltl.pct` (blank = the T12 ratio); Assumptions
  method select + box, row popup box; chip LTL·%GPR; export label.
- **January GPR typed** (Kara / Riley: "manually update the January GPR top line, & it properly flow"): `gpr.month0`
  (net of HAP) = month 1 of 4994, the steps compound from it; set by typing only the first 4994 cell (0 / blank = the UAD),
  the steps popover's box, or cleared by Reset to engine formula. The LTL market growth and the % of GPR lines follow.
  Also by first-cell typing: a `pctGpr` (of GPR) line → `inputs.pctGpr[gl]` = typed ÷ January GPR; a Flatline /
  T12 ÷ 12 line → `flatline` $/month for the year (Kara: "set an amount in January and then its flat").
- **FIT toward flat** (Kara: "a % of flat vs turns"): `baseline.glFitTo[gl] = 'flat'`; `annualBaseline` `fitFlat` blends
  the curve with flat weights, `fitLine` leans toward a flat month; chip FIT n%→FLAT; FIT chip menu "toward T12 months |
  flat".
- **Vacancy anchor** (Riley: "it only is adjusting June-Dec"): the chain anchored on the last actual month leaves the
  early months to that start, so the average lands on the later months (Troy's 11-09 rule). `inputs.vacancyStart =
  'steady'` (Assumptions: untick "starts from the last actual month") runs the chain from its steady state so every
  month scales with the average; driver `anchor`, chip hover explains either way.
- **Formula for lines** (Riley: "take 4 rows and flatline +3% at once"): a "% over T12" box (`glGrowth` on the ticked
  lines) and an "Other income: flat + 3%" preset (pcode 4 / 5 lines, trash and pest reims left out).
- **Import review by section** (Kara: a payroll-template import hard-coded every expense line): rows grouped by chart
  section with Accept / Flag / Deny section buttons (`tr.irsec`).
- **Principal** (Kara: the CSV "uploads the interest expense but not the 1st/2nd mortgage principal"): the Debt Service
  sheet is read per BookToGl (`debt.principalByGl`), the engine books each loan's principal on its own GL (3080 / 3090),
  the grid keeps the principal rows visible on an annual budget while interest is budgeted, and the pre-export check
  warns when interest is budgeted with $0 principal. The CSV always carried 3080 / 3090 rows (csv_order 1–3); what Yardi
  does with a balance-sheet row on upload is not something the tool can see — confirm on a real upload.
- **Checklist month in one click**: `POST /review-rules/month` (routes.ts; not admin-only: a month is a region choice any
  budgeter may make, and it is logged) rewrites one 'peak' rule's month, saving the built-in list as the region's own on
  first use, or adds a peak check for the GL. Client: `openTimingChip` (the 1X chip is a button, `data-timing`; the row
  menu's "When it lands…" opens it) with "This budget" (region default / own months / a month) and "<region> checklist
  month"; the Review view's peak rows carry `select.rvmon`. Settings → Budget review checklist keeps the full editor.
- **% of GPR beside the figures** (Kara: concessions / DQ / PPC / net DQ "as a % of GPR vs T12"): `.sumsub` under the
  T12 / T3 / CY budget / year cells of loss, concession and rental-loss lines and the NET DELINQUENCY row (share of
  4994 in that column), the compare card's contra rows (reference and budget), and a reference row "VACANCY + MODELS /
  ADMIN / DOWN % OF GPR" under 5034 (Kara: "include models/admin/down, like Curtis' sheet").

## Gotchas / policy

- **Never ingest individual employee compensation** through the GENERAL upload paths (the
  FHND workbook's Payroll sheet, the Yardi template's "Paste Payroll Here"). The old
  `payroll` upload budgets category 10 at property level (aggregates only). The ONE
  exception is the gated pay-rates tab above — per-seat rates, stored deliberately,
  behind its own password, with RM pay masked outside RM_PAY_USERS.
- UW quirks: bad debt lives inside pcode 3; turnover recovery income is pcode 5; mgmt fee is
  3% of EGI Y1 but 4% Y2+; portfolio sheets are flagged `isPortfolio` and normally not mapped.
- The Yardi *Budget Worksheet* export has NO monthly actuals (annual prior-year budget only) —
  phase-3 annual mode needs an actuals export (property comparison, Actual book, monthly).
- seed/coa.json regenerates via `python scripts/gen_coa_seed.py` (reads the two revision CSVs +
  FHND workbook from their original paths).

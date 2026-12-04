/* The SP review (Troy 2026-12-04: "The SP review needs WAY more information and a way better way to review"): each TPND
   project's treatment at TPNDC, Chevron's CAM tick per row, the history rows and the totals. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { buildCompanion, companionDefaults, companionSpReview, projectShare, spPlanOf, type CompanionInputs } from '../shared/companion.js';
import { sum, type BudgetLine, type Months } from '../shared/domain.js';

const M = (v: number | number[]): Months => (Array.isArray(v) ? v : Array(12).fill(v)) as Months;
const dec = (v: number): Months => M([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, v]);
const line = (gl: string, months: Months): BudgetLine => ({ gl_code: gl, months, driver: { method: 'manual' }, override: true, note: '', round: 0 } as BudgetLine);
const split = { to: 'tpndc', pct: 0.4111, gls: ['6604', '6116'] };
const tpnd = (): BudgetLine[] => [line('4994', M(100000)), line('6604', M(3000)), line('6116', M(13000)),
  line('7338', dec(20000)), line('7430', dec(10000)), line('7347', M([0, 0, 0, 0, 0, 37500, 37500, 0, 0, 0, 0, 0]))];
const cfg = (x: Partial<CompanionInputs> = {}): CompanionInputs => ({ ...companionDefaults('tpndc'), lines: [], ...x });
const build = (c: CompanionInputs, parent = tpnd()) => buildCompanion({ tpnd: parent, split, cfg: c, startMonth: 1 });
const row = (r: ReturnType<typeof companionSpReview>, key: string) => r.rows.find((x) => x.key === key)!;

describe('SP review', () => {
  it("'share' is the old spSplit: TPND's line × pct / (1 − pct), and a saved spSplit still builds the same", () => {
    const a = build(cfg({ spSplit: ['7430'] }));
    const b = build(cfg({ spProjects: { '7430': { how: 'share' } } }));
    const l = (x: typeof a) => x.lines.find((y) => y.gl_code === '7430')!.months;
    expect(l(a)).toEqual(l(b));
    expect(sum(l(b))).toBeCloseTo(10000 * 0.4111 / 0.5889, 2);
    expect(spPlanOf(cfg({ spSplit: ['7430'], spProjects: { '7430': { how: 'none' } } }))['7430'].how).toBe('none');
  });

  it("'project': TPNDC = pct × the Plaza total in TPND's months; TPND's gap is shown, never changed", () => {
    const c = cfg({ spProjects: { '7338': { how: 'project', total: 20000 }, '7347': { how: 'project', total: 75000 } } });
    const b = build(c);
    expect(b.lines.find((l) => l.gl_code === '7338')!.months[11]).toBe(8222);
    const roof = b.lines.find((l) => l.gl_code === '7347')!.months;
    expect([roof[5], roof[6]]).toEqual([15416.25, 15416.25]);
    const r = companionSpReview({ tpnd: tpnd(), build: b, cfg: c });
    const p = row(r, 'tpnd:7338');
    expect(p.tpndShould).toBe(11778);
    expect(p.gap).toBe(8222);
    expect(p.todo).toMatch(/11,778/);
    // TPND's line set to its share (Troy's click): the row agrees and the Plaza ties
    const fixed = tpnd().map((l) => (l.gl_code === '7338' ? line('7338', dec(11778)) : l));
    const r2 = companionSpReview({ tpnd: fixed, build: build(c, fixed), cfg: c });
    expect(row(r2, 'tpnd:7338').gap).toBe(0);
    expect(row(r2, 'tpnd:7338').todo).toBe('');
    expect(row(r2, 'tpnd:7338').tpnd + row(r2, 'tpnd:7338').tpndc).toBe(20000);
  });

  it('a project with no TPND line lands in December; the share is exact to the cent', () => {
    const m = projectShare(10000, 0.4111, M(0), 11);
    expect(m[11]).toBe(4111);
    const s = projectShare(1000, 0.4111, M([1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 11);
    expect(sum(s)).toBe(411.1);
  });

  it('Chevron (CAM) per row: an explicit tick wins, D4 is the default, the D6 top-up follows its GL, the true-up never', () => {
    const c = cfg({ spInCam: false, spMinimums: 'own', trueUp: { amount: 3200, month: 2 },
      spProjects: { '7430': { how: 'share', cam: true }, '7338': { how: 'project', total: 20000 } },
      sp: [{ gl: '7330', months: M([0, 0, 0, 0, 0, 6000, 0, 0, 0, 0, 0, 0]), cam: true } as any] });
    const b = build(c);
    const pool = Object.fromEntries(b.recoverable.items.filter((x) => x.from === 'sp').map((x) => [x.gl, x.amount]));
    // 7430: TPND's share grossed up + its D6 top-up to $10,000, all ticked; 7338 not ticked; 7330 typed and ticked
    expect(pool['7430']).toBe(10000);
    expect(pool['7338']).toBeUndefined();
    expect(pool['7330']).toBe(6000);
    expect(pool['7490']).toBeUndefined();
    const r = companionSpReview({ tpnd: tpnd(), build: b, cfg: c });
    expect(r.totals.cam).toBe(16000);
    expect(r.totals.camMonthly).toBe(1333.33);
    expect(row(r, 'min:7338').tpndc).toBe(1778);
    expect(row(r, 'trueUp').tpndc).toBe(3200);
    // D4 on: every row without its own tick goes in
    const on = build({ ...c, spInCam: true, spProjects: { '7430': { how: 'share' }, '7338': { how: 'project', total: 20000 } } });
    expect(on.recoverable.items.filter((x) => x.from === 'sp').map((x) => x.gl)).toEqual(['7325', '7330', '7338', '7430']);
  });

  it('rows: TPND projects, typed, history-only GLs; history columns by GL; totals tie TPND + TPNDC = Plaza', () => {
    const c = cfg({ spProjects: { '7430': { how: 'share' } }, sp: [{ gl: '', months: M(0) } as any] });
    const b = build(c);
    const r = companionSpReview({ tpnd: tpnd(), build: b, cfg: c, about: { '7338': 'Crystal Clear concrete' },
      history: [{ label: 'TPND T12', by: { '7338': 6278, '7322': 0 } }, { label: 'TPNDC T12', by: { '7338': 13022.77, '7348': 1010, '7490': 26536.37 } }] });
    expect(r.rows.filter((x) => x.kind === 'tpnd').map((x) => x.gl)).toEqual(['7338', '7347', '7430']);
    expect(row(r, 'tpnd:7338').about).toBe('Crystal Clear concrete');
    expect(row(r, 'tpnd:7338').hist).toEqual([6278, 13022.77]);
    expect(row(r, 'own:0').todo).toMatch(/GL/);
    expect(r.rows.filter((x) => x.kind === 'history').map((x) => x.gl)).toEqual(['7348', '7490']);
    expect(r.totals.plaza).toBeCloseTo(r.totals.tpnd + r.totals.tpndc, 2);
    expect(r.totals.open).toBe(1);
    expect(r.histLabels.map((h) => h.label)).toEqual(['TPND T12', 'TPNDC T12']);
  });
});

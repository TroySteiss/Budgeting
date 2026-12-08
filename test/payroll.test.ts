/* Pay-rates domain + staffing-report parser. ALL DATA HERE IS SYNTHETIC —
   never paste real roster rows or rates into fixtures (org data policy). */
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  seatMonthly, raisedMonthCount, annualWagesByGl, monthlyWagesByGl, raisePhase, RAISE_PHASE, maskPeople, hiddenAggregates,
  positionGl, isRmPosition, isSalariedPosition, normalizePayBasis, normalizeRmCorporateShare,
  marginalBurdenPct, homeRegionsOf, newRate, adjustedPct,
  sameName, applyStaffingDetail, applyPayrollSplits, PAYROLL_SPLITS, type StaffingPerson,
} from '../shared/payroll.js';
import { parseStaffingReport, parsePayrollDetail, detectUploadKind } from '../src/importers.js';
import { buildRaiseWorkbook, parseRaiseImport, parseRaiseImportDetailed, type RaiseExportRow } from '../src/payroll-xlsx.js';

const person = (over: Partial<StaffingPerson>): StaffingPerson => ({
  key: 'x1', name: 'A. Example', position: 'Maintenance Tech I', payMethod: 'Hourly',
  payRate: 20, monthlyBenefits: 450, startDate: '2021-05-01', status: 'FULL', oldPay: null,
  allocations: [{ code: 'spnd', pct: 1 }], rm: false, ...over,
});

describe('pay math', () => {
  it('seatMonthly: hourly 2080hrs/yr, salary /12, × allocation', () => {
    expect(seatMonthly('Hourly', 20, 1)).toBeCloseTo((20 * 2080) / 12, 2);
    expect(seatMonthly('Salary', 60000, 1)).toBe(5000);
    expect(seatMonthly('Salary', 60000, 0.5)).toBe(2500);
  });
  it('raisedMonthCount: proration from the effective month', () => {
    expect(raisedMonthCount('2027-01', 2027)).toBe(12);
    expect(raisedMonthCount('2027-04', 2027)).toBe(9);
    expect(raisedMonthCount('2027-12', 2027)).toBe(1);
    expect(raisedMonthCount('2026-07', 2027)).toBe(12);  // took effect last year
    expect(raisedMonthCount('2028-01', 2027)).toBe(0);   // not yet
    expect(raisedMonthCount('garbage', 2027)).toBe(12);  // unparseable = fully live
  });
  it('newRate / adjustedPct: hourly raises land on the nearest 25¢ (Troy 2026-11-02)', () => {
    expect(newRate('Hourly', 18, 3)).toBe(18.5);        // 18.54 → 18.50
    expect(newRate('Hourly', 20, 3)).toBe(20.5);        // 20.60 → 20.50
    expect(newRate('Hourly', 22, 3)).toBe(22.75)        // 22.66 → 22.75
    expect(newRate('Hourly', 24, 0)).toBe(24);          // no raise, no drift
    expect(newRate('Salary', 61000, 3)).toBe(62830);    // salaries keep the exact %
    expect(adjustedPct('Hourly', 20, 3)).toBeCloseTo(0.025, 6);   // 20 → 20.50 pays 2.50%
    expect(adjustedPct('Salary', 61000, 3)).toBeCloseTo(0.03, 6);
  });
  it('annualWagesByGl: GL mapping + proration + allocation share + 25¢ rounding', () => {
    const people = [
      person({ key: 'a', position: 'Leasing Consultant', payMethod: 'Hourly', payRate: 18 }),        // 6402
      person({ key: 'b', position: 'Maintenance Tech I', payMethod: 'Hourly', payRate: 20 }),        // 6404
      person({ key: 'c', position: 'Maint Rover I', payMethod: 'Hourly', payRate: 24, allocations: [{ code: 'spnd', pct: 0.4 }, { code: 'wynd', pct: 0.6 }] }), // 6407
    ];
    // 4% raises in the 2027 cycle: January old rate, February half the increase, March-December
    // the new rate (MROUNDed) — whatever month the cycle is labelled with
    const { wages } = annualWagesByGl(people, 'spnd', { a: 4, b: 4, c: 4 }, '2027-04', 2027);
    const annual = (rate: number, alloc: number) => {
      const cur = seatMonthly('Hourly', rate, alloc);
      const nxt = seatMonthly('Hourly', newRate('Hourly', rate, 4), alloc);
      return cur + (cur + nxt) / 2 + nxt * 10;
    };
    expect(wages['6402']).toBeCloseTo(annual(18, 1), 1);
    // the rover books to 6407 MAINT. ROVER GROSS WAGES (Troy 2026-12-02), on its own 40% share
    expect(wages['6404']).toBeCloseTo(annual(20, 1), 1);
    expect(wages['6407']).toBeCloseTo(annual(24, 0.4), 1);
    // nothing lands in 6405 (landscaping is contracted work, not payroll)
    expect(wages['6405']).toBeUndefined();
    // no raise entry = 0%
    const flat = annualWagesByGl(people, 'spnd', {}, '2027-04', 2027).wages;
    expect(flat['6404']).toBeCloseTo(seatMonthly('Hourly', 20, 1) * 12, 1);
    expect(flat['6407']).toBeCloseTo(seatMonthly('Hourly', 24, 0.4) * 12, 1);
  });
  it('rovers book to 6407 whatever GL the detail report booked them to; the split and the total are unchanged', () => {
    // a support-staff "Maintenance Rover" split 50/30/20, one booked to 6404 by the detail report, one with no booked GL
    const alloc = [{ code: 'clnd', pct: 0.5 }, { code: 'spnd', pct: 0.3 }, { code: 'wynd', pct: 0.2 }];
    const people = [
      person({ key: 'r1', position: 'Maintenance Rover', payRate: 25, gl: '6404', allocations: alloc.map((a) => ({ ...a })) } as any),
      person({ key: 'r2', position: 'Regional Maint Rover', payRate: 22, allocations: alloc.map((a) => ({ ...a })) }),
      person({ key: 't', position: 'Maintenance Tech I', payRate: 20, gl: '6404', allocations: [{ code: 'clnd', pct: 1 }] } as any),
    ];
    expect(people[1].rm).toBe(false);
    for (const { code, pct } of alloc) {
      const { wages } = annualWagesByGl(people, code, {}, '2027-01', 2027);
      expect(wages['6407']).toBeCloseTo((seatMonthly('Hourly', 25, pct) + seatMonthly('Hourly', 22, pct)) * 12, 1);
      expect(wages['6402']).toBeUndefined();
      expect(wages['6404'] || 0).toBeCloseTo(code === 'clnd' ? seatMonthly('Hourly', 20, 1) * 12 : 0, 1);
      const m = monthlyWagesByGl(people, code, {}, '2027-01', 2027);
      expect(m['6407'].reduce((x, y) => x + y, 0)).toBeCloseTo(wages['6407'], 1);
    }
    // the RM 70% rescale leaves a regional maint rover's split alone
    expect(normalizeRmCorporateShare(people)).toBe(0);
    expect(people[1].allocations.map((a) => a.pct)).toEqual([0.5, 0.3, 0.2]);
  });
  it('raises ALWAYS phase in the same way: January old rate, February half the increase, March on in full', () => {
    const people = [
      person({ key: 'a', position: 'Leasing Consultant', payMethod: 'Hourly', payRate: 18 }),
      person({ key: 'b', position: 'Maintenance Tech I', payMethod: 'Hourly', payRate: 20 }),
    ];
    const raises = { a: 4, b: 4 };
    const cur = seatMonthly('Hourly', 18, 1), nxt = seatMonthly('Hourly', newRate('Hourly', 18, 4), 1);
    expect(nxt).toBeGreaterThan(cur);
    // the month on the cycle does not matter — only its year
    for (const eff of ['2027-01', '2027-04', '2027-11']) {
      const m = monthlyWagesByGl(people, 'spnd', raises, eff, 2027);
      expect(m['6402'][0]).toBeCloseTo(cur, 2);                                          // Jan: old rate
      expect(m['6402'][1]).toBeCloseTo((cur + nxt) / 2, 2);                              // Feb: half the increase
      expect(m['6402'].slice(2).every((v) => Math.abs(v - nxt) < 0.01)).toBe(true);      // Mar-Dec: in full
      const { wages } = annualWagesByGl(people, 'spnd', raises, eff, 2027);
      for (const gl of ['6402', '6404']) expect(m[gl].reduce((x, y) => x + y, 0)).toBeCloseTo(wages[gl], 1);
    }
    expect(raisePhase('2027-01', 2027)).toEqual(RAISE_PHASE);
    // a later year carries the raise all twelve months; an earlier year not at all
    expect(new Set(monthlyWagesByGl(people, 'spnd', raises, '2027-01', 2028)['6402']).size).toBe(1);
    expect(monthlyWagesByGl(people, 'spnd', raises, '2027-01', 2028)['6402'][0]).toBeCloseTo(nxt, 2);
    expect(monthlyWagesByGl(people, 'spnd', raises, '2028-01', 2027)['6402'][11]).toBeCloseTo(cur, 2);
  });
  it('positionGl: office → 6402, maintenance → 6404, rovers → 6407', () => {
    expect(positionGl('Regional Property Mgr I').gl).toBe('6402');
    expect(positionGl('Bookkeeper').gl).toBe('6402');
    expect(positionGl('Maint Rover I').gl).toBe('6407');
    expect(positionGl('Maintenance Rover').gl).toBe('6407');
    expect(positionGl('Regional Maint Rover').gl).toBe('6407');
    expect(isRmPosition('Regional Maint Rover')).toBe(false);
    expect(positionGl('Roving Leasing Consultant').gl).toBe('6402');
    expect(positionGl('Housekeeper').gl).toBe('6404');
    expect(isRmPosition('Regional Property Mgr I')).toBe(true);
    expect(isRmPosition('Property Manager II')).toBe(false);
    expect(positionGl('Underwater Basket Weaver').mapped).toBe(false);
    // 2027 payroll workbook titles (abbreviated): office roles, one of them regional-level
    expect(positionGl('Dual Site Property Mgr')).toEqual({ gl: '6402', mapped: true });
    expect(positionGl('Roving Asst Prop Mgr')).toEqual({ gl: '6402', mapped: true });
    expect(positionGl('Asst Reg Property Mgr II')).toEqual({ gl: '6402', mapped: true });
    expect(isRmPosition('Asst Reg Property Mgr II')).toBe(true);
    expect(isRmPosition('Registered Maint Tech')).toBe(false);
    expect(isSalariedPosition('Dual Site Property Mgr')).toBe(true);
    expect(isSalariedPosition('Roving Asst Prop Mgr')).toBe(false);
    expect(positionGl('Maint Rover II').gl).toBe('6407');
    expect(marginalBurdenPct('Leasing Consultant')).toBeLessThan(marginalBurdenPct('Maintenance Tech I'));
  });
});

describe('salaried-vs-hourly by TITLE (all PMs are Salary — Troy 2026-11-02 final)', () => {
  it('Regionals / PMs (Property, Area, Dual-Site) / LMS salaried; assistants and site staff hourly', () => {
    for (const t of ['Regional Property Mgr I', 'Property Manager II', 'Area Property Manager', 'Dual Site Property Mgr', 'LMS', 'PM', 'Leasing Marketing Spc II']) {
      expect(isSalariedPosition(t), t).toBe(true);
    }
    for (const t of ['Asst Property Manager', 'APM', 'Leasing Consultant Agent', 'Maintenance Supervisor I', 'Maintenance Tech II', 'Housekeeper', 'Maint Rover I', 'Bookkeeper']) {
      expect(isSalariedPosition(t), t).toBe(false);
    }
  });
  it('normalizeRmCorporateShare: MI carries 30% of every RM — property allocations rescale to 70%', () => {
    const people = [
      person({ key: 'rm1', position: 'Regional Property Mgr I', payMethod: 'Salary', payRate: 92000, rm: true, allocations: [{ code: 'cwnd', pct: 0.5 }, { code: 'drnd', pct: 0.5 }] }),
      person({ key: 'rm2', position: 'Regional Property Mgr I', payMethod: 'Salary', payRate: 90000, rm: true, allocations: [{ code: 'clnd', pct: 0.42 }, { code: 'wynd', pct: 0.28 }] }),
      person({ key: 'tech', position: 'Maintenance Tech I', allocations: [{ code: 'cwnd', pct: 1 }] }),
    ];
    expect(normalizeRmCorporateShare(people)).toBe(1);   // rm2 is at 70% already
    // rm1's full split rescales to 70% keeping the 50/50 mix
    expect(people[0].allocations).toEqual([{ code: 'cwnd', pct: 0.35 }, { code: 'drnd', pct: 0.35 }]);
    // rm2 was at 70% already — the 0.42/0.28 mix is kept exactly
    expect(people[1].allocations[0].pct).toBeCloseTo(0.42, 4);
    // non-RMs are untouched
    expect(people[2].allocations[0].pct).toBe(1);
    expect(normalizeRmCorporateShare(people)).toBe(0);   // idempotent
  });
  it('normalizePayBasis fixes an ALREADY-LOADED snapshot on read — no re-upload', () => {
    const people = [
      person({ key: 'pm', position: 'PM', payMethod: 'Hourly', payRate: 25 }),            // mislabeled hourly PM
      person({ key: 'hk', position: 'Housekeeper', payMethod: 'Salary', payRate: 41600 }), // mislabeled salaried housekeeper
      person({ key: 'ok', position: 'Leasing', payMethod: 'Hourly', payRate: 18 }),        // already right
    ];
    expect(normalizePayBasis(people)).toBe(2);
    expect(people[0].payMethod).toBe('Salary');
    expect(people[0].payRate).toBe(25 * 2080);
    expect(people[1].payMethod).toBe('Hourly');
    expect(people[1].payRate).toBe(20);
    expect(people[2].payRate).toBe(18);
    expect(normalizePayBasis(people)).toBe(0);   // idempotent
  });
  it('sameName tolerates middle names and short forms', () => {
    expect(sameName('Don Butterfield', 'Donald Butterfield')).toBe(true);
    expect(sameName('Sierra Brossart', 'Sierra Dawn Brossart')).toBe(true);
    expect(sameName('Mike McMorris', 'Mike McMorris')).toBe(true);
    expect(sameName('Travis Washburn(Notice)', 'Travis Washburn')).toBe(true);
    expect(sameName('Jane Smith', 'John Smith')).toBe(false);
  });
  it('applyStaffingDetail: canonical title, booked-to GL; the TITLE decides flips; salary = latest check × 26', () => {
    const people = [
      person({ key: 'pm', name: 'Haylee Otto', position: 'PM', payMethod: 'Hourly', payRate: 30 }),
      person({ key: 'pm2', name: 'Robert Robison', position: 'PM', payMethod: 'Salary', payRate: 52000 }),
      person({ key: 'tech', name: 'Don Butterfield', position: 'Tech', payMethod: 'Hourly', payRate: 24 }),
    ];
    const r = applyStaffingDetail(people, [
      { name: 'Haylee Otto', title: 'Area Property Manager', gl: '6402', lastGross: 2600 },
      { name: 'Donald Butterfield', title: 'Maintenance Tech II', gl: '6404', lastGross: 1944.2 },
    ]);
    expect(r.matched).toBe(2);
    expect(people[0].payMethod).toBe('Salary');   // PM title ⇒ salaried
    expect(people[0].payRate).toBe(2600 * 26);    // the LATEST check × 26, not the stale workbook annual
    expect(people[0].position).toBe('Area Property Manager');
    expect(people[0].gl).toBe('6402');
    expect(people[1].payMethod).toBe('Salary');   // unmatched — untouched
    expect(people[2].payMethod).toBe('Hourly');   // Tech stays hourly
    // a demotion-to-hourly case: salaried in the workbook, non-salaried title
    const hk = [person({ key: 'x', name: 'Pat Case', position: 'PM', payMethod: 'Salary', payRate: 52000 })];
    applyStaffingDetail(hk, [{ name: 'Pat Case', title: 'Leasing Consultant Agent', gl: '6402', lastGross: 1500 }]);
    expect(hk[0].payMethod).toBe('Hourly');
    expect(hk[0].payRate).toBe(25);   // 52000 / 2080
    // a promoted salaried person: salary refreshes to the new check level
    const promo = [person({ key: 'y', name: 'Ana Teague', position: 'PM', payMethod: 'Salary', payRate: 59800 })];
    applyStaffingDetail(promo, [{ name: 'Ana Teague', title: 'Property Manager II', gl: '6402', lastGross: 2600 }]);
    expect(promo[0].payRate).toBe(67600);   // 2600 × 26
  });
  it('parsePayrollDetail: one row per person, last check summed across property slices', () => {
    const aoa = [
      ['Payroll Reports pulled via MIMG.us On 10/30/2026'],
      [],
      [],
      ['Yardi Code', 'Property Name', 'Prism Id', 'Employee Name', 'Job Title', 'Booked To GL', 'Check Date', 'Gross Wages', 'Overtime'],
      // each check is SPLIT across properties — the person's true gross per
      // check is the sum of the property slices at one date (1500 + 1000)
      ['CWND', 'Cottonwood', 101, 'Haylee Otto', 'Property Manager I', 6402, 45000, 1500, 0],
      ['RRND', 'River Ridge', 101, 'Haylee Otto', 'Property Manager I', 6402, 45000, 1000, 0],
      ['CWND', 'Cottonwood', 101, 'Haylee Otto', 'Area Property Manager', 6402, 45014, 1500, 0],
      ['RRND', 'River Ridge', 101, 'Haylee Otto', 'Area Property Manager', 6402, 45014, 1000, 0],
      ['CWND', 'Cottonwood', 101, 'Haylee Otto', 'Area Property Manager', 6402, 45028, 1500, 0],
      ['RRND', 'River Ridge', 101, 'Haylee Otto', 'Area Property Manager', 6402, 45028, 1000, 0],
      ['CWND', 'Cottonwood', 102, 'Don Butterfield', 'Maintenance Tech II', 6404, 45000, 1890.4, 120.5],
      ['CWND', 'Cottonwood', 102, 'Don Butterfield', 'Maintenance Tech II', 6404, 45014, 2010.9, 0],
      ['CWND', 'Cottonwood', 102, 'Don Butterfield', 'Maintenance Tech II', 6404, 45028, 1944.2, 0],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Report');
    const d = parsePayrollDetail(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    expect(d).toHaveLength(2);
    const haylee = d.find((x) => x.name === 'Haylee Otto')!;
    expect(haylee.title).toBe('Area Property Manager');
    expect(haylee.lastGross).toBe(2500);   // 1500 + 1000 across property slices at the latest date
    const don = d.find((x) => x.name === 'Don Butterfield')!;
    expect(don.gl).toBe('6404');
    expect(don.lastGross).toBe(1944.2);
  });
});

describe('home regions (one person, one region)', () => {
  const REGION: Record<string, string> = { clnd: 'Minot', spnd: 'Minot', wynd: 'Minot', bcnd: 'Williston', ecnd: 'Williston', cwnd: 'Bismarck' };
  const regionOf = (c: string) => REGION[c] || null;
  it('a sectioned person follows their SECTION’s region, even when their own split leans elsewhere', () => {
    const people = [
      // the LMS: personally weighted to Williston, but their section is Minot staff
      person({ key: 'lms', position: 'LMS', group: 'Minot Support Staff', allocations: [{ code: 'bcnd', pct: 0.3 }, { code: 'ecnd', pct: 0.25 }, { code: 'clnd', pct: 0.2 }, { code: 'spnd', pct: 0.15 }, { code: 'cwnd', pct: 0.1 }] }),
      // the section's other members anchor the group's vote in Minot
      person({ key: 'm1', group: 'Minot Support Staff', allocations: [{ code: 'clnd', pct: 0.6 }, { code: 'wynd', pct: 0.4 }] }),
      person({ key: 'm2', group: 'Minot Support Staff', allocations: [{ code: 'spnd', pct: 1 }] }),
      person({ key: 'm3', group: 'Minot Support Staff', allocations: [{ code: 'wynd', pct: 1 }] }),
      // no section → personal allocations decide
      person({ key: 'solo', group: null, allocations: [{ code: 'bcnd', pct: 0.7 }, { code: 'cwnd', pct: 0.3 }] }),
    ];
    const homes = homeRegionsOf(people, regionOf);
    expect(homes.get('lms')).toBe('Minot');
    expect(homes.get('m2')).toBe('Minot');
    expect(homes.get('solo')).toBe('Williston');
  });
});

describe('RM masking', () => {
  const roster = [
    person({ key: 'pm', position: 'Property Manager I', payMethod: 'Salary', payRate: 60000 }),
    person({ key: 'rm', name: 'R. Regional', position: 'Regional Property Mgr I', payMethod: 'Salary', payRate: 90000, rm: true, allocations: [{ code: 'spnd', pct: 0.1 }, { code: 'wynd', pct: 0.1 }] }),
  ];
  it('maskPeople strips every pay figure off RM seats for non-allowlisted viewers', () => {
    const masked = maskPeople(roster, false);
    const rm = masked.find((p) => p.key === 'rm')!;
    expect(rm.payHidden).toBe(true);
    expect(rm.payRate).toBe(0);
    expect(rm.monthlyBenefits).toBe(0);
    expect(rm.name).toBe('R. Regional');            // the row itself stays
    expect(masked.find((p) => p.key === 'pm')!.payRate).toBe(60000);
    expect(maskPeople(roster, true).find((p) => p.key === 'rm')!.payRate).toBe(90000);
  });
  it('hiddenAggregates reconcile masked totals per property', () => {
    const agg = hiddenAggregates(roster, { rm: 5 }, ['spnd', 'wynd']);
    expect(agg.spnd.curMo).toBeCloseTo(seatMonthly('Salary', 90000, 0.1), 2);
    expect(agg.spnd.newMo).toBeCloseTo(seatMonthly('Salary', 90000 * 1.05, 0.1), 2);
    expect(agg.wynd.curMo).toBe(agg.spnd.curMo);
  });
});

describe('excel round trip (synthetic)', () => {
  const row = (over: Partial<RaiseExportRow>): RaiseExportRow => ({
    key: 'k1', name: 'A. Example', position: 'Maintenance Tech I', region: 'Bismarck ND', groupLabel: 'Bismarck 4', primCode: 'cwnd', primPct: 1,
    splitNote: '', payMethod: 'Hourly', payRate: 20, regionMoCur: 3466.67, raisePct: 3,
    by: 'TS', at: '2026-10-30', rm: false, ...over,
  });
  it('export → import returns every unmasked row with its raise % (Combined refs the RM sheet)', async () => {
    const buf = await buildRaiseWorkbook({
      cycleLabel: 'FY27 raises', effective: '2027-01',
      title: 'FY27 raises — All regions', exportedBy: 'Troy Steiss',
      sheets: [{ name: 'Gail', regions: ['Bismarck ND', 'Jamestown ND'] }],
      rows: [
        row({ key: 'k1', raisePct: 3 }),
        row({ key: 'k2', name: 'B. Sample', position: 'Leasing', primCode: 'lhnd', raisePct: 4.5, splitNote: 'also CWND 40%' }),
        row({ key: 'k3', name: 'C. East', position: 'Tech', region: 'Jamestown ND', groupLabel: 'Jamestown 2', primCode: 'drnd', raisePct: 2 }),
        row({ key: 'rm1', name: 'R. Masked', position: 'Regional', payRate: null, regionMoCur: null, rm: true, raisePct: 0 }),
      ],
      hiddenByRegion: { 'Bismarck ND': { curMo: 900, newMo: 927 } },
      combined: true,
      allocations: [
        { key: 'k1', name: 'A. Example', position: 'Maintenance Tech I', payMethod: 'Hourly', payRate: 20, monthlyBenefits: 400, status: 'FULL', startDate: '2021-01-01', code: 'cwnd', pct: 1 },
      ],
    });
    const wb = XLSX.read(buf, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['Combined', 'Gail', 'Raw Data']);
    const pairs = parseRaiseImport(buf);
    const byKey = Object.fromEntries(pairs.map((p) => [p.key, p.pct]));
    expect(byKey.k1).toBe(3);
    expect(byKey.k2).toBe(4.5);
    expect(byKey.k3).toBe(2);
    expect('rm1' in byKey).toBe(false);   // masked row exports no editable raise value... unless typed in
    // the typed value on an RM sheet beats the Combined formula's cached copy
    const gail = wb.Sheets['Gail'];
    const range = XLSX.utils.decode_range(gail['!ref']!);
    for (let r = range.s.r; r <= range.e.r; r++) {
      const kc = gail[XLSX.utils.encode_cell({ r, c: 0 })];
      if (kc && kc.v === 'k1') { gail[XLSX.utils.encode_cell({ r, c: 9 })] = { t: 'n', v: 5.5 }; break; }
    }
    const edited = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const byKey2 = Object.fromEntries(parseRaiseImport(edited).map((p) => [p.key, p.pct]));
    expect(byKey2.k1).toBe(5.5);
  });
  it('rejects a workbook without Key/Raise % columns', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Amount'], ['x', 1]]), 'Sheet1');
    expect(() => parseRaiseImport(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer)).toThrow(/Key/);
  });
});

describe('raise import: zeros are "not filled in"; a typed New rate is read as a raise (2026-11-10, synthetic)', () => {
  // one RM sheet the way the export lays it out: Key | Employee | Type | Current rate | Raise % | New rate
  const sheet = (rows: { key: string; type: string; cur: number; pct?: number | null; newTyped?: number; pctFormula?: number }[]) => {
    const ws = XLSX.utils.aoa_to_sheet([['Key', 'Employee', 'Type', 'Current rate', 'Raise %', 'New rate'], ...rows.map((r) => [r.key, 'Synthetic Person', r.type, r.cur, r.pct ?? 0, null])]);
    rows.forEach((r, i) => {
      const row = i + 1;
      // New rate is a formula in the export; a manager who types over it leaves a plain number
      ws[XLSX.utils.encode_cell({ r: row, c: 5 })] = r.newTyped != null ? { t: 'n', v: r.newTyped } : { t: 'n', v: r.cur * (1 + (r.pct || 0) / 100), f: `D${row + 1}*(1+E${row + 1}/100)` };
      if (r.pctFormula != null) ws[XLSX.utils.encode_cell({ r: row, c: 4 })] = { t: 'n', v: r.pctFormula, f: `'Other'!E${row + 1}` };
    });
    return ws;
  };
  const book = (sheets: Record<string, XLSX.WorkSheet>) => { const wb = XLSX.utils.book_new(); for (const [n, ws] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, ws, n); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };

  it('a 0 in the file is left alone, so one manager\'s file cannot wipe another manager\'s people', () => {
    // the file "Gail" sent back: her own people filled, everyone else still at the exported 0
    const gailsFile = book({ Gail: sheet([{ key: 'g1', type: 'Hourly', cur: 20, pct: 3 }, { key: 'g2', type: 'Hourly', cur: 22, pct: 0 }]), Holly: sheet([{ key: 'h1', type: 'Hourly', cur: 18, pct: 0 }]) });
    const d = parseRaiseImportDetailed(gailsFile);
    expect(d.pairs).toEqual([{ key: 'g1', pct: 3 }]);
    expect(d.zeroSkipped).toBe(2);                                    // g2 and h1: not touched by an import
    expect(d.fromNewRate).toBe(0);
  });
  it('a New rate typed over its formula becomes raise % = new / current - 1; a typed Raise % still wins', () => {
    const f = book({ Holly: sheet([
      { key: 'h1', type: 'Hourly', cur: 20, pct: 0, newTyped: 20.6 },      // 3%
      { key: 'h2', type: 'Salary', cur: 60000, pct: 0, newTyped: 62400 },  // 4%
      { key: 'h3', type: 'Hourly', cur: 20, pct: 2, newTyped: 25 },        // both typed: the Raise % wins
      { key: 'h4', type: 'Hourly', cur: 20, pct: 0, newTyped: 20 },        // typed the same rate: no raise
      { key: 'h5', type: 'Hourly', cur: 20, pct: 0 },                      // untouched
    ]) });
    const d = parseRaiseImportDetailed(f);
    const by = Object.fromEntries(d.pairs.map((x) => [x.key, x.pct]));
    expect(by.h1).toBeCloseTo(3, 4);
    expect(by.h2).toBeCloseTo(4, 4);
    expect(by.h3).toBe(2);
    expect('h4' in by).toBe(false);
    expect('h5' in by).toBe(false);
    expect(d.fromNewRate).toBe(2);
    expect(d.zeroSkipped).toBe(2);
    // the hourly rate typed off the quarter lands on the nearest 25 cents when the raise is used
    expect(newRate('Hourly', 20, by.h1)).toBe(20.5);
  });
  it('a typed value on a manager sheet beats the Combined sheet\'s mirrored formula; a file of only zeros imports nothing without failing', () => {
    const f = book({ Combined: sheet([{ key: 'k1', type: 'Hourly', cur: 20, pctFormula: 3 }]), Gail: sheet([{ key: 'k1', type: 'Hourly', cur: 20, pct: 4.5 }]) });
    expect(parseRaiseImportDetailed(f).pairs).toEqual([{ key: 'k1', pct: 4.5 }]);
    const empty = book({ Gail: sheet([{ key: 'k1', type: 'Hourly', cur: 20, pct: 0 }]) });
    expect(parseRaiseImportDetailed(empty)).toMatchObject({ pairs: [], zeroSkipped: 1, fromNewRate: 0 });
  });
});

describe('staffing report parser (synthetic workbook)', () => {
  function syntheticWorkbook(): Buffer {
    const roster = [
      ['PrismID', 'EmployeeNumber', 'EmployeeName', 'DivisionCode', 'EmployerStartDate', 'PositionDescription', 'JobTitle', 'PayMethod', 'PayRate', 'MonthlyBenefits', 'PropertyCode', 'PropertyIfUnallocated', 'Employee Status', 'OldPay'],
      [101, 'E1', 'Alex Sample', 'SPND', 44197, 9001, 'Leasing Consultant', 'Hourly', 18.5, 400, 'SPND', 'SPND', 'FULL', 17.5],
      [102, 'E2', 'Blake Demo', 'WYND', 44562, 9002, 'Maintenance Tech I', 'Hourly', 21, 0, 'WYND', 'WYND', 'FULL', null],
      [103, 'E3', 'Casey Fake', 'SPND', 43831, 9003, 'Maint Rover I', 'Hourly', 24, 350, 'SPND', 'Allocated', 'FULL', null],
      [104, 'E4', 'Drew Mock', 'ND', 42000, 9004, 'Regional Property Mgr I', 'Salary', 95000, 900, 'SPND', 'Allocated', 'FULL', null],
      [null, null, null, null, null, null, null, null, null, null, null, null, null, null],
    ];
    const alloc = [
      ['Prism ID', 'Employee Name', 'Position', 'Split', 'Department', 'Property Code'],
      [103, 'Casey Fake', 'Maint Rover I', 0.4, 'South Pointe', 'spnd'],
      [103, 'Casey Fake', 'Maint Rover I', 0.6, 'Wyatt', 'wynd'],
      [104, 'Drew Mock', 'Regional Property Mgr I', 0.5, 'South Pointe', 'spnd'],
      [104, 'Drew Mock', 'Regional Property Mgr I', 0.5, 'Wyatt', 'wynd'],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(roster), 'Dictionary of Employees');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(alloc), 'Allocated Employee Data');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }
  const buf = syntheticWorkbook();

  it('detects the kind', () => {
    expect(detectUploadKind(buf)).toBe('staffing');
  });
  it('parses the ND payroll Splits/Wages grid (the "Ongoing" workbook shape)', () => {
    const splits = [
      [null, 'Unit count', null, null, null, 341, 196, 276],
      [null, 'Jan - Dec 2026 Budgets'],
      [],
      [null, null, null, null, 'MIMG', 'CLND', 'SPND', 'WYND', 'Hourly', 'Annual', 'Check'],
      [null, 'Minot Support Staff', 'Regional', 'Robin Sample', 5000, 20000, 15000, 10000, 45, 50000, 0],
      [null, null, 'Leasing', 'Lee Demo', null, 37440, null, null, 18, 37440, 0],
      [null, null, 'Maintenance', 'Max Mock', null, null, 22880, 22880, 22, 45760, 0],
      [null, null, 'Count', 'Check row', null, 1, 1, 1],
    ];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(splits);
    // the workbook marks SALARIED people by deriving their hourly cell from a
    // typed salary (=salary/52/40) — Robin is salaried, the others are hourly
    ws['I5'] = { t: 'n', v: 24.04, f: '50000/52/40' };
    XLSX.utils.book_append_sheet(wb, ws, 'Splits');
    const p = parseStaffingReport(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    expect(p.people).toHaveLength(3);
    const robin = p.people.find((x) => x.name === 'Robin Sample')!;
    // workbook sections carry through: the tab and the export group by these
    expect(robin.group).toBe('Minot Support Staff');
    expect(p.people.find((x) => x.name === 'Max Mock')!.group).toBe('Minot Support Staff');
    expect((robin.ord ?? 99) < (p.people.find((x) => x.name === 'Max Mock')!.ord ?? 0)).toBe(true);
    expect(robin.rm).toBe(true);
    expect(robin.payMethod).toBe('Salary');
    expect(robin.payRate).toBe(50000);          // the typed salary, not the derived hourly
    const max = p.people.find((x) => x.name === 'Max Mock')!;
    expect(max.payMethod).toBe('Hourly');       // typed hourly cell stays hourly
    expect(max.payRate).toBe(22);
    // allocation %s = per-property $ share of the row total (MIMG included in the base)
    expect(robin.allocations).toEqual([{ code: 'clnd', pct: 0.4 }, { code: 'spnd', pct: 0.3 }, { code: 'wynd', pct: 0.2 }]);
    const lee = p.people.find((x) => x.name === 'Lee Demo')!;
    expect(lee.allocations).toEqual([{ code: 'clnd', pct: 1 }]);
    expect(p.people.some((x) => /check/i.test(x.name))).toBe(false);
    expect(p.label).toContain('Splits');
  });
  it('parses roster, splits, RM flag, dates, pay methods', () => {
    const p = parseStaffingReport(buf);
    expect(p.people).toHaveLength(4);
    const alex = p.people.find((x) => x.name === 'Alex Sample')!;
    expect(alex.key).toBe('101');
    expect(alex.position).toBe('Leasing Consultant');
    expect(alex.payMethod).toBe('Hourly');
    expect(alex.payRate).toBe(18.5);
    expect(alex.oldPay).toBe(17.5);
    expect(alex.allocations).toEqual([{ code: 'spnd', pct: 1 }]);
    expect(alex.startDate).toBe('2021-01-01');                     // excel serial 44197
    const casey = p.people.find((x) => x.name === 'Casey Fake')!;  // split via alloc sheet
    expect(casey.allocations).toEqual([{ code: 'spnd', pct: 0.4 }, { code: 'wynd', pct: 0.6 }]);
    const drew = p.people.find((x) => x.name === 'Drew Mock')!;
    expect(drew.rm).toBe(true);
    expect(drew.payMethod).toBe('Salary');
    expect(drew.allocations.map((a) => a.code).sort()).toEqual(['spnd', 'wynd']);
  });
});

describe('companion payroll splits (Troy 2026-11-30: TPND people ticked on the Payroll tab, 41.11% to TPNDC)', () => {
  const person = (key: string, allocations: { code: string; pct: number }[]): StaffingPerson => ({
    key, name: key, position: 'Maintenance Tech I', payMethod: 'Hourly', payRate: 20, monthlyBenefits: 0, startDate: null, status: 'FULL', oldPay: null, allocations, rm: false,
  });
  it('the TPND -> TPNDC split is 41.11%', () => {
    expect(PAYROLL_SPLITS).toContainEqual({ from: 'tpnd', to: 'tpndc', pct: 0.4111 });
  });
  it('only a ticked person moves: 41.11% of their TPND share goes to TPNDC, the total share unchanged', () => {
    const a = person('a', [{ code: 'clnd', pct: 0.83 }, { code: 'tpnd', pct: 0.17 }]);
    const b = person('b', [{ code: 'clnd', pct: 0.83 }, { code: 'tpnd', pct: 0.17 }]);
    applyPayrollSplits([a, b], [{ person_key: 'a', from_code: 'tpnd', to_code: 'tpndc', pct: 0.4111 }]);
    const pct = (p: StaffingPerson, c: string) => p.allocations.find((x) => x.code === c)?.pct;
    expect(pct(a, 'tpnd')).toBeCloseTo(0.17 * 0.5889, 6);
    expect(pct(a, 'tpndc')).toBeCloseTo(0.17 * 0.4111, 6);
    expect(pct(a, 'clnd')).toBe(0.83);
    expect(a.allocations.reduce((x, y) => x + y.pct, 0)).toBeCloseTo(1, 6);
    expect(a.split).toEqual({ from: 'tpnd', to: 'tpndc', pct: 0.4111 });
    expect(b.allocations).toEqual([{ code: 'clnd', pct: 0.83 }, { code: 'tpnd', pct: 0.17 }]);   // not ticked: untouched
  });
  /* Troy 2026-12-08: "It is moving all wages over, even though not all employees are booked from TPND to TPNDC". The
     staffing file's own TPNDC column is not a booking: TPND + TPNDC is one Plaza share, and only a tick moves part of it. */
  it('ticked with a staffing-file TPNDC share: 41.11% of the whole Plaza share sits at TPNDC; the wages follow', () => {
    const a = person('a', [{ code: 'tpnd', pct: 0.10 }, { code: 'tpndc', pct: 0.07 }]);
    applyPayrollSplits([a], [{ person_key: 'a', from_code: 'tpnd', to_code: 'tpndc', pct: 0.4111 }]);
    expect(a.allocations.find((x) => x.code === 'tpndc')!.pct).toBeCloseTo(0.17 * 0.4111, 6);
    expect(a.allocations.find((x) => x.code === 'tpnd')!.pct).toBeCloseTo(0.17 * 0.5889, 6);
    expect(a.allocations.reduce((x, y) => x + y.pct, 0)).toBeCloseTo(0.17, 6);
    const whole = annualWagesByGl([person('a', [{ code: 'tpnd', pct: 0.17 }])], 'tpnd', {}, '2027-01', 2027);
    const after = annualWagesByGl([a], 'tpndc', {}, '2027-01', 2027);
    const gl = Object.keys(whole.wages)[0];
    expect(after.wages[gl] / whole.wages[gl]).toBeCloseTo(0.4111, 3);
  });
  it('NOT ticked: the staffing-file TPNDC share goes back to TPND, nothing books to TPNDC, other sites untouched', () => {
    const b = person('b', [{ code: 'clnd', pct: 0.85 }, { code: 'tpnd', pct: 0.0676 }, { code: 'tpndc', pct: 0.0819 }]);
    const only = person('c', [{ code: 'tpndc', pct: 0.5 }, { code: 'clnd', pct: 0.5 }]);
    applyPayrollSplits([b, only], []);
    expect(b.allocations).toEqual([{ code: 'clnd', pct: 0.85 }, { code: 'tpnd', pct: 0.1495 }]);
    expect(b.folded).toEqual({ from: 'tpnd', to: 'tpndc', pct: 0.0819 });
    expect(b.split).toBeUndefined();
    expect(only.allocations).toEqual([{ code: 'clnd', pct: 0.5 }, { code: 'tpnd', pct: 0.5 }]);
    expect(annualWagesByGl([b, only], 'tpndc', {}, '2027-01', 2027).wages).toEqual({});
  });
  it('a ticked person and an un-ticked one: TPNDC gets only the ticked share; TPND + TPNDC keep the total', () => {
    const t = person('t', [{ code: 'tpnd', pct: 0.10 }, { code: 'tpndc', pct: 0.07 }]);
    const u = person('u', [{ code: 'tpnd', pct: 0.10 }, { code: 'tpndc', pct: 0.07 }]);
    applyPayrollSplits([t, u], [{ person_key: 't', from_code: 'tpnd', to_code: 'tpndc', pct: 0.4111 }]);
    const w = (c: string) => Object.values(annualWagesByGl([t, u], c, {}, '2027-01', 2027).wages).reduce((x, y) => x + y, 0);
    const all = Object.values(annualWagesByGl([person('x', [{ code: 'tpnd', pct: 0.34 }])], 'tpnd', {}, '2027-01', 2027).wages)[0];
    expect(w('tpndc') / all).toBeCloseTo(0.17 * 0.4111 / 0.34, 3);
    expect((w('tpnd') + w('tpndc')) / all).toBeCloseTo(1, 3);
  });
});

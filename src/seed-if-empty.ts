/* First-boot seed: the Monarch chart of accounts (from seed/coa.json, generated
   off the real Yardi upload CSV + FHND budget workbook) and the known ND
   portfolios/properties, per region (each region is its own schema, see db.ts).
   Idempotent — inserts only what is missing. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { query, inRegion, REGION_KEYS, type Region } from './db.js';

interface SeedAcct {
  code: string; name: string; kind: string; section: string; pcode: string | null;
  csv_order: number | null; display_order: number; curve: string | null;
}

type SeedPortfolio = { name: string; kind: string; props: [string, string, number, string][] };
const ND_PORTFOLIOS: SeedPortfolio[] = [
  { name: 'Bismarck 4', kind: 'subject', props: [
    ['cwnd', 'Cottonwood Apartments', 268, 'Bismarck ND'],
    ['lhnd', 'Legacy Heights', 119, 'Bismarck ND'],
    ['nrnd', 'North Ridge', 68, 'Bismarck ND'],
    ['rrnd', 'River Ridge', 146, 'Bismarck ND'],
  ] },
  { name: 'Jamestown 2', kind: 'subject', props: [
    ['drnd', 'Deer Ridge Apartments', 163, 'Jamestown ND'],
    ['mwnd', 'The Meadows', 84, 'Jamestown ND'],
  ] },
  { name: 'Minot', kind: 'comp', props: [
    ['clnd', 'CLND', 340, 'Minot ND'],
    ['spnd', 'SPND', 196, 'Minot ND'],
    ['tcnd', 'TCND', 104, 'Minot ND'],
    ['tpnd', 'TPND', 71, 'Minot ND'],
    ['tpndc', 'TPND Commercial', 0, 'Minot ND'],
    ['wynd', 'The Wyatt', 276, 'Minot ND'],
  ] },
  { name: 'Williston', kind: 'subject', props: [
    ['bcnd', 'Bison Crossing', 558, 'Williston ND'],
    ['ecnd', 'Elk Crossing', 360, 'Williston ND'],
    ['fhnd', 'Fair Hills', 350, 'Williston ND'],
    ['phnd', 'Plantation at Hunters Run', 202, 'Williston ND'],
  ] },
];

/* KC East (Troy 2026-11-11). Names and unit counts are placeholders until the
   first rent roll / template drop or an admin edit under Settings > Properties. */
const KC_PORTFOLIOS: SeedPortfolio[] = [
  { name: 'KC East', kind: 'subject', props: [
    ['agmo', 'AGMO', 0, 'KC East'],
    ['fpmo', 'FPMO', 0, 'KC East'],
    ['pwmo', 'PWMO', 0, 'KC East'],
    ['trmo', 'TRMO', 0, 'KC East'],
    ['wlmo', 'WLMO', 0, 'KC East'],
  ] },
];
/* Copeka (Troy 2026-12-08: "a new region toggle, just call it Copeka"). Like KC East: names and unit counts are
   placeholders until a rent roll / template drop or Settings > Properties fills them. VGCO added 2026-12-08
   (migration 023 adds it to a database already seeded). */
const COPEKA_PORTFOLIOS: SeedPortfolio[] = [
  { name: 'Copeka', kind: 'subject', props: ['ps', 'rw', 'bvks', 'ftks', 'myks', 'ccks', 'mpks', 'swks', 'vwks', 'vgco'].map((c): [string, string, number, string] => [c, c.toUpperCase(), 0, 'Copeka']) },
];
const PORTFOLIOS_BY_REGION: Record<Region, SeedPortfolio[]> = { nd: ND_PORTFOLIOS, kc: KC_PORTFOLIOS, copeka: COPEKA_PORTFOLIOS };

export async function seedIfEmpty(): Promise<void> {
  for (const r of REGION_KEYS) await inRegion(r, () => seedRegion(PORTFOLIOS_BY_REGION[r]));
}

async function seedRegion(PORTFOLIOS: SeedPortfolio[]): Promise<void> {
  const coaCount = (await query('select count(*)::int as n from gl_accounts')).rows[0].n;
  if (coaCount === 0) {
    const accts: SeedAcct[] = JSON.parse(readFileSync(join(process.cwd(), 'seed', 'coa.json'), 'utf8'));
    for (const a of accts) {
      await query(
        `insert into gl_accounts(code, name, kind, section, pcode, csv_order, display_order, curve)
         values($1,$2,$3,$4,$5,$6,$7,$8) on conflict (code) do nothing`,
        [a.code, a.name, a.kind, a.section, a.pcode, a.csv_order, a.display_order, a.curve]
      );
    }
    console.log(`seeded ${accts.length} GL accounts`);
  }
  const propCount = (await query('select count(*)::int as n from properties')).rows[0].n;
  if (propCount === 0) {
    for (const pf of PORTFOLIOS) {
      const pid = (await query(
        'insert into portfolios(name, kind) values($1,$2) on conflict (name) do update set kind=excluded.kind returning id',
        [pf.name, pf.kind]
      )).rows[0].id;
      for (const [code, name, units, market] of pf.props) {
        await query(
          `insert into properties(code, name, units, market, portfolio_id, role)
           values($1,$2,$3,$4,$5,$6) on conflict (code) do nothing`,
          [code, name, units, market, pid, pf.kind === 'comp' ? 'comp' : 'subject']
        );
      }
    }
    console.log('seeded portfolios & properties');
  }
}

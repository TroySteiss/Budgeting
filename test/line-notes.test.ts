import { describe, it, expect } from 'vitest';
import { parseNoteBreakdown, noteWithCheck, stripNoteCheck, combineNotes } from '../shared/domain.js';

const PASTE = `GL\tLine\tAmount\tWhat's in it
7324\tSP Doors/Windows\t$100,000\tElectronic locks (carried over, see note 3)
7385\tSP Common Area Upgrades\t$52,000\tSecond playground $20,000 · convert garage to gym $25,000 · dog park $7,000
7325\tSP General\t$5,000\tGeneral allowance ($5K minimum)
\tTotal\t$157,000`;

describe('parseNoteBreakdown', () => {
  it('a pasted Excel table: GL, name, amount, note; header and Total skipped', () => {
    const { rows, skipped } = parseNoteBreakdown(PASTE);
    expect(rows).toEqual([
      { property: '', gl: '7324', name: 'SP Doors/Windows', amount: 100000, note: 'Electronic locks (carried over, see note 3)' },
      { property: '', gl: '7385', name: 'SP Common Area Upgrades', amount: 52000, note: 'Second playground $20,000 · convert garage to gym $25,000 · dog park $7,000' },
      { property: '', gl: '7325', name: 'SP General', amount: 5000, note: 'General allowance ($5K minimum)' },
    ]);
    expect(skipped.length).toBe(2);
  });
  it('a markdown table', () => {
    const { rows } = parseNoteBreakdown('| GL | Line | Amount | What |\n|---|---|---|---|\n| 7341 | SP Wood Replacement | $50,000 | Patio deck replacements |');
    expect(rows).toEqual([{ property: '', gl: '7341', name: 'SP Wood Replacement', amount: 50000, note: 'Patio deck replacements' }]);
  });
  it('GL and a note only; GL with single spaces', () => {
    expect(parseNoteBreakdown('7430\tConcrete repairs').rows).toEqual([{ property: '', gl: '7430', name: '', amount: null, note: 'Concrete repairs' }]);
    expect(parseNoteBreakdown('7430 Concrete repairs').rows[0].note).toBe('Concrete repairs');
  });
  it('a row with only the account name is no note', () => {
    const r = parseNoteBreakdown('7325\tSP General\t$5,000', { '7325': 'SP GENERAL' });
    expect(r.rows).toEqual([]);
    expect(r.skipped.length).toBe(1);
  });
  it('a GL twice: notes joined, amounts added', () => {
    expect(parseNoteBreakdown('7385\t$20,000\tSecond playground\n7385\t$7,000\tDog park').rows)
      .toEqual([{ property: '', gl: '7385', name: '', amount: 27000, note: 'Second playground · Dog park' }]);
  });
});

describe('noteWithCheck', () => {
  it('adds "Line $X vs items $Y" only when they differ', () => {
    expect(noteWithCheck('Patio decks', 50000, 50000)).toBe('Patio decks');
    expect(noteWithCheck('Patio decks', 50000, null)).toBe('Patio decks');
    expect(noteWithCheck('Patio decks', 52000, 45000)).toBe('Patio decks · Line $52,000 vs items $45,000');
  });
  it('pasting again replaces the check instead of stacking it', () => {
    const once = noteWithCheck('Patio decks', 52000, 45000);
    expect(noteWithCheck(once, 52000, 50000)).toBe('Patio decks · Line $52,000 vs items $50,000');
    expect(stripNoteCheck(once)).toBe('Patio decks');
  });
});

describe('parseNoteBreakdown: the ND notes file (CSV, a property per row)', () => {
  const CSV = `property,gl,gl_name,amount_11_18,note
clnd,7324,SP Doors/Windows,0,"Not budgeted: Garage Door Locks or key pads ($21,000 ask) – excluded (locks budgeted only at BCND/ECND for now). (11/18/2026 SP review)"
clnd,7325,SP General,5000.0,"General / unplanned allowance $5,000 ($5K minimum at every site). (11/18/2026 SP review)"
tcnd,7345,SP Pool,24445.75,"Pool liner $24,446. (11/18/2026 SP review)"
ecnd,7385,SP Common Area Upgrades,52000.0,"Second Playground $20,000; Convert garage to gym $25,000; Dog park $7,000. (11/18/2026 SP review)"
`;
  it('reads quoted notes with commas, the property and the amount', () => {
    const { rows, skipped } = parseNoteBreakdown(CSV, { '7325': 'SP GENERAL' });
    expect(skipped).toEqual(['property, gl, gl_name, amount_11_18, note']);
    expect(rows).toEqual([
      { property: 'clnd', gl: '7324', name: 'SP Doors/Windows', amount: 0, note: 'Not budgeted: Garage Door Locks or key pads ($21,000 ask) – excluded (locks budgeted only at BCND/ECND for now). (11/18/2026 SP review)' },
      { property: 'clnd', gl: '7325', name: 'SP General', amount: 5000, note: 'General / unplanned allowance $5,000 ($5K minimum at every site). (11/18/2026 SP review)' },
      { property: 'tcnd', gl: '7345', name: 'SP Pool', amount: 24445.75, note: 'Pool liner $24,446. (11/18/2026 SP review)' },
      { property: 'ecnd', gl: '7385', name: 'SP Common Area Upgrades', amount: 52000, note: 'Second Playground $20,000; Convert garage to gym $25,000; Dog park $7,000. (11/18/2026 SP review)' },
    ]);
  });
  it('a note with commas typed with 2+ spaces is not taken for CSV', () => {
    expect(parseNoteBreakdown('7385  Second playground $20,000 · gym $25,000').rows)
      .toEqual([{ property: '', gl: '7385', name: '', amount: null, note: 'Second playground $20,000 · gym $25,000' }]);
  });
  it('the same GL at two properties stays two rows', () => {
    expect(parseNoteBreakdown('clnd\t7325\t5000\tAllowance\ntpnd\t7325\t5000\tAllowance').rows.length).toBe(2);
  });
});

describe('combineNotes', () => {
  it('the old note, then the new one, the new check last', () => {
    expect(combineNotes('outdoor pool furniture', 'Underground sweeper · Line $10,000 vs items $15,000'))
      .toBe('outdoor pool furniture · Underground sweeper · Line $10,000 vs items $15,000');
    expect(combineNotes('striping $8k', 'Asphalt minimum top-up $10K')).toBe('striping $8k · Asphalt minimum top-up $10K');
  });
  it('an old check is dropped; combining twice does not double the text', () => {
    const once = combineNotes('3 AC replacements · Line $1 vs items $2', 'Boiler allowance · Line $30,000 vs items $15,000');
    expect(once).toBe('3 AC replacements · Boiler allowance · Line $30,000 vs items $15,000');
    expect(combineNotes(once, 'Boiler allowance · Line $30,000 vs items $15,000')).toBe(once);
  });
  it('no old note: the new one', () => {
    expect(combineNotes('', 'Asphalt')).toBe('Asphalt');
  });
});

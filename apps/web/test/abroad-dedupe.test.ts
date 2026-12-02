import { describe, expect, it } from 'vitest';
import { dedupeMatches } from '@/services/abroad';

const side = (n: string) => ({ names: [n], cc: ['ISR'], won: false, msg: '' });
const m = (day: string, sets: number[][], time = '10:00') => ({ day, draw: 'BS16 - Boys Singles 16 Qualifying', stage: 'Qualification round of 32', court: '', time, a: side('Yonatan GROYSMAN'), b: { ...side('Vincent TOMETICH'), cc: ['AUT'] }, sets });

describe('the same pairing listed on several days', () => {
  it('keeps the first day that has the result', () => {
    const out = dedupeMatches([m('2026-11-26', []), m('2026-11-27', [[0, 6], [4, 6]]), m('2026-11-28', [[0, 6], [4, 6]])]);
    expect(out.map((x) => x.day)).toEqual(['2026-11-27']);
  });
  it('keeps the latest day while it is not played', () => {
    expect(dedupeMatches([m('2026-11-26', []), m('2026-11-27', [])]).map((x) => x.day)).toEqual(['2026-11-27']);
  });
  it('leaves different rounds and different pairings alone', () => {
    const other = { ...m('2026-11-27', []), stage: 'Qualification round of 16' };
    expect(dedupeMatches([m('2026-11-26', []), other])).toHaveLength(2);
  });
});

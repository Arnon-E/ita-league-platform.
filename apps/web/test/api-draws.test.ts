import { describe, expect, it } from 'vitest';
import { categoryFromApi } from '../scripts/loglig-sync/api-draws.mjs';

const side = (id: number, name: string) => ({ players: [{ id, name, club: null, country: null, seed: null }], seed: null, isBye: false, placeholder: null, from: null });
const tbd = { players: [], seed: null, isBye: false, placeholder: 'Winner', from: null };
const node = (id: number, roundCode: string, slot: number, p1: number | null, p2: number | null, a: unknown, b: unknown, statusCode: string, extra = {}) =>
  ({ id, roundCode, parentId1: p1, parentId2: p2, slot, sideA: a, sideB: b, score: null, winner: null, statusCode, ...extra });

describe('categoryFromApi (the public tournament API as a category document)', () => {
  // four players: semifinals (slots 0 and 1), then the final; the draw lists the nodes in a different order than the tree
  const detail = {
    groups: [],
    draw: [{ name: 'בנים 14', kind: 'main', nodes: [
      node(3, 'F', 0, 1, 2, tbd, tbd, 'scheduled'),
      node(2, 'SF', 1, null, null, side(3, 'גיל ג'), side(4, 'דן ד'), 'walkover', { winner: 'B' }),
      node(1, 'SF', 0, null, null, side(1, 'אבי א'), side(2, 'בני ב'), 'final', { winner: 'A', score: { sets: [[6, 3], [3, 6], [10, 7]], tiebreaks: [null, null, null], retired: false } }),
    ] }],
  };
  const played = [{ catId: 9, stage: 'ko', roundCode: 'SF', group: null, court: 'מגרש 2', day: '2026-12-05', time: '10:30', sideA: side(1, 'אבי א'), sideB: side(2, 'בני ב') }];
  const doc = categoryFromApi({ id: 9, name: 'בנים 14', type: 'singles' }, detail, played, [])!;

  it('lists the matches both players are known for, in tree order, with rounds counted from the first', () => {
    expect(doc.matches.map((m: { a: { name: string }; round: number }) => `${m.round}:${m.a.name}`)).toEqual(['1:אבי א', '1:גיל ג']); // the final waits for its players
    expect(doc).toMatchObject({ name: 'בנים 14', gender: 'MALE', age: 14, format: 'KNOCKOUT', source: '9' });
  });
  it('keeps the score (match tiebreak flagged), time, court and the winner Loglig names', () => {
    const [played1, walkover] = doc.matches;
    expect(played1).toMatchObject({ done: true, venue: 'מגרש 2', winner: 'a', sets: [{ a: 6, b: 3 }, { a: 3, b: 6 }, { a: 10, b: 7, superTb: true }] });
    expect(played1.start).toBe('2026-12-05T08:30:00.000Z');
    expect(walkover).toMatchObject({ done: true, walkover: true, winner: 'b', sets: [], unscheduled: true });
  });
  it('is null when nothing is on the draw yet', () => {
    expect(categoryFromApi({ id: 9, name: 'בנים 14', type: 'singles' }, { groups: [], draw: [] }, [], [])).toBeNull();
  });
});

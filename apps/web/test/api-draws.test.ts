import { describe, expect, it } from 'vitest';
import { applyDayList, bracketOf, cacheGet, cachePut, categoryFromApi, resultKind } from '../scripts/loglig-sync/api-draws.mjs';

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
  it('keeps a knockout match whose other side still waits for an earlier match: the player already has a next match, with its time', () => {
    const d = { groups: [], draw: [{ name: 'בנים 12', kind: 'main', nodes: [
      node(10, 'QF', 0, 1, 2, tbd, tbd, 'scheduled'),
      node(11, 'QF', 1, 3, 4, side(9, 'דניאל ארז'), tbd, 'scheduled'),
      node(1, 'R16', 0, null, null, side(1, 'א א'), side(2, 'ב ב'), 'scheduled'),
      node(2, 'R16', 1, null, null, side(3, 'ג ג'), side(4, 'ד ד'), 'scheduled'),
      node(3, 'R16', 2, null, null, side(5, 'ה ה'), side(9, 'דניאל ארז'), 'walkover', { winner: 'B' }),
      node(4, 'R16', 3, null, null, side(7, 'ז ז'), side(8, 'ח ח'), 'scheduled'),
    ] }] };
    const planned = [{ catId: 9, roundCode: 'QF', day: '2026-12-11', time: '11:15', court: { name: '' }, sideA: side(9, 'דניאל ארז'), sideB: tbd }];
    const k = categoryFromApi({ id: 9, name: 'בנים 12', type: 'singles' }, d, [], planned)!;
    const half = k.matches.find((m: { a: { name: string }; b: { name: string } }) => m.a.name === 'דניאל ארז' && m.b.name === '');
    expect(half).toMatchObject({ done: false, start: '2026-12-11T09:15:00.000Z' });
    expect(half.unscheduled).toBeUndefined();
    expect(k.matches.filter((m: { b: { name: string } }) => m.b.name === '')).toHaveLength(1); // a match with neither player known is still left out
  });
  it('is null when nothing is on the draw yet', () => {
    expect(categoryFromApi({ id: 9, name: 'בנים 14', type: 'singles' }, { groups: [], draw: [] }, [], [])).toBeNull();
  });
});

describe('doubles from the API', () => {
  const pair = (id: number, a: string, b: string) => ({ players: [{ id, name: a, club: null, country: null, seed: null }, { id: id + 1, name: b + ' ', club: null, country: null, seed: null }], seed: null, isBye: false, placeholder: null, from: null });
  const bye = { players: [], seed: null, isBye: true, placeholder: null, from: null };
  // semifinals at draw positions 1 and 0 (listed the other way round), the second one a pair against a bye
  const nodes = [
    node(3, 'F', 0, 1, 2, tbd, tbd, 'scheduled'),
    node(2, 'SF', 1, null, null, pair(1, 'אבי', 'בני'), bye, 'scheduled'),
    node(1, 'SF', 0, null, null, pair(10, 'גל', 'דן'), pair(20, 'הדר', 'ויקי'), 'final', { winner: 'B', score: { sets: [[6, 2], [6, 3]], tiebreaks: [null, null], retired: false } }),
    node(4, 'P34', 0, 1, 2, tbd, tbd, 'scheduled'),
  ];
  it('builds the bracket tree: leaves in draw order, the winner (or the pair that had a bye) on each node, third place marked', () => {
    expect(bracketOf([{ kind: 'main', nodes }])).toEqual({
      n: '', t: true, c: [
        { n: 'הדר / ויקי', c: [{ n: 'גל / דן', c: [] }, { n: 'הדר / ויקי', c: [] }] },
        { n: 'אבי / בני', c: [{ n: 'אבי / בני', c: [] }, { n: '', c: [] }] },
      ],
    });
  });
  it('makes a doubles category: pairs as "A / B", names trimmed', () => {
    const doc = categoryFromApi({ id: 5, name: 'בנים 10', type: 'doubles' }, { groups: [], draw: [{ name: 'x', kind: 'main', nodes }] }, [], [])!;
    expect(doc.matches[0].a.name).toBe('גל / דן');
    expect(doc.matches[0].b.name).toBe('הדר / ויקי');
    expect(doc.format).toBeUndefined();
    expect((doc as { bracket?: { t?: boolean } }).bracket?.t).toBe(true);
  });
});

describe('resultKind (how the API says a match ended)', () => {
  it('knows the usual statuses', () => {
    expect(resultKind({ statusCode: 'final', winner: 'A', score: { sets: [[6, 2], [6, 3]] } })).toBe('final');
    expect(resultKind({ statusCode: 'retired' })).toBe('retired');
    expect(resultKind({ statusCode: 'walkover' })).toBe('walkover');
    expect(resultKind({ statusCode: 'scheduled' })).toBeNull();
    expect(resultKind({ statusCode: 'final', winner: null, score: null })).toBeNull(); // marked done by Loglig with no score and no winner
  });
  it('takes a disqualification or a scratched match with a named winner as a retirement (score) or a walkover (no score)', () => {
    expect(resultKind({ statusCode: 'disqualified', winner: 'B', score: { sets: [[5, 7]] } })).toBe('retired');
    expect(resultKind({ statusCode: 'not_played', winner: 'A', score: null })).toBe('walkover');
  });
  it('records nothing for a scratched match with no winner', () => {
    expect(resultKind({ statusCode: 'not_played', winner: null, score: null })).toBeNull();
    expect(resultKind({ statusCode: 'disqualified', winner: null, score: null })).toBeNull();
  });
});

describe('group walkovers (the API names no winner there)', () => {
  const gm = (a: ReturnType<typeof side>, b: ReturnType<typeof side>, statusCode: string, score: unknown) => ({ catId: 7, stage: 'group', roundCode: 'GROUP', group: 'בית 1', day: '2026-12-05', time: '10:00', court: null, statusCode, sideA: a, sideB: b, score, winner: null });
  const A = side(1, 'אבי א'), B = side(2, 'בני ב'), C = side(3, 'גיל ג');
  const standing = (p: ReturnType<typeof side>, won: number) => ({ players: p.players, played: 2, won, lost: 2 - won });
  const detail = { draw: [], groups: [{ name: 'בית 1', standings: [standing(A, 2), standing(B, 1), standing(C, 0)] }] };
  const sets = { sets: [[6, 2], [6, 3]], tiebreaks: [null, null], retired: false };
  it('gives the walkover to the player whose table wins the played matches do not explain', () => {
    const doc = categoryFromApi({ id: 7, name: 'בנים 12', type: 'singles' }, detail, [gm(A, B, 'final', sets), gm(C, A, 'walkover', null), gm(B, C, 'walkover', null)], [])!;
    const byPair = (x: string, y: string) => doc.matches.find((m: { a: { name: string }; b: { name: string } }) => m.a.name === x && m.b.name === y);
    expect(byPair('גיל ג', 'אבי א')).toMatchObject({ walkover: true, winner: 'b' }); // Avi has two table wins, one explained by his played win
    expect(byPair('בני ב', 'גיל ג')).toMatchObject({ walkover: true, winner: 'a' });
  });
  it('leaves it undecided when the table cannot tell the two sides apart', () => {
    const flat = { draw: [], groups: [{ name: 'בית 1', standings: [standing(A, 1), standing(B, 1)] }] };
    const doc = categoryFromApi({ id: 7, name: 'בנים 12', type: 'singles' }, flat, [gm(A, B, 'walkover', null)], [])!;
    expect(doc.matches[0].winner).toBeUndefined();
  });
});

describe('the shared API cache', () => {
  it('gives back what another run stored while it is fresh, and nothing when it is too old or no age is asked', () => {
    const key = `test:${Date.now()}`;
    cachePut(key, { a: [1, 2] });
    expect(cacheGet(key, 60_000)).toEqual({ a: [1, 2] });
    expect(cacheGet(key, 0)).toBeUndefined();
    expect(cacheGet(key, -1)).toBeUndefined();
    expect(cacheGet(`${key}-other`, 60_000)).toBeUndefined();
  });
});

describe('applyDayList', () => {
  const doc = (matches: unknown[]) => [{ name: 'גברים מוקדמות', matches }] as never;
  const unscheduled = (a: string, b: string) => ({ a: { name: a }, b: { name: b }, start: '1970-01-01T00:00:00.000Z', unscheduled: true });
  const game = (a: string, b: string, time: string, extra = {}) => ({ CompetitionName: 'אליפות', CategoryName: 'גברים מוקדמות', FirstPlayerName: a, SecondPlayerName: b, GameTime: time, ...extra });

  it('gives an unscheduled match the time the day list has, whichever way round the players stand and with direction marks in the names', () => {
    const cats = doc([unscheduled('ניב סלניקיו גפן', 'יונתן קורן')]);
    const n = applyDayList(cats, [game('‫יונתן קורן‬', '‫ניב סלניקיו גפן‬‎', '2026-12-16T14:30:00')], 'אליפות');
    expect(n).toBe(1);
    const m = (cats as any)[0].matches[0];
    expect(m.start).toBe('2026-12-16T12:30:00.000Z'); // 14:30 Israel winter time
    expect(m.unscheduled).toBeUndefined();
  });

  it('leaves alone a match that already has a time, another competition or category, and doubles', () => {
    const cats = doc([{ ...unscheduled('א', 'ב'), unscheduled: undefined, start: '2026-12-16T08:00:00.000Z' }, unscheduled('ג', 'ד'), unscheduled('ה', 'ו')]);
    const games = [game('א', 'ב', '2026-12-16T15:00:00'), game('ג', 'ד', '2026-12-16T15:00:00', { CompetitionName: 'אחרת' }), game('ה', 'ו', '2026-12-16T15:00:00', { FirstPairPlayerName: 'ז' })];
    expect(applyDayList(cats, games, 'אליפות')).toBe(0);
    expect((cats as any)[0].matches[0].start).toBe('2026-12-16T08:00:00.000Z');
  });
});

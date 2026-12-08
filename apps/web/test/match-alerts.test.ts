import { beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '@/db';
import { mkUser, resetDb } from './helpers';
import { importCompetition, validateCompetitionImport } from '@/services/loglig-competitions';
import { alertMessage, matchEvents, matchKey, whenHe, type MatchNow } from '@/services/match-alerts';

beforeAll(resetDb);

const now = new Date('2026-12-08T15:00:00Z'); // 17:00 in Israel
const m = (o: Partial<MatchNow>): MatchNow => ({ category: 'בנים 12', stage: 'KO', round: 1, aPlayer: 'p1', bPlayer: 'p2', aName: 'דניאל ארז', bName: 'גיל ג', start: '2026-12-09T08:00:00.000Z', court: '3', done: false, ...o });

describe('matchEvents', () => {
  it('tells both players about a match that was not there before', () => {
    const ev = matchEvents(new Map(), [m({})], now);
    expect(ev.map((e) => [e.playerId, e.kind, e.opponent])).toEqual([['p1', 'new', 'גיל ג'], ['p2', 'new', 'דניאל ארז']]);
  });
  it('is quiet when nothing changed, and says moved when the time or the court changed', () => {
    const before = new Map([[matchKey('בנים 12', 'KO', 1, 'p1', 'p2'), { start: '2026-12-09T08:00:00.000Z', court: '3' }]]);
    expect(matchEvents(before, [m({})], now)).toEqual([]);
    expect(matchEvents(before, [m({ start: '2026-12-09T09:30:00.000Z' })], now).map((e) => e.kind)).toEqual(['moved', 'moved']);
    expect(matchEvents(before, [m({ court: '5' })], now).map((e) => e.kind)).toEqual(['moved', 'moved']);
  });
  it('ignores played matches, far-off matches, and a competition that is over', () => {
    expect(matchEvents(new Map(), [m({ done: true })], now)).toEqual([]);
    expect(matchEvents(new Map(), [m({ start: '2026-12-20T08:00:00.000Z' })], now)).toEqual([]);
    expect(matchEvents(new Map(), [m({ start: '2026-12-01T08:00:00.000Z' })], now)).toEqual([]);
    expect(matchEvents(new Map(), [m({})], now, false)).toEqual([]);
  });
  it('says "scheduled", not "moved", when a known match gets its first time', () => {
    const before = new Map([[matchKey('בנים 12', 'KO', 1, 'p1', 'p2'), { start: null, court: '' }]]);
    expect(matchEvents(before, [m({})], now).map((e) => e.kind)).toEqual(['new', 'new']);
  });
  it('tells about an opponent that is known before the match has a time', () => {
    const ev = matchEvents(new Map(), [m({ start: null, round: 2 })], now);
    expect(ev).toHaveLength(2);
    expect(alertMessage('ארצית', [ev[0]!], now)).toMatchObject({ kind: 'match.opponent', title: 'נקבע היריב הבא' });
  });
});

describe('alertMessage', () => {
  it('words tomorrow and the court in Israel time, one message with the first few matches', () => {
    const ev = matchEvents(new Map(), [m({})], now).slice(0, 1);
    const msg = alertMessage('ארצית חנוכה 2026', ev, now);
    expect(msg).toMatchObject({ kind: 'match.scheduled', title: 'שובץ משחק' });
    expect(msg.body).toBe('ארצית חנוכה 2026\nדניאל ארז: נגד גיל ג · מחר 10:00 · מגרש 3');
    expect(whenHe('2026-12-08T08:00:00.000Z', now)).toBe('היום 10:00');
  });
  it('summarizes many matches', () => {
    const many = Array.from({ length: 5 }, (_, i) => m({ aPlayer: 'p1', bPlayer: 'q' + i, bName: 'יריב ' + i })).flatMap((x) => matchEvents(new Map(), [x], now).slice(0, 1));
    const body = alertMessage('x', many, now).body.split('\n');
    expect(body).toHaveLength(5); // title line, three matches, "and 2 more"
    expect(body[4]).toBe('ועוד 2');
  });
});

describe('import tells the player', () => {
  const p = (name: string) => ({ name, club: 'מועדון א' });
  const mm = (o: object) => ({ stage: 'KO', round: 1, place: 1, order: 0, start: '2026-12-09T08:00:00.000Z', kind: 'St', venue: 'מגרש 3', done: false, sets: [], retired: false, walkover: false, ...o });
  const doc = (match: object) => ({ kind: 'competition', name: 'ארצית בדיקה 2026', start: '2026-12-01', end: '2026-12-12', feeShekel: 0, level: 'NATIONAL', venues: [], categories: [{ name: 'בנים 12', source: '1', gender: 'MALE', age: 12, format: 'KNOCKOUT', matches: [match] }] });
  it('sends a push-inbox message when a match of theirs is moved, and nothing when it is unchanged', async () => {
    await resetDb();
    await importCompetition(db, validateCompetitionImport(doc(mm({ a: p('דניאל ארז'), b: p('גיל גולן') }))), new Date('2026-12-08T15:00:00Z'));
    const owner = (await mkUser('PLAYER', 'daniel@example.com')).user;
    await db.execute(sql`update players set account_id = ${owner.id} where first_name = 'דניאל'`);
    const count = async () => (await db.select().from(schema.notifications).where(eq(schema.notifications.userId, owner.id))).filter((n) => n.channel === 'PUSH' && n.kind.startsWith('match.')).length;
    await importCompetition(db, validateCompetitionImport(doc(mm({ a: p('דניאל ארז'), b: p('גיל גולן') }))), new Date('2026-12-08T15:10:00Z'));
    expect(await count()).toBe(0); // same match, same time
    await importCompetition(db, validateCompetitionImport(doc(mm({ a: p('דניאל ארז'), b: p('גיל גולן'), start: '2026-12-09T10:30:00.000Z' }))), new Date('2026-12-08T15:20:00Z'));
    const rows = (await db.select().from(schema.notifications).where(eq(schema.notifications.userId, owner.id))).filter((n) => n.channel === 'PUSH' && n.kind.startsWith('match.'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'match.rescheduled', title: 'שינוי במועד המשחק' });
    expect(rows[0]!.body).toContain('דניאל ארז: נגד גיל גולן');
  });
});

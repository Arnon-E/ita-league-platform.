import { beforeAll, describe, expect, it } from 'vitest';
import { db, schema } from '@/db';
import { mkPlayer, mkUser, resetDb } from './helpers';
import { alertCheck } from '@/services/alert-check';

beforeAll(resetDb);

describe('alertCheck', () => {
  it('reports the people linked to a player, their devices and whether email is configured, and can send a test', async () => {
    const owner = (await mkUser('PLAYER', 'p@example.com')).user;
    const p = await mkPlayer('דניאל', { accountId: owner.id });
    await db.insert(schema.deviceTokens).values({ userId: owner.id, token: 'ExponentPushToken[abc]', platform: 'android' });
    const name = `${p.firstName} ${p.lastName}`;
    const r = await alertCheck(db, { player: name }, {});
    expect(r.configured).toEqual({ push: true, email: false, sms: false });
    expect(r.players).toMatchObject([{ linkedAccount: true, guardians: 0, people: [{ role: 'account', hasEmail: true, expoDevices: 1, otherDevices: 0 }] }]);
    expect(r.test).toEqual([]);
    const sent = await alertCheck(db, { player: name, send: true }, {});
    expect(sent.test.length).toBeGreaterThan(0);
    expect(await alertCheck(db, { player: 'מישהו שלא קיים' }, {})).toMatchObject({ players: [] });
    const sim = await alertCheck(db, { player: name, simulate: true }, {});
    expect(sim.simulated).toMatchObject({ title: 'שובץ משחק', recipients: 1 });
    expect(sim.simulated!.body).toContain('(הדמיה)');
    const inbox = (await db.select().from(schema.notifications)).filter((n) => n.kind === 'match.scheduled');
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ channel: 'PUSH', title: 'שובץ משחק (הדמיה)' });
  });
});

describe('notification unread count', () => {
  it('counts the alerts not opened yet and marks them read', async () => {
    const { unreadCount, markAllRead, inboxList } = await import('@/services/notifications');
    const owner = (await mkUser('PLAYER', 'unread@example.com')).user;
    await db.insert(schema.notifications).values([{ userId: owner.id, channel: 'PUSH', kind: 'match.scheduled', title: 'שובץ משחק', body: 'x' }, { userId: owner.id, channel: 'EMAIL', kind: 'match.scheduled', title: 'שובץ משחק', body: 'x' }]);
    expect(await unreadCount(db, owner.id)).toBe(1); // the email copy is not an inbox item
    expect((await inboxList(db, owner.id))[0]).toMatchObject({ title: 'שובץ משחק', read: false });
    await markAllRead(db, owner.id);
    expect(await unreadCount(db, owner.id)).toBe(0);
    expect((await inboxList(db, owner.id))[0]).toMatchObject({ read: true });
  });
});

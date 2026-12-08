import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { mkUser, resetDb } from './helpers';
import { WEBPUSH_PREFIX, vapidKeys, type WebPushSender } from '@/lib/webpush';
import { buildSenders } from '@/lib/senders';

beforeAll(resetDb);

describe('web push', () => {
  it('makes the site key pair once and keeps it', async () => {
    const a = await vapidKeys(db);
    const b = await vapidKeys(db);
    expect(a.publicKey.length).toBeGreaterThan(60);
    expect(b).toEqual(a);
  });

  const row = (userId: string) => ({ id: 'n1', userId, channel: 'PUSH' as const, kind: 'match.scheduled', title: 'שובץ משחק', body: 'x', status: 'QUEUED', attempts: 0, readAt: null, createdAt: new Date() });

  it('pushes to the browsers of the person and forgets one the browser dropped', async () => {
    const u = (await mkUser('PLAYER', 'wp@example.com')).user;
    const good = `${WEBPUSH_PREFIX}${JSON.stringify({ endpoint: 'https://push.example/good', keys: { p256dh: 'a', auth: 'b' } })}`;
    const gone = `${WEBPUSH_PREFIX}${JSON.stringify({ endpoint: 'https://push.example/gone', keys: { p256dh: 'a', auth: 'b' } })}`;
    await db.insert(schema.deviceTokens).values([{ userId: u.id, token: good, platform: 'web' }, { userId: u.id, token: gone, platform: 'web' }]);
    const sent: { token: string; title: string }[] = [];
    const fake: WebPushSender = async (token, payload) => { sent.push({ token, title: payload.title }); return token === gone ? 'gone' : 'ok'; };
    await buildSenders(db, {}, fetch, fake).PUSH!(row(u.id));
    expect(sent.map((s) => s.title)).toEqual(['שובץ משחק', 'שובץ משחק']);
    const left = await db.select().from(schema.deviceTokens).where(eq(schema.deviceTokens.userId, u.id));
    expect(left.map((t) => t.token)).toEqual([good]);
  });

  it('fails (to be retried) when every browser push failed, and is quiet with no devices', async () => {
    const u = (await mkUser('PLAYER', 'wp2@example.com')).user;
    await expect(buildSenders(db, {}, fetch, async () => 'ok').PUSH!(row(u.id))).resolves.toBeUndefined(); // no devices: inbox only
    await db.insert(schema.deviceTokens).values({ userId: u.id, token: `${WEBPUSH_PREFIX}{"endpoint":"https://x"}`, platform: 'web' });
    await expect(buildSenders(db, {}, fetch, async () => { throw new Error('network'); }).PUSH!(row(u.id))).rejects.toThrow();
  });
});

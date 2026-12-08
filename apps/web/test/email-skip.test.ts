import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { mkUser, resetDb } from './helpers';
import { buildSenders } from '@/lib/senders';
import { dispatchQueued } from '@/services/notifications';

beforeAll(resetDb);

describe('email the provider is not allowed to send yet', () => {
  it('is marked SKIPPED, not retried, and a normal send still goes through', async () => {
    const u = (await mkUser('PLAYER', 'other@example.com')).user;
    const owner = (await mkUser('PLAYER', 'owner@example.com')).user;
    for (const user of [u, owner]) await db.insert(schema.notifications).values({ userId: user.id, channel: 'EMAIL', kind: 'match.scheduled', title: 'שובץ משחק', body: 'x' });
    const fake = (async (_url: string, init?: RequestInit) => {
      const to = (JSON.parse(String(init?.body)) as { to: string[] }).to[0];
      return to === 'owner@example.com' ? new Response('{}', { status: 200 }) : new Response('{"message":"You can only send testing emails to your own email address (owner@example.com). To send emails to other recipients, please verify a domain at resend.com/domains"}', { status: 403 });
    }) as unknown as typeof fetch;
    const senders = buildSenders(db, { RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.c' }, fake);
    const r = await dispatchQueued(db, senders);
    expect(r).toMatchObject({ sent: 1, failed: 0 });
    const rows = await db.select().from(schema.notifications);
    expect(rows.find((n) => n.userId === u.id)).toMatchObject({ status: 'SKIPPED', attempts: 1 });
    expect(rows.find((n) => n.userId === owner.id)?.status).toBe('SENT');
    expect((await dispatchQueued(db, senders))).toMatchObject({ sent: 0, failed: 0 }); // nothing left to retry
    expect(await db.select().from(schema.notifications).where(eq(schema.notifications.status, 'QUEUED'))).toHaveLength(0);
  });
});

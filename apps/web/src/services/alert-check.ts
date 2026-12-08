import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import type { Db } from '@/db';
import { schema } from '@/db';
import { buildSenders, flushNotifications } from '@/lib/senders';
import { alertMessage } from './match-alerts';
import { dispatchQueued, notifyPlayer, type Sender } from './notifications';

type Env = Record<string, string | undefined>;

/**
 * Why a player's alerts do (not) arrive: who is linked to the player (the account and the guardians), how many devices each has registered for push,
 * whether email is configured, and the latest match alerts. Counts only, no names or addresses. With `send`, queues a test message to those people and delivers it,
 * and reports what happened to each channel (call it first without `send`: the linked people may not be the one testing).
 */
export async function alertCheck(db: Db, input: { player: string; send?: boolean; retry?: boolean; simulate?: boolean; email?: string }, env: Env = process.env) {
  const wanted = input.player.replace(/\s+/g, ' ').trim();
  const found = await db.select({ id: schema.players.id, accountId: schema.players.accountId, first: schema.players.firstName, last: schema.players.lastName })
    .from(schema.players).where(sql`${schema.players.id} = ${wanted} or trim(regexp_replace(${schema.players.firstName} || ' ' || ${schema.players.lastName}, '\\s+', ' ', 'g')) = ${wanted}`).limit(5);
  const out = {
    configured: { push: true, email: !!(env.RESEND_API_KEY && env.EMAIL_FROM), sms: !!(env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM) },
    players: [] as unknown[], test: [] as unknown[], simulated: null as null | { title: string; body: string; recipients: number }, retry: null as null | { sent: number; failed: number; errors: string[] },
  };
  // deliver what is queued now (what the daily run would do) and say why a channel fails: the first words of each error, never an address
  if (input.retry) {
    // the match alerts of the last day that ran out of attempts get another go (the same messages, nothing new is sent)
    await db.execute(sql`update notifications set status = 'QUEUED', attempts = 0 where status = 'FAILED' and kind like 'match.%' and created_at > now() - interval '1 day'`);
    const errors = new Set<string>();
    const wrap = (f: Sender): Sender => async (n) => { try { await f(n); } catch (e) { errors.add(`${n.channel}: ${String((e as Error).message).replace(/[\w.+-]+@[\w.-]+/g, '<address>').slice(0, 200)}`); throw e; } };
    const senders = Object.fromEntries(Object.entries(buildSenders(db)).map(([k, f]) => [k, wrap(f)]));
    out.retry = { ...(await dispatchQueued(db, senders)), errors: [...errors] };
  }
  for (const p of found) {
    const guardians = await db.select({ userId: schema.guardians.userId }).from(schema.guardians).where(eq(schema.guardians.playerId, p.id));
    const userIds = [...new Set([...(p.accountId ? [p.accountId] : []), ...guardians.map((g) => g.userId)])];
    const people = [];
    for (const u of userIds) {
      const tokens = await db.select({ token: schema.deviceTokens.token }).from(schema.deviceTokens).where(eq(schema.deviceTokens.userId, u));
      const [user] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, u));
      const recent = await db.select({ kind: schema.notifications.kind, channel: schema.notifications.channel, status: schema.notifications.status, at: schema.notifications.createdAt })
        .from(schema.notifications).where(and(eq(schema.notifications.userId, u), like(schema.notifications.kind, 'match.%'))).orderBy(desc(schema.notifications.createdAt)).limit(5);
      people.push({
        role: u === p.accountId ? 'account' : 'guardian', hasEmail: !!user?.email, ...(input.email ? { emailIsThat: user?.email?.toLowerCase() === input.email.toLowerCase() } : {}), expoDevices: tokens.filter((t) => t.token.startsWith('ExponentPushToken')).length, otherDevices: tokens.filter((t) => !t.token.startsWith('ExponentPushToken')).length,
        recentMatchAlerts: recent,
      });
    }
    out.players.push({ linkedAccount: !!p.accountId, guardians: guardians.length, people });
    // a simulated "match scheduled for tomorrow" alert, worded by the real alert code and put in the in-app inbox only (no email, no push to others)
    if (input.simulate && userIds.length) {
      const now = new Date();
      const start = new Date(now.getTime() + 24 * 3600e3);
      start.setUTCHours(7, 30, 0, 0); // 09:30 Israel time tomorrow (winter)
      const msg = alertMessage('אליפות ארצית חנוכה 2026 (הדמיה)', [{ playerId: p.id, playerName: p.first, opponent: 'יריב לדוגמה', kind: 'new', start: start.toISOString(), court: '3' }], now);
      await db.insert(schema.notifications).values(userIds.map((userId) => ({ userId, channel: 'PUSH' as const, kind: msg.kind, title: `${msg.title} (הדמיה)`, body: msg.body })));
      await flushNotifications(db);
      out.simulated = { title: msg.title, body: msg.body, recipients: userIds.length };
    }
    if (input.send && userIds.length) {
      await notifyPlayer(db, p.id, 'match.test', 'בדיקת התראה', `בדיקת התראות של ההתאמה לשחקן ${p.first} ${p.last}: אם קיבלת את זה, ההתראות על משחקים יגיעו.`);
      await flushNotifications(db);
      out.test.push(...await db.select({ channel: schema.notifications.channel, status: schema.notifications.status, attempts: schema.notifications.attempts }).from(schema.notifications)
        .where(and(inArray(schema.notifications.userId, userIds), eq(schema.notifications.kind, 'match.test'))).orderBy(desc(schema.notifications.createdAt)).limit(6));
    }
  }
  return out;
}

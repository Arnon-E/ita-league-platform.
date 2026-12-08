import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import type { Db } from '@/db';
import { schema } from '@/db';
import { flushNotifications } from '@/lib/senders';
import { notifyPlayer } from './notifications';

type Env = Record<string, string | undefined>;

/**
 * Why a player's alerts do (not) arrive: who is linked to the player (the account and the guardians), how many devices each has registered for push,
 * whether email is configured, and the latest match alerts. Counts only, no names or addresses. With `send`, queues a test message to those people and delivers it,
 * and reports what happened to each channel (call it first without `send`: the linked people may not be the one testing).
 */
export async function alertCheck(db: Db, input: { player: string; send?: boolean }, env: Env = process.env) {
  const wanted = input.player.replace(/\s+/g, ' ').trim();
  const found = await db.select({ id: schema.players.id, accountId: schema.players.accountId, first: schema.players.firstName, last: schema.players.lastName })
    .from(schema.players).where(sql`${schema.players.id} = ${wanted} or trim(regexp_replace(${schema.players.firstName} || ' ' || ${schema.players.lastName}, '\\s+', ' ', 'g')) = ${wanted}`).limit(5);
  const out = {
    configured: { push: true, email: !!(env.RESEND_API_KEY && env.EMAIL_FROM), sms: !!(env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM) },
    players: [] as unknown[], test: [] as unknown[],
  };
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
        role: u === p.accountId ? 'account' : 'guardian', hasEmail: !!user?.email, expoDevices: tokens.filter((t) => t.token.startsWith('ExponentPushToken')).length, otherDevices: tokens.filter((t) => !t.token.startsWith('ExponentPushToken')).length,
        recentMatchAlerts: recent,
      });
    }
    out.players.push({ linkedAccount: !!p.accountId, guardians: guardians.length, people });
    if (input.send && userIds.length) {
      await notifyPlayer(db, p.id, 'match.test', 'בדיקת התראה', `בדיקת התראות של ההתאמה לשחקן ${p.first} ${p.last}: אם קיבלת את זה, ההתראות על משחקים יגיעו.`);
      await flushNotifications(db);
      out.test.push(...await db.select({ channel: schema.notifications.channel, status: schema.notifications.status, attempts: schema.notifications.attempts }).from(schema.notifications)
        .where(and(inArray(schema.notifications.userId, userIds), eq(schema.notifications.kind, 'match.test'))).orderBy(desc(schema.notifications.createdAt)).limit(6));
    }
  }
  return out;
}

import { and, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '@/db';
import { schema } from '@/db';

const { notifications, notificationPrefs, players, guardians } = schema;
type Channel = 'PUSH' | 'EMAIL' | 'SMS';
export const DEFAULT_CHANNELS: Channel[] = ['PUSH', 'EMAIL'];

async function channelsFor(db: Db, userId: string, kind: string): Promise<Channel[]> {
  const prefs = await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  return DEFAULT_CHANNELS.concat(prefs.filter((p) => p.enabled && !DEFAULT_CHANNELS.includes(p.channel)).map((p) => p.channel))
    .filter((c) => !prefs.some((p) => p.channel === c && !p.enabled && (p.kind === kind || p.kind === '*')));
}

/** Queues one notification per enabled channel. Delivery is done by dispatchQueued so a slow provider never blocks a request. */
export async function notifyUser(db: Db, userId: string, kind: string, title: string, body: string) {
  const chans = await channelsFor(db, userId, kind);
  if (!chans.length) return 0;
  await db.insert(notifications).values(chans.map((channel) => ({ userId, channel, kind, title, body })));
  return chans.length;
}

/** Notifies the player's account and, for minors, their guardians. */
export async function notifyPlayer(db: Db, playerId: string, kind: string, title: string, body: string) {
  const [p] = await db.select().from(players).where(eq(players.id, playerId));
  if (!p) return;
  const ids = new Set<string>();
  if (p.accountId) ids.add(p.accountId);
  for (const g of await db.select().from(guardians).where(eq(guardians.playerId, playerId))) ids.add(g.userId);
  for (const u of ids) await notifyUser(db, u, kind, title, body);
}

export type Sender = (n: typeof notifications.$inferSelect) => Promise<void>;

/** Thrown by a sender when this notification cannot be delivered and retrying will not help (an email address the provider is not allowed to send to yet): it is marked SKIPPED, not retried. */
export class SkipNotification extends Error {}

/** Sends queued notifications; failures are retried up to maxAttempts, then marked FAILED. */
export async function dispatchQueued(db: Db, senders: Partial<Record<Channel, Sender>>, maxAttempts = 3, limit = 100) {
  const rows = await db.select().from(notifications).where(and(eq(notifications.status, 'QUEUED'), lt(notifications.attempts, maxAttempts))).limit(limit);
  let sent = 0, failed = 0;
  for (const n of rows) {
    const send = senders[n.channel];
    try {
      if (!send) throw new Error(`no sender for ${n.channel}`);
      await send(n);
      await db.update(notifications).set({ status: 'SENT', attempts: n.attempts + 1 }).where(eq(notifications.id, n.id));
      sent++;
    } catch (e) {
      if (e instanceof SkipNotification) { await db.update(notifications).set({ status: 'SKIPPED', attempts: n.attempts + 1 }).where(eq(notifications.id, n.id)); continue; }
      const attempts = n.attempts + 1;
      await db.update(notifications).set({ attempts, status: attempts >= maxAttempts ? 'FAILED' : 'QUEUED' }).where(eq(notifications.id, n.id));
      failed++;
    }
  }
  return { sent, failed };
}

export async function setPref(db: Db, userId: string, channel: Channel, kind: string, enabled: boolean) {
  await db.insert(notificationPrefs).values({ userId, channel, kind, enabled }).onConflictDoUpdate({
    target: [notificationPrefs.userId, notificationPrefs.channel, notificationPrefs.kind], set: { enabled },
  });
}

/** What the person sees as their notifications. A child's registration request is shown as a card with its own buttons while it is open, so its (push/email) notice is not repeated here once answered. */
export async function inbox(db: Db, userId: string) {
  return db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.channel, 'PUSH'), ne(notifications.kind, 'ENTRY_SUGGESTION'))).orderBy(notifications.createdAt);
}

/** What the notifications screen shows: the newest first, each with whether it has been read. */
export async function inboxList(db: Db, userId: string, limit = 50) {
  const rows = await db.select().from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.channel, 'PUSH'), ne(notifications.kind, 'ENTRY_SUGGESTION')))
    .orderBy(desc(notifications.createdAt)).limit(limit);
  return rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, at: n.createdAt, read: !!n.readAt }));
}

/** How many notifications the person has not opened yet (the number on the bell). One small indexed count. */
export async function unreadCount(db: Db, userId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.channel, 'PUSH'), ne(notifications.kind, 'ENTRY_SUGGESTION'), isNull(notifications.readAt)));
  return r?.n ?? 0;
}

/** Marks the person's notifications as read: the given ones, or all of them. */
export async function markAllRead(db: Db, userId: string, ids?: string[]) {
  if (ids && !ids.length) return;
  await db.update(notifications).set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), eq(notifications.channel, 'PUSH'), isNull(notifications.readAt), ids ? inArray(notifications.id, ids) : undefined));
}

/** Deletes the person's notifications from the inbox: the given ones, or all of them. Only their own are touched. */
export async function deleteNotifications(db: Db, userId: string, ids?: string[]) {
  if (ids && !ids.length) return;
  await db.delete(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.channel, 'PUSH'), ids ? inArray(notifications.id, ids) : undefined));
}

export { inArray };

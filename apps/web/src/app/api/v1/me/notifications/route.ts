import { db } from '@/db';
import { handle } from '@/lib/api';
import { deleteNotifications, inboxList, markAllRead, unreadCount } from '@/services/notifications';

/** The signed-in person's notifications and how many are unread. */
export const GET = (req: Request) => handle(req, async (actor) => ({ unread: await unreadCount(db, actor.id), items: await inboxList(db, actor.id) }));

/** { action: 'read' | 'delete', ids?: string[] }: marks as read (the default) or deletes the given notifications, or all of them without ids. Returns the unread count. */
export const POST = (req: Request) => handle(req, async (actor) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; ids?: unknown };
  const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 200) : undefined;
  if (b.action === 'delete') await deleteNotifications(db, actor.id, ids);
  else await markAllRead(db, actor.id, ids);
  return { ok: true, unread: await unreadCount(db, actor.id) };
});

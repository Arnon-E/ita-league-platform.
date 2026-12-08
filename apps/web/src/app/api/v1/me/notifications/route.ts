import { db } from '@/db';
import { handle } from '@/lib/api';
import { inboxList, markAllRead, unreadCount } from '@/services/notifications';

/** The signed-in person's notifications and how many are unread. */
export const GET = (req: Request) => handle(req, async (actor) => ({ unread: await unreadCount(db, actor.id), items: await inboxList(db, actor.id) }));

/** Marks everything as read (the screen was opened). */
export const POST = (req: Request) => handle(req, async (actor) => { await markAllRead(db, actor.id); return { ok: true }; });

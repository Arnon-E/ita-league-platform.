import { eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { handle } from '@/lib/api';
import { flushNotifications } from '@/lib/senders';

/** Sends a test notification to the signed-in person's own devices (and the inbox), so they can see that it works. */
export const POST = (req: Request) => handle(req, async (actor) => {
  const devices = (await db.select({ t: schema.deviceTokens.token }).from(schema.deviceTokens).where(eq(schema.deviceTokens.userId, actor.id))).length;
  await db.insert(schema.notifications).values({ userId: actor.id, channel: 'PUSH', kind: 'push.test', title: 'בדיקה: ההתראות פועלות', body: 'ככה תיראה התראה על משחק: שובץ משחק, שינוי בשעה או יריב חדש.' });
  await flushNotifications(db);
  return { devices };
});

import { and, eq } from 'drizzle-orm';
import { db, schema } from '@/db';
import { handle } from '@/lib/api';

/** Registers a push token for the signed-in user. */
export const POST = (req: Request) => handle(req, async (actor) => {
  const b = (await req.json()) as { token?: string; platform?: string };
  if (!b.token || !['ios', 'android', 'web'].includes(b.platform ?? '')) throw new Error('token and platform required');
  await db.insert(schema.deviceTokens).values({ userId: actor.id, token: b.token, platform: b.platform as string })
    .onConflictDoUpdate({ target: schema.deviceTokens.token, set: { userId: actor.id, platform: b.platform as string } });
  return { ok: true };
});

/** Removes a device (a browser that turned notifications off). */
export const DELETE = (req: Request) => handle(req, async (actor) => {
  const b = (await req.json()) as { token?: string };
  if (!b.token) throw new Error('token required');
  await db.delete(schema.deviceTokens).where(and(eq(schema.deviceTokens.token, b.token), eq(schema.deviceTokens.userId, actor.id)));
  return { ok: true };
});

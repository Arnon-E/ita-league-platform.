import * as webpushModule from 'web-push';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { schema } from '@/db';

// web-push is a CommonJS package: its functions sit on the default export in the bundler and on the namespace under Node's ESM loader
const webpush = ((webpushModule as unknown as { default?: typeof webpushModule }).default ?? webpushModule) as typeof webpushModule;

/** A browser push subscription is stored in device_tokens as this prefix + its JSON ({ endpoint, keys }). */
export const WEBPUSH_PREFIX = 'webpush:';
export interface PushPayload { title: string; body: string; url?: string }
/** 'ok' sent; 'gone' the browser dropped the subscription (the token should be deleted). */
export type WebPushSender = (token: string, payload: PushPayload) => Promise<'ok' | 'gone'>;

/** The site's VAPID key pair (what lets the browsers trust our pushes): made on first use and kept in the database, so nothing has to be set up by hand. */
export async function vapidKeys(db: Db): Promise<{ publicKey: string; privateKey: string }> {
  const read = async () => (await db.select().from(schema.siteInfo).where(eq(schema.siteInfo.key, 'vapid')))[0]?.data as { publicKey: string; privateKey: string } | undefined;
  const found = await read();
  if (found?.publicKey && found.privateKey) return found;
  await db.insert(schema.siteInfo).values({ key: 'vapid', data: webpush.generateVAPIDKeys() }).onConflictDoNothing(); // two first requests at once: one wins, both read it
  return (await read())!;
}

/** Sends one push to one stored subscription. */
export function makeWebPushSender(db: Db, subject = process.env.PUBLIC_URL || 'https://ita-league-platform-jpgi.vercel.app'): WebPushSender {
  return async (token, payload) => {
    const keys = await vapidKeys(db);
    const sub = JSON.parse(token.slice(WEBPUSH_PREFIX.length)) as webpushModule.PushSubscription;
    try {
      await webpush.sendNotification(sub, JSON.stringify({ url: '/notifications', ...payload }), { vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 6 * 3600, urgency: 'high' });
      return 'ok';
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) return 'gone';
      throw e;
    }
  };
}

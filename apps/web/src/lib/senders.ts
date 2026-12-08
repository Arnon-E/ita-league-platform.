import { eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { schema } from '@/db';
import { SkipNotification, dispatchQueued, type Sender } from '@/services/notifications';
import { WEBPUSH_PREFIX, makeWebPushSender, type WebPushSender } from './webpush';

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

async function userOf(db: Db, id: string) {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, id));
  if (!u) throw new Error('user missing');
  return u;
}

async function ok(res: Response, what: string) {
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    // Resend before a domain is verified only delivers to the account owner's own address: for anyone else there is nothing to retry
    if (what === 'email' && res.status === 403 && /testing emails|verify a domain/i.test(text)) throw new SkipNotification(`${what} not allowed: ${text}`);
    throw new Error(`${what} failed: ${res.status} ${text}`);
  }
}

/**
 * Delivery drivers, configured from the environment. A channel without configuration is omitted,
 * so its notifications stay queued/fail visibly instead of being silently dropped.
 *  EMAIL: Resend (RESEND_API_KEY, EMAIL_FROM)   SMS: Twilio (TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM)   PUSH: Expo push service (no key needed)
 */
export function buildSenders(db: Db, env: Env = process.env, f: Fetch = fetch, webPush: WebPushSender = makeWebPushSender(db)): Partial<Record<'EMAIL' | 'SMS' | 'PUSH', Sender>> {
  const out: Partial<Record<'EMAIL' | 'SMS' | 'PUSH', Sender>> = {};
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    out.EMAIL = async (n) => {
      const u = await userOf(db, n.userId);
      await ok(await f('https://api.resend.com/emails', {
        method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [u.email], subject: n.title, html: `<div dir="rtl" style="font-family:sans-serif"><h2>${esc(n.title)}</h2><p>${esc(n.body)}</p></div>` }),
      }), 'email');
    };
  }
  if (env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM) {
    out.SMS = async (n) => {
      const u = await userOf(db, n.userId);
      if (!u.phone) throw new Error('no phone');
      await ok(await f(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
        method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${env.TWILIO_SID}:${env.TWILIO_TOKEN}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: u.phone, From: env.TWILIO_FROM as string, Body: `${n.title}: ${n.body}` }),
      }), 'sms');
    };
  }
  // PUSH: the phone app (Expo) and the browser (Web Push) devices of the person; with none the notification is only in the inbox
  out.PUSH = async (n) => {
    const toks = await db.select().from(schema.deviceTokens).where(eq(schema.deviceTokens.userId, n.userId));
    const expo = toks.filter((t) => t.token.startsWith('ExponentPushToken'));
    const web = toks.filter((t) => t.token.startsWith(WEBPUSH_PREFIX));
    if (expo.length) {
      await ok(await f('https://exp.host/--/api/v2/push/send', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(expo.map((t) => ({ to: t.token, title: n.title, body: n.body, sound: 'default' }))),
      }), 'push');
    }
    let failed = 0, delivered = 0;
    for (const t of web) {
      try {
        if ((await webPush(t.token, { title: n.title, body: n.body })) === 'gone') await db.delete(schema.deviceTokens).where(eq(schema.deviceTokens.token, t.token));
        else delivered++;
      } catch { failed++; }
    }
    if (failed && !delivered && !expo.length) throw new Error('web push failed'); // retried by the scheduler
  };
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/**
 * Sends what is queued right now, for things a person is waiting on (a child's request to a parent). The scheduled run
 * is only a safety net (once a day on the free plan), so time-sensitive actions flush themselves. Never throws:
 * a delivery problem must not fail the action, the row stays queued and the scheduler retries.
 */
export async function flushNotifications(db: Db) {
  try { await dispatchQueued(db, buildSenders(db)); } catch { /* retried by the scheduler */ }
}

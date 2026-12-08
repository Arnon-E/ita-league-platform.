import { db } from '@/db';
import { handle } from '@/lib/api';
import { vapidKeys } from '@/lib/webpush';

/** The public half of the site's push key: a browser needs it to subscribe. */
export const GET = (req: Request) => handle(req, async () => ({ publicKey: (await vapidKeys(db)).publicKey }));

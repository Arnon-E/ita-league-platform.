import { Shell } from '@/components/Shell';
import { requireActor } from '@/lib/session';
import { db } from '@/db';
import { inboxList, markAllRead } from '@/services/notifications';
import { tr } from '@/lib/i18n';
import { PushSetup } from '@/components/PushSetup';

export const dynamic = 'force-dynamic';

const KIND: Record<string, string> = { 'match.scheduled': 'שובץ משחק', 'match.rescheduled': 'שינוי במועד', 'match.opponent': 'יריב נקבע', 'draw.published': 'הגרלה', ANNOUNCEMENT: 'הודעה' };

/** "5 דק׳", "היום 14:30", "אתמול", or the date: when the notification arrived, in Israel time. */
function ago(at: Date, now: Date, he: boolean) {
  const mins = Math.round((now.getTime() - at.getTime()) / 60000);
  if (mins < 1) return he ? 'עכשיו' : 'now';
  if (mins < 60) return he ? `לפני ${mins} דק׳` : `${mins} min ago`;
  return at.toLocaleString(he ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default async function Notifications() {
  const t = await tr();
  const actor = await requireActor();
  const items = await inboxList(db, actor.id);
  const now = new Date();
  await markAllRead(db, actor.id); // opening the screen is reading it; the new ones stay highlighted on this view
  const unread = items.filter((n) => !n.read).length;
  return (
    <Shell nav="me">
      <h1>{t('התראות')}</h1>
      <p className="muted">{unread ? `${unread} ${t('חדשות')}` : t('אין התראות חדשות')}</p>
      <PushSetup labels={{
        title: t('התראה קופצת במכשיר'),
        explain: t('קבל התראה למכשיר הזה כשמשחק משובץ או משתנה (גם כשהאתר סגור).'),
        enable: t('הפעל התראות במכשיר זה'),
        on: t('התראות פעילות במכשיר זה.'),
        off: t('כבה במכשיר זה'),
        test: t('שלח התראת בדיקה'),
        sent: t('נשלחה התראת בדיקה: אמורה להופיע תוך שניות.'),
        failed: t('שגיאה'),
        denied: t('ההתראות חסומות בדפדפן. יש לאפשר אותן בהגדרות האתר (סמל המנעול ליד הכתובת).'),
        ios: t('באייפון יש להוסיף את האתר למסך הבית (שיתוף ← הוסף למסך הבית) ולפתוח אותו משם כדי לקבל התראות.'),
        unsupported: t('הדפדפן הזה לא תומך בהתראות. אפשר להשתמש בכרום באנדרואיד.'),
      }} />
      <div className="grid">
        {items.length ? items.map((n) => {
          const [first, ...rest] = n.body.split('\n');
          return (
            <article key={n.id} className="card notif" data-new={n.read ? undefined : 'true'}>
              <div className="notif-head"><strong>{n.title}</strong>{KIND[n.kind] && n.kind !== 'ANNOUNCEMENT' && <span className="muted">· {t(KIND[n.kind]!)}</span>}<span className="muted notif-when">{ago(n.at, now, true)}</span></div>
              {first && <div className="muted">{first}</div>}
              {rest.map((line, i) => <div key={i}>{line}</div>)}
            </article>
          );
        }) : <div className="card muted">{t('כשיש משהו חדש עבורך (משחק חדש, שינוי בשעה, יריב בסיבוב הבא) זה יופיע כאן.')}</div>}
      </div>
    </Shell>
  );
}

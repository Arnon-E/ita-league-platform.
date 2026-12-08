import { Shell } from '@/components/Shell';
import { requireActor } from '@/lib/session';
import { db } from '@/db';
import { inboxList } from '@/services/notifications';
import { tr } from '@/lib/i18n';
import { PushSetup } from '@/components/PushSetup';
import { NotificationList } from '@/components/NotificationList';

export const dynamic = 'force-dynamic';

/** "לפני 5 דק׳", or the date and time in Israel time: when the notification arrived. */
function ago(at: Date, now: Date) {
  const mins = Math.round((now.getTime() - at.getTime()) / 60000);
  if (mins < 1) return 'עכשיו';
  if (mins < 60) return `לפני ${mins} דק׳`;
  return at.toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default async function Notifications() {
  const t = await tr();
  const actor = await requireActor();
  const items = await inboxList(db, actor.id); // reading the screen does not mark anything: each one is marked "seen" or deleted by the person
  const now = new Date();
  return (
    <Shell nav="me">
      <h1>{t('התראות')}</h1>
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
      <NotificationList
        initial={items.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, at: n.at.toISOString(), when: ago(n.at, now), read: n.read }))}
        labels={{
          seen: t('ראיתי'), remove: t('מחק'), markAll: t('סמן הכל כנקרא'), removeAll: t('מחק הכל'), confirmAll: t('למחוק את כל ההתראות?'),
          empty: t('כשיש משהו חדש עבורך (משחק חדש, שינוי בשעה, יריב בסיבוב הבא) זה יופיע כאן.'), fresh: t('חדשות'), none: t('אין התראות חדשות'),
        }}
      />
    </Shell>
  );
}

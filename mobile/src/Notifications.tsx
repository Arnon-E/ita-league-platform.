import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as api from './api';
import { T } from './theme';
import { locale, startAlign, tr } from './i18n';

/** "5 min ago" for the last hour, otherwise the date and time in Israel time. */
function when(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return tr('עכשיו');
  if (mins < 60) return tr('לפני {n} דק׳', { n: mins });
  return new Date(iso).toLocaleString(locale(), { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * The notifications screen: what is new for you (a match scheduled or moved, an opponent known), newest first, the unread ones highlighted.
 * Each one can be marked "seen" or deleted, and all at once; `onUnread` keeps the bell's number in step.
 */
export function NotificationsScreen({ onUnread }: { onUnread: (n: number) => void }) {
  const [items, setItems] = useState<api.NotificationItem[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    api.notifications().then((r) => { setItems(r.items); setErr(''); onUnread(r.unread); }).catch((e) => setErr(e.message)).finally(() => setBusy(false));
  }, [onUnread]);
  useEffect(load, [load]);

  async function run(action: 'read' | 'delete', ids?: string[]) {
    setBusy(true);
    try {
      const r = await (action === 'read' ? api.markNotificationsRead(ids) : api.deleteNotifications(ids));
      setItems((cur) => (cur ? (action === 'delete' ? cur.filter((n) => (ids ? !ids.includes(n.id) : false)) : cur.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n))) : cur));
      onUnread(r.unread);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const fresh = items?.filter((n) => !n.read).length ?? 0;
  return (
    <ScrollView contentContainerStyle={st.wrap} refreshControl={<RefreshControl refreshing={busy && !!items} onRefresh={load} />}>
      <Text style={[st.h1, startAlign()]}>{tr('התראות')}</Text>
      {items && <Text style={[st.muted, startAlign()]}>{fresh ? tr('{n} חדשות', { n: fresh }) : tr('אין התראות חדשות')}</Text>}
      {!items && !err && <ActivityIndicator color={T.blue} style={{ margin: 16 }} />}
      {!!err && <Pressable onPress={load}><Text style={st.err}>{err}</Text></Pressable>}
      {!!items?.length && (
        <View style={st.bar}>
          {fresh > 0 && <Pressable style={st.btn} onPress={() => run('read')} disabled={busy}><Text style={st.btnT}>{tr('סמן הכל כנקרא')}</Text></Pressable>}
          <Pressable style={st.btn} disabled={busy} onPress={() => Alert.alert(tr('מחק הכל'), tr('למחוק את כל ההתראות?'), [{ text: tr('ביטול'), style: 'cancel' }, { text: tr('מחק הכל'), style: 'destructive', onPress: () => run('delete') }])}><Text style={st.btnT}>{tr('מחק הכל')}</Text></Pressable>
        </View>
      )}
      {items && !items.length && <View style={st.card}><Text style={[st.muted, startAlign()]}>{tr('כשיש משהו חדש עבורך (משחק חדש, שינוי בשעה, יריב בסיבוב הבא) זה יופיע כאן.')}</Text></View>}
      {items?.map((n) => {
        const [first, ...rest] = n.body.split('\n');
        return (
          <View key={n.id} style={[st.card, !n.read && st.fresh]}>
            <View style={st.head}>
              {!n.read && <View style={st.dot} />}
              <Text style={[st.title, startAlign()]}>{n.title}</Text>
              <Text style={st.when}>{when(n.at)}</Text>
            </View>
            {!!first && <Text style={[st.muted, startAlign()]}>{first}</Text>}
            {rest.map((l, i) => <Text key={i} style={[st.line, startAlign()]}>{l}</Text>)}
            <View style={st.actions}>
              {!n.read && <Pressable style={st.btn} onPress={() => run('read', [n.id])} disabled={busy}><Text style={st.btnT}>{tr('ראיתי')}</Text></Pressable>}
              <Pressable style={st.btn} onPress={() => run('delete', [n.id])} disabled={busy}><Text style={st.btnT}>{tr('מחק')}</Text></Pressable>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

const st = StyleSheet.create({
  wrap: { padding: 16, gap: 10 },
  h1: { color: T.text, fontSize: 24, fontWeight: '800' },
  muted: { color: T.muted, fontSize: 14 },
  err: { color: T.bad, fontSize: 14 },
  bar: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  card: { backgroundColor: T.surface, borderColor: T.line, borderWidth: 1, borderRadius: 16, padding: 14, gap: 6 },
  fresh: { borderColor: T.blue2, borderWidth: 2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: T.blue2 },
  title: { color: T.text, fontWeight: '700', fontSize: 16, flex: 1 },
  when: { color: T.muted, fontSize: 12 },
  line: { color: T.text, fontSize: 15 },
  actions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end', marginTop: 4 },
  btn: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: T.line2, alignItems: 'center', justifyContent: 'center' },
  btnT: { color: T.text, fontWeight: '600', fontSize: 14 },
});

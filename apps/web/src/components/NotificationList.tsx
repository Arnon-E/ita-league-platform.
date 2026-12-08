'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export interface NoteItem { id: string; kind: string; title: string; body: string; at: string; when: string; read: boolean }
export interface NoteLabels { seen: string; remove: string; markAll: string; removeAll: string; confirmAll: string; empty: string; fresh: string; none: string }

async function post(action: 'read' | 'delete', ids?: string[]) {
  const r = await fetch('/api/v1/me/notifications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ids }), credentials: 'same-origin' });
  if (!r.ok) throw new Error(String(r.status));
}

/** The notifications: each can be marked as seen or deleted, and all at once. The header's bell count follows (the page is refreshed after each change). */
export function NotificationList({ initial, labels }: { initial: NoteItem[]; labels: NoteLabels }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState(false);
  const unread = items.filter((n) => !n.read).length;

  async function run(action: 'read' | 'delete', ids?: string[]) {
    setBusy(true);
    try {
      await post(action, ids);
      setItems((cur) => (action === 'delete' ? cur.filter((n) => (ids ? !ids.includes(n.id) : false)) : cur.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n))));
      router.refresh();
    } catch { /* the buttons stay; try again */ } finally { setBusy(false); }
  }

  return (
    <>
      <p className="muted">{unread ? `${unread} ${labels.fresh}` : labels.none}</p>
      {items.length > 0 && (
        <div className="row notif-all">
          {unread > 0 && <button className="btn small ghost" onClick={() => run('read')} disabled={busy}>{labels.markAll}</button>}
          <button className="btn small ghost" onClick={() => { if (window.confirm(labels.confirmAll)) run('delete'); }} disabled={busy}>{labels.removeAll}</button>
        </div>
      )}
      <div className="grid">
        {items.length ? items.map((n) => {
          const [first, ...rest] = n.body.split('\n');
          return (
            <article key={n.id} className="card notif" data-new={n.read ? undefined : 'true'}>
              <div className="notif-head"><strong>{n.title}</strong><span className="muted notif-when">{n.when}</span></div>
              {first && <div className="muted">{first}</div>}
              {rest.map((line, i) => <div key={i}>{line}</div>)}
              <div className="row notif-actions">
                {!n.read && <button className="btn small ghost" onClick={() => run('read', [n.id])} disabled={busy}>{labels.seen}</button>}
                <button className="btn small ghost" onClick={() => run('delete', [n.id])} disabled={busy}>{labels.remove}</button>
              </div>
            </article>
          );
        }) : <div className="card muted">{labels.empty}</div>}
      </div>
    </>
  );
}

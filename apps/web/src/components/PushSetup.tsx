'use client';

import { useEffect, useState } from 'react';

export interface PushLabels { title: string; explain: string; enable: string; on: string; off: string; test: string; sent: string; failed: string; denied: string; ios: string; unsupported: string }
type State = 'checking' | 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';
const PREFIX = 'webpush:';

function keyBytes(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function api(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? String(r.status));
  return j;
}

/** Turns on notifications on this device: the browser asks permission, subscribes with the site's key, and the site remembers the device. Also sends a test. */
export function PushSetup({ labels }: { labels: PushLabels }) {
  const [state, setState] = useState<State>('checking');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { setState(ios && !standalone ? 'ios-install' : 'unsupported'); return; }
      if (Notification.permission === 'denied') { setState('denied'); return; }
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      setState(sub && Notification.permission === 'granted' ? 'on' : 'off');
    })().catch(() => setState('unsupported'));
  }, []);

  async function enable() {
    setBusy(true); setMsg('');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { setState(permission === 'denied' ? 'denied' : 'off'); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { publicKey } = await api('/api/v1/push/key');
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
      await api('/api/v1/devices', 'POST', { token: PREFIX + JSON.stringify(sub.toJSON()), platform: 'web' });
      setState('on');
      await api('/api/v1/push/test', 'POST'); // the first notification arrives right away
      setMsg(labels.sent);
    } catch (e) { setMsg(`${labels.failed}: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true); setMsg('');
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) { await api('/api/v1/devices', 'DELETE', { token: PREFIX + JSON.stringify(sub.toJSON()) }); await sub.unsubscribe(); }
      setState('off');
    } catch (e) { setMsg(`${labels.failed}: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  async function test() {
    setBusy(true); setMsg('');
    try { await api('/api/v1/push/test', 'POST'); setMsg(labels.sent); } catch (e) { setMsg(`${labels.failed}: ${(e as Error).message}`); } finally { setBusy(false); }
  }

  if (state === 'checking') return null;
  return (
    <section className="card grid pushsetup" style={{ gap: 10 }}>
      <strong>{labels.title}</strong>
      {state === 'on' && <><span className="muted">{labels.on}</span><div className="row"><button className="btn small ghost" onClick={test} disabled={busy}>{labels.test}</button><button className="btn small ghost" onClick={disable} disabled={busy}>{labels.off}</button></div></>}
      {state === 'off' && <><span className="muted">{labels.explain}</span><div><button className="btn" onClick={enable} disabled={busy}>{labels.enable}</button></div></>}
      {state === 'denied' && <span className="muted">{labels.denied}</span>}
      {state === 'ios-install' && <span className="muted">{labels.ios}</span>}
      {state === 'unsupported' && <span className="muted">{labels.unsupported}</span>}
      {msg && <span role="status">{msg}</span>}
    </section>
  );
}

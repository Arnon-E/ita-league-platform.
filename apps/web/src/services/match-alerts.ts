import type { Db } from '@/db';
import { notifyPlayer } from './notifications';

/** A singles match as an import brought it, for comparing with what the site had before. */
export interface MatchNow { category: string; stage: string; round: number; aPlayer: string; bPlayer: string; aName: string; bName: string; start: string | null; court: string; done: boolean }
/** What the site had for a match before the import: its time (ISO) and court. */
export interface MatchBefore { start: string | null; court: string }
export interface AlertEvent { playerId: string; playerName: string; opponent: string; kind: 'new' | 'moved'; start: string | null; court: string }

const HOUR = 3600e3;
/** A match is worth telling about when it is still to be played: from a few hours ago (it may be running) to four days ahead. */
const AHEAD = 4 * 24 * HOUR, BEHIND = 3 * HOUR;

export const matchKey = (category: string, stage: string, round: number, a: string, b: string) => `${category}|${stage}|${round}|${[a, b].sort().join('~')}`;

/**
 * Who has something new: a match of theirs that was not there before (the draw was published, or their opponent in the next round is known)
 * or whose time or court changed. Matches already played, or far in the future or past, say nothing.
 * `before` is keyed by matchKey; `active` is false for a competition that is over.
 */
export function matchEvents(before: Map<string, MatchBefore>, after: MatchNow[], now: Date, active = true): AlertEvent[] {
  const out: AlertEvent[] = [];
  for (const m of after) {
    if (m.done || !active) continue;
    const at = m.start ? Date.parse(m.start) : null;
    if (at !== null && (at < now.getTime() - BEHIND || at > now.getTime() + AHEAD)) continue;
    const prev = before.get(matchKey(m.category, m.stage, m.round, m.aPlayer, m.bPlayer));
    let kind: AlertEvent['kind'] | null = null;
    if (!prev) kind = 'new';
    else if (at !== null && prev.start === null) kind = 'new'; // the match was known, now it has a time: that is the schedule being published
    else if (at !== null && (prev.start !== m.start || prev.court !== m.court)) kind = 'moved';
    if (!kind) continue;
    // a side still waiting for an earlier match has no player: the other one is told it has a match, the opponent to follow
    if (m.aPlayer) out.push({ playerId: m.aPlayer, playerName: m.aName, opponent: m.bName, kind, start: m.start, court: m.court });
    if (m.bPlayer) out.push({ playerId: m.bPlayer, playerName: m.bName, opponent: m.aName, kind, start: m.start, court: m.court });
  }
  return out;
}

const israelDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
/** "היום 11:00", "מחר 09:30", "יום ג׳ 09.12 · 11:00" in Israel time. */
export function whenHe(iso: string, now: Date) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false });
  const today = israelDay(now), tomorrow = israelDay(new Date(now.getTime() + 24 * HOUR)), day = israelDay(d);
  if (day === today) return `היום ${time}`;
  if (day === tomorrow) return `מחר ${time}`;
  return `${d.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: '2-digit', month: '2-digit' })} · ${time}`;
}

/** One message per player for one import: a new match with a time, a moved one, or only an opponent that is now known. */
export function alertMessage(tournament: string, events: AlertEvent[], now: Date) {
  const timed = events.some((e) => e.kind === 'new' && e.start);
  const moved = events.some((e) => e.kind === 'moved');
  const kind = timed ? 'match.scheduled' : moved ? 'match.rescheduled' : 'match.opponent';
  const title = timed ? 'שובץ משחק' : moved ? 'שינוי במועד המשחק' : 'נקבע היריב הבא';
  const line = (e: AlertEvent) => {
    const court = e.court ? ` · ${e.court.startsWith('מגרש') ? e.court : `מגרש ${e.court}`}` : '';
    const vs = e.opponent ? `נגד ${e.opponent}` : 'היריב ייקבע';
    if (!e.start) return `${e.playerName}: ${vs} (המועד יעודכן)`;
    return `${e.kind === 'moved' ? 'שונה: ' : ''}${e.playerName}: ${vs} · ${whenHe(e.start, now)}${court}`;
  };
  const shown = events.slice(0, 3).map(line);
  if (events.length > 3) shown.push(`ועוד ${events.length - 3}`);
  return { kind, title, body: [tournament, ...shown].join('\n') };
}

/** Tells each player (and their guardians) what is new in the competition: one notification per player. Never throws: an alert must not fail an import. */
export async function sendMatchAlerts(db: Db, tournament: string, events: AlertEvent[], now = new Date()) {
  const byPlayer = new Map<string, AlertEvent[]>();
  for (const e of events) byPlayer.set(e.playerId, [...(byPlayer.get(e.playerId) ?? []), e]);
  let sent = 0;
  for (const [playerId, list] of byPlayer) {
    try {
      const msg = alertMessage(tournament, list, now);
      await notifyPlayer(db, playerId, msg.kind, msg.title, msg.body);
      sent++;
    } catch { /* the next import tells again if it is still news */ }
  }
  return sent;
}

// Loglig watcher: every few minutes reads the Loglig app's open tournament API (loglig.com:8443, no login, no secrets) and keeps an up-to-date
// list of the matches of a competition: day, time, court, round, players, status and score. Prints what changed since the last read.
// Needs only Node 18+ (no packages).
//
//   node loglig-watch.mjs                      competitions that are on today (found automatically), every 5 minutes
//   node loglig-watch.mjs 16016                one competition (its LeagueId), every 5 minutes
//   node loglig-watch.mjs 16016 --every 3      every 3 minutes (not less than 2: Loglig is not asked more often than that)
//   node loglig-watch.mjs --list               the competitions that are on and their LeagueId, then stops
//   node loglig-watch.mjs 16016 --once         one read, then stops
//   --day 2026-12-11                           matches of that day only (default: all days of the competition)
//
// Writes, next to the script: loglig-<LeagueId>.json (everything) and loglig-<LeagueId>.csv (open it in Excel), replaced on every read.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const API = 'https://loglig.com:8443/api';
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const flag = (n) => args.includes(n);
const leagueArg = args.find((a) => /^\d+$/.test(a) && args[args.indexOf(a) - 1] !== '--every');
const every = Math.max(2, Number(opt('--every', 5)) || 5);
const dayOnly = opt('--day', '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, fallback) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sleep(300);
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (r.ok) return await r.json();
      if (r.status === 404) break;
      if (r.status === 429) { console.log('Loglig asks to wait (429); trying again in a minute'); await sleep(60000); }
    } catch { /* try again */ }
    await sleep(1500 * attempt);
  }
  if (fallback !== undefined) return fallback;
  throw new Error(`could not read ${url}`);
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const side = (s) => (s?.isBye ? 'Bye' : (s?.players ?? []).map((p) => p.name).join(' / ') || (s?.placeholder ? `(${s.placeholder})` : ''));
const score = (m) => (m.score?.sets ?? []).map(([a, b]) => `${a}-${b}`).join(' ');

async function activeCompetitions() {
  const all = await getJson(`${API}/NewUnion/GetUnionCompetitions/38`);
  const rows = Array.isArray(all) ? all : (all.Data ?? Object.values(all).flat());
  const t = today();
  return rows.filter((c) => c.IsPublished !== false && String(c.LeagueStartDate).slice(0, 10) <= t && t <= String(c.LeagueEndDate).slice(0, 10))
    .map((c) => ({ id: c.LeagueId, name: c.Name, start: String(c.LeagueStartDate).slice(0, 10), end: String(c.LeagueEndDate).slice(0, 10) }));
}

/** Every match of a competition that the API lists: the played ones with their results, and the scheduled ones from the order of play. */
async function readCompetition(leagueId) {
  const base = `${API}/public/tournament/${leagueId}`;
  const meta = await getJson(`${base}/meta`);
  const catName = new Map((meta.categories ?? []).map((c) => [c.id, c.name]));
  const byId = new Map();
  const put = (m, day, time, court) => {
    const prev = byId.get(m.id ?? m.matchId) ?? {};
    byId.set(m.id ?? m.matchId, {
      id: m.id ?? m.matchId, day: day ?? prev.day ?? '', time: time ?? prev.time ?? '', court: court ?? prev.court ?? '',
      category: catName.get(m.catId) || m.categoryName || prev.category || '', round: m.roundCode ?? prev.round ?? '', group: m.group ?? prev.group ?? '',
      a: side(m.sideA), b: side(m.sideB), status: m.statusCode ?? prev.status ?? '', score: m.score ? score(m) : prev.score ?? '',
      winner: m.winner === 'A' ? side(m.sideA) : m.winner === 'B' ? side(m.sideB) : prev.winner ?? '',
    });
  };
  for (const day of meta.playDays ?? []) {
    if (dayOnly && day !== dayOnly) continue;
    const oop = await getJson(`${base}/order-of-play?day=${day}`, { courts: [] });
    for (const c of oop.courts ?? []) for (const s of c.slots ?? []) put(s, day, s.time, c.court?.name ?? '');
  }
  for (const cat of meta.categories ?? []) {
    if (cat.type !== 'singles' && cat.type !== 'doubles') continue;
    for (const m of await getJson(`${base}/categories/${cat.id}/matches`, [])) {
      if (dayOnly && m.day !== dayOnly) continue;
      put({ ...m, catId: cat.id }, m.day, m.time, m.court?.name ?? m.court ?? '');
    }
  }
  const matches = [...byId.values()].sort((x, y) => `${x.day} ${x.time} ${x.court} ${x.id}`.localeCompare(`${y.day} ${y.time} ${y.court} ${y.id}`));
  return { leagueId, name: meta.name, readAt: new Date().toISOString(), matches };
}

const line = (m) => `${m.day} ${m.time} ${m.court ? `[${m.court}] ` : ''}${m.category} ${m.round}${m.group ? ` ${m.group}` : ''}: ${m.a} - ${m.b}${m.score ? ` ${m.score}` : ''}${m.winner ? ` (won: ${m.winner})` : ''} <${m.status}>`;
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

async function once(leagueId) {
  const file = path.join(here, `loglig-${leagueId}.json`);
  const before = new Map();
  if (existsSync(file)) try { for (const m of JSON.parse(readFileSync(file, 'utf8')).matches) before.set(m.id, m); } catch { /* first read */ }
  const now = await readCompetition(leagueId);
  writeFileSync(file, JSON.stringify(now, null, 1));
  const cols = ['day', 'time', 'court', 'category', 'round', 'group', 'a', 'b', 'status', 'score', 'winner'];
  writeFileSync(path.join(here, `loglig-${leagueId}.csv`), `﻿${cols.join(',')}\n${now.matches.map((m) => cols.map((c) => csvCell(m[c])).join(',')).join('\n')}\n`);
  const stamp = new Date().toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem' });
  const changed = now.matches.filter((m) => JSON.stringify(before.get(m.id)) !== JSON.stringify(m));
  console.log(`[${stamp}] ${now.name} (${leagueId}): ${now.matches.length} matches, ${before.size ? changed.length : 'first read'} ${before.size ? 'changed' : ''}`);
  if (before.size) for (const m of changed) console.log(`  ${before.has(m.id) ? 'changed' : 'new    '} ${line(m)}`);
}

const comps = leagueArg ? [{ id: Number(leagueArg) }] : await activeCompetitions();
if (flag('--list')) { for (const c of comps) console.log(`${c.id}  ${c.name}  ${c.start} - ${c.end}`); process.exit(0); }
if (!comps.length) { console.log('No competition is on today. Pass a LeagueId (see --list).'); process.exit(0); }
console.log(`Watching ${comps.map((c) => c.id).join(', ')} every ${every} minutes. Files: loglig-<LeagueId>.json / .csv next to this script. Stop with Ctrl+C.`);
for (;;) {
  for (const c of comps) { try { await once(c.id); } catch (e) { console.log(`read failed: ${e.message}`); } }
  if (flag('--once')) break;
  await sleep(every * 60000);
}

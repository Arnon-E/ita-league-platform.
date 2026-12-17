// Draws, schedules and results of a competition from the Loglig app's public tournament API (loglig.com:8443/api/public/tournament/<leagueId>/...),
// shaped like parse.mjs's buildCategory so importCompetition takes them unchanged. Unlike the draw pages (loglig.com:2053, which Cloudflare blocks
// when read often) this API is open, and it says outright who won a walkover or a retirement.
//
//   categories/<id>            the draw as a tree: every match (played or not) with its two feeder matches and its position (slot), plus the groups
//   categories/<id>/matches    matches already played, with day, time and court
//   order-of-play?day=         the matches scheduled for a day, with time and court
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { genderOf, ageOf, israelToUtc } from './parse.mjs';

const API = 'https://loglig.com:8443/api/public/tournament';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Loglig (Cloudflare) answers this API with 429 and a Retry-After when it is asked too much; the block can last weeks (22 days seen on 2026-12-14, after the
// syncs kept asking while blocked). A 429 is saved in .loglig-dump/api-cooldown.json and every script stays away until it is over: no retries, no probing.
const coolFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.loglig-dump/api-cooldown.json');
const MAX_WAIT_S = 24 * 3600; // look again at least once a day, in case the block was lifted early
export class RateLimited extends Error { constructor(seconds) { super(`429 rate limited, retry after ${seconds}s`); this.seconds = seconds; } }
// The draw pages (loglig.com:2053) are blocked separately; live-results.mjs keeps their wait in live-results-cooldown.json, and the other scripts read it too.
const pagesCoolFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.loglig-dump/live-results-cooldown.json');
/** Epoch ms until which the draw pages must not be read (0 when free). */
export function pagesBlockedUntil() {
  try { const until = JSON.parse(readFileSync(pagesCoolFile, 'utf8')).until || 0; return until > Date.now() ? until : 0; } catch { return 0; }
}
export function blockPages(seconds) {
  try { if (existsSync(path.dirname(pagesCoolFile))) writeFileSync(pagesCoolFile, JSON.stringify({ until: Date.now() + seconds * 1000 })); } catch { /* the run itself still stops */ }
}
/** Epoch ms until which the public tournament API must not be asked (0 when free). */
export function apiBlockedUntil() {
  try { const until = JSON.parse(readFileSync(coolFile, 'utf8')).until || 0; return until > Date.now() ? until : 0; } catch { return 0; }
}
// A run has a budget of requests to this API (the 2026-12-14 block came after runs of thousands); past it nothing more is asked and the run goes on with what it has.
const BUDGET = Number(process.env.LOGLIG_API_BUDGET) || 150;
// ...and all the runs on this PC together have one per hour (api-hour.json): on 2026-12-14 about 800 requests inside an hour on a fresh address brought a 429 with a one-hour wait, and on
// 2026-12-15 about 300 in 35 minutes (a daily-sized run) one with a five-hour wait. The real limit is not known and may be lower still; a daily run is cut short by this
// (competitions it does not reach keep what the site has, the live sync covers the ones being played).
const HOURLY = Number(process.env.LOGLIG_API_HOURLY) || 150;
const hourFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.loglig-dump/api-hour.json');
function takeHourly() {
  let h = { at: Date.now(), n: 0 };
  try { const x = JSON.parse(readFileSync(hourFile, 'utf8')); if (Date.now() - x.at < 3600e3) h = x; } catch { /* a new hour */ }
  if (h.n >= HOURLY) return false;
  h.n++;
  try { if (existsSync(path.dirname(hourFile))) writeFileSync(hourFile, JSON.stringify(h)); } catch { /* counted by the run only */ }
  return true;
}
let requests = 0;
/** Requests this process has sent to the API (cache hits do not count). */
export const apiRequestsMade = () => requests;
export class RequestBudgetUsed extends RateLimited { constructor() { super(0); this.message = `API request budget used (${BUDGET} per run, ${HOURLY} per hour for all runs)`; } }

// What one process read is kept for a while for the others (the live site's sync, the dev site's, the passes of the daily sync all run on this PC, from one address).
// One file per key, written whole (a rename), so two runs at once cannot tear it.
const cacheDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.loglig-dump/api-cache');
const cacheFile = (key) => path.join(cacheDir, createHash('sha1').update(key).digest('hex') + '.json');
export function cacheGet(key, maxAgeMs) {
  if (!maxAgeMs) return undefined;
  try { const c = JSON.parse(readFileSync(cacheFile(key), 'utf8')); return Date.now() - c.at <= maxAgeMs ? c.data : undefined; } catch { return undefined; }
}
export function cachePut(key, data) {
  try {
    if (!existsSync(path.dirname(cacheDir))) return;
    mkdirSync(cacheDir, { recursive: true });
    const f = cacheFile(key);
    writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify({ at: Date.now(), key, data }));
    renameSync(`${f}.${process.pid}.tmp`, f);
  } catch { /* a cache that cannot be written only costs a request later */ }
}
/** getJson, but a copy read less than maxAgeMs ago (by any run on this PC) is used. */
export async function getJsonCached(url, fallback, maxAgeMs) {
  const hit = cacheGet(url, maxAgeMs);
  if (hit !== undefined) return hit;
  const data = await getJson(url, fallback);
  if (data !== fallback) cachePut(url, data);
  return data;
}

/** GET JSON from the public tournament API. A 429 (or a saved cooldown) throws RateLimited at once, whatever the fallback. */
export async function getJson(url, fallback) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const blocked = apiBlockedUntil();
    if (blocked) throw new RateLimited(Math.ceil((blocked - Date.now()) / 1000));
    if (++requests > BUDGET || !takeHourly()) throw new RequestBudgetUsed();
    await sleep(150);
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (r.ok) return await r.json();
      if (r.status === 404) break;
      if (r.status === 429) {
        const seconds = Math.min(Number(r.headers.get('retry-after')) || 600, MAX_WAIT_S);
        if (existsSync(path.dirname(coolFile))) writeFileSync(coolFile, JSON.stringify({ until: Date.now() + seconds * 1000, at: new Date().toISOString() }));
        throw new RateLimited(seconds);
      }
    } catch (e) { if (e instanceof RateLimited) throw e; /* try again */ }
    await sleep(1500 * attempt);
  }
  if (fallback !== undefined) return fallback;
  throw new Error(`public API unreachable: ${url}`);
}

/** Rounds by distance from the final (parse.mjs koRound: final = 0). P34 is the third-place match, played in the semifinal round. */
const DEPTH = { F: 0, SF: 1, P34: 1, QF: 2, R16: 3, R32: 4, R64: 5, R128: 6, R256: 7 };
/** Distance from the last round of a draw: by DEPTH, or for a qualification draw (rounds Q1..Qn, Qn the last) n - k. undefined for a code it does not know. */
function depthOf(code, draw) {
  if (DEPTH[code] !== undefined) return DEPTH[code];
  const q = /^Q(\d+)$/.exec(code ?? '');
  return q ? Math.max(...draw.nodes.map((n) => Number(/^Q(\d+)$/.exec(n.roundCode ?? '')?.[1] ?? 0))) - Number(q[1]) : undefined;
}

const names = (side) => (side?.players ?? []).map((p) => String(p.name ?? '').replace(/\s+/g, ' ').trim()).join(' / ');
const ids = (side) => (side?.players ?? []).map((p) => p.id).sort((a, b) => a - b).join(',');
/** A side that is a real person (or pair) on the draw: not a bye, not "Winner" / "Loser" waiting for an earlier match. */
const known = (side) => !side?.isBye && (side?.players?.length ?? 0) > 0;
/** A side still waiting for the winner (or loser) of an earlier match: no player yet, and not a bye. */
const waiting = (side) => !side?.isBye && !(side?.players?.length) && !!side?.placeholder;
/** A match with one player known and the other still to be decided: the player already has a next match (a walkover, a bye, an early finish). */
const half = (n) => (known(n.sideA) && waiting(n.sideB)) || (known(n.sideB) && waiting(n.sideA));
const pairKey = (catId, code, a, b) => `${catId}|${code}|${[ids(a), ids(b)].sort().join('~')}`;

/** Sets as the site stores them (a, b from the first side); the decider played to 10 or more is the match tiebreak. */
function setsOf(score) {
  return (score?.sets ?? []).slice(0, 5).map(([a, b], i) => (i === 2 && (a >= 10 || b >= 10) ? { a, b, superTb: true } : { a, b }));
}

/**
 * One match document from an API match / draw node.
 * `when`: { day, time, court } from the played list or the order of play (a draw node has none), may be undefined.
 */
/**
 * How a finished match ended: 'final' (played out), 'retired' (stopped, the score so far stands), 'walkover' (no play), or null while it has not been decided.
 * Besides the usual final / retired / walkover the API has 'disqualified' and 'not_played' (a match scratched): with a winner named, one that has a score
 * stands as a retirement and one without as a walkover; without a winner there is nothing to record.
 */
export function resultKind(n) {
  const code = n.statusCode;
  // a "final" with neither a score nor a winner is Loglig marking a match done too early (seen on a match scheduled for the next day): not decided
  if (code === 'final') return n.score?.sets?.length || n.winner === 'A' || n.winner === 'B' ? code : null;
  if (code === 'retired' || code === 'walkover') return code;
  if ((code === 'disqualified' || code === 'not_played') && (n.winner === 'A' || n.winner === 'B')) return n.score?.sets?.length ? 'retired' : 'walkover';
  return null;
}

function matchDoc(n, when, extra) {
  const kind = resultKind(n);
  const done = !!kind;
  const start = when?.day ? israelToUtc(`${when.day}T${when.time || '00:00'}`) : '1970-01-01T00:00:00.000Z';
  return {
    ...extra, start, kind: '', venue: when?.court ?? '', done, ...(when?.day ? {} : { unscheduled: true }),
    a: { name: names(n.sideA), club: '' }, b: { name: names(n.sideB), club: '' },
    sets: kind === 'walkover' ? [] : setsOf(n.score), retired: kind === 'retired' || !!n.score?.retired, walkover: kind === 'walkover',
    ...(n.winner === 'A' ? { winner: 'a' } : n.winner === 'B' ? { winner: 'b' } : {}),
  };
}

/** Tree position of every node: the order a round's matches are drawn top to bottom, found from the final down through the feeder links. */
function treeOrder(draw) {
  const nodes = draw.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isChild = new Set(nodes.flatMap((n) => [n.parentId1, n.parentId2]).filter(Boolean));
  const roots = nodes.filter((n) => !isChild.has(n.id) && n.roundCode !== 'P34').sort((x, y) => (depthOf(x.roundCode, draw) ?? 0) - (depthOf(y.roundCode, draw) ?? 0));
  const order = new Map();
  const walk = (n) => { if (!n || order.has(n.id)) return; for (const c of [n.parentId1, n.parentId2]) walk(byId.get(c)); order.set(n.id, order.size); };
  for (const r of roots) walk(r);
  for (const n of nodes) if (!order.has(n.id)) order.set(n.id, order.size + 1000 + n.slot); // a node outside the tree (third place): after the tree, by its slot
  return order;
}

/**
 * A category document (singles) from the API.
 * @param cat    an entry of meta.categories
 * @param detail categories/<id>
 * @param played categories/<id>/matches
 * @param planned order-of-play slots of the competition's days (each with catId, roundCode, sideA, sideB, time, plus `day`)
 */
export function categoryFromApi(cat, detail, played, planned) {
  const doubles = cat.type === 'doubles';
  const when = new Map();
  for (const m of played) when.set(pairKey(m.catId, m.roundCode === 'GROUP' ? `GROUP:${m.group ?? ''}` : m.roundCode, m.sideA, m.sideB), { day: m.day, time: m.time, court: m.court });
  for (const s of planned) if (s.catId === cat.id && !when.has(pairKey(s.catId, s.roundCode === 'GROUP' ? `GROUP:${s.group ?? ''}` : s.roundCode, s.sideA, s.sideB))) when.set(pairKey(s.catId, s.roundCode === 'GROUP' ? `GROUP:${s.group ?? ''}` : s.roundCode, s.sideA, s.sideB), { day: s.day, time: s.time, court: s.court?.name ?? '' });
  // a singles side is one player; a doubles side is a pair (its name "A / B"), possibly with one player not yet known to Loglig (id 0)
  const single = (n) => (doubles ? !!n.sideA?.players?.length && !!n.sideB?.players?.length : n.sideA?.players?.length === 1 && n.sideB?.players?.length === 1);
  const matches = [];

  // group stage: the played list, plus group matches the order of play has scheduled (it does not say which group: matched on the pair)
  const groupOf = new Map();
  for (const g of detail.groups ?? []) for (const st of g.standings ?? []) for (const p of st.players ?? []) groupOf.set(p.id, g.name);
  const groupMatches = new Map();
  for (const m of played) if (m.stage === 'group' && single(m)) groupMatches.set(pairKey(m.catId, 'G', m.sideA, m.sideB), m);
  for (const s of planned) if (s.catId === cat.id && s.roundCode === 'GROUP' && single(s)) { const k = pairKey(s.catId, 'G', s.sideA, s.sideB); if (!groupMatches.has(k)) groupMatches.set(k, s); }
  const groupSrc = [];
  for (const m of groupMatches.values()) {
    const group = m.group ?? groupOf.get(m.sideA.players[0].id) ?? 'בית 1';
    const doc = matchDoc(m, when.get(pairKey(m.catId ?? cat.id, `GROUP:${m.group ?? ''}`, m.sideA, m.sideB)) ?? { day: m.day, time: m.time, court: m.court?.name ?? m.court }, { stage: 'GROUP', group, round: 1, place: 1, order: matches.length });
    matches.push(doc);
    groupSrc.push([doc, m]);
  }
  // A group match that was not played out (a walkover, a retirement): the API names no winner for group matches. The group table says how many matches each player
  // won, so whoever has a win in the table that no played match accounts for won it. Left undecided when the table cannot tell the two sides apart.
  const owed = new Map();
  for (const g of detail.groups ?? []) for (const st of g.standings ?? []) if (ids(st)) owed.set(ids(st), st.won ?? 0);
  for (const [doc, m] of groupSrc) {
    if (!doc.done || doc.walkover || doc.retired) continue;
    const w = doc.sets.filter((s) => s.a > s.b).length, l = doc.sets.filter((s) => s.b > s.a).length;
    const key = ids(w > l ? m.sideA : m.sideB);
    if (w !== l) owed.set(key, (owed.get(key) ?? 0) - 1);
  }
  for (const [doc, m] of groupSrc) {
    if (!doc.done || doc.winner || !(doc.walkover || doc.retired)) continue;
    const a = owed.get(ids(m.sideA)) ?? 0, b = owed.get(ids(m.sideB)) ?? 0;
    if (a > 0 && b <= 0) { doc.winner = 'a'; owed.set(ids(m.sideA), a - 1); } else if (b > 0 && a <= 0) { doc.winner = 'b'; owed.set(ids(m.sideB), b - 1); }
  }

  // knockout: the draw tree; a node is a match once both its players are known
  const nodes = (detail.draw ?? []).flatMap((d) => d.nodes.map((n) => ({ ...n, kind: d.kind, depth: depthOf(n.roundCode, d) })));
  // (singles also keep a match whose other side is still "Winner of ...": the one player known has a next match, with the time Loglig already gave it)
  const oneKnown = (n) => !doubles && half(n) && (n.sideA?.players?.length === 1 || n.sideB?.players?.length === 1);
  const real = nodes.filter((n) => n.depth !== undefined && ((single(n) && known(n.sideA) && known(n.sideB)) || oneKnown(n)));
  if (real.length) {
    const maxDepth = Math.max(...real.map((n) => n.depth));
    const order = new Map();
    for (const d of detail.draw) { const o = treeOrder(d); for (const [id, i] of o) order.set(id, (d.kind === 'main' ? 0 : 100000) + i); }
    real.sort((x, y) => order.get(x.id) - order.get(y.id));
    // a round's matches in top-to-bottom order: the tree order walks leaves first, so sort within the round
    const byRound = new Map();
    for (const n of real) byRound.set(n.roundCode, [...(byRound.get(n.roundCode) ?? []), n]);
    for (const [, list] of byRound) list.sort((x, y) => order.get(x.id) - order.get(y.id));
    for (const n of real) {
      const w = when.get(pairKey(cat.id, n.roundCode, n.sideA, n.sideB));
      matches.push(matchDoc(n, w, { stage: 'KO', round: maxDepth - n.depth + 1, place: n.kind === 'main' || n.kind === 'qualification' || n.roundCode === 'P34' ? 1 : 2, order: matches.length }));
    }
  }
  if (!matches.length) return null;
  const hasGroups = matches.some((m) => m.stage === 'GROUP');
  if (doubles) {
    const bracket = bracketOf(detail.draw ?? []);
    return { name: cat.name, source: String(cat.id), gender: genderOf(cat.name), age: ageOf(cat.name), matches, ...(bracket ? { bracket } : {}) };
  }
  return { name: cat.name, source: String(cat.id), gender: genderOf(cat.name), age: ageOf(cat.name), format: hasGroups ? 'GROUPS_KNOCKOUT' : 'KNOCKOUT', matches };
}

/** The knockout tree of a doubles draw as the site draws it: leaves are the pairs of the first round, every inner node the winner's name once decided ('' before),
 *  { n, c: [children], t?: true when there is a third-place match } (parse.mjs parseBracket). Null when the category has no knockout draw yet. */
export function bracketOf(draws) {
  const main = draws.find((d) => d.kind === 'main');
  if (!main?.nodes?.length) return null;
  const byId = new Map(main.nodes.map((n) => [n.id, n]));
  const pair = (side) => (side?.isBye ? '' : names(side));
  // a pair against a bye goes through without a result
  const winnerName = (n) => (n.winner === 'A' ? pair(n.sideA) : n.winner === 'B' ? pair(n.sideB) : n.sideB?.isBye && known(n.sideA) ? pair(n.sideA) : n.sideA?.isBye && known(n.sideB) ? pair(n.sideB) : '');
  // top to bottom the way Loglig draws it: by the draw position (slot) of the first-round matches below
  const firstSlot = (n) => { const f = [n.parentId1, n.parentId2].map((id) => byId.get(id)).filter(Boolean); return f.length ? Math.min(...f.map(firstSlot)) : (n.slot ?? 0); };
  const build = (n, depth) => {
    if (!n || depth > 8) return { n: '', c: [] };
    const feeders = [n.parentId1, n.parentId2].map((id) => byId.get(id)).filter(Boolean).sort((x, y) => firstSlot(x) - firstSlot(y));
    // a first-round match: its two sides are the leaves; later rounds hang the two matches they come from
    const c = feeders.length ? feeders.map((f) => build(f, depth + 1)) : [{ n: pair(n.sideA), c: [] }, { n: pair(n.sideB), c: [] }];
    return { n: winnerName(n), c };
  };
  const isChild = new Set(main.nodes.flatMap((n) => [n.parentId1, n.parentId2]).filter(Boolean));
  const root = main.nodes.filter((n) => !isChild.has(n.id) && n.roundCode !== 'P34').sort((x, y) => (DEPTH[x.roundCode] ?? 0) - (DEPTH[y.roundCode] ?? 0))[0];
  if (!root) return null;
  const tree = build(root, 0);
  return tree.c.length ? { ...tree, ...(main.nodes.some((n) => n.roundCode === 'P34') ? { t: true } : {}) } : null;
}

const plain = (s) => String(s ?? '').replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();
/**
 * Gives a time to the singles matches the order of play has not scheduled, from the app's day list (GetTennisUnionGames: every game of a day with its time), which
 * is open and often knows a match's time before the tournament API's order of play does (2026-12-16: 15 of 17 men's qualifiers had a time only there).
 * categories: the documents of categoryFromApi; games: UnionCompetitionGames of a day. Returns how many matches got a time.
 */
export function applyDayList(categories, games, competitionName) {
  const byPair = new Map();
  for (const g of games) {
    if (g.FirstPairPlayerName || g.SecondPairPlayerName || !g.GameTime || plain(g.CompetitionName) !== plain(competitionName)) continue;
    byPair.set(`${plain(g.CategoryName)}|${[plain(g.FirstPlayerName), plain(g.SecondPlayerName)].sort().join('~')}`, g);
  }
  let n = 0;
  for (const cat of categories) for (const m of cat.matches) {
    if (!m.unscheduled) continue;
    const g = byPair.get(`${plain(cat.name)}|${[plain(m.a.name), plain(m.b.name)].sort().join('~')}`);
    if (!g) continue;
    m.start = israelToUtc(String(g.GameTime).slice(0, 16));
    delete m.unscheduled;
    n++;
  }
  return n;
}

/** All categories of one competition from the API: { name, start, end, categories (singles), doubles }. */
export async function competitionFromApi(leagueId, maxAgeMs = 0) {
  const key = `competition:${leagueId}`;
  const hit = cacheGet(key, maxAgeMs);
  if (hit !== undefined) return hit;
  const meta = await getJson(`${API}/${leagueId}/meta`);
  const planned = [];
  for (const day of meta.playDays ?? []) {
    const oop = await getJson(`${API}/${leagueId}/order-of-play?day=${day}`, { courts: [] });
    for (const c of oop.courts ?? []) for (const s of c.slots ?? []) planned.push({ ...s, day, court: c.court });
  }
  const categories = [], doubles = [];
  for (const cat of meta.categories ?? []) {
    if (cat.type !== 'singles' && cat.type !== 'doubles') continue;
    const detail = await getJson(`${API}/${leagueId}/categories/${cat.id}`);
    const played = await getJson(`${API}/${leagueId}/categories/${cat.id}/matches`, []);
    const doc = categoryFromApi(cat, detail, played, planned);
    const into = cat.type === 'doubles' ? doubles : categories;
    if (doc && !into.some((x) => x.name === doc.name)) into.push(doc);
  }
  if ([...categories, ...doubles].some((c) => c.matches.some((m) => m.unscheduled))) {
    for (const day of meta.playDays ?? []) {
      try {
        const r = await fetch(`https://loglig.com:8443/api/NewUnion/GetTennisUnionGames/38/${String(day).slice(0, 10)}`, { headers: { accept: 'application/json' } });
        if (r.ok) applyDayList(categories, (await r.json()).UnionCompetitionGames ?? [], meta.name);
      } catch { /* the day list is only a help */ }
      await sleep(150);
    }
  }
  const result = { name: meta.name, start: String(meta.startDate).slice(0, 10), end: String(meta.endDate).slice(0, 10), categories, doubles };
  cachePut(key, result);
  return result;
}

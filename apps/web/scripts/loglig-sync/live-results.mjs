// Fresh draws, schedules and results for the competitions that are on right now. Light enough to run every 10 minutes:
// it reads only the competitions the site still lists as not finished (a handful) and takes, from the Loglig app's open tournament API (api-draws.mjs):
//   1. every finished singles match with its status and winner (the site fills in the matches it already has),
//   2. the draws themselves (singles and doubles: who plays next, new rounds, the schedule), sent only when they changed since the last run.
// The draw pages (loglig.com:2053, rate limited) are read only for categories the API has no draw for, about once an hour, and not at all while Loglig is asking us to wait.
// Only matches and results are updated; the tournament's fee, venue, links and registration deadline are left alone (resultsOnly).
//
//   node scripts/loglig-sync/live-results.mjs --url <site>            # dry run: reads Loglig, sends nothing
//   node scripts/loglig-sync/live-results.mjs --push --url <site>   # add --force to read the draw pages although they were read within the hour
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCategory, buildDoubles, parseCategoryPage, sameCompetition } from './parse.mjs';
import { loglogSeasons } from './seasons.mjs';
import { apiBlockedUntil, apiRequestsMade, competitionFromApi, getJsonCached as getPublicJson, RateLimited as ApiRateLimited, resultKind } from './api-draws.mjs';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const API = 'https://loglig.com:8443/api';
const UNION = 38;
const { recent: SEASONS } = await loglogSeasons(); // the two newest seasons (seasons.mjs): a new season's competitions are found on their own
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);

function loadEnv(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]));
}
const env = { ...loadEnv(path.resolve(here, '../../.env.production.local')), ...process.env };
const site = (opt('--url', env.PUBLIC_URL || '') || '').replace(/\/$/, '');
if (!site) throw new Error('pass --url <site> (or PUBLIC_URL in .env.production.local)');
const push = args.includes('--push');
if (push && !env.CRON_SECRET) throw new Error('CRON_SECRET missing');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, fallback) {
  await sleep(300);
  try { const r = await fetch(url, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(String(r.status)); return await r.json(); } catch (e) { if (fallback !== undefined) return fallback; throw e; }
}
// The live site's sync and the dev site's both run every 10 minutes on this PC: what one read in the last 8 minutes the other takes from api-cache (api-draws.mjs), so the API is asked about once per 10 minutes, not twice.
const FRESH_MS = 8 * 60 * 1000;
process.on('exit', () => console.log(`API requests this run: ${apiRequestsMade()}`)); // watched in the log: the budget is api-draws.mjs's LOGLIG_API_BUDGET
/** The open tournament API with the shared cooldown and cache (api-draws.mjs): while Loglig has blocked it (or this run's request budget is used) nothing is asked, the fallback is returned. */
async function getPublic(url, fallback) {
  try { return await getPublicJson(url, fallback, FRESH_MS); } catch (e) { if (e instanceof ApiRateLimited) return fallback ?? null; throw e; }
}
// Loglig (behind Cloudflare) answers HTTP 429 with Retry-After when it is asked too much. That is not "no draw yet": the run stops, the wait is saved,
// and the 10-minute runs that follow stay away until it is over (asking during a block only prolongs it).
const coolFile = path.resolve(here, '../../.loglig-dump/live-results-cooldown.json');
let coolUntil = 0;
try { coolUntil = JSON.parse(readFileSync(coolFile, 'utf8')).until || 0; } catch { /* no cooldown saved */ }
const htmlStamp = path.resolve(here, '../../.loglig-dump/live-results-html.stamp');
class RateLimited extends Error { constructor(seconds) { super(`429 rate limited, retry after ${seconds}s`); this.seconds = seconds; } }
async function readCategory(teamId, season) {
  const url = `https://loglig.com:2053/LeagueTable/SchedulesForTennisCompetition/${teamId}?seasonId=${season}`;
  for (let attempt = 1; ; attempt++) {
    await sleep(300);
    try {
      const r = await fetch(url);
      if (r.status === 429) throw new RateLimited(Math.min(Number(r.headers.get('retry-after')) || 600, 3600));
      if (r.status === 404 || r.status === 500) return null; // no published page for this category yet
      if (!r.ok) throw new Error(String(r.status));
      return parseCategoryPage(await r.text());
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      if (attempt >= 3) { console.warn(`  !! DRAW PAGE FAILED: category ${teamId}, season ${season}: ${String(e.message).slice(0, 80)}`); return null; }
      await sleep(2000 * attempt);
    }
  }
}
const norm = (s) => String(s).replace(/מס[׳'’]?\.?\s/g, ' ').replace(/["'`׳״.,\-–]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

const live = (await getJson(`${site}/api/v1/tournaments`, [])).filter((t) => !['FINISHED', 'CANCELLED'].includes(t.status));
console.log(`${live.length} tournaments on the site that are not finished`);
if (!live.length) process.exit(0);
const byName = new Map(live.map((t) => [norm(t.name), t]));

// the site's title can carry a prefix Loglig's lacks ("אליפות ארצית חנוכה 2026" vs "ארצית חנוכה 2026"): same numbers, one title inside the other
const nums = (x) => (x.match(/\d+/g) ?? []).sort().join(',');
const findLive = (title) => {
  const n = norm(title);
  return byName.get(n) ?? live.find((t) => { const m = norm(t.name); const [short, long] = m.length <= n.length ? [m, n] : [n, m]; return short.length >= 8 && nums(m) === nums(n) && ` ${long} `.includes(` ${short} `); });
};

// Loglig sometimes titles a competition without its year ("פסטיבל גילאי 10 חנוכה זוגות", and last year's has the same title): such a title is matched to the site's tournament
// of that name only when the competition's own dates (from the API) overlap the tournament's.
const noYear = (x) => x.replace(/\b20\d\d\b/g, ' ').replace(/\s+/g, ' ').trim();
const yearless = new Map(); // leagueId -> { start, end } ms
const apiLists = [];
for (const season of SEASONS) for (const ep of ['CompetitionsYouth', 'CompetitionsSenior', 'CompetitionsAdult', 'CompetitionsDaily']) apiLists.push(...(await getJson(`${API}/Union/${ep}/${UNION}?seasonId=${season}`, [])));
for (const c of apiLists) {
  const id = c.categoriLIstItem?.[0]?.Id;
  if (!id || /\b20\d\d\b/.test(c.CompetitionTitle) || findLive(c.CompetitionTitle) || !live.some((t) => sameCompetition(noYear(t.name), c.CompetitionTitle))) continue;
  const meta = await getPublic(`${API}/public/tournament/${id}/meta`, null);
  if (meta) yearless.set(id, { start: Date.parse(meta.startDate), end: Date.parse(meta.endDate) });
}
/** The site's not-finished tournament for a Loglig competition (an item of the app's lists). */
function matchLive(c) {
  const t = findLive(c.CompetitionTitle);
  if (t) return t;
  const d = yearless.get(c.categoriLIstItem?.[0]?.Id);
  if (!d) return undefined;
  return live.find((x) => sameCompetition(noYear(x.name), c.CompetitionTitle) && d.start <= Date.parse(x.endDate) + 2 * 864e5 && d.end >= Date.parse(x.startDate) - 2 * 864e5);
}

// 1. Results from the Loglig app's public tournament API (loglig.com:8443, not the rate-limited draw pages): every finished match of a competition in one request,
//    with an explicit status (final / walkover / retired) and winner. The site fills in the score and winner of the singles match it already has.
const games = [];
const liveComps = [];
for (const c of apiLists) {
  const leagueId = c.categoriLIstItem?.[0]?.Id;
  const t = matchLive(c);
  if (!leagueId || !t) continue;
  liveComps.push({ c, leagueId, t });
  const meta = await getPublic(`${API}/public/tournament/${leagueId}/meta`, null);
  const results = await getPublic(`${API}/public/tournament/${leagueId}/results`, []);
  const catName = new Map((meta?.categories ?? []).map((k) => [k.id, k.name]));
  for (const r of results) {
    if (r.sideA?.players?.length !== 1 || r.sideB?.players?.length !== 1 || !catName.has(r.catId)) continue; // doubles stay with the draw pages
    const kind = resultKind(r); // final / retired / walkover (a disqualification or a scratched match with a winner counts as one of the last two)
    if (!kind) continue;
    games.push({
      competition: c.CompetitionTitle, category: catName.get(r.catId), a: r.sideA.players[0].name, b: r.sideB.players[0].name,
      sets: (r.score?.sets ?? []).map(([x, y]) => ({ a: x, b: y })), status: kind, ...(r.winner === 'A' ? { winner: 'a' } : r.winner === 'B' ? { winner: 'b' } : {}),
    });
  }
  // Does the API show a match while it is being played? Not seen yet: any live match, or a status the sync does not know, is written to .loglig-dump/live-probe.log for a look.
  const home = await getPublic(`${API}/public/tournament/${leagueId}/home`, null);
  const odd = [...(home?.live ?? []), ...(home?.today ?? []), ...results].filter((m) => !['final', 'walkover', 'retired', 'disqualified', 'not_played', 'scheduled'].includes(m.statusCode));
  if ((home?.live?.length || odd.length) && existsSync(path.resolve(here, '../../.loglig-dump'))) {
    appendFileSync(path.resolve(here, '../../.loglig-dump/live-probe.log'), `${new Date().toISOString()} ${c.CompetitionTitle}: live ${home?.live?.length ?? 0}, unknown status ${odd.length}\n${JSON.stringify([...(home?.live ?? []).slice(0, 3), ...odd.slice(0, 3)])}\n`);
  }
}
// While the tournament API is blocked (a cooldown) the open day list (GetTennisUnionGames, not blocked) still carries every game with its sets: today's and yesterday's singles games of the
// competitions that are on are sent the same way (the site only fills in a match it has, and only when the score is a finished match).
if (apiBlockedUntil() && liveComps.length) {
  const titles = new Set(liveComps.map((x) => x.c.CompetitionTitle));
  const day = (back) => new Date(Date.now() - back * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  let fromList = 0;
  for (const d of [day(0), day(1)]) {
    const list = await getJson(`${API}/NewUnion/GetTennisUnionGames/${UNION}/${d}`, null);
    for (const g of list?.UnionCompetitionGames ?? []) {
      if (!titles.has(g.CompetitionName) || !g.FirstPlayerName || !g.SecondPlayerName || g.FirstPairPlayerId || g.SecondPairPlayerId || !g.SetsScores?.length) continue;
      games.push({ competition: g.CompetitionName, category: g.CategoryName, a: g.FirstPlayerName, b: g.SecondPlayerName, sets: g.SetsScores.map((s) => ({ a: s.FirstPlayerScore, b: s.SecondPlayerScore })) });
      fromList++;
    }
  }
  console.log(`tournament API blocked: ${fromList} games with scores taken from the day list`);
}
console.log(`app results: ${games.length} finished singles matches in the competitions that are on`);
for (let i = 0; i < games.length && push; i += 1500) {
  const res = await fetch(`${site}/api/sync/loglig`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CRON_SECRET}` }, body: JSON.stringify({ kind: 'live-games', games: games.slice(i, i + 1500) }) });
  console.log('live games', res.status, (await res.text()).slice(0, 200));
}

// 1b. The draws themselves from the same API (the tree with each match's position, the order of play for times and courts): who plays next, new rounds, the schedule.
//     Sent only when a competition's draws changed since the last run (a hash kept in .loglig-dump), so the database is written when something happened.
//     Categories the API has no draw for yet are the only ones left to the draw pages below.
const hashFile = path.resolve(here, '../../.loglig-dump/live-draws-hash.json');
let hashes = {};
try { hashes = JSON.parse(readFileSync(hashFile, 'utf8')); } catch { /* first run */ }
const apiCats = new Set(); // category ids (TeamId) the API gave a draw for
for (const { c, leagueId, t } of liveComps) {
  let api;
  try { api = await competitionFromApi(leagueId, FRESH_MS); } catch (e) { console.warn(`!! ${t.name}: draws from the API failed (${e.message}), left to the draw pages`); continue; }
  for (const k of [...api.categories, ...api.doubles]) apiCats.add(Number(k.source));
  console.log(`${t.name}: ${api.categories.length} categories with draws from the API, ${api.categories.reduce((n, k) => n + k.matches.length, 0)} matches; ${api.doubles.length} doubles draws, ${api.doubles.reduce((n, k) => n + k.matches.length, 0)} matches`);
  if (!api.categories.length && !api.doubles.length) continue;
  const hash = createHash('sha1').update(JSON.stringify([api.categories, api.doubles])).digest('hex');
  if (hashes[t.name] === hash) { console.log('  unchanged since the last run, nothing sent'); continue; }
  if (!push) continue;
  const doc = { kind: 'competition', resultsOnly: true, name: t.name, start: String(t.startDate).slice(0, 10), end: String(t.endDate).slice(0, 10), feeShekel: 0, level: 'NATIONAL', venues: [], categories: api.categories, doubles: api.doubles };
  const res = await fetch(`${site}/api/sync/loglig`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CRON_SECRET}` }, body: JSON.stringify(doc) });
  console.log('  draws', res.status, (await res.text()).slice(0, 200));
  if (res.ok) { hashes[t.name] = hash; writeFileSync(hashFile, JSON.stringify(hashes)); }
}

// 2. Draw pages (rate limited by Loglig): a full read is only needed for what the day list cannot tell (who plays next, new draws, schedule), so about once an hour
const hourAgo = Date.now() - 50 * 60 * 1000;
let lastHtml = 0;
try { lastHtml = statSync(htmlStamp).mtimeMs; } catch { /* never */ }
if (coolUntil > Date.now()) { console.log(`Loglig asked us to wait: draw pages skipped until ${new Date(coolUntil).toISOString()}`); process.exit(0); }
if (!args.includes('--force') && lastHtml > hourAgo) { console.log('draw pages were read less than 50 minutes ago, skipping'); process.exit(0); }
if (push) writeFileSync(htmlStamp, new Date().toISOString());
const lists = [];
for (const season of SEASONS) for (const ep of ['CompetitionsYouth', 'CompetitionsSenior', 'CompetitionsAdult', 'CompetitionsDaily']) lists.push(...(await getJson(`${API}/Union/${ep}/${UNION}?seasonId=${season}`, [])).map((c) => ({ ...c, season })));

let sent = 0;
for (const c of lists) {
  const t = matchLive(c);
  if (!t) continue;
  const categories = [], doubles = [];
  for (const k of c.categoriLIstItem ?? []) {
    if (apiCats.has(k.TeamId)) continue; // the API already gave this draw
    try {
      const page = await readCategory(k.TeamId, c.season);
      if (!page || !page.matches.length) continue;
      if (page.competition && norm(page.competition) !== norm(c.CompetitionTitle) && !norm(page.competition).includes(norm(c.CompetitionTitle)) && !norm(c.CompetitionTitle).includes(norm(page.competition))) continue;
      const dbl = buildDoubles(page, '', k.TeamId);
      if (dbl && !doubles.some((x) => x.name === dbl.name)) doubles.push(dbl);
      const cat = buildCategory(page, '', k.TeamId);
      if (cat && !categories.some((x) => x.name === cat.name)) categories.push(cat);
    } catch (e) {
      if (!(e instanceof RateLimited)) continue;
      console.warn(`!! Loglig rate limit: ${e.message}. Nothing is sent for ${t.name}; the next runs wait it out.`);
      writeFileSync(coolFile, JSON.stringify({ until: Date.now() + e.seconds * 1000 }));
      process.exit(0);
    }
  }
  const matches = categories.reduce((n, k) => n + k.matches.length, 0);
  console.log(`${t.name}: ${categories.length} categories with draws, ${matches} matches, ${doubles.length} doubles draws (${doubles.reduce((n, k) => n + k.matches.length, 0)} matches)`);
  if (!categories.length && !doubles.length) continue;
  const doc = { kind: 'competition', resultsOnly: true, name: t.name, start: String(t.startDate).slice(0, 10), end: String(t.endDate).slice(0, 10), feeShekel: 0, level: 'NATIONAL', venues: [], categories, doubles };
  if (!push) continue;
  const res = await fetch(`${site}/api/sync/loglig`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CRON_SECRET}` }, body: JSON.stringify(doc) });
  console.log(res.status, (await res.text()).slice(0, 200));
  sent++;
}
console.log(push ? `sent ${sent} competition(s)` : 'dry run: nothing sent (use --push)');

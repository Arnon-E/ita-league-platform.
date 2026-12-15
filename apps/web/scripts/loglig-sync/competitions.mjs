// Mirrors public ITA youth competitions (details, categories, players, matches, results) into this app. No login.
//
//   node scripts/loglig-sync/competitions.mjs                       # latest 3 national competitions, dry run (saves JSON only)
//   node scripts/loglig-sync/competitions.mjs --limit 10            # more
//   node scripts/loglig-sync/competitions.mjs --all                 # everything listed
//   node scripts/loglig-sync/competitions.mjs --list national,regional,seniors --all --recent 30
//                                                                   # several listings; --recent N = skip competitions that ended more than N days ago
//   node scripts/loglig-sync/competitions.mjs --push --url http://localhost:3100   # send to a site (CRON_SECRET from env / .env.production.local)
//   ... --only "סוכות 2026" --only "קיץ 1 2026"                                  # just these competitions (a repair)
//
// Read-only against ita.co.il and loglig.com: plain GETs, ~1 request/second.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ageOf, buildCategory, buildDoubles, genderOf, israelToUtc, koRound, parseCategoryPage, parseCompetitionPage, sameCompetition } from './parse.mjs';

import { loglogSeasons } from './seasons.mjs';
import { apiBlockedUntil, apiRequestsMade, blockPages, competitionFromApi, pagesBlockedUntil } from './api-draws.mjs';
import { ORG_URL, buildTsCompetition, parseOrgList, readTournament, sameMasters, session as tsSession } from './tournamentsoftware.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
process.on('exit', () => console.log(`API requests this run: ${apiRequestsMade()}`));
const OUT = process.env.LOGLIG_DUMP_DIR ? path.resolve(process.env.LOGLIG_DUMP_DIR) : path.resolve(here, '../../.loglig-dump'); // LOGLIG_DUMP_DIR: where the development syncs keep their data
const slug = (s) => 'https://ita.co.il/' + encodeURI(s) + '/';
// every competition listing on ita.co.il: key -> { url, level, section }
const LISTS = {
  national: { url: slug('תחרויות-נוער-ארציות'), level: 'NATIONAL', section: 'YOUTH' },
  regional: { url: slug('תחרויות-נוער-אזוריות'), level: 'REGIONAL', section: 'YOUTH' },
  'youth-intl': { url: slug('תחרויות-נוער-בינלאומיות'), level: 'INTERNATIONAL', section: 'YOUTH' },
  u10: { url: slug('תחרויות-נוער-סבב-גילאי-10'), level: 'CIRCUIT', section: 'YOUTH' },
  'masters-national': { url: slug('תחרויות-סניורים-לאומיות'), level: 'NATIONAL', section: 'MASTERS' },
  'masters-intl': { url: slug('תחרויות-סניורים-בינלאומיות'), level: 'INTERNATIONAL', section: 'MASTERS' },
  'masters-other': { url: slug('תחרויות-סניורים-תחרויות-נוספות'), level: 'NATIONAL', section: 'MASTERS' },
  'adults-national': { url: slug('תחרויות-בוגרים-לאומיות'), level: 'NATIONAL', section: 'ADULTS' },
  'adults-itf': { url: slug('תחרויות-בוגרים-itf'), level: 'INTERNATIONAL', section: 'ADULTS' },
  'adults-atp': { url: slug('תחרויות-בוגרים-atp'), level: 'INTERNATIONAL', section: 'ADULTS' },
  'adults-special': { url: slug('תחרויות-בוגרים-אירועים-מיוחדים'), level: 'NATIONAL', section: 'OTHER' },
};

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const push = args.includes('--push');
const limit = args.includes('--all') ? Infinity : Number(opt('--limit', 3));
const listArg = opt('--list', 'national');
const listNames = listArg === 'all' ? Object.keys(LISTS) : listArg.split(',');
const recentDays = args.includes('--recent') ? Number(opt('--recent', 30)) : Infinity;
// --only "name part" (repeatable): import just the competitions whose name contains one of them (a targeted repair)
const only = args.flatMap((a, i) => (a === '--only' && args[i + 1] ? [args[i + 1]] : []));

function loadEnv(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]));
}
const env = { ...loadEnv(path.resolve(here, '../../.env.production.local')), ...process.env };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    await sleep(700 * i);
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (ITA data mirror, read-only)' } });
      if (r.ok) return r.text();
      if (r.status < 500 || i >= tries) throw new Error(`${r.status} ${url}`);
    } catch (e) {
      if (i >= tries || /^\d{3} /.test(String(e.message))) throw e;
    }
  }
}

// Draws from the Loglig app's public tournament API (api-draws.mjs): open, structured, and it names the winner of a walkover or a retirement. The draw pages
// (loglig.com:2053) are only read for what the API does not have: doubles, and categories whose draw it does not show yet. Each category of the ita.co.il and
// app lists carries a TeamId, which is the API's category id; the app lists tell which competition (league) a TeamId belongs to.
const teamLeague = new Map(); // TeamId -> leagueId
let teamIndexReady = null;
function ensureTeamIndex() {
  teamIndexReady ??= (async () => {
    let ids = (await loglogSeasons()).recent;
    if (opt('--seasons', 'current') === 'all') { try { ids = JSON.parse(await get('https://loglig.com:8443/api/Leauges/AthleticsSeasons/38')).map((x) => x.Id); } catch { /* keep recent */ } }
    for (const season of ids) for (const ep of ['CompetitionsYouth', 'CompetitionsAdult', 'CompetitionsSenior', 'CompetitionsDaily']) {
      let groups = [];
      try { groups = JSON.parse(await get(`https://loglig.com:8443/api/Union/${ep}/38?seasonId=${season}`)); } catch { continue; }
      for (const g of groups) for (const c of g.categoriLIstItem ?? []) if (c.TeamId && c.Id) teamLeague.set(Number(c.TeamId), Number(c.Id));
    }
  })();
  return teamIndexReady;
}
// (declared before the first competition is read: readDrawPage runs from readCompetition)
const drawFailures = [];
let drawBlocked = false;
let blockedReads = 0; // draw pages not read because Loglig has blocked them (429): waiting ten minutes and running again does not help, so these are not "DRAW PAGE FAILED"
const apiComps = new Map(); // leagueId -> Promise of the competition's singles categories
let apiFailures = 0; // reads of the API that failed in this run: a competition that looks empty after one is not remembered as empty
/** The category the API has for a draw-page id (TeamId), or null: not on the API, a doubles draw, or no draw there yet. `label` is the ita.co.il section ("מוקדמות", "בית הגמר"). */
async function apiCategory(teamId, label = '') {
  if (args.includes('--html-only')) return null;
  await ensureTeamIndex();
  const leagueId = teamLeague.get(Number(teamId));
  if (!leagueId) return null;
  // a copy another run on this PC (the live site's sync, the dev site's, an earlier pass) read in the last 90 minutes is used, so the API is asked once for all of them
  if (!apiComps.has(leagueId)) apiComps.set(leagueId, competitionFromApi(leagueId, 90 * 60 * 1000).catch((e) => { apiFailures++; console.warn('  public API failed for league', leagueId, String(e.message).slice(0, 80)); return null; }));
  const comp = await apiComps.get(leagueId);
  const single = comp?.categories.find((k) => k.source === String(teamId));
  const pairs = comp?.doubles.find((k) => k.source === String(teamId));
  const cat = single ?? pairs;
  if (!cat) return null;
  return { competition: comp.name, isDoubles: !single, cat: label && !cat.name.includes(label) ? { ...cat, name: `${cat.name} · ${label}` } : cat };
}

// 1) which competitions exist (per listing, so each keeps its level)
async function listCompetitions(name) {
  const listUrl = LISTS[name]?.url ?? name;
  const found = [];
  for (let page = 1; page <= 15; page++) {
    let html;
    try { html = await get(page === 1 ? listUrl : `${listUrl}?jsf=jet-engine&pagenum=${page}`); } catch (e) { if (page === 1) throw e; break; }
    const links = [...new Set([...html.matchAll(/href="(https:\/\/ita\.co\.il\/competitions\/[^"#?]+\/?)"/g)].map((m) => m[1]))];
    const fresh = links.filter((l) => !found.includes(l));
    if (!fresh.length) break;
    found.push(...fresh);
    if (found.length >= limit) break;
  }
  return found.slice(0, limit).map((url) => ({ url, list: name }));
}

const levelOf = (list, name) => (/^סבב/.test(name) ? 'CIRCUIT' : LISTS[list]?.level ?? 'NATIONAL');
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (d) => Math.floor((Date.parse(today) - Date.parse(d)) / 86400000);

/** A parsed category page -> normalized category (knockout rounds numbered from the first round, groups as round 1). */
// 2) one competition -> normalized document (draws and results when published, otherwise the planned categories)
async function readCompetition({ url, list }) {
  const c = parseCompetitionPage(await get(url), url);
  if (only.length && !only.some((o) => c.name.includes(o))) return { skipped: 'not in --only', name: c.name, url };
  if (!c.start || !c.end) return { skipped: 'no dates', name: c.name, url };
  if (daysAgo(c.end) > recentDays) return { skipped: 'finished long ago', name: c.name, url };
  const cats = [], doubles = [];
  {
    for (const ref of c.categories) {
      const label0 = ref.section === 'qualifying' ? 'מוקדמות' : ref.section === 'finals' ? 'בית הגמר' : '';
      const fromApi = await apiCategory(ref.id, label0);
      if (fromApi) {
        if (sameCompetition(fromApi.competition, c.name)) (fromApi.isDoubles ? doubles : cats).push(fromApi.cat); // some pages embed another competition's draws
        continue;
      }
      const page = await readDrawPage(ref.id, ref.seasonId, c.name); // retried, and a failed read is reported
      if (!page?.matches.length) continue;
      // some competition pages still embed another competition's draws: keep only pages that belong to this one
      if (page.competition && !sameCompetition(page.competition, c.name)) continue;
      const label = ref.section === 'qualifying' ? 'מוקדמות' : ref.section === 'finals' ? 'בית הגמר' : '';
      const cat = buildCategory(page, label, ref.id);
      if (cat) cats.push(cat);
      const dbl = buildDoubles(page, label, ref.id);
      if (dbl) doubles.push(dbl);
    }
  }
  if (!cats.length) for (const p of c.planned) cats.push({ name: p.name, source: '', gender: p.gender, age: p.age, format: 'KNOCKOUT', matches: [] });
  return {
    kind: 'competition', name: c.name, start: c.start, end: c.end, feeShekel: c.feeShekel, level: levelOf(list, c.name), section: LISTS[list]?.section ?? 'YOUTH', sourceUrl: url,
    registerUrl: c.registerUrl, registrationCloses: c.registrationCloses ? israelToUtc(c.registrationCloses) : null,
    isDoubles: c.isDoubles, venues: c.venues, contacts: c.contacts, places: c.places, categories: cats, doubles,
  };
}

mkdirSync(OUT, { recursive: true });
const urls = [];
for (const n of listNames) {
  console.log('Listing competitions from', decodeURI(LISTS[n]?.url ?? n));
  for (const x of await listCompetitions(n)) if (!urls.some((u) => u.url === x.url)) urls.push(x);
}
console.log(`${urls.length} competition(s)
`);

const docs = [];
// With --recent, a page of a competition found to be over is not fetched again for 14 days (the page fetches are what makes a daily run take half an hour);
// ita-ended.json is shared by the live and dev syncs.
const endedFile = path.resolve(here, '../../.loglig-dump/ita-ended.json');
let ended = {};
try { ended = JSON.parse(readFileSync(endedFile, 'utf8')); } catch { /* none remembered yet */ }
for (const k of Object.keys(ended)) if (daysAgo(ended[k]) >= 14) delete ended[k];
let skippedKnown = 0;
for (const url of urls) {
  try {
    if (recentDays !== Infinity && !only.length && url.url in ended) { skippedKnown++; continue; }
    const d = await readCompetition(url);
    if (d.skipped === 'finished long ago') ended[url.url] = today;
    if (d.skipped) { console.log(`- skipped (${d.skipped}): ${d.name}`); continue; }
    const matchCount = d.categories.reduce((n, c) => n + c.matches.length, 0);
    const players = new Set(d.categories.flatMap((c) => c.matches.flatMap((m) => [m.a.name, m.b.name])));
    console.log(`- ${d.name}  ${d.start}..${d.end}  fee ${d.feeShekel}  ${d.categories.length} categories  ${matchCount} matches  ${players.size} players`);
    docs.push(d);
  } catch (e) { console.warn('  failed', decodeURI(url.url), String(e.message).slice(0, 80)); }
}
if (skippedKnown) console.log(`${skippedKnown} competition page(s) not fetched: known to be over`);
if (push && recentDays !== Infinity && !only.length) { try { writeFileSync(endedFile, JSON.stringify(ended)); } catch { /* fetched again next time */ } }
// 3) the Loglig app's lists (what the app shows under Youth / Adults / Masters / Daily), read from the same public endpoint the app calls.
//    Each category carries a TeamId = the id of its public draw page, so this also finds draws the ITA site does not link correctly.
const APP_API = 'https://loglig.com:8443/api/Union';
const APP_LISTS = [['CompetitionsYouth', 'YOUTH'], ['CompetitionsAdult', 'ADULTS'], ['CompetitionsSenior', 'MASTERS'], ['CompetitionsDaily', 'OTHER']];
const appLevel = (name) => (/^סבב/.test(name) ? 'CIRCUIT' : /אזורית/.test(name) ? 'REGIONAL' : /ITF|בינלאומ|ATP/.test(name) ? 'INTERNATIONAL' : 'NATIONAL');
// the seasons come from Loglig (seasons.mjs): the newest two, so a new season's competitions are found on their own
const SEASONS = await loglogSeasons();

async function readAppCompetitions(seasonIds) {
  const byTitle = new Map();
  for (const season of seasonIds) for (const [ep, section] of APP_LISTS) {
    let groups = [];
    try { groups = JSON.parse(await get(`${APP_API}/${ep}/38?seasonId=${season}`)); } catch (e) { console.warn('  app list failed', ep, season, String(e.message).slice(0, 60)); continue; }
    for (const g of groups) {
      const title = (g.CompetitionTitle ?? '').trim();
      if (!title || /^(טסט|בדיקה|test)(?=\s|$)/i.test(title)) continue;
      const entry = byTitle.get(title) ?? { title, section, season, categories: [], players: 0 };
      for (const c of g.categoriLIstItem ?? []) if (c.TeamId && !entry.categories.some((x) => x.TeamId === c.TeamId)) entry.categories.push(c);
      entry.players = Math.max(entry.players, g.categoriPlayersNum ?? 0);
      byTitle.set(title, entry);
    }
  }
  return [...byTitle.values()];
}

/** Sorted ISO dates without stragglers: from each end, dates separated from the next by more than 14 days are cut. */
function trimOutliers(dates) {
  const gap = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
  let lo = 0, hi = dates.length - 1;
  while (hi - lo >= 2 && gap(dates[hi - 1], dates[hi]) > 14) hi--;
  while (hi - lo >= 2 && gap(dates[lo], dates[lo + 1]) > 14) lo++;
  return dates.slice(lo, hi + 1);
}

// Draw pages the app lists: a page that does not exist for a season answers HTTP 500/404 (try the next season); anything else (the site down, a timeout,
// 429/502/503/504) is a failed read and is tried again a few times, then reported loudly: a run that silently saw "no draws" used to push empty competitions.
async function readDrawPage(teamId, season, title) {
  if (drawBlocked || pagesBlockedUntil()) { blockedReads++; return null; } // later competitions of the run are partial too; another run's block (live-results, app-new, the dev sync) counts
  const url = `https://loglig.com:2053/LeagueTable/SchedulesForTennisCompetition/${teamId}?seasonId=${season}`;
  for (let attempt = 1; ; attempt++) {
    try { return parseCategoryPage(await get(url, 1)); } catch (e) {
      const msg = String(e.message);
      if (/^(404|500) /.test(msg)) return null; // no such page for this season
      if (/^429 /.test(msg)) { // Loglig asks to stop: more reads only prolong the block
        if (!drawBlocked) { drawBlocked = true; blockedReads++; blockPages(3600); console.warn(`  !! DRAW PAGES BLOCKED: Loglig rate limit (429), no more draw pages are read in this run or by the other syncs for an hour: ${title}`); }
        return null;
      }
      if (attempt >= 4) { drawFailures.push({ title, teamId, season, msg: msg.slice(0, 80) }); console.warn(`  !! DRAW PAGE FAILED after ${attempt} tries: ${title} (category ${teamId}, season ${season}): ${msg.slice(0, 80)}`); return null; }
      await sleep(2000 * attempt * attempt);
    }
  }
}

async function mergeAppCompetitions(docs) {
  // --seasons all: every season the app knows (history); default: the two newest
  let seasonIds = SEASONS.recent;
  if (opt('--seasons', 'current') === 'all') {
    try { seasonIds = JSON.parse(await get(`https://loglig.com:8443/api/Leauges/AthleticsSeasons/38`)).map((x) => x.Id); } catch { /* keep current */ }
  }
  const apps = await readAppCompetitions(seasonIds);
  console.log(`\nLoglig app: ${apps.length} competitions`);
  let added = 0, enriched = 0, skippedOld = 0;
  // With --recent, a competition that is over is not read again (each read is several requests to Loglig): its end date comes from the app's list of competitions (not
  // rate limited), and one found to be empty or long over is remembered for 3 days in old-competitions.json (shared by the live and dev syncs). The hourly app-new.mjs
  // catches a draw published meanwhile.
  await ensureTeamIndex();
  const ends = new Map(); // leagueId -> end date
  try { for (const c of JSON.parse(await get('https://loglig.com:8443/api/NewUnion/GetUnionCompetitions/38'))) if (c.LeagueId && c.LeagueEndDate) ends.set(Number(c.LeagueId), String(c.LeagueEndDate).slice(0, 10)); } catch { /* every competition is read */ }
  const idleFile = path.resolve(here, '../../.loglig-dump/old-competitions.json');
  let idle = {};
  try { idle = JSON.parse(readFileSync(idleFile, 'utf8')); } catch { /* none remembered */ }
  for (const t of Object.keys(idle)) if (daysAgo(idle[t]) >= 3) delete idle[t];
  for (const a of apps) {
    if (only.length && !only.some((o) => a.title.includes(o)) && !docs.some((d) => sameCompetition(d.name, a.title))) continue;
    try {
      const doc = docs.find((d) => sameCompetition(d.name, a.title));
      if (doc && daysAgo(doc.end) > recentDays) continue;
      if (!doc && recentDays !== Infinity) {
        const end = ends.get(teamLeague.get(Number(a.categories[0]?.TeamId)));
        if ((end && end >= '2000' && daysAgo(end) > recentDays) || a.title in idle) { skippedOld++; continue; }
      }
      const failsBefore = apiFailures;
      const cats = [], dbls = [];
      for (const c of a.categories) {
        const fromApi = await apiCategory(c.TeamId);
        if (fromApi) { const into = fromApi.isDoubles ? dbls : cats; if (!into.some((x) => x.name === fromApi.cat.name)) into.push(fromApi.cat); continue; }
        let page = null;
        for (const season of [a.season, ...SEASONS.recent].filter((x, i, arr) => arr.indexOf(x) === i)) {
          const p = await readDrawPage(c.TeamId, season, a.title);
          if (p?.matches.length) { page = p; break; }
        }
        if (!page) continue;
        if (page.competition && !sameCompetition(page.competition, a.title) && !(doc && sameCompetition(page.competition, doc.name))) continue;
        const dbl = buildDoubles(page, '', c.TeamId);
        if (dbl && !dbls.some((x) => x.source === dbl.source)) dbls.push(dbl);
        const cat = buildCategory(page, '', c.TeamId);
        if (cat && !cats.some((x) => x.name === cat.name)) cats.push(cat);
      }
      if (doc) {
        doc.section = a.section;
        // add the app's draws to the competition page's, one category per Loglig draw page (`source`; the two sites label the same
        // draw differently, "בנים 12 · בית הגמר" / "בנים 12"): the version with more matches wins, the app's on a tie; never fewer than before
        let changed = false;
        for (const cat of cats) {
          let i = doc.categories.findIndex((x) => x.source && x.source === cat.source);
          if (i < 0) i = doc.categories.findIndex((x) => x.name === cat.name);
          if (i < 0) { doc.categories.push(cat); changed = true; } else if (cat.matches.length >= doc.categories[i].matches.length) { doc.categories[i] = cat; changed = true; }
        }
        // the doubles the same way, one per draw page
        doc.doubles = doc.doubles ?? [];
        for (const dbl of dbls) {
          const i = doc.doubles.findIndex((x) => x.source === dbl.source || x.name === dbl.name);
          if (i < 0) { doc.doubles.push(dbl); changed = true; } else if (dbl.matches.length >= doc.doubles[i].matches.length) { doc.doubles[i] = dbl; changed = true; }
        }
        // a name now used twice (two draw pages): keep the larger
        doc.categories = doc.categories.filter((x, k, all) => !all.some((y, j) => j !== k && y.name === x.name && (y.matches.length > x.matches.length || (y.matches.length === x.matches.length && j < k))));
        if (changed) { doc.categories = doc.categories.filter((x) => x.matches.length || !doc.categories.some((y) => y.matches.length)); enriched++; }
        continue;
      }
      // Loglig's empty date (01/01/1753) is not a date; an app-only competition that ended long ago is history, same as on the ita.co.il path
      // one mistyped match date (a month after everything else) must not stretch the competition: dates cut off by a gap of over 14 days are dropped
      const all = trimOutliers([...cats, ...dbls].flatMap((c) => c.matches.map((m) => m.start)).filter((d) => d >= '2000').sort());
      const readOk = apiFailures === failsBefore && !drawBlocked && !apiBlockedUntil() && !pagesBlockedUntil(); // an empty result after a failed read says nothing
      if (!all.length) { console.log(`- app only, no dates yet: ${a.title}`); if (readOk && recentDays !== Infinity) idle[a.title] = today; continue; }
      if (daysAgo(all[all.length - 1].slice(0, 10)) > recentDays) { if (readOk) idle[a.title] = today; continue; }
      docs.push({
        kind: 'competition', name: a.title, start: all[0].slice(0, 10), end: all[all.length - 1].slice(0, 10), feeShekel: 0, level: appLevel(a.title), section: a.section,
        sourceUrl: '', registerUrl: '', registrationCloses: null, isDoubles: false, venues: [], categories: cats, doubles: dbls,
      });
      added++;
      console.log(`- + from the app: ${a.title}  ${cats.length} categories  ${cats.reduce((n, c) => n + c.matches.length, 0)} matches`);
    } catch (e) { console.warn('  app competition failed', a.title, String(e.message).slice(0, 80)); }
  }
  if (push && recentDays !== Infinity) { try { writeFileSync(idleFile, JSON.stringify(idle)); } catch { /* read again next time */ } }
  console.log(`Loglig app: ${added} added, ${enriched} enriched with draws, ${skippedOld} skipped as over or empty\n`);
  if (drawFailures.length) console.warn(`!! ${drawFailures.length} Loglig draw page(s) could not be read (see "DRAW PAGE FAILED" above): those competitions keep what the site already has; run again once Loglig answers.`);
  if (blockedReads) console.warn(`!! ${blockedReads} draw page read(s) skipped: Loglig has blocked the draw pages (429). Those competitions keep what the site already has; the next syncs wait the block out.`);
}

if (listArg === 'all' || args.includes('--app')) await mergeAppCompetitions(docs);
// 4) Masters competitions: their draws, schedules and results live on tournamentsoftware.com (the Israel Masters Tennis Tour), not on Loglig.
//    Each tournament there is matched to its ita.co.il page by city and year, so the name, dates, venue and links stay the ita.co.il ones.
let itaMasters = null; // lazily read: the newest national Masters competitions of ita.co.il, as documents without draws
async function itaMastersIndex() {
  if (itaMasters) return itaMasters;
  itaMasters = [];
  for (const { url } of (await listCompetitions('masters-national')).slice(0, 16)) {
    try {
      const c = parseCompetitionPage(await get(url), url);
      if (c.name && c.start && c.end) itaMasters.push({ kind: 'competition', name: c.name, start: c.start, end: c.end, feeShekel: c.feeShekel, level: 'NATIONAL', section: 'MASTERS', sourceUrl: url, registerUrl: c.registerUrl, registrationCloses: c.registrationCloses ? israelToUtc(c.registrationCloses) : null, isDoubles: false, venues: c.venues, contacts: c.contacts, categories: [], doubles: [] });
    } catch (e) { console.warn('  ita masters page failed', decodeURI(url), String(e.message).slice(0, 60)); }
  }
  return itaMasters;
}

async function mergeTournamentSoftware(docs) {
  const since = Number(opt('--ts-since', 2025));
  const ts = tsSession();
  const org = parseOrgList(await ts.get(ORG_URL)).filter((t) => Number(t.end.slice(0, 4)) >= since && daysAgo(t.end) <= recentDays);
  console.log(`
Tournamentsoftware: ${org.length} Masters tournament(s) since ${since}`);
  let filled = 0;
  for (const t of org) {
    try {
      const same = (n) => sameMasters(t.name, n);
      let doc = docs.find((d) => d.section === 'MASTERS' && same(d.name));
      if (!doc && only.length && !only.some((o) => t.name.includes(o))) continue;
      const data = await readTournament(ts, t.id);
      const { categories, doubles } = buildTsCompetition(data.raw, data.draws);
      // what the hourly refresh (masters-live.mjs) starts from: it then re-reads only the current day
      mkdirSync(path.join(OUT, 'ts-cache'), { recursive: true });
      writeFileSync(path.join(OUT, 'ts-cache', `${t.id}.json`), JSON.stringify({ at: Date.now(), raw: data.raw, draws: data.draws }), 'utf8');
      if (!categories.length && !doubles.length) { console.log(`- no matches yet: ${t.name}`); continue; }
      if (!doc) {
        const ita = (await itaMastersIndex()).find((d) => same(d.name));
        doc = ita ? { ...ita } : { kind: 'competition', name: t.name, start: t.start, end: t.end, feeShekel: 0, level: 'NATIONAL', section: 'MASTERS', sourceUrl: '', registerUrl: '', registrationCloses: null, isDoubles: false, venues: [], contacts: [], categories: [], doubles: [] };
        docs.push(doc);
      }
      doc.section = 'MASTERS';
      doc.categories = categories; doc.doubles = doubles;
      filled++;
      console.log(`- + from tournamentsoftware: ${doc.name} <- ${t.name}  ${categories.length} categories, ${doubles.length} doubles, ${data.raw.length} matches`);
    } catch (e) { console.warn('  tournamentsoftware failed', t.name, String(e.message).slice(0, 80)); }
  }
  console.log(`Tournamentsoftware: ${filled} filled
`);
}

if (listArg === 'all' || args.includes('--ts')) await mergeTournamentSoftware(docs);
// 4b) Tennis Europe events held in Israel (te.tournamentsoftware.com): details, and draws and results once published
if ((listArg === 'all' || args.includes('--te')) && !only.length) {
  try {
    const { readTennisEurope } = await import('./te.mjs');
    const events = (await readTennisEurope({ year: Number(today.slice(0, 4)) })).filter((d) => daysAgo(d.end) <= recentDays);
    for (const d of events) { docs.push(d); console.log(`- + Tennis Europe: ${d.name}  ${d.start}..${d.end}  ${d.categories.length + d.doubles.length} draws`); }
  } catch (e) { console.warn('  tennis europe failed', String(e.message).slice(0, 100)); }
}
writeFileSync(path.join(OUT, 'competitions.json'), JSON.stringify(docs), 'utf8');
console.log(`\nSaved ${docs.length} competition(s) to ${OUT}\\competitions.json`);
if (!push) { console.log('Dry run (nothing sent). Add --push --url <site> to import.'); process.exit(0); }

const base = (opt('--url', env.PUBLIC_URL ?? '')).replace(/\/$/, '');
if (!base || !env.CRON_SECRET) { console.error('--push needs a site URL and CRON_SECRET (env or apps/web/.env.production.local).'); process.exit(1); }
let failed = 0;
for (const d of docs) {
  // a draw page that could not be read leaves its category out of the document: the import keeps the site's categories that are not in it
  if (drawFailures.some((f) => sameCompetition(f.title, d.name))) d.partial = true;
  const res = await fetch(`${base}/api/sync/loglig`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CRON_SECRET}` }, body: JSON.stringify(d) });
  console.log(`push ${d.name}: ${res.status} ${(await res.text()).slice(0, 160)}`);
  if (!res.ok) failed++;
}
// 5) planned competitions from the federation's Gantt (Tennis Europe, ITF, leagues, qualifiers...): after the real ones, so those it covers are skipped
if ((listArg === 'all' || args.includes('--calendar')) && !only.length) {
  try {
    const { readPlanned, pushCalendar } = await import('./calendar.mjs');
    const planned = await readPlanned();
    console.log(`
Gantt: ${planned.length} planned competition(s)`);
    if (!(await pushCalendar(planned, base, env.CRON_SECRET))) failed++;
  } catch (e) { console.warn('  gantt failed', String(e.message).slice(0, 100)); }
}
console.log(failed ? `Done with ${failed} failure(s).` : 'Done.');
process.exit(failed ? 1 : 0);

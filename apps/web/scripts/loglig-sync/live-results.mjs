// Fresh draws, schedules and results for the competitions that are on right now. Light enough to run every 10-20 minutes:
// it reads only the competitions the site still lists as not finished (a handful), finds their categories in the Loglig app's own list
// and reads just those categories' public draw pages. Only matches and results are updated; the tournament's fee, venue, links and
// registration deadline are left alone (resultsOnly).
//
//   node scripts/loglig-sync/live-results.mjs --url <site>            # dry run: reads Loglig, sends nothing
//   node scripts/loglig-sync/live-results.mjs --push --url <site>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCategory, buildDoubles, parseCategoryPage } from './parse.mjs';
import { loglogSeasons } from './seasons.mjs';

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
async function getText(url) {
  await sleep(300);
  const r = await fetch(url);
  if (!r.ok) throw new Error(String(r.status));
  return r.text();
}
// Loglig (behind Cloudflare) answers HTTP 429 with Retry-After when it is asked too much. That is not "no draw yet": the run stops, the wait is saved,
// and the 10-minute runs that follow stay away until it is over (asking during a block only prolongs it).
const coolFile = path.resolve(here, '../../.loglig-dump/live-results-cooldown.json');
try {
  const until = JSON.parse(readFileSync(coolFile, 'utf8')).until;
  if (until > Date.now()) { console.log(`Loglig asked us to wait: skipping until ${new Date(until).toISOString()}`); process.exit(0); }
} catch { /* no cooldown saved */ }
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

const lists = [];
for (const season of SEASONS) for (const ep of ['CompetitionsYouth', 'CompetitionsSenior', 'CompetitionsAdult', 'CompetitionsDaily']) lists.push(...(await getJson(`${API}/Union/${ep}/${UNION}?seasonId=${season}`, [])).map((c) => ({ ...c, season })));

let sent = 0;
for (const c of lists) {
  const t = findLive(c.CompetitionTitle);
  if (!t) continue;
  const categories = [], doubles = [];
  for (const k of c.categoriLIstItem ?? []) {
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

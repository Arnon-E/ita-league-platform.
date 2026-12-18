# Loglig / ita.co.il sync

Scripts that mirror the federation's public data into the site. They run on a PC (no login, plain GETs, a few requests a second at
most) and send what they read to the site's `/api/sync/loglig` with `Authorization: Bearer <CRON_SECRET>` (from
`apps/web/.env.production.local`). Run them from `apps/web`. Without `--push` a script is a dry run that only saves JSON into
`apps/web/.loglig-dump/` (git-ignored: it holds personal data, including minors, so keep it on the PC).

Where each piece of data comes from, and the rules the import follows: `docs/loglig-sources.md`.

## Scheduled runs (Windows Task Scheduler)

| Task | Installed by | When | What runs | Log |
|---|---|---|---|---|
| Weekly refresh | `install-weekly-sync.bat` | Sunday 05:30 | `run-weekly-sync.bat` (each step is its own script in `sync-tasks/`, `sync-tasksun.bat <steps>` runs some): rankings, competitions (new, upcoming and the last 21 days), dedupe, rosters, photos, leagues, app data, regulations | `.loglig-dump/daily-sync.log` |
| Live | `install-rosters-sync.bat` (`.ps1`) | every 10 minutes | `run-rosters-sync.bat`: competitions new on the Loglig app (hourly), registered players and live draws / results of the competitions that are on | `.loglig-dump/rosters-sync.log` (last run only) |

Both tasks start a run missed while the PC was asleep or off as soon as it is back, also on battery (the daily one also wakes the PC). If the
PC is off for a whole day nothing runs: the first 10-minute run after that catches up the competitions being played (`app-new.mjs`).

## Scripts

| Script | What it does |
|---|---|
| `rankings.mjs` | Public ranking tables (both genders, exact birth dates) |
| `competitions.mjs` | Competitions from every ita.co.il listing plus the Loglig app's lists: details, categories, draws, schedule, results. `--list all --all` for everything, `--recent N` to skip ones that ended more than N days ago, `--seasons all` for every past season |
| `abroad.mjs` | Tennis Europe tournaments outside Israel (`te.tournamentsoftware.com` search, event pages and fact sheets) for the site's "abroad" page: dates, place, level, entry deadline, fee, hospitality. `--days N` how far ahead, `--push --url <site>` sends them; runs in the daily sync scripts |
| `te.mjs` | Tennis Europe Junior Tour events held in Israel (closed events for Israeli players, `te.tournamentsoftware.com`): details, venue, organizer, and draws/results once published. `--push --url <site>` sends them; also part of `competitions.mjs --list all` |
| `calendar.mjs` | The federation's yearly Gantt (an .xlsx linked from its "לוח תחרויות" pages) as planned competitions: name, dates, section and level only (Tennis Europe, ITF, leagues, qualifiers and finals not yet published). Dates come from where each text box sits over the day grid (`gantt.mjs`). Runs at the end of `competitions.mjs --list all`; real competitions replace the planned ones (status `PLANNED`, label "מתוכננת"). `--file x.xlsx` for a local copy |
| `app-new.mjs` | The safety net: about once an hour (8:00-22:00) from the 10-minute sync, every competition on the Loglig app that is **not on the site** is probed with one draw page and imported with `competitions.mjs` if it is being played. Catches a draw published after the daily sync (an ITF pre-qualifier out the afternoon before), a daily sync that did not run or failed to upload, and a new season. Finished ones are remembered as history (`app-new-state.json`); ones without a draw are probed again hourly (last season's: daily) |
| `seasons.mjs` | Loglig's season ids, read from Loglig (cached 12 hours): no script hard-codes a season, so a new one is followed on its own |
| `api-draws.mjs` | Draws, schedules and results of a competition from the Loglig app's open JSON API (`loglig.com:8443/api/public/tournament/<league>/...`): the draw tree with each match's position, results with walkover / retirement and the winner named, order of play for times and courts. Used by `live-results.mjs` and `competitions.mjs`; the draw pages (`:2053`, rate limited by Cloudflare) are read only for doubles and for categories the API has no draw for yet |
| (API load) | Everything that reads the open API goes through `api-draws.mjs`: a 429 is saved in `.loglig-dump/api-cooldown.json` (waited out, a look at most once a day), a run has a budget of 800 requests (`LOGLIG_API_BUDGET`), and what a run read is kept in `.loglig-dump/api-cache/` so the live site's sync, the dev site's and the daily passes (all one PC, one address) do not ask twice. Draw pages: a 429 is saved in `live-results-cooldown.json` and the daily sync does not run again for it. With `--recent`, competitions that are over or empty are not read again (`old-competitions.json`, 3 days). 2026-12-14: asking while blocked turned an hour's block into 22 days |
| `live-results.mjs` | Every 10 minutes: results and draws of the competitions that are not finished from the API (sent only when they changed), draw pages about once an hour for the categories the API lacks; a Loglig 429 is waited out (results only: fee, venue and links stay) |
| `rosters.mjs` | Who is registered in each category of the competitions that have not finished |
| `dedupe.mjs` | Repairs: a competition stored twice under the two sites' titles (keeps the copy refreshed last), import-created players left without history, birth years from Loglig's empty 1753 date. Safe to run any time |
| `photos.mjs`, `roster-photos.mjs` | Player photos and Loglig user ids, in small batches |
| `leagues.mjs` | Every team league: standings (draw page), fixtures and individual matches of each tie (app API). After a Loglig 429 the leagues not read are skipped, not pushed empty |
| `app-data.mjs` | Federation info, events, forms, sponsors, age groups, clubs with contacts and rosters |
| `regulations.mjs` | Links to every regulation / procedure / form document on ita.co.il |
| `remove-tournament.mjs` | Removes a tournament by exact name (refuses when it has payments) |
| `cleanup-pairs.mjs` | Removes doubles pairs ("A / B") stored as players by old imports |
| `import-local.ts` | Imports the saved dump straight into a local database (`DATABASE_URL`), no web server |
| `explore.mjs` | The original logged-in explorer (Edge, read-only) used to study Loglig's pages; not needed for the sync |
| `parse.mjs`, `leagues-parse.mjs` | Pure parsing helpers, unit tested in `apps/web/test` |

## Full re-import

After a change to how competitions are imported, re-read every season and then run the repair step (about 4.5 hours; it reads
everything first and uploads at the end):

```bash
node scripts/loglig-sync/competitions.mjs --list all --all --seasons all --push --url https://ita-league-platform-jpgi.vercel.app
node scripts/loglig-sync/dedupe.mjs --url https://ita-league-platform-jpgi.vercel.app
```

`upload-loglig-to-live.bat` does the one-time first upload of everything (rankings, competitions, leagues, app data, regulations).

## Notes
- Read-only against ita.co.il and loglig.com. Check Loglig's terms for automated access, and keep the federation informed.
- Imports are idempotent: a re-run refreshes what is there and never duplicates it.

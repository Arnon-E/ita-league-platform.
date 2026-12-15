// Pure parsing helpers for the public ITA / Loglig pages (no network, no side effects, unit tested).

export const MONTHS = {
  'ינואר': 1, 'פברואר': 2, 'מרץ': 3, 'אפריל': 4, 'מאי': 5, 'יוני': 6, 'יולי': 7, 'אוגוסט': 8,
  'ספטמבר': 9, 'אוקטובר': 10, 'נובמבר': 11, 'דצמבר': 12,
};

const ENT = { '&nbsp;': ' ', '&quot;': '"', '&amp;': '&', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&#8211;': '–', '&#8220;': '"', '&#8221;': '"' };
export const decode = (s) => s.replace(/&[#a-z0-9]+;/gi, (m) => ENT[m] ?? (/^&#(\d+);$/.test(m) ? String.fromCharCode(Number(m.slice(2, -1))) : m));
export const strip = (s) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** Visible text with line breaks kept at block boundaries. */
export const toLines = (html) => decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<\/(p|div|h\d|li|tr|section)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
  .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

const pad = (n) => String(n).padStart(2, '0');
const month = (w) => MONTHS[(w ?? '').replace(/^ב/, '')];

/** "18 - 20 בספטמבר 2026" | "27 בספטמבר - 3 באוקטובר 2026" | "15 בנובמבר 2026" -> { start, end } as YYYY-MM-DD, or null. */
export function parseDateRange(text) {
  const t = text.replace(/[–—]/g, '-');
  let m = t.match(/(\d{1,2})\s*(?:ב?([א-ת]+))?\s*-\s*(\d{1,2})\s*(ב?[א-ת]+)\s*(\d{4})/);
  if (m) {
    const endM = month(m[4]);
    const startM = m[2] ? month(m[2]) : endM;
    if (!endM || !startM) return null;
    const y = Number(m[5]);
    return { start: `${y}-${pad(startM)}-${pad(m[1])}`, end: `${y}-${pad(endM)}-${pad(m[3])}` };
  }
  m = t.match(/(\d{1,2})\s*(ב?[א-ת]+)\s*(\d{4})/);
  if (m && month(m[2])) { const d = `${m[3]}-${pad(month(m[2]))}-${pad(m[1])}`; return { start: d, end: d }; }
  return null;
}

/** "אתי לוי 54-459-9089" -> { name: 'אתי לוי', phone: '054-4599089' }; the page often drops the leading 0 of a mobile number. */
export function parseContact(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = t.match(/(\+?\d[\d\- ]{6,}\d)\s*$/);
  const name = (m ? t.slice(0, m.index) : t).replace(/[-:,\s]+$/, '').trim();
  let digits = m ? m[1].replace(/\D/g, '') : '';
  if (/^5\d{8}$/.test(digits)) digits = '0' + digits;
  const phone = /^0\d{9}$/.test(digits) ? `${digits.slice(0, 3)}-${digits.slice(3)}` : m ? m[1].trim() : '';
  return name || phone ? { name, phone } : null;
}

/** Competition page -> details and the list of public category pages (with the section they sit in). */
export function parseCompetitionPage(html, url = '') {
  const lines = toLines(html);
  const name = strip((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ?? [])[1] ?? '') || strip((html.match(/<title>([\s\S]*?)<\/title>/i) ?? [])[1] ?? '').replace(/\s*-\s*איגוד הטניס.*$/, '');
  const ranges = lines.filter((l) => l.startsWith('מועדי המשחקים')).map((l) => parseDateRange(l.replace(/^[^:]*:/, ''))).filter(Boolean);
  const starts = ranges.map((r) => r.start).sort();
  const ends = ranges.map((r) => r.end).sort();
  const feeLine = lines.find((l) => /^דמי השתתפות\s*:/.test(l));
  const fee = feeLine ? Number((feeLine.match(/(\d+)/) ?? [])[1] ?? 0) : 0;
  const venues = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^שם המועדון\s*:/.test(lines[i])) {
      venues.push({ club: lines[i].replace(/^[^:]*:\s*/, ''), address: (lines[i + 1] ?? '').replace(/^כתובת\s*:\s*/, '') });
    }
  }
  // where each stage is played: the page has a block per stage ("מוקדמות התחרות", "בית הגמר") with its dates, and under it a place per age group
  // ("בנים/בנות 12 - מרכז הטניס יפו", "בנים/בנות 14, 16 - מרכז הטניס חיפה"): a competition can be split between two cities
  const places = [];
  {
    let stage = '', dates = '', ages = '';
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^מוקדמות התחרות$/.test(l)) { stage = 'מוקדמות'; dates = ''; ages = ''; }
      else if (/^בית הגמר$/.test(l)) { stage = 'בית הגמר'; dates = ''; ages = ''; }
      else if (/^מועדי המשחקיםs*:/.test(l)) dates = l.replace(/^[^:]*:s*/, '').trim();
      else if (/^קטגור(?:יה|ית|יית) גילs*:/.test(l)) ages = l.replace(/^[^:]*:s*/, '').trim();
      else if (/^שם המועדוןs*:/.test(l)) places.push({ stage, dates, ages, club: l.replace(/^[^:]*:s*/, '').trim(), address: (lines[i + 1] ?? '').replace(/^כתובתs*:s*/, '').trim() });
    }
  }
  // tournament directors: "פרטי יצירת קשר : אתי לוי 54-459-9089" under each venue block (the area / age group, the club, then the contact)
  const contacts = [];
  let area = '', club = '';
  for (const l of lines) {
    if (/^קטגור(?:יה|ית|יית) גיל\s*:/.test(l)) area = l.replace(/^[^:]*:\s*/, '');
    else if (/^שם המועדון\s*:/.test(l)) club = l.replace(/^[^:]*:\s*/, '');
    else if (/^פרטי יצירת קשר\s*:/.test(l)) {
      const c = parseContact(l.replace(/^[^:]*:\s*/, ''));
      if (c) contacts.push({ area, club, ...c });
    }
  }
  // category pages and the heading they sit under
  const heads = [['qualifying', /הגרלות המוקדמות/g], ['finals', /הגרלות בית הגמר/g]];
  const found = [];
  const re = /SchedulesForTennisCompetition\/(\d+)\?seasonId=(\d+)/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(html))) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    let section = 'main', best = -1;
    for (const [key, rx] of heads) {
      rx.lastIndex = 0;
      let h; let last = -1;
      while ((h = rx.exec(html)) && h.index < m.index) last = h.index;
      if (last > best) { best = last; section = key; }
    }
    found.push({ id: m[1], seasonId: m[2], section });
  }
  // registration: the earliest listed deadline, the sign-up form link (not the generic "register to the union" forms)
  const deadlines = lines.filter((l) => l.startsWith('מועד אחרון להרשמה')).map((l) => {
    const r = parseDateRange(l.replace(/^[^:]*:/, ''));
    const tm = l.match(/(\d{1,2}):(\d{2})/);
    return r ? `${r.start}T${tm ? `${pad(tm[1])}:${tm[2]}` : '23:59'}` : null;
  }).filter(Boolean).sort();
  const form = [...html.matchAll(/href="(https?:\/\/(?:www\.)?loglig\.com\/Activity\/Form\/(\d+)[^"]*)"[^>]*>\s*(?:<[^>]+>\s*)*הרשמה לתחרות/g)].map((x) => x[1].replace(/&#038;|&amp;/g, '&'))[0] ?? '';
  const isDoubles = /זוגות/.test(name);
  const planned = [];
  for (const l of lines) {
    const m = l.match(/^קטגור(?:יה|ית|יית) גיל\s*:\s*(.+)$/);
    if (m) for (const c of expandAges(m[1], isDoubles)) if (!planned.some((p) => p.name === c.name)) planned.push(c);
  }
  return {
    url, name,
    start: starts[0] ?? null, end: ends[ends.length - 1] ?? null, feeShekel: fee, venues,
    categories: found,
    isDoubles, contacts, places,
    registrationCloses: deadlines[0] ?? null, registerUrl: form, planned,
  };
}

/** "בנים/בנות 12, 14 ובנים 16" -> [{name:'בנים 12',gender,age}, ...]; "אזור צפון - כל הגילאים" -> one open category with that text. */
export function expandAges(text, doubles = false) {
  const pre = doubles ? 'זוגות ' : '';
  const zone = (text.match(/^(.*?)\s+-\s+(?:בנים|בנות|גברים|נשים|כל)/) ?? [])[1] ?? '';
  const out = [];
  let genders = [], lastNum = false;
  for (const tok of text.replace(zone, '').match(/בנים|בנות|גברים|נשים|\d{2}(?!\d)/g) ?? []) {
    if (/^\d/.test(tok)) {
      for (const g of genders.length ? genders : ['OPEN']) {
        const word = g === 'MALE' ? 'בנים' : g === 'FEMALE' ? 'בנות' : 'פתוח';
        out.push({ name: `${pre}${word} ${tok}${zone ? ` · ${zone}` : ''}`, gender: g, age: Number(tok) });
      }
      lastNum = true;
    } else {
      if (lastNum) genders = [];
      const g = /בנים|גברים/.test(tok) ? 'MALE' : 'FEMALE';
      if (!genders.includes(g)) genders.push(g);
      lastNum = false;
    }
  }
  if (!out.length) out.push({ name: `${pre}${text.trim()}`.slice(0, 100), gender: genderOf(text), age: null });
  return out;
}

// a set may carry its tiebreak score in brackets: "7-6(4)"
const SCORE_SET = /^(\d{1,2})[-:](\d{1,2})(?:\(\d{1,2}\))?$/;

/** "6-3 7-5" | "2-6 6-4 7-10" | "6-6 Ret" -> { sets, retired, walkover }. A third set to 10 is a super tiebreak. */
export function parseScore(text) {
  const t = (text ?? '').trim();
  const retired = /ret/i.test(t);
  const walkover = /w\.?o|וו|walk/i.test(t) && !/\d-\d/.test(t);
  const sets = [];
  for (const part of t.split(/\s+/)) {
    const m = part.match(SCORE_SET);
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]);
    const superTb = sets.length === 2 && (a >= 10 || b >= 10);
    sets.push(superTb ? { a, b, superTb: true } : { a, b });
  }
  return { sets, retired, walkover };
}

/** "name - club" -> { name, club } (splits on the first " - "). */
export function parsePlayer(cell) {
  const t = (cell ?? '').trim();
  const i = t.indexOf(' - ');
  return i < 0 ? { name: t, club: '' } : { name: t.slice(0, i).trim(), club: t.slice(i + 3).trim() };
}

export function genderOf(categoryName) {
  if (/בנות|נשים|נערות|ילדות/.test(categoryName)) return 'FEMALE';
  if (/בנים|גברים|נערים|ילדים/.test(categoryName)) return 'MALE';
  return 'OPEN';
}
export const ageOf = (categoryName) => { const m = categoryName.match(/(\d{2})/); return m ? Number(m[1]) : null; };

// words that many different competitions share: "קדם מוקדמות ITF חיפה בנים" is not "קדם מוקדמות ITF רמת השרון בנים"
const GENERIC = new Set(['תחרות', 'לאומית', 'אזורית', 'ארצית', 'אליפות', 'ישראל', 'לנוער', 'גברים', 'נשים', 'בנים', 'בנות', 'מאסטרס', 'קדם', 'מוקדמות', 'ITF', 'ATP', 'עש', 'של', 'על']);
/** Same event? Equal/contained names, or the same numbers and at least two shared distinctive words (names differ between pages). */
export function sameCompetition(a, b) {
  const norm = (x) => x.replace(/["'״׳`]/g, '').replace(/[.,:\-–/]+/g, ' ').replace(/\s+/g, ' ').trim();
  const x = norm(a), y = norm(b);
  const toks = (t) => new Set(t.split(' ').filter(Boolean));
  const tx = toks(x), ty = toks(y);
  const nums = (t) => [...t].filter((w) => /^\d+$/.test(w)).sort().join(',');
  // contained names are the same event only with the same numbers: "אליפות ישראל לנוער" is not "אליפות ישראל לנוער סוכות 2026"
  if (x.includes(y) || y.includes(x)) return nums(tx) === nums(ty);
  if (nums(tx) && nums(ty) && nums(tx) !== nums(ty)) return false;
  return [...tx].filter((w) => ty.has(w) && w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w)).length >= 2;
}

/** Category page -> { competition, category, matches[] } */
export function parseCategoryPage(html) {
  const title = strip((html.match(/([^<>]{3,200}\/[^<>]{2,80}-\s*לוח משחקים ותוצאות)/) ?? [])[1] ?? '');
  const tm = title.match(/^(.*?)\s*\/\s*(.+?)\s*-\s*לוח משחקים ותוצאות$/);
  const matches = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const c = (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map(strip);
    if (c.length < 10) continue;
    const when = c[4].match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/);
    if (!when || !c[7] || !c[9]) continue;
    // Loglig prints the result from the point of view of the player on the LEFT of the row, i.e. the second one listed, so the first
    // number of every set is player b's games (checked against knockout brackets: the winner under this reading is always the one who advances).
    const parsed = parseScore(c[11] ?? '');
    const sc = { ...parsed, sets: parsed.sets.map((s) => ({ ...s, a: s.b, b: s.a })) };
    matches.push({
      done: c[0] === 'נגמר', venue: c[1], stage: c[2], slot: c[3],
      start: `${when[3]}-${when[2]}-${when[1]}T${when[4]}:${when[5]}`, kind: c[5] === 'NB' ? 'NB' : c[5] === 'St' ? 'St' : '',
      a: parsePlayer(c[7]), b: parsePlayer(c[9]), score: c[11] ?? '', ...sc,
    });
  }
  return { competition: tm?.[1] ?? '', category: tm?.[2] ?? title, matches, bracket: parseBracket(html) };
}

/** Round number for a knockout slot label "a - b": b is the round size (2 = final). a > 1 is a classification match. */
export function koRound(slot) {
  const m = slot.match(/(\d+)\s*-\s*(\d+)/);
  if (!m) return null;
  const size = Number(m[2]);
  return { place: Number(m[1]), size, depthFromFinal: Math.max(0, Math.round(Math.log2(size)) - 1) };
}

/** Israel local time "YYYY-MM-DDTHH:MM" -> ISO UTC (handles daylight saving). */
export function israelToUtc(local) {
  const [d, t] = local.split('T');
  const guess = new Date(`${d}T${t}:00Z`);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(guess).map((x) => [x.type, x.value]));
  const asIsrael = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute));
  const offset = asIsrael - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString();
}

/** A parsed category page -> the document the site imports (matches with stage, round, times and the score from player a's side). */
export function buildCategory(page, label, source) {
  return build(page, label, source, page.matches.filter((m) => !m.a.name.includes('/') && !m.b.name.includes('/'))); // pairs go to buildDoubles
}

/** The doubles of a category page ("בנים 12 זוגות"): matches whose two sides are pairs, "A / B". Same shape as buildCategory. */
export function buildDoubles(page, label, source) {
  const doc = build(page, label, source, page.matches.filter((m) => m.a.name.includes('/') && m.b.name.includes('/')));
  if (!page.bracket) return doc;
  // the draw tree is published before any knockout match is: a category can have a tree and nothing else yet
  const base = doc ?? { name: label && !page.category.includes(label) ? `${page.category} · ${label}` : page.category, source: String(source), gender: genderOf(page.category), age: ageOf(page.category), format: 'KNOCKOUT', matches: [] };
  return { ...base, bracket: page.bracket };
}

/**
 * The knockout tree of a category page. Loglig draws it in the browser from JSON inside a script ("tree_structure.nodeStructure = {...}"):
 * leaves are the pairs of the first round, every inner node is "Winner" until that match is played, then the winner's name.
 * Returns { n: name or '' (not decided yet), c: [children], t?: true when there is a third-place match } for the main draw, or null when the page has no tree.
 */
export function parseBracket(html) {
  for (const sc of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = sc[1];
    const at = body.search(/tree_structure\.chart\.container\s*=\s*"#WinnerDiv/);
    if (at < 0) continue;
    const m = body.slice(at).match(/tree_structure\.nodeStructure\s*=\s*(\{[^\n]*\});?/);
    if (!m) continue;
    let root; try { root = JSON.parse(m[1]); } catch { continue; }
    const conv = (n, depth) => {
      if (!n || typeof n !== 'object' || depth > 8) return { n: '', c: [] };
      const raw = n.text?.name; const name = strip(String(typeof raw === 'object' && raw ? raw.val ?? '' : raw ?? ''));
      return { n: /^(winner|loser|bye)?$/i.test(name) ? '' : name, c: (Array.isArray(n.children) ? n.children : []).slice(0, 2).map((x) => conv(x, depth + 1)) };
    };
    const tree = conv(root, 0);
    // Loglig draws a second small tree for the match between the two semifinal losers (places 3-4); t marks that the draw has it
    return tree.c.length ? { ...tree, ...(/#ThirdPlaceDiv/.test(body) ? { t: true } : {}) } : null;
  }
  return null;
}

function build(page, label, source, matchesIn) {
  const name = label && !page.category.includes(label) ? `${page.category} · ${label}` : page.category;
  if (!matchesIn.length) return null;
  const hasGroups = matchesIn.some((m) => /^בית\s*\d/.test(m.stage));
  // knockout depth: final = 0; classification matches (place > 1) sit in the round of their size
  const ko = matchesIn.filter((m) => !/^בית\s*\d/.test(m.stage)).map((m) => koRound(m.slot)).filter(Boolean);
  const maxDepth = ko.length ? Math.max(...ko.map((k) => k.depthFromFinal)) : 0;
  const matches = matchesIn.map((m, i) => {
    const group = (m.stage.match(/^בית\s*(\d+)/) ?? [])[1];
    const k = group ? null : koRound(m.slot);
    return {
      stage: group ? 'GROUP' : 'KO', group: group ? `בית ${group}` : undefined,
      round: group ? 1 : k ? maxDepth - k.depthFromFinal + 1 : 1, place: k?.place ?? 1, size: k?.size ?? 0, order: i,
      start: israelToUtc(m.start), kind: m.kind, venue: m.venue, done: m.done,
      a: m.a, b: m.b, sets: m.sets, retired: m.retired, walkover: m.walkover,
    };
  });
  return { name, source: String(source), gender: genderOf(page.category), age: ageOf(page.category), format: hasGroups ? 'GROUPS_KNOCKOUT' : 'KNOCKOUT', matches };
}

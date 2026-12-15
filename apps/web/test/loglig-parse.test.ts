import { describe, expect, it } from 'vitest';
import { ageOf, buildDoubles, genderOf, israelToUtc, koRound, parseBracket, parseCategoryPage, parseCompetitionPage, parseDateRange, parsePlayer, parseScore, sameCompetition } from '../scripts/loglig-sync/parse.mjs';

const leaf = (name: string) => ({ text: { name, desc: '.' }, HTMLclass: 'first-draw', children: null });
const inner = (name: string, kids: object[]) => ({ text: { name: name ? name : 'Winner', desc: '-' }, HTMLclass: null, children: kids });
/** What Loglig's schedule page carries: the main draw first, then a tiny third-place tree. */
const pageWithTree = (tree: object) => `<html><script>
  $(document).ready(function () {
    tree_structure.chart.container = "#WinnerDiv_1";
    tree_structure.nodeStructure = ${JSON.stringify(tree)};
    new Treant(tree_structure);
    tree_structure.chart.container = "#ThirdPlaceDiv_1";
    tree_structure.nodeStructure = ${JSON.stringify(inner('', [leaf('Loser'), leaf('Loser')]))};
  });</script></html>`;

describe('loglig knockout tree', () => {
  it('reads the main draw: pairs on the leaves, "" for a round not played yet, the winner\'s name once it is', () => {
    const tree = inner('', [
      inner('אבי לוי / בני כהן', [leaf('אבי לוי / בני כהן'), leaf('גדי שמש / דני ברק')]),
      inner('', [leaf('הלל אב / ויקי גל'), leaf('Bye')]),
    ]);
    expect(parseBracket(pageWithTree(tree))).toEqual({ t: true, n: '', c: [
      { n: 'אבי לוי / בני כהן', c: [{ n: 'אבי לוי / בני כהן', c: [] }, { n: 'גדי שמש / דני ברק', c: [] }] },
      { n: '', c: [{ n: 'הלל אב / ויקי גל', c: [] }, { n: '', c: [] }] },
    ] });
  });

  it('is null without a tree, or when the JSON is broken', () => {
    expect(parseBracket('<html><script>var x = 1;</script></html>')).toBeNull();
    expect(parseBracket('<script>tree_structure.chart.container = "#WinnerDiv_1"; tree_structure.nodeStructure = {not json};</script>')).toBeNull();
  });

  it('a category with a tree and no matches yet still becomes a doubles document that carries the tree', () => {
    const bracket = parseBracket(pageWithTree(inner('', [leaf('א א / ב ב'), leaf('ג ג / ד ד')])));
    const doc = buildDoubles({ competition: 'סבב', category: 'בנים 14', matches: [], bracket }, '', 7);
    expect(doc).toMatchObject({ name: 'בנים 14', source: '7', gender: 'MALE', age: 14, matches: [], bracket });
    expect(buildDoubles({ competition: 'סבב', category: 'בנים 14', matches: [], bracket: null }, '', 7)).toBeNull();
  });
});

describe('loglig page parsing', () => {
  it('reads Hebrew date ranges', () => {
    expect(parseDateRange('18 - 20 בספטמבר 2026')).toEqual({ start: '2026-09-18', end: '2026-09-20' });
    expect(parseDateRange('27 בספטמבר - 3 באוקטובר 2026')).toEqual({ start: '2026-09-27', end: '2026-10-03' });
    expect(parseDateRange('15 בנובמבר 2026')).toEqual({ start: '2026-11-15', end: '2026-11-15' });
    expect(parseDateRange('בקרוב')).toBeNull();
  });

  it('reads scores, super tiebreaks and retirements', () => {
    expect(parseScore('6-3 7-5').sets).toEqual([{ a: 6, b: 3 }, { a: 7, b: 5 }]);
    expect(parseScore('2-6 6-4 7-10').sets[2]).toEqual({ a: 7, b: 10, superTb: true });
    expect(parseScore('6-6 Ret').retired).toBe(true);
    // a set decided by a tiebreak carries its score in brackets and must not be lost (Loglig writes '7-6(4) 5-7 10-2')
    expect(parseScore('7-6(4) 5-7 10-2').sets).toEqual([{ a: 7, b: 6 }, { a: 5, b: 7 }, { a: 10, b: 2, superTb: true }]);
    expect(parseScore('6-7(5) 7-5 2-10').sets).toEqual([{ a: 6, b: 7 }, { a: 7, b: 5 }, { a: 2, b: 10, superTb: true }]);
    expect(parseScore('').sets).toEqual([]);
  });

  it('splits players, genders, ages and knockout rounds', () => {
    expect(parsePlayer('יאיר אמסלם - מרכזי הטניס והחינוך בישראל – טבריה')).toEqual({ name: 'יאיר אמסלם', club: 'מרכזי הטניס והחינוך בישראל – טבריה' });
    expect(genderOf('בנות 14')).toBe('FEMALE');
    expect(genderOf('בנים 12 פלייאוף')).toBe('MALE');
    expect(ageOf('בנים 16')).toBe(16);
    expect(koRound('1 - 2')).toMatchObject({ place: 1, size: 2, depthFromFinal: 0 });
    expect(koRound('1 - 16')).toMatchObject({ depthFromFinal: 3 });
    expect(koRound('3 - 4')).toMatchObject({ place: 3, size: 4 });
  });

  it('converts Israel local time to UTC across daylight saving', () => {
    expect(israelToUtc('2026-07-01T10:00')).toBe('2026-07-01T07:00:00.000Z'); // UTC+3
    expect(israelToUtc('2026-12-01T10:00')).toBe('2026-12-01T08:00:00.000Z'); // UTC+2
  });

  it('reads the tournament director of each venue, restoring the dropped leading 0 of a mobile number', () => {
    const page = '<h1>אזורית בדיקה</h1><p>מועדי המשחקים: 28 בספטמבר - 3 באוקטובר 2026</p>'
      + '<p>קטגורית גיל: אזור צפון - כל הגילאים</p><p>שם המועדון: מרכז הטניס חיפה</p><p>כתובת: חיפה</p><p>פרטי יצירת קשר: אתי לוי 54-459-9089</p>'
      + '<p>קטגורית גיל: בנים 14</p><p>שם המועדון: הפועל רמת אליהו</p><p>פרטי יצירת קשר: אמנון סלמה 054-4722070</p>';
    expect(parseCompetitionPage(page).contacts).toEqual([
      { area: 'אזור צפון - כל הגילאים', club: 'מרכז הטניס חיפה', name: 'אתי לוי', phone: '054-4599089' },
      { area: 'בנים 14', club: 'הפועל רמת אליהו', name: 'אמנון סלמה', phone: '054-4722070' },
    ]);
  });

  it('parses a competition page and a category page', () => {
    const page = `<h1>אליפות בדיקה 2026</h1><div>מוקדמות</div><p>מועדי המשחקים: 18 - 20 בספטמבר 2026</p><p>דמי השתתפות: 180 ש"ח</p>
      <p>שם המועדון: מועדון הטניס רעננה</p><p>כתובת: רח' יאיר שטרן 3 רעננה</p>
      <h3>הגרלות המוקדמות</h3><iframe src="https://loglig.com:2053/LeagueTable/SchedulesForTennisCompetition/111?seasonId=1755"></iframe>
      <h3>הגרלות בית הגמר</h3><iframe data-src="https://loglig.com:2053/LeagueTable/SchedulesForTennisCompetition/222?seasonId=1755"></iframe>`;
    const c = parseCompetitionPage(page);
    expect(c).toMatchObject({ name: 'אליפות בדיקה 2026', start: '2026-09-18', end: '2026-09-20', feeShekel: 180, isDoubles: false });
    expect(c.venues[0]).toEqual({ club: 'מועדון הטניס רעננה', address: "רח' יאיר שטרן 3 רעננה" });
    expect(c.categories).toEqual([{ id: '111', seasonId: '1755', section: 'qualifying' }, { id: '222', seasonId: '1755', section: 'finals' }]);

    const row = (cells: string[]) => `<tr>${cells.map((x) => `<td>${x}</td>`).join('')}</tr>`;
    const cat = `<h3>אליפות בדיקה 2026 / בנים 12 - לוח משחקים ותוצאות</h3><table>
      ${row(['נגמר', 'מרכז הטניס', 'בנים 12 פלייאוף', '1 - 2', '04/10/2026 13:00', 'St', '', 'ירין מרקוביץ - מועדון א', '-', 'מיכאל רוגצקי - מועדון ב', '', '6-3 7-5'])}
      ${row(['', '', 'בית 1', '', '30/09/2026 09:00', 'NB', '', 'א ב - ק', '-', 'ג ד - ל', '', ''])}</table>`;
    const p = parseCategoryPage(cat);
    expect(p).toMatchObject({ competition: 'אליפות בדיקה 2026', category: 'בנים 12' });
    expect(p.matches.length).toBe(2);
    expect(p.matches[0]!).toMatchObject({ done: true, stage: 'בנים 12 פלייאוף', slot: '1 - 2', kind: 'St', a: { name: 'ירין מרקוביץ' } });
    // "6-3 7-5" is printed from the second player's side: b won 6-3 7-5
    expect(p.matches[0]!.sets).toEqual([{ a: 3, b: 6 }, { a: 5, b: 7 }]);
    expect(p.matches[1]!).toMatchObject({ done: false, stage: 'בית 1', kind: 'NB' });
  });
});

describe('sameCompetition', () => {
  it('tells apart competitions that share only the generic words', () => {
    expect(sameCompetition('קדם מוקדמות ITF חיפה בנים', 'קדם מוקדמות ITF רמת השרון בנים')).toBe(false);
    expect(sameCompetition('קדם מוקדמות ITF רעננה', 'קדם מוקדמות ITF חיפה בנים')).toBe(false);
    expect(sameCompetition('אזורית חנוכה 2026', 'אליפות ארצית חנוכה 2026')).toBe(false);
  });
  it("matches one competition under the two sites' titles", () => {
    expect(sameCompetition('קדם מוקדמות ITF חיפה', 'קדם מוקדמות ITF חיפה בנים')).toBe(true);
    expect(sameCompetition('אליפות ישראל לנוער סוכות 2026', 'אליפות ישראל לנוער - סוכות 2026')).toBe(true);
    expect(sameCompetition('אליפות ישראל לנוער', 'אליפות ישראל לנוער סוכות 2026')).toBe(false);
  });
});

describe('parseCompetitionPage places', () => {
  const page = `<h1>סבב זוגות</h1>
    <h2>מוקדמות התחרות</h2><p>מועדי המשחקים: 26 - 27 בדצמבר 2026</p>
    <p>קטגוריית גיל: כל הגילאים (בנים/בנות 12, 14, 16)</p><p>שם המועדון: מרכז הטניס חיפה</p><p>כתובת: רח' צביה ויצחק 2 חיפה</p>
    <h2>בית הגמר</h2><p>מועדי המשחקים: 31 בדצמבר 2026 - 4 בינואר 2027</p>
    <p>קטגורית גיל: בנים/בנות 12</p><p>שם המועדון: מרכז הטניס יפו</p><p>כתובת: רח' אד קוץ 6 יפו</p>
    <p>קטגורית גיל: בנים/בנות 14, 16</p><p>שם המועדון: מרכז הטניס חיפה</p><p>כתובת: רח' צביה ויצחק 2 חיפה</p>
    <h2>הגרלות בית הגמר</h2>`;

  it('lists the place of each stage and age group, so a final split between two cities shows both', () => {
    const { places } = parseCompetitionPage(page);
    expect(places.map((p: { stage: string; ages: string; club: string }) => [p.stage, p.ages, p.club])).toEqual([
      ['מוקדמות', 'כל הגילאים (בנים/בנות 12, 14, 16)', 'מרכז הטניס חיפה'],
      ['בית הגמר', 'בנים/בנות 12', 'מרכז הטניס יפו'],
      ['בית הגמר', 'בנים/בנות 14, 16', 'מרכז הטניס חיפה'],
    ]);
    expect(places[1]!.dates).toBe('31 בדצמבר 2026 - 4 בינואר 2027');
    expect(places[1]!.address).toBe("רח' אד קוץ 6 יפו");
  });
});

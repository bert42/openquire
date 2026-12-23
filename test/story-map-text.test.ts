import { describe, expect, test } from 'bun:test';
import {
  MOODS,
  jsonIn,
  mapStandingLine,
  mapTitle,
  mergeNames,
  circlePeople,
  parseBonds,
  storedCircle,
  parseFacts,
  parseThemes,
  storedFacts,
  storedThemes,
  type ChapterFacts,
  type Mood,
} from '../src/lib/text/story-map';

const FACTS: ChapterFacts = {
  tension: 7,
  mood: 'tense',
  place: 'Harrow Vale',
  event: 'Mara leaves the valley with her mother\'s lantern.',
  people: ['Mira', 'Old Tam'],
};

describe('jsonIn', () => {
  test('reads a plain object', () => {
    expect(jsonIn('{"a":1}')).toEqual({ a: 1 });
  });

  test('reads the first balanced object in prose and tolerates a code fence', () => {
    expect(jsonIn('Here is what I found.\n\n```json\n{"tension":7,"mood":"tense"}\n```\n\nThat is all.')).toEqual({ tension: 7, mood: 'tense' });
    expect(jsonIn('before {"a":{"b":"}"}} after {"c":2}')).toEqual({ a: { b: '}' } });
  });

  test('gives null when there is no object or it does not parse', () => {
    expect(jsonIn('I could not do that.')).toBeNull();
    expect(jsonIn('{"a": }')).toBeNull();
    expect(jsonIn('')).toBeNull();
    expect(jsonIn('[1,2,3]')).toBeNull();
  });
});

describe('parseFacts', () => {
  test('reads a full object, drops extra keys and keeps markup as plain text', () => {
    const reply = '{\n  "tension": 7,\n  "mood": "TENSE",\n  "place": "  Harrow Vale  ",\n  "event": "Mara   leaves\\n the valley.  ",\n  "people": ["Mira", "  Old Tam ", "", "<b>Spirit</b>"],\n  "extra": true\n}';
    expect(parseFacts(reply)).toEqual({
      tension: 7,
      mood: 'tense',
      place: 'Harrow Vale',
      event: 'Mara leaves the valley.',
      people: ['Mira', 'Old Tam', '<b>Spirit</b>'],
    });
  });

  test('accepts fenced JSON and a stringly tension', () => {
    expect(parseFacts('```json\n{"tension":"7","mood":"calm"}\n```')).toEqual({
      tension: 7,
      mood: 'calm',
      place: '',
      event: '',
      people: [],
    });
  });

  test('rounds tension and clamps it to 1..10', () => {
    expect(parseFacts('{"tension": 14}')!.tension).toBe(10);
    expect(parseFacts('{"tension": 0}')!.tension).toBe(1);
    expect(parseFacts('{"tension": -3}')!.tension).toBe(1);
    expect(parseFacts('{"tension": 4.6}')!.tension).toBe(5);
    expect(parseFacts('{"tension": " 8 "}')!.tension).toBe(8);
  });

  test('stores nothing for prose or a missing or unusable tension', () => {
    expect(parseFacts('I could not do that.')).toBeNull();
    expect(parseFacts('{}')).toBeNull();
    expect(parseFacts('{"tension": "strong"}')).toBeNull();
    expect(parseFacts('{"tension": ""}')).toBeNull();
    expect(parseFacts('{"tension": null}')).toBeNull();
    expect(parseFacts('{"tension": true}')).toBeNull();
  });

  test('an unknown mood becomes uneasy; missing fields become empty', () => {
    expect(parseFacts('{"tension": 5, "mood": "furious"}')).toEqual({ tension: 5, mood: 'uneasy', place: '', event: '', people: [] });
    expect(parseFacts('{"tension": 5, "mood": "CALM"}')!.mood).toBe('calm');
    for (const mood of MOODS) expect(parseFacts(`{"tension": 5, "mood": "${mood}"}`)!.mood).toBe(mood as Mood);
  });

  test('cuts text and people, drops blanks and repeats ignoring case, keeps the first eight', () => {
    const facts = parseFacts(
      JSON.stringify({
        tension: 5,
        place: 'x'.repeat(50),
        event: 'y'.repeat(250),
        people: ['Mira', 'mira', ' ', 7, 'a'.repeat(50), 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'],
      }),
    )!;
    expect(facts.place).toHaveLength(40);
    expect(facts.event).toHaveLength(200);
    expect(facts.people).toEqual(['Mira', 'a'.repeat(40), 'B', 'C', 'D', 'E', 'F', 'G']);
  });

  test('a missing or non-list people becomes an empty list', () => {
    expect(parseFacts('{"tension": 5, "people": "Mira"}')!.people).toEqual([]);
    expect(parseFacts('{"tension": 5}')!.people).toEqual([]);
  });
});

describe('parseThemes', () => {
  test('keeps valid themes sorted, cutting names and dropping overlaps', () => {
    const reply = JSON.stringify({
      themes: [
        { name: '  The trials  ', from: 3, to: 5 },
        { name: 'Leaving', from: 1, to: 2 },
        { name: 'Overlap', from: 2, to: 4 },
        { name: '', from: 6, to: 7 },
        { name: 'One chapter', from: 8, to: 8 },
        { name: 'Out of range', from: 9, to: 99 },
        { name: 'Backwards', from: 5, to: 4 },
        { name: 'Fraction', from: 6.5, to: 8 },
        { name: 'String', from: '6', to: 7 },
        { name: 'x'.repeat(50), from: 6, to: 7 },
      ],
    });
    expect(parseThemes(reply, 10)).toEqual([
      { name: 'Leaving', from: 1, to: 2 },
      { name: 'The trials', from: 3, to: 5 },
      { name: 'x'.repeat(40), from: 6, to: 7 },
    ]);
  });

  test('accepts a bare array, fenced JSON, prose around it, and a later non-overlapping run', () => {
    expect(parseThemes('```json\n[{"name":"A","from":1,"to":2},{"name":"B","from":3,"to":4}]\n```', 4)).toEqual([
      { name: 'A', from: 1, to: 2 },
      { name: 'B', from: 3, to: 4 },
    ]);
    expect(parseThemes('Sure:\n{"themes":[{"name":"A","from":1,"to":2}]}\nDone.', 2)).toEqual([{ name: 'A', from: 1, to: 2 }]);
  });

  test('keeps at most twelve themes', () => {
    const themes = Array.from({ length: 13 }, (_, i) => ({ name: `T${i}`, from: i * 2 + 1, to: i * 2 + 2 }));
    expect(parseThemes(JSON.stringify({ themes }), 26)).toHaveLength(12);
  });

  test('anything unreadable gives an empty list', () => {
    expect(parseThemes('I could not do that.', 10)).toEqual([]);
    expect(parseThemes('', 10)).toEqual([]);
    expect(parseThemes('{"themes": 5}', 10)).toEqual([]);
    expect(parseThemes('{"themes":[{"name":"A","from":1,"to":2}]}', 0)).toEqual([]);
  });
});

describe('stored readers', () => {
  test('storedFacts reads a stored object and gives null for blank or broken text', () => {
    expect(storedFacts(JSON.stringify(FACTS))).toEqual(FACTS);
    expect(storedFacts('')).toBeNull();
    expect(storedFacts('{')).toBeNull();
    expect(storedFacts('{"mood":"calm"}')).toBeNull();
  });

  test('storedThemes reads stored ids and drops broken entries', () => {
    const json = JSON.stringify([
      { name: 'Leaving', fromId: 11, toId: 12 },
      { name: 'Broken', fromId: '11', toId: 12 },
      { name: '', fromId: 1, toId: 2 },
    ]);
    expect(storedThemes(json)).toEqual([{ name: 'Leaving', fromId: 11, toId: 12 }]);
    expect(storedThemes('')).toEqual([]);
    expect(storedThemes('{')).toEqual([]);
    expect(storedThemes('{"themes":[]}')).toEqual([]);
  });
});

describe('mapStandingLine', () => {
  test('says where the map stands in each case', () => {
    expect(mapStandingLine({ total: 0, read: 0, pending: 0, themesStale: false })).toBe('No chapters yet.');
    expect(mapStandingLine({ total: 3, read: 0, pending: 3, themesStale: false })).toBe('The map has not been drawn yet.');
    expect(mapStandingLine({ total: 3, read: 2, pending: 1, themesStale: true })).toBe('1 chapter is new or changed.');
    expect(mapStandingLine({ total: 3, read: 1, pending: 2, themesStale: true })).toBe('2 chapters are new or changed.');
    expect(mapStandingLine({ total: 3, read: 3, pending: 0, themesStale: true })).toBe('The themes are older than the chapters.');
    expect(mapStandingLine({ total: 3, read: 3, pending: 0, themesStale: false })).toBe('The map is up to date.');
  });
});

test('mapTitle drops a leading "Chapter N" and falls back to it', () => {
  expect(mapTitle('Chapter 3 · The First Storm', 3)).toBe('The First Storm');
  expect(mapTitle('chapter 12: Bone bridge', 12)).toBe('Bone bridge');
  expect(mapTitle('Chapter 4', 4)).toBe('Chapter 4');
  expect(mapTitle('  ', 7)).toBe('Chapter 7');
  expect(mapTitle('Chapters of salt', 1)).toBe('Chapters of salt');
});

test('parseBonds keeps the listed names, clamps the bond and falls back on side', () => {
  const reply = 'Here.\n```json\n{"people":[{"name":"jorren","bond":"7","side":"WITH","words":"  her  guide "},{"name":"Nobody","bond":2},{"name":"Sall","side":"sideways"},{"name":"Jorren","bond":1}]}\n```';
  expect(parseBonds(reply, ['Jorren', 'Sall', 'Edda'])).toEqual([
    { name: 'Jorren', bond: 5, side: 'with', words: 'her guide' },
    { name: 'Sall', bond: 3, side: 'neither', words: '' },
  ]);
  expect(parseBonds('[{"name":"Sall","bond":0,"side":"against"}]', ['Sall'])).toEqual([{ name: 'Sall', bond: 1, side: 'against', words: '' }]);
  expect(parseBonds('I could not do that.', ['Sall'])).toBeNull();
  expect(parseBonds('{"suggestions":[]}', ['Sall'])).toEqual([]);
});

test('storedCircle reads what is stored and gives null for blank or broken text', () => {
  expect(storedCircle('')).toBeNull();
  expect(storedCircle('{nope')).toBeNull();
  expect(storedCircle('{"center":"","people":[]}')).toBeNull();
  expect(storedCircle('{"center":"Mira","people":[{"name":"Jorren","bond":4,"side":"both","words":"x"}]}')).toEqual({ center: 'Mira', people: [{ name: 'Jorren', bond: 4, side: 'both', words: 'x' }] });
});

test('circlePeople puts the most present cast member at the centre and keeps the others in order of appearance', () => {
  const people = [['Mira', 'Old Tam'], ['mira', 'Jorren', 'Sall'], ['Mira', 'JORREN'], ['Mira', 'Old Tam']];
  expect(circlePeople(people, ['Ewan', 'Mira'])).toEqual({
    center: 'Mira',
    people: [
      { name: 'Old Tam', chapters: [0, 3] },
      { name: 'Jorren', chapters: [1, 2] },
      { name: 'Sall', chapters: [1] },
    ],
  });
  // no cast member is named: the person in the most chapters is the centre
  expect(circlePeople(people, ['Ewan']).center).toBe('Mira');
  expect(circlePeople([], ['Mira'])).toEqual({ center: null, people: [] });
  // at most 24 around the centre, the most present kept
  const crowd = [['Mira', ...Array.from({ length: 30 }, (_, i) => `p${i}`)], ['Mira', 'p29']];
  const kept = circlePeople(crowd, ['Mira']).people;
  expect(kept).toHaveLength(24);
  expect(kept.at(-1)!.name).toBe('p29');
});

test('mergeNames gives one person one name: the cast spelling, and a short name its only longer form', () => {
  const people = [
    ['ILSE BRANDT', 'the envoy', 'Wim'],
    ['Ixil', 'Ilse', 'Wim Toller', 'Corvane'],
    ['Ixil of the Ninth Tide', 'Magistrate Corvane', 'Mother', 'Ixil'],
    ['Mother Anwen', 'Mother Superior', 'Toller'],
  ];
  expect(mergeNames(people, ['Ilse Brandt', 'Ixil of the Ninth Tide'])).toEqual([
    ['Ilse Brandt', 'the envoy', 'Wim Toller'],
    ['Ixil of the Ninth Tide', 'Ilse Brandt', 'Wim Toller', 'Magistrate Corvane'],
    ['Ixil of the Ninth Tide', 'Magistrate Corvane', 'Mother'],
    ['Mother Anwen', 'Mother Superior', 'Wim Toller'],
  ]);
  // a title before a surname finds the one person with that surname; two with it are left alone
  expect(mergeNames([['Captain Brandt', 'Mr Aske'], ['Ilse']], ['Ilse Brandt'])).toEqual([['Ilse Brandt', 'Mr Aske'], ['Ilse Brandt']]);
  expect(mergeNames([['Captain Brandt']], ['Ilse Brandt', 'Tom Brandt'])).toEqual([['Captain Brandt']]);
  // two cast members share a first name: left alone
  expect(mergeNames([['Anna']], ['Anna Holt', 'Anna Reyes'])).toEqual([['Anna']]);
  expect(mergeNames([], ['Mira'])).toEqual([]);
});

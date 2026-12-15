import { expect, test } from 'bun:test';
import { balanced, DIRECTION_LIMITS, parseDirections } from '../src/lib/server/plan/reply';

const one = (over: Record<string, unknown> = {}) => ({ title: 'A direction', pitch: 'It does something.', chapters: [{ title: 'One', beats: ['a beat'] }], ...over });

test('a clean object reads; fences and prose around it are fine', () => {
  const json = JSON.stringify({ directions: [one()] });
  for (const reply of [json, '```json\n' + json + '\n```', `Here are the directions: ${json}\nThat is all.`]) {
    const p = parseDirections(reply);
    expect(p.readable).toBe(true);
    expect(p.directions[0]!.title).toBe('A direction');
    expect(p.directions[0]!.chapters[0]!.beats).toEqual(['a beat']);
  }
});

test('a bare array, prose only, or an empty list is unreadable', () => {
  for (const reply of ['[{"title":"x"}]', 'I cannot plan this.', JSON.stringify({ directions: [] }), JSON.stringify({})]) {
    expect(parseDirections(reply)).toEqual({ readable: false, directions: [] });
  }
});

test('a direction with no chapter that has a title or a beat is dropped', () => {
  const p = parseDirections(
    JSON.stringify({
      directions: [
        one({ title: 'Empty', chapters: [{ title: '', beats: [] }, { beats: [] }] }),
        one({ title: 'Kept', chapters: [{ title: '', beats: ['a beat'] }] }),
        one({ title: 'Also', chapters: [{ title: 'A title', beats: [] }] }),
      ],
    }),
  );
  expect(p.directions.map((d) => d.title)).toEqual(['Kept', 'Also']);
});

test('limits: 4 directions, 8 chapters, 8 beats, and cut title/pitch/beat lengths', () => {
  const many = { directions: Array.from({ length: 6 }, (_, i) => one({ title: `D${i}` })) };
  expect(parseDirections(JSON.stringify(many)).directions).toHaveLength(DIRECTION_LIMITS.directions);

  const long = 'x'.repeat(1000);
  const p = parseDirections(
    JSON.stringify({
      directions: [
        one({
          title: long,
          pitch: long,
          chapters: Array.from({ length: 10 }, (_, i) => ({ title: long, beats: Array.from({ length: 10 }, () => long) })),
        }),
      ],
    }),
  );
  const d = p.directions[0]!;
  expect(d.title.length).toBe(DIRECTION_LIMITS.title);
  expect(d.pitch.length).toBe(DIRECTION_LIMITS.pitch);
  expect(d.chapters).toHaveLength(DIRECTION_LIMITS.chapters);
  expect(d.chapters[0]!.title.length).toBe(DIRECTION_LIMITS.title);
  expect(d.chapters[0]!.beats).toHaveLength(DIRECTION_LIMITS.beats);
  expect(d.chapters[0]!.beats[0]!.length).toBe(DIRECTION_LIMITS.beat);
});

test('non-string beats are ignored and blank beats dropped', () => {
  const p = parseDirections(JSON.stringify({ directions: [one({ chapters: [{ title: '', beats: ['  keep  ', 4, '', null, 'also'] }] })] }));
  expect(p.directions[0]!.chapters[0]!.beats).toEqual(['keep', 'also']);
});

const GOOD = { directions: [
  { title: 'A', pitch: 'pa', chapters: [{ title: 'A1', beats: ['a "quoted" beat', 'x ] y } z'] }, { title: 'A2', beats: ['b'] }] },
  { title: 'B', pitch: 'pb', chapters: [{ title: 'B1', beats: ['c', 'd'] }] },
] };
const TEXT = JSON.stringify(GOOD);

test('a reply whose last brackets are missing is still read whole', () => {
  for (const cut of [1, 2, 3, 4]) {
    const r = parseDirections(TEXT.slice(0, -cut));
    expect(r.readable).toBe(true);
    expect(r.directions).toEqual(GOOD.directions);
  }
});

test('a bracket lost in the middle is put back where its partner closes', () => {
  // the first direction's chapters array is never closed: "...]}]}," becomes "...]}},"
  const broken = TEXT.replace('{"title":"A2","beats":["b"]}]}', '{"title":"A2","beats":["b"]}}');
  expect(broken).not.toBe(TEXT);
  expect(() => JSON.parse(broken)).toThrow();
  expect(parseDirections(broken).directions).toEqual(GOOD.directions);
  // a beats array never closed
  const beats = TEXT.replace('"beats":["c","d"]}', '"beats":["c","d"}');
  expect(() => JSON.parse(beats)).toThrow();
  expect(parseDirections(beats).directions).toEqual(GOOD.directions);
});

test('brackets and quotes inside strings are left alone, and a reply cut inside a string closes it', () => {
  expect(balanced(TEXT)).toBe(TEXT);
  const cut = TEXT.slice(0, TEXT.indexOf('"c"') + 2); // ends inside the beat "c
  const r = parseDirections(cut);
  expect(r.readable).toBe(true);
  expect(r.directions[1]!.chapters[0]!.beats).toEqual(['c']);
  expect(balanced('no object here')).toBeNull();
  expect(parseDirections('I cannot plan this.').readable).toBe(false);
});

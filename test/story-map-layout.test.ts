import { expect, test } from 'bun:test';
import { aroundRows, circleLayout, journeyLayout, MOOD_COLOR, satellites, skyLayout, smoothPath } from '../src/lib/text/story-map-layout';
import { MOODS } from '../src/lib/text/story-map';

test('smoothPath writes the mockup curve, one point or none', () => {
  expect(smoothPath([])).toBe('');
  expect(smoothPath([[10, 20]])).toBe('M10,20');
  expect(smoothPath([[0, 0], [6, 12]])).toBe('M0,0 C1,2 5,10 6,12');
  expect(smoothPath([[0, 0], [10, 20], [20, 0]])).toBe('M0,0 C1.7,3.3 6.7,20 10,20 C13.3,20 18.3,3.3 20,0');
});

test('journeyLayout sits chapters from left to right, height by tension, and grows past twelve', () => {
  expect(journeyLayout([])).toEqual({ width: 1200, height: 324, left: 150, top: 84, base: 294, points: [] });
  expect(journeyLayout([5])).toEqual({ width: 1200, height: 324, left: 150, top: 84, base: 294, points: [[650, 189]] });
  expect(journeyLayout([2, 10])).toEqual({
    width: 1200,
    height: 324,
    left: 150,
    top: 84,
    base: 294,
    points: [
      [150, 252],
      [1150, 84],
    ],
  });
  const many = journeyLayout(Array.from({ length: 40 }, (_, i) => (i % 10) + 1));
  expect(many.width).toBe(5680);
  expect(many.points).toHaveLength(40);
  expect(many.points.at(-1)).toEqual([5630, many.points.at(-1)![1]]);
  for (const p of many.points) for (const v of p) expect(Number.isFinite(v)).toBe(true);
});

test('skyLayout places stars with the fixed wobble, clamps height and sizes them by tension', () => {
  expect(skyLayout([])).toEqual({ width: 1200, height: 520, points: [], radius: [] });
  const one = skyLayout([5]);
  expect(one).toEqual({ width: 1200, height: 520, points: [[600, 242]], radius: [10.5] });
  const two = skyLayout([2, 8]);
  expect(two.points).toEqual([
    [90, 344],
    [1110, 168],
  ]);
  expect(two.radius).toEqual([6.6, 14.4]);
  expect(skyLayout([12]).points[0]![1]).toBe(60);
  expect(skyLayout([-5]).points[0]![1]).toBe(440);
  for (const t of [1, 5, 10]) {
    const r = 4 + t * 1.3;
    expect(skyLayout([t]).radius[0]).toBeCloseTo(r, 1);
  }
  const many = skyLayout(Array.from({ length: 40 }, () => 6));
  expect(many.width).toBe(5640);
  expect(many.points).toHaveLength(40);
  for (const [x, y] of many.points) {
    expect(Number.isFinite(x)).toBe(true);
    expect(Number.isFinite(y)).toBe(true);
    expect(y).toBeGreaterThanOrEqual(60);
    expect(y).toBeLessThanOrEqual(440);
  }
});

test('satellites place at most four people around each chapter at the fixed angles and distances', () => {
  const points: [number, number][] = [
    [100, 200],
    [300, 400],
  ];
  const out = satellites(points, [
    ['A', 'B', 'C', 'D', 'E'],
    ['F'],
  ]);
  expect(out).toHaveLength(5);
  expect(out.map((s) => [s.name, s.chapter])).toEqual([
    ['A', 0],
    ['B', 0],
    ['C', 0],
    ['D', 0],
    ['F', 1],
  ]);
  expect(out[0]!.x).toBeCloseTo(100 + Math.cos(1) * 46, 1);
  expect(out[0]!.y).toBeCloseTo(200 + Math.sin(1) * 46, 1);
  expect(out[1]!.x).toBeCloseTo(100 + Math.cos(3.4) * 60, 1);
  expect(out[4]!.x).toBeCloseTo(300 + Math.cos(2.7) * 46, 1);
  expect(satellites(points, [])).toEqual([]);
});

test('aroundRows merges names ignoring case, leaves out always, sorts by chapters then first appearance, keeps twelve', () => {
  const people = [
    ['Mira', 'Old Tam', 'mira'],
    ['MIRA', 'Jorren'],
    ['Jorren', 'Old Tam'],
    ['Jorren', 'Guest'],
    ['Guest', 'Latecomer'],
  ];
  expect(aroundRows(people, ['old tam'])).toEqual([
    { name: 'Jorren', chapters: [1, 2, 3] },
    { name: 'Mira', chapters: [0, 1] },
    { name: 'Guest', chapters: [3, 4] },
    { name: 'Latecomer', chapters: [4] },
  ]);
  const crowd = Array.from({ length: 14 }, (_, i) => `p${i}`);
  const kept = aroundRows([crowd, ['late', 'p0'], ['p1']], ['p2']);
  expect(kept).toHaveLength(12);
  expect(kept.slice(0, 3)).toEqual([
    { name: 'p0', chapters: [0, 1] },
    { name: 'p1', chapters: [0, 2] },
    { name: 'p3', chapters: [0] },
  ]);
  expect(kept.some((row) => row.name === 'p2' || row.name === 'late')).toBe(false);
  expect(aroundRows([['b'], ['b', 'a'], ['a']], [])).toEqual([
    { name: 'b', chapters: [0, 1] },
    { name: 'a', chapters: [1, 2] },
  ]);
  expect(aroundRows([], [])).toEqual([]);
});

test('MOOD_COLOR has one colour for every mood', () => {
  expect(Object.keys(MOOD_COLOR).sort()).toEqual([...MOODS].sort());
  expect(MOOD_COLOR).toEqual({
    calm: '#7fb6a4',
    warm: '#e6a57e',
    uneasy: '#d9b45a',
    tense: '#e0803f',
    dark: '#b0445a',
    bright: '#f3e6a0',
  });
});

test('circleLayout puts people round the centre by order, nearer for a stronger bond, bigger for more chapters', () => {
  expect(circleLayout([])).toEqual({ width: 1000, height: 840, center: [500, 410], rings: [125, 185, 245, 300, 350], points: [], radius: [] });
  const out = circleLayout([
    { bond: 5, count: 1 },
    { bond: 1, count: 20 },
    { bond: null, count: 3 },
    { bond: 3, count: 0 },
  ]);
  expect(out.points).toEqual([
    [500, 285],
    [850, 410],
    [500, 760],
    [255, 410],
  ]);
  expect(out.radius).toEqual([8.5, 19, 11.5, 8.5]);
});

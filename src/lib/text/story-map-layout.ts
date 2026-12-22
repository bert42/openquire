import type { Mood } from './story-map';

/** The colours of the moods in the drawings. */
export const MOOD_COLOR: Record<Mood, string> = {
  calm: '#7fb6a4',
  warm: '#e6a57e',
  uneasy: '#d9b45a',
  tense: '#e0803f',
  dark: '#b0445a',
  bright: '#f3e6a0',
};

/**
 * A number rounded to one decimal (never negative zero).
 * @param n the number
 */
function round1(n: number): number {
  const v = Math.round(n * 10) / 10;
  return v === 0 ? 0 : v;
}

/**
 * A number kept between two bounds.
 * @param n the number
 * @param min the lower bound
 * @param max the upper bound
 */
function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * The mockup's smooth curve: a Catmull-Rom spline through the points as cubic Bezier segments (divisor 6).
 * @param points the points the curve passes through
 * @returns the SVG path data; one point gives `M x,y`, none gives an empty string
 */
export function smoothPath(points: [number, number][]): string {
  if (points.length === 0) return '';
  const p0 = points[0]!;
  let d = `M${round1(p0[0])},${round1(p0[1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i - 1] ?? points[i]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    const e = points[i + 2] ?? c;
    const c1x = round1(b[0] + (c[0] - a[0]) / 6);
    const c1y = round1(b[1] + (c[1] - a[1]) / 6);
    const c2x = round1(c[0] - (e[0] - b[0]) / 6);
    const c2y = round1(c[1] - (e[1] - b[1]) / 6);
    d += ` C${c1x},${c1y} ${c2x},${c2y} ${round1(c[0])},${round1(c[1])}`;
  }
  return d;
}

/** The Journey view's box and point positions. */
export type JourneyLayout = {
  width: number;
  height: number;
  left: number;
  top: number;
  base: number;
  points: [number, number][];
};

/**
 * The Journey's layout: chapters left to right, height by tension (1 at the base, 10 at the top). A single chapter sits
 * in the middle of the plotted span; none gives no points.
 * The left margin holds the names of the "Who was around" strip, and a chapter gets at least 140 units so its title and
 * place have room.
 * @param tensions each chapter's tension (1 to 10)
 */
export function journeyLayout(tensions: number[]): JourneyLayout {
  const n = tensions.length;
  const width = Math.max(1200, 220 + (n - 1) * 140);
  const left = 150;
  const top = 84;
  const base = 294;
  const height = 324;
  const x = (i: number): number => (n === 1 ? left + (width - 200) / 2 : left + (i * (width - 200)) / Math.max(1, n - 1));
  const y = (tension: number): number => base - (tension / 10) * (base - top);
  const points = tensions.map((tension, i): [number, number] => [round1(x(i)), round1(y(tension))]);
  return { width, height, left, top, base, points };
}

/** The Constellation view's box and star positions and sizes. */
export type SkyLayout = {
  width: number;
  height: number;
  points: [number, number][];
  radius: number[];
};

/**
 * The Constellation's layout: a star per chapter left to right, height by tension with a small fixed wobble, bigger for
 * higher tension. A single star sits in the middle of the plotted span; none gives no points.
 * @param tensions each chapter's tension (1 to 10)
 */
export function skyLayout(tensions: number[]): SkyLayout {
  const n = tensions.length;
  const width = Math.max(1200, 180 + (n - 1) * 140);
  const height = 520;
  const x = (i: number): number => (n === 1 ? 90 + (width - 180) / 2 : 90 + (i * (width - 180)) / Math.max(1, n - 1));
  const y = (tension: number, i: number): number => clamp(440 - tension * 34 + (((i * 37) % 5) - 2) * 14, 60, 440);
  return {
    width,
    height,
    points: tensions.map((tension, i): [number, number] => [round1(x(i)), round1(y(tension, i))]),
    radius: tensions.map((tension) => round1(4 + tension * 1.3)),
  };
}

/** One person's small star around their chapter. */
export type Satellite = { name: string; x: number; y: number; chapter: number };

/**
 * The people of each chapter as small stars around the chapter's star: person k of chapter i at angle
 * `i * 1.7 + k * 2.4 + 1` radians and distance `46 + k * 14`, at most four people a chapter. `chapter` is the chapter's
 * zero-based place in the points.
 * @param points the chapters' star positions
 * @param people the names in each chapter
 */
export function satellites(points: [number, number][], people: string[][]): Satellite[] {
  const out: Satellite[] = [];
  const count = Math.min(points.length, people.length);
  for (let i = 0; i < count; i++) {
    const point = points[i]!;
    const names = people[i]!.slice(0, 4);
    for (let k = 0; k < names.length; k++) {
      const angle = i * 1.7 + k * 2.4 + 1;
      const distance = 46 + k * 14;
      out.push({
        name: names[k]!,
        x: round1(point[0] + Math.cos(angle) * distance),
        y: round1(point[1] + Math.sin(angle) * distance),
        chapter: i,
      });
    }
  }
  return out;
}

/** One row of the Journey's "Who was around" strip. */
export type AroundRow = { name: string; chapters: number[] };

/**
 * The people of the strip under the Journey: names merged ignoring case (the first spelling wins), the cast members in
 * `always` left out, sorted by how many chapters they are in (most first) and then by first appearance, at most twelve.
 * `chapters` are zero-based chapter places.
 * @param people the names in each chapter
 * @param always the names to leave out (compared ignoring case)
 */
export function aroundRows(people: string[][], always: string[]): AroundRow[] {
  const excluded = new Set(always.map((name) => name.trim().toLowerCase()));
  const byKey = new Map<string, AroundRow>();
  for (let i = 0; i < people.length; i++) {
    for (const raw of people[i]!) {
      const name = raw.trim();
      if (name === '') continue;
      const key = name.toLowerCase();
      if (excluded.has(key)) continue;
      let row = byKey.get(key);
      if (!row) {
        row = { name, chapters: [] };
        byKey.set(key, row);
      }
      if (!row.chapters.includes(i)) row.chapters.push(i);
    }
  }
  const rows = [...byKey.values()];
  rows.sort((a, b) => {
    if (b.chapters.length !== a.chapters.length) return b.chapters.length - a.chapters.length;
    return (a.chapters[0] ?? 0) - (b.chapters[0] ?? 0);
  });
  return rows.slice(0, 12);
}

/** The Circle view's box, its centre, the five ring distances (bond 5 to 1) and each person's place and dot size. */
export type CircleLayout = {
  width: number;
  height: number;
  center: [number, number];
  rings: number[];
  points: [number, number][];
  radius: number[];
};

/** How far from the centre each bond sits, strongest first (bond 5 to bond 1). */
const RINGS = [125, 185, 245, 300, 350];

/**
 * The Circle's layout: people go round the centre clockwise from the top in the order given (the order they first
 * appear), so those who arrive together sit together; the distance is the bond (5 nearest, 1 and not yet judged on the
 * outer ring); the dot grows with the number of chapters, up to eight.
 * @param people each person's bond (null: not judged yet) and how many chapters they are in
 */
export function circleLayout(people: { bond: number | null; count: number }[]): CircleLayout {
  const width = 1000;
  const height = 840;
  const center: [number, number] = [500, 410];
  const n = people.length;
  const points = people.map((p, i): [number, number] => {
    const bond = p.bond === null ? 1 : Math.min(5, Math.max(1, Math.round(p.bond)));
    const distance = RINGS[5 - bond]!;
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
    return [round1(center[0] + Math.cos(angle) * distance), round1(center[1] + Math.sin(angle) * distance)];
  });
  const radius = people.map((p) => round1(7 + Math.min(8, Math.max(1, p.count)) * 1.5));
  return { width, height, center, rings: [...RINGS], points, radius };
}

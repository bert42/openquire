import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as service from '../src/lib/server/characters/service';
import { migrate } from '../src/lib/server/db';
import { STARTERS, offeredStarter, offeredStarters } from '../src/lib/server/starters/index';

/** A migrated in-memory database. */
function db(): Database {
  const d = new Database(':memory:');
  d.exec('PRAGMA foreign_keys=ON');
  migrate(d);
  return d;
}

/** A PNG signature plus padding: enough for the picture type check. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test('the shipped set: sixteen, unique, complete, each with its picture file', () => {
  expect(STARTERS).toHaveLength(16);
  expect(new Set(STARTERS.map((s) => s.slug)).size).toBe(16);
  expect(new Set(STARTERS.map((s) => s.name)).size).toBe(16);
  for (const s of STARTERS) {
    expect(s.slug).toMatch(/^[a-z0-9-]+$/);
    expect(['general', 'mature']).toContain(s.rating);
    expect(s.personality.length).toBeGreaterThan(200);
    expect(s.voice.length).toBeGreaterThan(60);
    expect(s.line.length).toBeGreaterThan(10);
    expect(s.tags.length).toBeGreaterThanOrEqual(2);
    expect(s.tags.length).toBeLessThanOrEqual(12);
    expect(existsSync(join(import.meta.dir, '..', 'src/lib/server/starters/pictures', s.slug + '.webp'))).toBe(true);
  }
});

test('the ratings: eleven general (Chorus among them), five mature', () => {
  expect(STARTERS.find((s) => s.slug === 'chorus')?.rating).toBe('general');
  expect(STARTERS.filter((s) => s.rating === 'general')).toHaveLength(11);
  expect(STARTERS.filter((s) => s.rating === 'mature')).toHaveLength(5);
});

test('every starter has a sample of 80 to 400 characters, shown in its detail window', () => {
  for (const s of STARTERS) {
    const length = typeof s.sample === 'string' ? s.sample.trim().length : 0;
    expect({ slug: s.slug, ok: length >= 80 && length <= 400 }).toEqual({ slug: s.slug, ok: true });
  }
});

test('every starter has a Looks text of 25 to 70 words', () => {
  for (const s of STARTERS) {
    const words = typeof s.looks === 'string' ? s.looks.trim().split(/\s+/).filter(Boolean).length : 0;
    expect({ slug: s.slug, ok: words >= 25 && words <= 70 }).toEqual({ slug: s.slug, ok: true });
  }
});

test('a starter card carries the full sheet: Personality, Looks, Voice and sample', () => {
  const d = db();
  const card = service.starterCards(d, 1, STARTERS)[0]!;
  const s = STARTERS[0]!;
  expect([card.personality, card.looks, card.voice, card.sample]).toEqual([s.personality, s.looks, s.voice, s.sample]);
});

test('every starter is stated to be an adult: an age of 25 or more, or plainly grown', () => {
  for (const s of STARTERS) {
    const age = /\bis (\d{2})\b/.exec(s.personality);
    const grown = /\badult\b|long grown/.test(s.personality);
    expect({ name: s.name, ok: (age !== null && Number(age[1]) >= 25) || grown }).toEqual({ name: s.name, ok: true });
  }
});

test('OPENQUIRE_STARTERS=general offers only the general ones', () => {
  expect(offeredStarters({})).toHaveLength(16);
  const general = offeredStarters({ OPENQUIRE_STARTERS: 'general' });
  expect(general.length).toBeGreaterThan(0);
  expect(general.every((s) => s.rating === 'general')).toBe(true);
  const mature = STARTERS.find((s) => s.rating === 'mature')!;
  expect(offeredStarter({ OPENQUIRE_STARTERS: 'general' }, mature.slug)).toBeNull();
  expect(offeredStarter({}, mature.slug)?.name).toBe(mature.name);
  expect(offeredStarter({}, 'nobody')).toBeNull();
});

test('adding a starter copies the whole sheet and the portrait; a second add of the same name is refused', () => {
  const d = db();
  const s = STARTERS[0]!;
  expect(service.starterCards(d, 1, STARTERS).every((c) => !c.added)).toBe(true);
  const id = service.addStarter(d, 1, s, { mime: 'image/png', bytes: PNG });
  const got = service.get(d, 1, id)!;
  expect([got.name, got.personality, got.looks, got.voice, got.tags]).toEqual([s.name, s.personality, s.looks, s.voice, s.tags]);
  expect(got.pictureVersion).toBeGreaterThan(0);
  expect(service.starterCards(d, 1, STARTERS).filter((c) => c.added).map((c) => c.slug)).toEqual([s.slug]);
  expect(() => service.addStarter(d, 1, s, null)).toThrow(s.name + ' is already among your characters.');
  expect(service.list(d, 1)).toHaveLength(1);
  // another user's library is their own
  expect(service.starterCards(d, 2, STARTERS).some((c) => c.added)).toBe(false);
});

test('a starter whose portrait is not an image is not added at all', () => {
  const d = db();
  expect(() => service.addStarter(d, 1, STARTERS[1]!, { mime: 'image/png', bytes: new TextEncoder().encode('not an image') })).toThrow('A picture must be a PNG, JPEG or WebP image.');
  expect(service.list(d, 1)).toHaveLength(0);
});

test('a starter counts as added, and is refused, by a name in another case and spacing; another owner\'s does not count', () => {
  const d = db();
  const s = STARTERS[0]!;
  service.create(d, 1, '  ' + s.name.toUpperCase().replace(/ /g, '   ') + ' ');
  expect(service.starterCards(d, 1, STARTERS).filter((c) => c.added).map((c) => c.slug)).toEqual([s.slug]);
  expect(() => service.addStarter(d, 1, s, null)).toThrow(s.name + ' is already among your characters.');
  service.create(d, 2, s.name);
  expect(service.addStarter(d, 3, s, null)).toBeGreaterThan(0);
  expect(service.list(d, 1)).toHaveLength(1);
});

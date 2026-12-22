import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_OWNER_ID, openDb } from '../src/lib/server/db';
import { stories } from '../src/lib/server/stories/repo';
import { buildV3Db } from './helpers/v3-db';

/** Columns migration 10 removed, by table. */
const RETIRED: Record<string, string[]> = {
  characters: ['system_prompt', 'connection_id', 'model', 'temperature', 'max_tokens', 'reasoning_effort', 'context_length'],
  stories: ['character_id'],
};
const TABLES = ['connections', 'characters', 'stories', 'chapters', 'chapter_revisions', 'threads', 'messages', 'drafts', 'generations'];
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'openquire-v3-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Every row of every table, keyed by table name. */
const snapshot = (db: Database) => Object.fromEntries(TABLES.map((t) => [t, db.query(`SELECT * FROM ${t} ORDER BY id`).all() as Record<string, unknown>[]]));
const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

test('migrating a v3 file keeps every value, owns stories by the local owner and backs up as .bak-v3', () => {
  const path = join(dir, 'q.db');
  buildV3Db(path);
  const raw = new Database(path);
  const before = snapshot(raw);
  raw.close();

  const db = openDb(path);
  expect(version(db)).toBe(27);
  const after = snapshot(db);
  for (const t of TABLES) {
    expect(after[t]!.length).toBe(before[t]!.length);
    after[t]!.forEach((row, i) => {
      for (const [k, v] of Object.entries(before[t]![i]!)) {
        // migration 9 renamed the character's description to personality; migration 10 retired the character's
        // model settings (copied to the writer rows by migration 9) and the story's single character
        if (t === 'characters' && k === 'description') expect(row.personality).toEqual(v);
        else if (RETIRED[t]?.includes(k)) expect(k in row).toBe(false);
        else expect(row[k]).toEqual(v);
      }
    });
  }
  expect(after.stories!.length).toBe(2);
  for (const s of after.stories!) expect(s.owner_id).toBe(LOCAL_OWNER_ID);
  db.close();

  expect(existsSync(path + '.bak-v3')).toBe(true);
  const bak = new Database(path + '.bak-v3', { readonly: true });
  expect(version(bak)).toBe(3);
  // the backup holds exactly the data as it was before migrating, row for row and value for value
  expect(snapshot(bak)).toEqual(before);
  bak.close();
  // and nothing half-written is left beside it
  expect(readdirSync(dir).sort()).toEqual(['q.db', 'q.db-shm', 'q.db-wal', 'q.db.bak-v3'].filter((n) => existsSync(join(dir, n))).sort());
  expect(readdirSync(dir).some((n) => n.includes('partial'))).toBe(false);
});

test('opening again makes no second backup', () => {
  const path = join(dir, 'q.db');
  buildV3Db(path);
  openDb(path).close();
  openDb(path).close();
  expect(existsSync(path + '.bak-v4')).toBe(false);
  expect(existsSync(path + '.bak-v3')).toBe(true);
});

/** The backup files beside q.db, by name. */
const backups = () => readdirSync(dir).filter((n) => n.startsWith('q.db.bak-')).sort();

test('a valid existing backup of the same version is reused: no second file', () => {
  const path = join(dir, 'q.db');
  buildV3Db(path);
  buildV3Db(path + '.bak-v3');
  const bytes = readFileSync(path + '.bak-v3');
  openDb(path).close();
  expect(backups()).toEqual(['q.db.bak-v3']);
  expect(readFileSync(path + '.bak-v3').equals(bytes)).toBe(true);
});

for (const [what, content] of [['garbage', 'precious, but not a database'], ['an empty file', ''], ['a database of another version', null]] as const) {
  test(`an existing backup that is ${what} is kept byte-identical, and a timestamped valid backup is written`, () => {
    const path = join(dir, 'q.db');
    buildV3Db(path);
    if (content === null) {
      const other = new Database(path + '.bak-v3', { create: true });
      other.exec('CREATE TABLE t (x); PRAGMA user_version = 2');
      other.close();
    } else writeFileSync(path + '.bak-v3', content);
    const bytes = readFileSync(path + '.bak-v3');
    const raw = new Database(path);
    const before = snapshot(raw);
    raw.close();

    const db = openDb(path);
    expect(version(db)).toBe(27);
    db.close();
    expect(readFileSync(path + '.bak-v3').equals(bytes)).toBe(true);
    const list = backups();
    expect(list.length).toBe(2);
    const fresh = list.find((n) => n !== 'q.db.bak-v3')!;
    expect(fresh).toMatch(/^q\.db\.bak-v3-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
    const bak = new Database(join(dir, fresh), { readonly: true });
    expect(version(bak)).toBe(3);
    expect(snapshot(bak)).toEqual(before);
    bak.close();
  });
}

test('when no backup can be written, the database is not migrated and the error says so in plain words', () => {
  const path = join(dir, 'q.db');
  buildV3Db(path);
  // a holder connection in WAL mode keeps the -wal/-shm files, so the database stays writable once its folder is not
  const holder = new Database(path);
  holder.exec('PRAGMA journal_mode=WAL');
  const before = snapshot(holder);
  chmodSync(dir, 0o555);
  try {
    expect(() => openDb(path)).toThrow(/could not back up the database before updating it/);
  } finally {
    chmodSync(dir, 0o755);
  }
  expect(version(holder)).toBe(3);
  expect(snapshot(holder)).toEqual(before);
  holder.close();
  expect(backups()).toEqual([]);
});

test('a fresh path creates no backup', () => {
  const path = join(dir, 'fresh.db');
  openDb(path).close();
  expect(existsSync(path + '.bak-v0')).toBe(false);
  expect(existsSync(dir + '/fresh.db.bak-v4')).toBe(false);
  expect(new Database(path).query('PRAGMA user_version').get()).toEqual({ user_version: 27 });
});

test('stories are scoped to their owner', () => {
  const path = join(dir, 'q.db');
  const db = openDb(path);
  const id = stories.create(db, 1, { title: 'T', newCharacters: ['C'] });
  expect(stories.get(db, 1, id)?.owner_id).toBe(1);
  expect(stories.get(db, 2, id)).toBeNull();
  expect(stories.list(db, 2)).toEqual([]);
  expect(stories.list(db, 1).length).toBe(1);
  stories.update(db, 2, id, { title: 'X' });
  expect(stories.get(db, 1, id)?.title).toBe('T');
  expect(stories.byId(db, id)?.id).toBe(id);
  expect(() => stories.appendToPad(db, 2, id, 'idea', 1)).toThrow();
  db.close();
});

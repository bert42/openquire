import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

/** A database at migration 23 with two characters, one of them with a portrait. */
function v23(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 23));
  db.query("INSERT INTO characters (id, name, owner_id) VALUES (1, 'Mara', 1), (2, 'Ben', 1)").run();
  db.query("INSERT INTO character_pictures (character_id, mime, bytes) VALUES (1, 'image/png', ?)").run(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  return db;
}

test('migration 24 copies a portrait into the gallery, marked as the portrait, with no thumb', () => {
  const db = v23();
  const picture = db.query('SELECT mime, bytes FROM character_pictures WHERE character_id = 1').get() as { mime: string; bytes: Uint8Array };

  migrate(db);

  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(25);
  const rows = db.query('SELECT character_id, mime, bytes, thumb, is_portrait FROM character_gallery ORDER BY id').all() as {
    character_id: number;
    mime: string;
    bytes: Uint8Array;
    thumb: Uint8Array | null;
    is_portrait: number;
  }[];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.character_id).toBe(1);
  expect(rows[0]!.mime).toBe(picture.mime);
  expect(new Uint8Array(rows[0]!.bytes)).toEqual(new Uint8Array(picture.bytes));
  expect(rows[0]!.is_portrait).toBe(1);
  expect(rows[0]!.thumb).toBeNull();
  db.close();
});

test('migration 24 makes character_gallery with its checks, defaults and cascade', () => {
  const db = v23();
  migrate(db);

  const ins = db.query('INSERT INTO character_gallery (character_id, mime, bytes) VALUES (2, ?, ?)');
  const id = Number(ins.run('image/webp', new Uint8Array([1, 2, 3])).lastInsertRowid);
  expect(db.query('SELECT thumb, is_portrait, created_at FROM character_gallery WHERE id = ?').get(id)).toMatchObject({
    thumb: null,
    is_portrait: 0,
  });
  expect(db.query('SELECT created_at FROM character_gallery WHERE id = ?').get(id)).toEqual({
    created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
  });
  expect(() => ins.run('image/gif', new Uint8Array([1]))).toThrow();
  expect(() => db.query("UPDATE character_gallery SET is_portrait = 2 WHERE id = ?").run(id)).toThrow();
  expect(() => db.query('INSERT INTO character_gallery (character_id, mime, bytes) VALUES (999, ?, ?)').run('image/png', new Uint8Array([1]))).toThrow();

  db.query('DELETE FROM characters WHERE id = 1').run();
  expect(db.query('SELECT character_id FROM character_gallery ORDER BY id').all()).toEqual([{ character_id: 2 }]);
  db.query('DELETE FROM characters WHERE id = 2').run();
  expect(db.query('SELECT COUNT(*) AS n FROM character_gallery').get()).toEqual({ n: 0 });
  db.close();
});

import type { Database } from 'bun:sqlite';
import { checkCount, checkRoom } from '../policy/limits';

/** A character in the library. */
export type CharacterRow = {
  id: number;
  owner_id: number;
  name: string;
  personality: string;
  looks: string;
  voice: string;
  tags: string;
  picture_version: number;
  created_at: string;
  updated_at: string;
};

const CHARACTER_FIELDS = ['name', 'personality', 'looks', 'voice', 'tags', 'owner_id', 'picture_version'] as const;

/** Character library data access. */
export const characters = {
  /**
   * Creates a character in the library.
   * @param db open database
   * @param ownerId owning user
   * @param input name and the optional library fields (tags already strings)
   * @returns the new character id
   * @throws UserError when a hosted account is at its character limit or its directory is full
   */
  create(db: Database, ownerId: number, input: { name: string; personality?: string; looks?: string; voice?: string; tags?: string[] }): number {
    checkRoom(db);
    checkCount(db, 'characters', (db.query('SELECT COUNT(*) AS n FROM characters WHERE owner_id = ?').get(ownerId) as { n: number }).n);
    return Number(
      db
        .query('INSERT INTO characters (name, personality, looks, voice, tags, owner_id) VALUES (?, ?, ?, ?, ?, ?)')
        .run(input.name, input.personality ?? '', input.looks ?? '', input.voice ?? '', JSON.stringify(input.tags ?? []), ownerId).lastInsertRowid,
    );
  },

  /**
   * The user's characters, by name.
   * @param db open database
   * @param ownerId owning user
   */
  list(db: Database, ownerId: number): CharacterRow[] {
    return db.query('SELECT * FROM characters WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id').all(ownerId) as CharacterRow[];
  },

  /**
   * Fetches a character without an ownership check, for engine code that already holds a child row's id.
   * @param db open database
   * @param id character id
   * @throws Error when it does not exist
   */
  get(db: Database, id: number): CharacterRow {
    const r = db.query('SELECT * FROM characters WHERE id = ?').get(id) as CharacterRow | null;
    if (!r) throw new Error(`Character ${id} does not exist`);
    return r;
  },

  /**
   * Fetches a character owned by the given user.
   * @param db open database
   * @param ownerId owning user
   * @param id character id
   */
  owned(db: Database, ownerId: number, id: number): CharacterRow | null {
    return (db.query('SELECT * FROM characters WHERE id = ? AND owner_id = ?').get(id, ownerId) as CharacterRow | null) ?? null;
  },

  /**
   * Updates the given character fields (unknown keys are ignored) and bumps updated_at.
   * @param db open database
   * @param id character id
   * @param patch fields to change
   */
  update(db: Database, id: number, patch: Partial<CharacterRow>): void {
    const keys = CHARACTER_FIELDS.filter((k) => patch[k] !== undefined);
    if (keys.length === 0) return;
    db.query(`UPDATE characters SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...keys.map((k) => patch[k] as string | number | null), id);
  },

  /**
   * The user's stories that have this character in their cast.
   * @param db open database
   * @param ownerId owning user
   * @param characterId character id
   */
  usedIn(db: Database, ownerId: number, characterId: number): { id: number; title: string }[] {
    return db
      .query('SELECT s.id, s.title FROM story_characters sc JOIN stories s ON s.id = sc.story_id WHERE sc.character_id = ? AND s.owner_id = ? ORDER BY s.updated_at DESC, s.id DESC')
      .all(characterId, ownerId) as { id: number; title: string }[];
  },
};

import type { Database } from 'bun:sqlite';
import type { CastInput } from './block';

/** One character as the story knows her: the library fields plus the story's layer and place in the cast. */
export type CastMember = {
  characterId: number;
  name: string;
  tags: string[];
  personality: string;
  looks: string;
  voice: string;
  layer: string;
  position: number;
  pictureVersion: number;
};

const CAST_SQL = `SELECT sc.character_id, c.name, c.tags, c.personality, c.looks, c.voice, sc.layer, sc.position, c.picture_version
  FROM story_characters sc JOIN characters c ON c.id = sc.character_id
  WHERE sc.story_id = ? ORDER BY sc.position`;

/**
 * Reads the stored tags JSON into a string array, tolerating bad or old data.
 * @param raw the stored tags column
 */
function tagsOf(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** The story's cast: link rows plus the character's library fields, in cast order. */
export const cast = {
  /**
   * The story's cast members, by position.
   * @param db open database
   * @param storyId story id
   */
  list(db: Database, storyId: number): CastMember[] {
    const rows = db.query(CAST_SQL).all(storyId) as {
      character_id: number;
      name: string;
      tags: string;
      personality: string;
      looks: string;
      voice: string;
      layer: string;
      position: number;
      picture_version: number;
    }[];
    return rows.map((r) => ({
      characterId: r.character_id,
      name: r.name,
      tags: tagsOf(r.tags),
      personality: r.personality,
      looks: r.looks,
      voice: r.voice,
      layer: r.layer,
      position: r.position,
      pictureVersion: r.picture_version,
    }));
  },

  /**
   * Adds a character to the story's cast at the end; adding one already there does nothing.
   * @param db open database
   * @param storyId story id
   * @param characterId character id
   */
  add(db: Database, storyId: number, characterId: number): void {
    db.transaction(() => {
      const exists = db.query('SELECT 1 FROM story_characters WHERE story_id = ? AND character_id = ?').get(storyId, characterId);
      if (exists) return;
      db.query('INSERT INTO story_characters (story_id, character_id, position, layer) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM story_characters WHERE story_id = ?), \'\')').run(storyId, characterId, storyId);
    })();
  },

  /**
   * Removes a character from the cast; the story falls back to the narrator when she was its point of view.
   * @param db open database
   * @param storyId story id
   * @param characterId character id
   */
  remove(db: Database, storyId: number, characterId: number): void {
    db.transaction(() => {
      db.query('DELETE FROM story_characters WHERE story_id = ? AND character_id = ?').run(storyId, characterId);
      db.query('UPDATE stories SET pov_character_id = NULL WHERE id = ? AND pov_character_id = ?').run(storyId, characterId);
    })();
  },

  /**
   * Stores one member's per-story layer.
   * @param db open database
   * @param storyId story id
   * @param characterId character id
   * @param layer the layer text ('' clears it)
   */
  setLayer(db: Database, storyId: number, characterId: number, layer: string): void {
    db.query('UPDATE story_characters SET layer = ? WHERE story_id = ? AND character_id = ?').run(layer, storyId, characterId);
  },

  /**
   * Sets the story's point of view to a cast member, or to the narrator (null).
   * @param db open database
   * @param storyId story id
   * @param characterId the cast member, or null for the narrator
   * @throws Error when the character is not in the story's cast
   */
  setPov(db: Database, storyId: number, characterId: number | null): void {
    if (characterId !== null && !db.query('SELECT 1 FROM story_characters WHERE story_id = ? AND character_id = ?').get(storyId, characterId)) {
      throw new Error(`Character ${characterId} is not in the cast of story ${storyId}`);
    }
    db.query('UPDATE stories SET pov_character_id = ? WHERE id = ?').run(characterId, storyId);
  },

  /**
   * The story's point-of-view character, or null for the narrator.
   * @param db open database
   * @param storyId story id
   */
  pov(db: Database, storyId: number): number | null {
    return (db.query('SELECT pov_character_id FROM stories WHERE id = ?').get(storyId) as { pov_character_id: number | null } | null)?.pov_character_id ?? null;
  },
};

/**
 * The cast as a request needs it: members in cast order and the point-of-view member's name, when there is one.
 * @param db open database
 * @param storyId story id
 * @param povId the point-of-view member's id, or null for the narrator; omitted follows the story's point of view
 */
export function castInputFor(db: Database, storyId: number, povId: number | null = cast.pov(db, storyId)): CastInput {
  const members = cast.list(db, storyId);
  return {
    members: members.map(({ name, tags, personality, looks, voice, layer }) => ({ name, tags, personality, looks, voice, layer })),
    povName: povId === null ? null : (members.find((m) => m.characterId === povId)?.name ?? null),
  };
}

/** A thread's point of view as a request needs it. */
export type ThreadPov = {
  mode: 'story' | 'narrator' | 'character';
  characterId: number | null;
  /** the member a request is written from, null = narrator */
  effectiveId: number | null;
};

/** Whether a character is in the story's cast. */
function inCast(db: Database, storyId: number, characterId: number): boolean {
  return db.query('SELECT 1 FROM story_characters WHERE story_id = ? AND character_id = ?').get(storyId, characterId) !== null;
}

/**
 * The thread's point of view: its own, or the story's while it follows; a member no longer in the cast counts as the
 * narrator.
 * @param db open database
 * @param thread the thread's story and stored point-of-view columns
 */
export function threadPov(db: Database, thread: { story_id: number; pov_mode: string; pov_character_id: number | null }): ThreadPov {
  const mode: ThreadPov['mode'] = thread.pov_mode === 'character' ? 'character' : thread.pov_mode === 'narrator' ? 'narrator' : 'story';
  const stored = mode === 'story' ? cast.pov(db, thread.story_id) : mode === 'narrator' ? null : thread.pov_character_id;
  const effectiveId = stored !== null && inCast(db, thread.story_id, stored) ? stored : null;
  return { mode, characterId: thread.pov_character_id, effectiveId };
}

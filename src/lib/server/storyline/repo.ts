import type { Database } from 'bun:sqlite';
import { checkCount, checkRoom } from '../policy/limits';
import { extractTitle } from '#lib/text/titles';

export type ChapterRow = {
  id: number;
  story_id: number;
  position: number;
  title: string;
  body: string;
  origin: 'imported' | 'generated';
  deleted_at: string | null;
  /** The chapter's fixed point of view: a cast member, or null for the narrator. */
  pov_character_id: number | null;
  /** What the writer gets in place of the text once the chapter is older than the story's window; blank: none. */
  summary: string;
  /** The fingerprint of the chapter text the summary was written from (or last checked against by hand); blank: none. */
  summary_of: string;
  /** The story map's facts for this chapter as JSON; blank: none. */
  map_facts: string;
  /** The fingerprint of the chapter text the map facts came from; blank: none. */
  map_of: string;
};

export type RevisionRow = { id: number; title: string; body: string; kind: 'create' | 'edit' | 'delete' | 'restore'; created_at: string };

/** Edits closer together than this share one revision. */
const COALESCE_MS = 5 * 60 * 1000;

/** SQLite datetime text (UTC) for a Date, matching datetime('now'). */
const sqlTime = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

const titleFor = (body: string, position: number): string => extractTitle(body) ?? `Chapter ${position}`;

/** Writes a revision row of the chapter's current text. */
function snapshot(db: Database, ch: Pick<ChapterRow, 'id' | 'title' | 'body'>, kind: RevisionRow['kind'], now: Date): void {
  if (kind !== 'delete') checkRoom(db); // trashing a chapter never needs room
  db.query('INSERT INTO chapter_revisions (chapter_id, title, body, kind, created_at) VALUES (?, ?, ?, ?, ?)').run(ch.id, ch.title, ch.body, kind, sqlTime(now));
}

/** Makes positions 1..n among non-deleted chapters, keeping order; headingless titles follow their position. */
function renumber(db: Database, storyId: number): void {
  for (const [i, ch] of chapters.list(db, storyId).entries()) {
    const position = i + 1;
    const title = titleFor(ch.body, position);
    if (ch.position !== position || ch.title !== title) db.query('UPDATE chapters SET position = ?, title = ? WHERE id = ?').run(position, title, ch.id);
  }
}

/** Chapter data access. */
export const chapters = {
  /**
   * Fetches one chapter (deleted ones included).
   * @param db open database
   * @param id chapter id
   */
  get(db: Database, id: number): ChapterRow | null {
    return (db.query('SELECT id, story_id, position, title, body, origin, deleted_at, pov_character_id, summary, summary_of, map_facts, map_of FROM chapters WHERE id = ?').get(id) as ChapterRow | null) ?? null;
  },

  /**
   * Lists non-deleted chapters in story order.
   * @param db open database
   * @param storyId story id
   */
  list(db: Database, storyId: number): ChapterRow[] {
    return db.query('SELECT id, story_id, position, title, body, origin, deleted_at, pov_character_id, summary, summary_of, map_facts, map_of FROM chapters WHERE story_id = ? AND deleted_at IS NULL ORDER BY position').all(storyId) as ChapterRow[];
  },

  /**
   * Lists soft-deleted chapters, most recently deleted first.
   * @param db open database
   * @param storyId story id
   */
  trashed(db: Database, storyId: number): ChapterRow[] {
    return db.query('SELECT id, story_id, position, title, body, origin, deleted_at, pov_character_id, summary, summary_of, map_facts, map_of FROM chapters WHERE story_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC').all(storyId) as ChapterRow[];
  },

  /**
   * Appends a chapter at the end and records a 'create' revision.
   * @param db open database
   * @param storyId story id
   * @param body chapter Markdown
   * @param origin where the text came from
   * @param povId the chapter's point of view (a cast member's id, or null for the narrator); omitted follows the
   *   story's point of view as it is now
   * @throws UserError when a hosted account's story is at its chapter limit or the account's directory is full
   */
  add(db: Database, storyId: number, body: string, origin: ChapterRow['origin'], povId?: number | null): ChapterRow {
    return db.transaction(() => {
      const position = chapters.list(db, storyId).length + 1;
      checkRoom(db);
      checkCount(db, 'chapters', position - 1);
      const title = titleFor(body, position);
      const pov =
        povId !== undefined
          ? povId
          : ((db.query('SELECT pov_character_id FROM stories WHERE id = ?').get(storyId) as { pov_character_id: number | null } | null)?.pov_character_id ?? null);
      const r = db.query('INSERT INTO chapters (story_id, position, title, body, origin, pov_character_id) VALUES (?, ?, ?, ?, ?, ?)').run(storyId, position, title, body, origin, pov);
      const ch = chapters.get(db, Number(r.lastInsertRowid))!;
      snapshot(db, ch, 'create', new Date());
      return ch;
    })();
  },

  /**
   * Saves new chapter text and re-derives the title. An edit revision younger than 5 minutes is overwritten;
   * otherwise a new edit revision is added, so the text from before an editing session survives.
   * @param db open database
   * @param id chapter id
   * @param body new Markdown
   * @param now clock override for tests
   * @param coalesce false always adds a new edit revision (used when restoring an old revision)
   * @throws Error when the chapter does not exist
   */
  update(db: Database, id: number, body: string, now: Date = new Date(), coalesce = true): void {
    const ch = chapters.get(db, id);
    if (!ch) throw new Error(`Chapter ${id} does not exist`);
    const title = titleFor(body, ch.position);
    db.transaction(() => {
      db.query("UPDATE chapters SET body = ?, title = ?, updated_at = datetime('now') WHERE id = ?").run(body, title, id);
      const last = db.query('SELECT id, kind, created_at FROM chapter_revisions WHERE chapter_id = ? ORDER BY id DESC LIMIT 1').get(id) as { id: number; kind: string; created_at: string } | null;
      const age = last ? now.getTime() - Date.parse(last.created_at.replace(' ', 'T') + 'Z') : Infinity;
      if (coalesce && last && last.kind === 'edit' && age < COALESCE_MS) {
        db.query('UPDATE chapter_revisions SET title = ?, body = ? WHERE id = ?').run(title, body, last.id);
      } else {
        snapshot(db, { id, title, body }, 'edit', now);
      }
    })();
  },

  /**
   * Swaps a chapter with its neighbour.
   * @param db open database
   * @param id chapter id
   * @param direction 'up' moves it earlier in the story
   */
  move(db: Database, id: number, direction: 'up' | 'down'): void {
    const ch = chapters.get(db, id);
    if (!ch || ch.deleted_at) return;
    const list = chapters.list(db, ch.story_id);
    const i = list.findIndex((c) => c.id === id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return;
    list[i] = list[j]!;
    list[j] = ch;
    db.transaction(() => {
      list.forEach((c, k) => db.query('UPDATE chapters SET position = ? WHERE id = ?').run(k + 1, c.id));
      renumber(db, ch.story_id);
    })();
  },

  /**
   * Moves a chapter to a 1-based position among its story's non-deleted chapters (clamped to 1..n) and renumbers the
   * others densely, in one transaction. Does nothing for a missing or deleted chapter.
   * @param db open database
   * @param id chapter id
   * @param position the 1-based place it should take
   */
  moveTo(db: Database, id: number, position: number): void {
    const ch = chapters.get(db, id);
    if (!ch || ch.deleted_at) return;
    db.transaction(() => {
      const others = chapters.list(db, ch.story_id).filter((c) => c.id !== id);
      const at = Math.min(Math.max(Math.trunc(position) || 1, 1), others.length + 1) - 1;
      others.splice(at, 0, ch);
      others.forEach((c, k) => db.query('UPDATE chapters SET position = ? WHERE id = ?').run(k + 1, c.id));
      renumber(db, ch.story_id);
    })();
  },

  /**
   * Soft-deletes a chapter (its text and revisions stay) and closes the gap in positions.
   * @param db open database
   * @param id chapter id
   */
  remove(db: Database, id: number): void {
    const ch = chapters.get(db, id);
    if (!ch || ch.deleted_at) return;
    db.transaction(() => {
      db.query("UPDATE chapters SET deleted_at = datetime('now') WHERE id = ?").run(id);
      snapshot(db, ch, 'delete', new Date());
      renumber(db, ch.story_id);
    })();
  },

  /**
   * Brings a deleted chapter back at the end of the story.
   * @param db open database
   * @param id chapter id
   * @throws UserError when a hosted account's story is already at its chapter limit
   */
  restore(db: Database, id: number): void {
    const ch = chapters.get(db, id);
    if (!ch || !ch.deleted_at) return;
    db.transaction(() => {
      const position = chapters.list(db, ch.story_id).length + 1;
      checkCount(db, 'chapters', position - 1);
      const title = titleFor(ch.body, position);
      db.query('UPDATE chapters SET deleted_at = NULL, position = ?, title = ? WHERE id = ?').run(position, title, id);
      snapshot(db, { id, title, body: ch.body }, 'restore', new Date());
    })();
  },

  /**
   * Lists a chapter's revisions, oldest first.
   * @param db open database
   * @param id chapter id
   */
  revisions(db: Database, id: number): RevisionRow[] {
    return db.query('SELECT id, title, body, kind, created_at FROM chapter_revisions WHERE chapter_id = ? ORDER BY id').all(id) as RevisionRow[];
  },
};

/**
 * The number the next chapter will get.
 * @param db open database
 * @param storyId story id
 * @returns count of non-deleted chapters plus one
 */
export function chapterNumber(db: Database, storyId: number): number {
  return chapters.list(db, storyId).length + 1;
}

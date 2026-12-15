import type { Database } from 'bun:sqlite';

/** One planned chapter: its card order, its text, and the written chapter it became (null while planned). */
export type PlanChapterRow = { id: number; story_id: number; position: number; title: string; beats: string; chapter_id: number | null };

const COLS = 'id, story_id, position, title, beats, chapter_id';

const byPosition = (a: PlanChapterRow, b: PlanChapterRow) => a.position - b.position || a.id - b.id;

/**
 * The beats of a beats box: one per line, trimmed, with a leading "- " or "• " removed and blank lines dropped.
 * @param text the box's text
 */
export function beatsOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^[-•]\s*/, '').trim())
    .filter((line) => line !== '');
}

/** Planned-chapter data access; positions are dense, in display order. */
export const outline = {
  /**
   * Every card of the story in position order (planned and written).
   * @param db open database
   * @param storyId story id
   */
  list(db: Database, storyId: number): PlanChapterRow[] {
    return db.query(`SELECT ${COLS} FROM plan_chapters WHERE story_id = ? ORDER BY position, id`).all(storyId) as PlanChapterRow[];
  },

  /**
   * The story's planned cards: not written yet, or pointing at a chapter that is in the trash.
   * @param db open database
   * @param storyId story id
   */
  planned(db: Database, storyId: number): PlanChapterRow[] {
    return db
      .query(
        `SELECT pc.id, pc.story_id, pc.position, pc.title, pc.beats, pc.chapter_id
         FROM plan_chapters pc LEFT JOIN chapters ch ON ch.id = pc.chapter_id
         WHERE pc.story_id = ? AND (pc.chapter_id IS NULL OR ch.deleted_at IS NOT NULL)
         ORDER BY pc.position, pc.id`,
      )
      .all(storyId) as PlanChapterRow[];
  },

  /**
   * Appends a planned card after the story's last one.
   * @param db open database
   * @param storyId story id
   * @param input its title and beats, if any
   */
  add(db: Database, storyId: number, input: { title: string; beats: string } = { title: '', beats: '' }): PlanChapterRow {
    const next = (db.query('SELECT COALESCE(MAX(position), 0) + 1 AS n FROM plan_chapters WHERE story_id = ?').get(storyId) as { n: number }).n;
    const id = Number(db.query('INSERT INTO plan_chapters (story_id, position, title, beats) VALUES (?, ?, ?, ?)').run(storyId, next, input.title, input.beats).lastInsertRowid);
    return db.query(`SELECT ${COLS} FROM plan_chapters WHERE id = ?`).get(id) as PlanChapterRow;
  },

  /**
   * Saves one hand-edited field of a card.
   * @param db open database
   * @param id card id
   * @param field 'title' or 'beats'
   * @param value the text as typed
   */
  save(db: Database, id: number, field: 'title' | 'beats', value: string): void {
    db.query(`UPDATE plan_chapters SET ${field} = ?, updated_at = datetime('now') WHERE id = ?`).run(value, id);
  },

  /**
   * Swaps a card with the neighbouring planned card, if there is one in that direction.
   * @param db open database
   * @param id card id
   * @param dir which way
   */
  move(db: Database, id: number, dir: 'up' | 'down'): void {
    const row = db.query(`SELECT ${COLS} FROM plan_chapters WHERE id = ?`).get(id) as PlanChapterRow | null;
    if (!row) return;
    const cards = outline.planned(db, row.story_id);
    const at = cards.findIndex((c) => c.id === id);
    if (at < 0) return;
    const neighbour = cards[at + (dir === 'up' ? -1 : 1)];
    if (!neighbour) return;
    db.transaction(() => {
      db.query('UPDATE plan_chapters SET position = ?, updated_at = datetime(\'now\') WHERE id = ?').run(neighbour.position, row.id);
      db.query('UPDATE plan_chapters SET position = ?, updated_at = datetime(\'now\') WHERE id = ?').run(row.position, neighbour.id);
    })();
  },

  /**
   * Deletes a card and closes the gap in the story's card positions.
   * @param db open database
   * @param id card id
   */
  remove(db: Database, id: number): void {
    const row = db.query('SELECT story_id FROM plan_chapters WHERE id = ?').get(id) as { story_id: number } | null;
    if (!row) return;
    db.transaction(() => {
      db.query('DELETE FROM plan_chapters WHERE id = ?').run(id);
      outline.list(db, row.story_id)
        .sort(byPosition)
        .forEach((card, i) => db.query('UPDATE plan_chapters SET position = ? WHERE id = ?').run(i + 1, card.id));
    })();
  },

  /**
   * Marks a planned card as the written chapter it led to. A card already written (and not trashed with its chapter)
   * is left alone.
   * @param db open database
   * @param id card id
   * @param chapterId the new chapter
   */
  markWritten(db: Database, id: number, chapterId: number): void {
    db.query(
      `UPDATE plan_chapters SET chapter_id = ?, updated_at = datetime('now')
       WHERE id = ? AND (chapter_id IS NULL OR chapter_id IN (SELECT id FROM chapters WHERE deleted_at IS NOT NULL))`,
    ).run(chapterId, id);
  },
};

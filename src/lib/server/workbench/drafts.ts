import type { Database } from 'bun:sqlite';
import { checkRoom } from '../policy/limits';
import { chapters } from '../storyline/repo';
import { threadPov } from '../cast/repo';
import { BusyError, busyError } from './generations';
import { steps } from '../review/steps';
import { threads } from './threads';
import { outline } from '../plan/outline';

export type DraftRow = {
  id: number;
  thread_id: number;
  version: number;
  generated_text: string;
  edited_text: string | null;
  reasoning: string;
  guide_snapshot: string;
  model: string | null;
  usage_json: string | null;
};

const DRAFT_COLS = 'id, thread_id, version, generated_text, edited_text, reasoning, guide_snapshot, model, usage_json';

/**
 * The text a draft currently shows: the hand edit when there is one, else the generated text.
 * @param d the draft (only its two text columns are read)
 */
export function currentText(d: Pick<DraftRow, 'generated_text' | 'edited_text'>): string {
  return d.edited_text ?? d.generated_text;
}

/** Thrown by acceptDraft when the draft cannot become a chapter; the message is shown to the user. */
export class DraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftError';
  }
}

/** Draft version data access. Hand edits go through steps.record; generated text is never touched by them. */
export const drafts = {
  /**
   * Fetches one draft.
   * @param db open database
   * @param id draft id
   */
  get(db: Database, id: number): DraftRow | null {
    return (db.query(`SELECT ${DRAFT_COLS} FROM drafts WHERE id = ?`).get(id) as DraftRow | null) ?? null;
  },

  /**
   * The thread's drafts, oldest version first.
   * @param db open database
   * @param threadId thread id
   */
  list(db: Database, threadId: number): DraftRow[] {
    return db.query(`SELECT ${DRAFT_COLS} FROM drafts WHERE thread_id = ? ORDER BY version`).all(threadId) as DraftRow[];
  },

  /**
   * Adds the next version (max + 1) with an empty text and makes it the thread's selected draft.
   * @param db open database
   * @param threadId thread id
   * @param guideSnapshot the guide this version is generated from
   */
  create(db: Database, threadId: number, guideSnapshot: string): DraftRow {
    return db.transaction(() => {
      checkRoom(db);
      const max = (db.query('SELECT COALESCE(MAX(version), 0) AS v FROM drafts WHERE thread_id = ?').get(threadId) as { v: number }).v;
      const r = db.query('INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (?, ?, ?)').run(threadId, max + 1, guideSnapshot);
      const id = Number(r.lastInsertRowid);
      db.query('UPDATE threads SET selected_draft_id = ? WHERE id = ?').run(id, threadId);
      return drafts.get(db, id)!;
    })();
  },

  /**
   * Adds the next version already holding a text that no draft run wrote (a brainstorm answer), and selects it.
   * @param db open database
   * @param threadId thread id
   * @param guideSnapshot the guide at that moment
   * @param text the version's text
   * @param model the model that wrote the text, when known
   */
  createWithText(db: Database, threadId: number, guideSnapshot: string, text: string, model: string | null): DraftRow {
    return db.transaction(() => {
      const d = drafts.create(db, threadId, guideSnapshot);
      db.query('UPDATE drafts SET generated_text = ?, model = ? WHERE id = ?').run(text, model, d.id);
      return drafts.get(db, d.id)!;
    })();
  },

  /**
   * Makes a draft the thread's selected one (the one brainstorm sends as the current draft).
   * @param db open database
   * @param threadId thread id
   * @param draftId draft id
   * @throws Error when the draft does not belong to the thread
   */
  select(db: Database, threadId: number, draftId: number): void {
    const d = drafts.get(db, draftId);
    if (!d || d.thread_id !== threadId) throw new Error(`Draft ${draftId} is not in thread ${threadId}`);
    db.query('UPDATE threads SET selected_draft_id = ? WHERE id = ?').run(draftId, threadId);
  },

  /**
   * Saves the thread's guide.
   * @param db open database
   * @param threadId thread id
   * @param guide the guide text
   */
  setGuide(db: Database, threadId: number, guide: string): void {
    db.query('UPDATE threads SET guide = ? WHERE id = ?').run(guide, threadId);
  },
};

/**
 * Turns a draft into the story's next chapter, archives its thread and opens a fresh one, all in one transaction.
 * A draft whose generation was stopped or failed can still be accepted when it has text; one still being written cannot.
 * @param db open database
 * @param draftId draft id
 * @param opts text: the draft box's current contents, sent with the Accept click; saved as the hand edit
 *   (when it differs) before the chapter is made, so a correction typed just before Accept is never lost.
 *   It stays saved even when the accept is refused for an unfinished or empty draft.
 * A thread that used a planned card in its guide marks that card written; nothing else in the plan changes, and the
 * fresh thread follows no card until the author uses one.
 * @returns the new chapter's id and the new active thread's id
 * @throws DraftError when the draft is a rework (saveRework puts it into its chapter), the thread is archived, the draft
 *   is still being written, or its text is empty; BusyError (with the live run's kind) when the thread is busy
 */
export function acceptDraft(db: Database, draftId: number, opts: { text?: string } = {}): { chapterId: number; newThreadId: number } {
  const outcome = db.transaction((): { error: string } | { busy: BusyError } | { chapterId: number; newThreadId: number } => {
    const draft = drafts.get(db, draftId);
    if (!draft) return { error: 'That draft no longer exists.' };
    const thread = threads.get(db, draft.thread_id)!;
    if (thread.kind === 'rework') return { error: 'This is a rework; save it to its chapter instead.' };
    if (thread.archived_at !== null) return { error: 'This chapter was already accepted; reload the page' };
    const busy = busyError(db, thread.id);
    if (busy) return { busy };
    let text = currentText(draft);
    if (opts.text !== undefined && opts.text !== text) {
      steps.record(db, draft.id, 'edit', opts.text);
      text = opts.text;
    }
    const gen = db.query("SELECT status FROM generations WHERE kind = 'draft' AND target_id = ? ORDER BY id DESC LIMIT 1").get(draftId) as { status: string } | null;
    // a version made from a brainstorm answer has no run of its own: its text was complete when it was stored
    const unfinished = gen ? !['done', 'aborted', 'error'].includes(gen.status) : draft.generated_text === '';
    if (unfinished) return { error: 'This draft did not finish writing, so it cannot be accepted. Generate it again.' };
    if (text.trim() === '') return { error: 'This draft is empty, so there is nothing to accept.' };
    const chapter = chapters.add(db, thread.story_id, text, 'generated', threadPov(db, thread).effectiveId);
    // the card this thread used in its guide becomes written (a no-op for a card that is gone or already written)
    if (thread.plan_chapter_id !== null) outline.markWritten(db, thread.plan_chapter_id, chapter.id);
    db.query("UPDATE threads SET chapter_id = ?, archived_at = datetime('now') WHERE id = ?").run(chapter.id, thread.id);
    const created = db.query('INSERT INTO threads (story_id) VALUES (?)').run(thread.story_id);
    return { chapterId: chapter.id, newThreadId: Number(created.lastInsertRowid) };
  })();
  if ('error' in outcome) throw new DraftError(outcome.error);
  if ('busy' in outcome) throw outcome.busy;
  return outcome;
}

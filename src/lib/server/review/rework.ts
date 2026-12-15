import type { Database } from 'bun:sqlite';
import { REWORK_SAVED_TEXT, UserError } from '../errors';
import { chapters } from '../storyline/repo';
import { currentText, drafts } from '../workbench/drafts';
import { abortGeneration, liveGenerationId } from '../workbench/generations';
import { threads, type ThreadRow } from '../workbench/threads';
import { assertEditable, type FindingRow } from './checks';
import { locateQuote } from './paragraphs';
import { steps } from './steps';

/**
 * The chapter's open rework (its unarchived rework thread and that thread's one draft), or null.
 * @param db open database
 * @param chapterId chapter id
 */
export function reworkOf(db: Database, chapterId: number): { threadId: number; draftId: number } | null {
  const row = db
    .query("SELECT id, selected_draft_id FROM threads WHERE chapter_id = ? AND kind = 'rework' AND archived_at IS NULL")
    .get(chapterId) as { id: number; selected_draft_id: number } | null;
  return row ? { threadId: row.id, draftId: row.selected_draft_id } : null;
}

/**
 * Copies the kept findings of the chapter's newest archived thread (its accepted draft, or the last saved rework) into
 * the new draft, when their quote is still in the chapter text: state kept, no check, paragraph where it was found.
 */
function carryKept(db: Database, chapterId: number, body: string, draftId: number): void {
  const from = db
    .query('SELECT selected_draft_id AS id FROM threads WHERE chapter_id = ? AND archived_at IS NOT NULL ORDER BY id DESC LIMIT 1')
    .get(chapterId) as { id: number | null } | null;
  if (!from?.id) return;
  const kept = db.query("SELECT paragraph, quote, category, confidence, title, explanation, patch FROM findings WHERE draft_id = ? AND state = 'kept' ORDER BY seq").all(from.id) as Pick<
    FindingRow,
    'paragraph' | 'quote' | 'category' | 'confidence' | 'title' | 'explanation' | 'patch'
  >[];
  const insert = db.query("INSERT INTO findings (draft_id, check_id, seq, paragraph, quote, category, confidence, title, explanation, patch, state) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'kept')");
  let seq = 0;
  for (const f of kept) {
    const at = locateQuote(body, f.paragraph, f.quote);
    if (at) insert.run(draftId, ++seq, at.paragraph, f.quote, f.category, f.confidence, f.title, f.explanation, f.patch);
  }
}

/**
 * Opens a working copy of a chapter, or returns the open one. In one transaction: a rework thread for the chapter, one
 * draft (version 1) holding the chapter text as its generated text, selected, with its 'seeded' first step, and the
 * kept findings carried over from the chapter's newest archived thread.
 * @param db open database
 * @param chapterId chapter id
 * @returns the rework's draft id
 * @throws UserError 404 when the chapter does not exist or is in the trash
 */
export function openRework(db: Database, chapterId: number): { draftId: number } {
  return db.transaction(() => {
    const open = reworkOf(db, chapterId);
    if (open) return { draftId: open.draftId };
    const chapter = chapters.get(db, chapterId);
    if (!chapter || chapter.deleted_at !== null) throw new UserError('Chapter not found', 404);
    const mode = chapter.pov_character_id === null ? 'narrator' : 'character';
    const threadId = Number(
      db.query("INSERT INTO threads (story_id, kind, chapter_id, pov_mode, pov_character_id) VALUES (?, 'rework', ?, ?, ?)").run(chapter.story_id, chapter.id, mode, chapter.pov_character_id)
        .lastInsertRowid,
    );
    const draft = drafts.create(db, threadId, '');
    db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(chapter.body, draft.id);
    steps.ensure(db, draft.id);
    carryKept(db, chapter.id, chapter.body, draft.id);
    return { draftId: draft.id };
  })();
}

/** The rework thread of a draft, or a refusal: 404 when there is no such draft, 409 when it is a next-chapter draft. */
function reworkThread(db: Database, draftId: number): ThreadRow {
  const draft = drafts.get(db, draftId);
  if (!draft) throw new UserError('Draft not found', 404);
  const thread = threads.get(db, draft.thread_id)!;
  if (thread.kind !== 'rework') throw new UserError('This draft is not a rework.', 409);
  return thread;
}

/**
 * Whether the chapter text changed since the rework started: it differs from the text of the copy's first step.
 * @param db open database
 * @param draftId the rework's draft id
 * @throws UserError 404 (no draft); 409 (not a rework)
 */
export function reworkChanged(db: Database, draftId: number): boolean {
  const thread = reworkThread(db, draftId);
  const chapter = chapters.get(db, thread.chapter_id!);
  return chapter?.body !== steps.list(db, draftId)[0]!.text;
}

/**
 * Saves the rework into its chapter and ends it. In one transaction: the copy's current text becomes the chapter text
 * as a new edit revision (never merged into a recent one), unless it equals the chapter text, and the rework thread is
 * archived (it stays, so its kept findings carry over to the next rework).
 * @param db open database
 * @param draftId the rework's draft id
 * @param opts overwrite: save even though the chapter text changed since the rework started
 * @returns the chapter id
 * @throws UserError 404 (no draft, or its chapter is gone); 409 (not a rework, already saved, a run is live, a rewrite
 *   is pending, or the chapter changed and overwrite is false: code 'chapter-changed')
 */
export function saveRework(db: Database, draftId: number, opts: { overwrite: boolean }): { chapterId: number } {
  return db.transaction(() => {
    const thread = reworkThread(db, draftId);
    const draft = assertEditable(db, draftId);
    const chapter = chapters.get(db, thread.chapter_id!);
    if (!chapter || chapter.deleted_at !== null) throw new UserError('Chapter not found', 404);
    if (!opts.overwrite && reworkChanged(db, draftId)) {
      throw new UserError('The chapter was changed since this rework started.', 409, { code: 'chapter-changed' });
    }
    const text = currentText(draft);
    if (text !== chapter.body) chapters.update(db, chapter.id, text, new Date(), false);
    db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(thread.id);
    return { chapterId: chapter.id };
  })();
}

/** Stops the thread's live generation, if any, and deletes the thread (drafts, steps, checks, findings, rewrites and generations go with it). */
function deleteThread(db: Database, threadId: number): void {
  const live = liveGenerationId(db, threadId);
  if (live !== null) abortGeneration(db, live);
  db.query('DELETE FROM threads WHERE id = ?').run(threadId);
}

/**
 * Discards an open rework: stops its live generation and deletes its thread and everything in it. The chapter is untouched.
 * @param db open database
 * @param draftId the rework's draft id
 * @returns the chapter id
 * @throws UserError 404 (no draft); 409 (not a rework, or already saved)
 */
export function discardRework(db: Database, draftId: number): { chapterId: number } {
  const thread = reworkThread(db, draftId);
  if (thread.archived_at !== null) throw new UserError(REWORK_SAVED_TEXT, 409);
  deleteThread(db, thread.id);
  return { chapterId: thread.chapter_id! };
}

/**
 * Discards the chapter's open rework, if it has one (used when the chapter is deleted).
 * @param db open database
 * @param chapterId chapter id
 */
export function dropReworkOf(db: Database, chapterId: number): void {
  const open = reworkOf(db, chapterId);
  if (open) deleteThread(db, open.threadId);
}

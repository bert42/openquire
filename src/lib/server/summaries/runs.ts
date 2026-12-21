import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { castInputFor } from '../cast/repo';
import { resolveModel } from '../models/settings';
import { modelRequest } from '../models/request';
import { stories } from '../stories/repo';
import { chapters, type ChapterRow } from '../storyline/repo';
import { abortGeneration, type EndStatus } from '../workbench/generations';
import { startRun } from '../workbench/runs';
import { buildSummaryMessages } from './prompts';

type Env = Record<string, string | undefined>;

/** Said when a chapter's summary is asked for while one is being written. */
export const SUMMARY_BUSY_TEXT = 'A summary of this chapter is already being written.';

/**
 * The fingerprint of a chapter text: what a summary remembers it was written from, so a later edit can be noticed.
 * @param body the chapter text
 * @returns its SHA-256 as hex
 */
export function fingerprint(body: string): string {
  return new Bun.CryptoHasher('sha256').update(body).digest('hex');
}

/** A story's summary run that is pending or streaming. */
export type LiveSummary = { generationId: number; chapterId: number; chain: boolean };

/**
 * The story's live summary runs, oldest first (a chain has one at a time; single runs of other chapters may run beside it).
 * @param db open database
 * @param storyId story id
 */
export function liveSummaries(db: Database, storyId: number): LiveSummary[] {
  const rows = db
    .query(
      "SELECT g.id AS generationId, r.chapter_id AS chapterId, r.chain AS chain FROM generations g JOIN summary_runs r ON r.id = g.target_id WHERE g.kind = 'summary' AND g.story_id = ? AND g.status IN ('pending','streaming') ORDER BY g.id",
    )
    .all(storyId) as { generationId: number; chapterId: number; chain: number }[];
  return rows.map((r) => ({ generationId: r.generationId, chapterId: r.chapterId, chain: r.chain === 1 }));
}

/**
 * The story's chapters that have no summary, in story order (the trash left out).
 * @param db open database
 * @param storyId story id
 */
export function missing(db: Database, storyId: number): ChapterRow[] {
  return chapters.list(db, storyId).filter((c) => c.summary.trim() === '');
}

/**
 * Starts the editor on one chapter's summary. The run belongs to the story but is no notes run, cast run or plan ask:
 * it neither waits for one nor makes one wait. Only the chapter's own text and the cast's names are sent.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param chapterId the chapter to summarise
 * @param chain true when a catch-up started it, so its end starts the next chapter that lacks a summary
 * @returns the new run id and the generation id
 * @throws UserError 404 (no such chapter, or it is in the trash), 400 (the chapter has no text, the editor is not set
 *   up, the chapter is over the editor model's context), 409 (this chapter's summary is already being written, or a
 *   hosted account's run limit), and in hosted mode the needs-key sentence on the free trial
 */
export function startSummary(db: Database, env: Env, chapterId: number, chain: boolean): { runId: number; generationId: number } {
  const { id, generationId } = startRun(db, () => {
    const chapter = chapters.get(db, chapterId);
    if (!chapter || chapter.deleted_at !== null) throw new UserError('Chapter not found', 404);
    const story = stories.byId(db, chapter.story_id);
    if (!story) throw new UserError('Story not found', 404);
    if (chapter.body.trim() === '') throw new UserError('This chapter has no text to summarise.', 400);
    if (liveSummaries(db, story.id).some((live) => live.chapterId === chapterId)) throw new UserError(SUMMARY_BUSY_TEXT, 409);
    const { settings, conn } = resolveModel('editor', db, story.id, env);
    const messages = buildSummaryMessages({
      editorPrompt: settings.prompt,
      castNames: castInputFor(db, story.id).members.map((m) => m.name),
      number: chapter.position,
      title: chapter.title,
      body: chapter.body,
    });
    return {
      scope: { storyId: story.id },
      kind: 'summary',
      conn,
      request: modelRequest(settings, messages),
      insert: () => Number(db.query('INSERT INTO summary_runs (chapter_id, body_of, chain) VALUES (?, ?, ?)').run(chapterId, fingerprint(chapter.body), chain ? 1 : 0).lastInsertRowid),
      finish: (runId, status) => finishSummary(db, env, runId, status),
    };
  });
  return { runId: id, generationId };
}

/**
 * Stores the outcome of a summary run that ended (the generation's onEnd). A 'done' run with text becomes the
 * chapter's summary, with the fingerprint of the text that was sent; the chapter's own time and revisions are not
 * touched. An error, an abort or an empty reply stores nothing. A catch-up's run that stored a summary then starts the
 * story's next chapter without one; a refusal there (or anything else) ends the catch-up quietly.
 * @param db open database
 * @param env environment variables, for the next run of a catch-up
 * @param runId summary run id
 * @param status how the generation ended
 */
export function finishSummary(db: Database, env: Env, runId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const run = db.query('SELECT chapter_id, body_of, chain, reply FROM summary_runs WHERE id = ?').get(runId) as { chapter_id: number; body_of: string; chain: number; reply: string } | null;
  if (!run) return;
  const text = run.reply.trim();
  if (text === '') return;
  db.query('UPDATE chapters SET summary = ?, summary_of = ? WHERE id = ?').run(text, run.body_of, run.chapter_id);
  if (run.chain !== 1) return;
  const chapter = chapters.get(db, run.chapter_id);
  if (!chapter) return;
  const next = missing(db, chapter.story_id)[0];
  if (!next) return;
  try {
    startSummary(db, env, next.id, true);
  } catch {
    // the catch-up ends here; the page says which chapters still have no summary
  }
}

/**
 * Stops every live summary run of a story. A stopped run stores nothing, so a catch-up ends with it.
 * @param db open database
 * @param storyId story id
 */
export function stopSummaries(db: Database, storyId: number): void {
  for (const live of liveSummaries(db, storyId)) abortGeneration(db, live.generationId);
}

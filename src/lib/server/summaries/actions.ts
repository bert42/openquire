import type { Database } from 'bun:sqlite';
import { connections } from '../connections/repo';
import { UserError } from '../errors';
import { editorSettings } from '../models/settings';
import { trialOf } from '../policy/trial';
import { stories, type StoryRow } from '../stories/repo';
import { chapters, type ChapterRow } from '../storyline/repo';
import { fingerprint, liveSummaries, missing, startSummary, stopSummaries, SUMMARY_BUSY_TEXT } from './runs';

type Env = Record<string, string | undefined>;

/** The fewest and the most chapters a story may keep in full. */
export const FULL_MIN = 1;
export const FULL_MAX = 50;
/** The longest summary kept, in characters. */
export const SUMMARY_MAX = 4000;

/** Where a story stands with its summaries: what the Older chapters card and the Workspace line show. */
export type SummaryStanding = {
  /** Whether the story sends older chapters as summaries. */
  on: boolean;
  /** How many of the newest chapters stay in full. */
  full: number;
  /** The story's chapters (the trash left out). */
  total: number;
  /** The chapters older than the window; summarised and missing count these. */
  older: number;
  summarised: number;
  missing: number;
  /** Every chapter without a summary, the window's included: what Summarise the rest works through. */
  missingAll: number;
  /** Whether the editor can write one: ok, not on the free trial, or the editor is not set up. */
  available: 'ok' | 'trial' | 'no-editor';
  /** The live run to follow: the catch-up's when there is one, else the newest; left counts the chapters still without a summary after it. */
  running: { generationId: number; chapterId: number; chapterNumber: number; chain: boolean; left: number } | null;
};

/** A chapter's summary as its page shows it. */
export type ChapterSummary = {
  storyId: number;
  text: string;
  /** The chapter text changed since the summary was written (or last edited by hand). */
  stale: boolean;
  /** The newest summary run for this chapter. */
  state: 'none' | 'running' | 'failed' | 'stopped' | 'done';
  /** The live run's generation, to follow it. */
  generationId: number | null;
  /** Why the newest run failed. */
  error: string | null;
  /** Whether the story sends older chapters as summaries. */
  on: boolean;
  available: SummaryStanding['available'];
};

/** The owner's story, or a 404. */
function ownedStory(db: Database, ownerId: number, storyId: number): StoryRow {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/** The owner's chapter (not in the trash) with its story, or a 404. */
function ownedChapter(db: Database, ownerId: number, chapterId: number): { chapter: ChapterRow; story: StoryRow } {
  const chapter = chapters.get(db, chapterId);
  const story = chapter ? stories.get(db, ownerId, chapter.story_id) : null;
  if (!chapter || !story) throw new UserError('Chapter not found', 404);
  return { chapter, story };
}

/**
 * Whether the editor can write a summary or the story map for this story: 'trial' on the free trial with no editor
 * connection of its own (neither runs on the trial), 'no-editor' when the editor has no connection or model, else 'ok'.
 * @param db open database
 * @param storyId story id
 */
export function availability(db: Database, storyId: number): SummaryStanding['available'] {
  const settings = editorSettings.effective(db, storyId);
  const configured = settings.model !== null && settings.model !== '' && settings.connection_id !== null && connections.get(db, settings.connection_id) !== null;
  if (configured) return 'ok';
  return trialOf(db) ? 'trial' : 'no-editor';
}

/**
 * Where the owner's story stands with its summaries.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the owner's
 */
export function standing(db: Database, ownerId: number, storyId: number): SummaryStanding {
  const story = ownedStory(db, ownerId, storyId);
  const list = chapters.list(db, storyId);
  const older = Math.max(0, list.length - story.full_chapters);
  const summarised = list.slice(0, older).filter((c) => c.summary.trim() !== '').length;
  const without = list.filter((c) => c.summary.trim() === '');
  const lives = liveSummaries(db, storyId);
  const live = lives.find((l) => l.chain) ?? lives.at(-1) ?? null;
  const liveChapter = live ? list.find((c) => c.id === live.chapterId) : undefined;
  return {
    on: story.summarize_older === 1,
    full: story.full_chapters,
    total: list.length,
    older,
    summarised,
    missing: older - summarised,
    missingAll: without.length,
    available: availability(db, storyId),
    running: live && liveChapter ? { generationId: live.generationId, chapterId: live.chapterId, chapterNumber: liveChapter.position, chain: live.chain, left: without.filter((c) => c.id !== live.chapterId).length } : null,
  };
}

/**
 * One chapter's summary for its owner.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @throws UserError 404 when the chapter is not the owner's
 */
export function forChapter(db: Database, ownerId: number, chapterId: number): ChapterSummary {
  const { chapter, story } = ownedChapter(db, ownerId, chapterId);
  const latest = db
    .query("SELECT g.id, g.status, g.error FROM generations g JOIN summary_runs r ON r.id = g.target_id WHERE g.kind = 'summary' AND r.chapter_id = ? ORDER BY g.id DESC LIMIT 1")
    .get(chapterId) as { id: number; status: string; error: string | null } | null;
  const state: ChapterSummary['state'] =
    latest === null ? 'none' : latest.status === 'pending' || latest.status === 'streaming' ? 'running' : latest.status === 'error' ? 'failed' : latest.status === 'aborted' ? 'stopped' : 'done';
  return {
    storyId: story.id,
    text: chapter.summary,
    stale: chapter.summary.trim() !== '' && chapter.summary_of !== fingerprint(chapter.body),
    state,
    generationId: state === 'running' ? latest!.id : null,
    error: state === 'failed' ? (latest!.error ?? 'The summary could not be written.') : null,
    on: story.summarize_older === 1,
    available: availability(db, story.id),
  };
}

/**
 * Sets whether the story sends older chapters as summaries and how many stay in full. Starts nothing.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param options the switch and the number of chapters in full
 * @throws UserError 404 (not the owner's story), 400 "Keep between 1 and 50 chapters in full."
 */
export function setOptions(db: Database, ownerId: number, storyId: number, options: { on: boolean; full: number }): void {
  ownedStory(db, ownerId, storyId);
  if (!Number.isInteger(options.full) || options.full < FULL_MIN || options.full > FULL_MAX) {
    throw new UserError(`Keep between ${FULL_MIN} and ${FULL_MAX} chapters in full.`, 400, { field: 'full' });
  }
  db.query('UPDATE stories SET summarize_older = ?, full_chapters = ? WHERE id = ?').run(options.on ? 1 : 0, options.full, storyId);
}

/**
 * Asks the editor for one chapter's summary (again or for the first time).
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param chapterId chapter id
 * @returns the generation to follow
 * @throws UserError 404 (not the owner's chapter) and startSummary's refusals
 */
export function write(db: Database, env: Env, ownerId: number, chapterId: number): { generationId: number } {
  const { chapter } = ownedChapter(db, ownerId, chapterId);
  if (chapter.deleted_at !== null) throw new UserError('Chapter not found', 404);
  return { generationId: startSummary(db, env, chapterId, false).generationId };
}

/**
 * Starts working through the story's chapters that have no summary, oldest first, one after another.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId story id
 * @returns the first run's generation, or null when every chapter has a summary
 * @throws UserError 404 (not the owner's story), 409 while summaries of this story are being written, and
 *   startSummary's refusals for the first chapter
 */
export function catchUp(db: Database, env: Env, ownerId: number, storyId: number): { generationId: number } | null {
  ownedStory(db, ownerId, storyId);
  if (liveSummaries(db, storyId).length > 0) throw new UserError('Summaries of this story are already being written. Wait for them or press Stop.', 409);
  const first = missing(db, storyId).find((c) => c.body.trim() !== '');
  if (!first) return null;
  return { generationId: startSummary(db, env, first.id, true).generationId };
}

/**
 * Stops the story's live summary runs; what is already written stays.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the owner's
 */
export function stop(db: Database, ownerId: number, storyId: number): void {
  ownedStory(db, ownerId, storyId);
  stopSummaries(db, storyId);
}

/**
 * Saves a summary edited by hand. It counts as written from the chapter as it is now; a blank text removes the summary.
 * @param db open database
 * @param ownerId owning user
 * @param chapterId chapter id
 * @param text the summary as typed
 * @throws UserError 404 (not the owner's chapter), 400 "A summary can be 4000 characters at most.", 409 while the
 *   editor is writing this chapter's summary
 */
export function save(db: Database, ownerId: number, chapterId: number, text: string): void {
  const { chapter, story } = ownedChapter(db, ownerId, chapterId);
  const summary = text.trim();
  if (summary.length > SUMMARY_MAX) throw new UserError(`A summary can be ${SUMMARY_MAX} characters at most.`, 400, { field: 'summary' });
  if (liveSummaries(db, story.id).some((live) => live.chapterId === chapterId)) throw new UserError(SUMMARY_BUSY_TEXT, 409);
  db.query('UPDATE chapters SET summary = ?, summary_of = ? WHERE id = ?').run(summary, summary === '' ? '' : fingerprint(chapter.body), chapterId);
}

/**
 * After a chapter was accepted: starts its summary when the story sends older chapters as summaries. Never throws: an
 * editor that is not set up, a chapter over its context, a run limit or the free trial leave the chapter without a
 * summary, which its page and the story's Writer page say.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param chapterId the chapter just accepted
 */
export function afterAccept(db: Database, env: Env, chapterId: number): void {
  try {
    const chapter = chapters.get(db, chapterId);
    const story = chapter ? stories.byId(db, chapter.story_id) : null;
    if (!chapter || !story || story.summarize_older !== 1) return;
    startSummary(db, env, chapterId, false);
  } catch {
    // accepting never fails because of a summary
  }
}

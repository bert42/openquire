import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { chapters, type ChapterRow } from '../storyline/repo';
import { stories } from '../stories/repo';
import { contextFor, threads as threadRepo } from '../workbench/threads';
import { draftFromPlanCard, draftFromText, meterLevel } from '../workbench/actions';
import { beatsOf, outline, type PlanChapterRow } from './outline';
import { PLAN_INSTRUCTION, planRequest } from './prompts';
import * as runs from './runs';
import type { AskRunView, AskState } from './runs';

/** What the Plan page shows: the premise, the written chapters with the card that led to each, the planned cards,
 * the ask bar, and the directions grouped by ask. */
export type PlanState = {
  story: { id: number; title: string; premise: string; planLean: string };
  written: { number: number; chapterId: number; title: string; planned: { title: string; beats: string[] } | null }[];
  planned: { id: number; number: number; title: string; beats: string }[];
  ask: AskState;
  meter: { estimate: number; limit: number | null; level: 'ok' | 'warn' | 'over' | 'none' };
  asks: AskRunView[];
};

/** What the Story page's ideas panel shows: the ask bar and the next-chapter asks (not the endings). */
export type IdeasState = { ask: AskState; runs: AskRunView[] };

/** The story, when it belongs to this owner. */
function ownedStory(db: Database, ownerId: number, storyId: number) {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/** The card, when its story belongs to this owner. */
function ownedRow(db: Database, ownerId: number, id: number): PlanChapterRow {
  const row = db
    .query('SELECT pc.id, pc.story_id, pc.position, pc.title, pc.beats, pc.chapter_id FROM plan_chapters pc JOIN stories s ON s.id = pc.story_id WHERE pc.id = ? AND s.owner_id = ?')
    .get(id, ownerId) as PlanChapterRow | null;
  if (!row) throw new UserError('Planned chapter not found', 404);
  return row;
}

/**
 * The story's plan, or null when it is not the owner's: written chapters in order (with the card that led to each, when
 * there was one), then the planned cards numbered on from them.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId story id
 */
export function state(db: Database, env: Record<string, string | undefined>, ownerId: number, storyId: number): PlanState | null {
  const story = stories.get(db, ownerId, storyId);
  if (!story) return null;
  runs.rereadUnreadable(db, storyId);
  const cards = db.query('SELECT chapter_id, title, beats FROM plan_chapters WHERE story_id = ? AND chapter_id IS NOT NULL ORDER BY position, id').all(storyId) as {
    chapter_id: number;
    title: string;
    beats: string;
  }[];
  const cardOf = new Map<number, { title: string; beats: string[] }>();
  for (const card of cards) if (!cardOf.has(card.chapter_id)) cardOf.set(card.chapter_id, { title: card.title, beats: beatsOf(card.beats) });
  const written = chapters.list(db, storyId).map((chapter: ChapterRow) => ({
    number: chapter.position,
    chapterId: chapter.id,
    title: chapter.title,
    planned: cardOf.get(chapter.id) ?? null,
  }));
  const planned = outline.planned(db, storyId).map((row, i) => ({ id: row.id, number: written.length + i + 1, title: row.title, beats: row.beats }));
  let meter: PlanState['meter'] = { estimate: 0, limit: null, level: 'none' };
  try {
    const { budget } = contextFor(db, storyId, { kind: 'plan', instruction: PLAN_INSTRUCTION, request: planRequest('next', 2, story.plan_lean) }, env);
    meter = { estimate: budget.estimate, limit: budget.limit, level: meterLevel(budget.estimate, budget.limit) };
  } catch {
    // the writer is not set up, or its key cannot be read: the page still shows, and an ask says why it cannot start
  }
  return {
    story: { id: story.id, title: story.title, premise: story.premise, planLean: story.plan_lean },
    written,
    planned,
    ask: runs.askState(db, storyId),
    meter,
    asks: runs.askRuns(db, storyId),
  };
}

/**
 * Appends a planned card to the story's outline.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 for another owner's story
 */
export function addChapter(db: Database, ownerId: number, storyId: number): PlanChapterRow {
  ownedStory(db, ownerId, storyId);
  return outline.add(db, storyId);
}

/**
 * Saves one hand-edited field of a planned card.
 * @param db open database
 * @param ownerId owning user
 * @param id card id
 * @param field 'title' or 'beats'
 * @param value the text as typed
 * @throws UserError 400 for an unknown field, 404 for another owner's card
 */
export function saveChapter(db: Database, ownerId: number, id: number, field: string, value: string): void {
  ownedRow(db, ownerId, id);
  if (field !== 'title' && field !== 'beats') throw new UserError(`Unknown planned chapter field: ${field}`, 400);
  outline.save(db, id, field, value);
}

/**
 * Moves a planned card one place up or down among the planned cards.
 * @param db open database
 * @param ownerId owning user
 * @param id card id
 * @param dir which way
 * @throws UserError 400 for an unknown direction, 404 for another owner's card
 */
export function moveChapter(db: Database, ownerId: number, id: number, dir: string): void {
  ownedRow(db, ownerId, id);
  if (dir !== 'up' && dir !== 'down') throw new UserError('Move a planned chapter up or down.', 400);
  outline.move(db, id, dir);
}

/**
 * Deletes a planned card.
 * @param db open database
 * @param ownerId owning user
 * @param id card id
 * @throws UserError 404 for another owner's card
 */
export function removeChapter(db: Database, ownerId: number, id: number): void {
  ownedRow(db, ownerId, id);
  outline.remove(db, id);
}

/**
 * Asks the writer for directions; the story is saved with the latest lean first.
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param storyId story id
 * @param input next or ending, how many chapters, and the lean
 * @throws UserError 404 for another owner's story, or whatever startAsk refuses with
 */
export function ask(db: Database, env: Record<string, string | undefined>, ownerId: number, storyId: number, input: { kind: 'next' | 'ending'; count: number; lean: string }): { runId: number; generationId: number } {
  ownedStory(db, ownerId, storyId);
  return runs.startAsk(db, env, storyId, input);
}

/**
 * Checks that a direction belongs to one of the owner's stories.
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 */
function ownedDirection(db: Database, ownerId: number, id: number): number {
  const row = db.query('SELECT d.story_id FROM plan_directions d JOIN stories s ON s.id = d.story_id WHERE d.id = ? AND s.owner_id = ?').get(id, ownerId) as { story_id: number } | null;
  if (!row) throw new UserError('Direction not found', 404);
  return row.story_id;
}

/**
 * Takes a direction into the outline and deletes it.
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @throws UserError 404 for another owner's direction
 */
export function takeDirection(db: Database, ownerId: number, id: number): { added: number } {
  ownedDirection(db, ownerId, id);
  return runs.takeDirection(db, id);
}

/**
 * Adds one beat of a direction to a planned card (or a new one) and marks it used.
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @param c chapter index in the direction
 * @param b beat index
 * @param target planned card id, or 'new'
 * @throws UserError 404 for another owner's direction or a beat that is gone, 409 for a target that is not planned
 */
export function addBeat(db: Database, ownerId: number, id: number, c: number, b: number, target: number | 'new'): { cardId: number; number: number } {
  ownedDirection(db, ownerId, id);
  return runs.addBeat(db, id, c, b, target);
}

/**
 * Adds one chapter of a direction as a new planned card and marks it used.
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @param c chapter index in the direction
 * @throws UserError 404 for another owner's direction or a chapter that is gone
 */
export function addDirectionChapter(db: Database, ownerId: number, id: number, c: number): { cardId: number; number: number } {
  ownedDirection(db, ownerId, id);
  return runs.addDirectionChapter(db, id, c);
}

/**
 * Undoes the add of one beat of a direction (see runs.removeBeat).
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @param c chapter index in the direction
 * @param b beat index
 * @throws UserError 404 for another owner's direction or a beat that is not marked as added
 */
export function removeBeat(db: Database, ownerId: number, id: number, c: number, b: number): { removed: boolean; number: number | null } {
  ownedDirection(db, ownerId, id);
  return runs.removeBeat(db, id, c, b);
}

/**
 * Undoes the add of a whole chapter of a direction (see runs.removeDirectionChapter).
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @param c chapter index in the direction
 * @throws UserError 404 for another owner's direction or a chapter that is not marked as added
 */
export function removeDirectionChapter(db: Database, ownerId: number, id: number, c: number): { removed: boolean } {
  ownedDirection(db, ownerId, id);
  return runs.removeDirectionChapter(db, id, c);
}

/**
 * Dismisses one direction.
 * @param db open database
 * @param ownerId owning user
 * @param id direction id
 * @throws UserError 404 for another owner's direction
 */
export function dismissDirection(db: Database, ownerId: number, id: number): void {
  ownedDirection(db, ownerId, id);
  runs.dismissDirection(db, id);
}

/**
 * Dismisses every direction of one ask.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param runId plan run id
 * @throws UserError 404 for another owner's story
 */
export function dismissRun(db: Database, ownerId: number, storyId: number, runId: number): void {
  ownedStory(db, ownerId, storyId);
  runs.dismissRun(db, storyId, runId);
}

/**
 * Keeps the newest ask's prose reply as the next draft version of the story's active thread (see runs.proseReply).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @returns the new draft's id
 * @throws UserError 404 for another owner's story, 400 when the newest ask left no prose, or whatever draftFromText refuses with
 */
export function useReplyAsDraft(db: Database, ownerId: number, storyId: number): { draftId: number } {
  ownedStory(db, ownerId, storyId);
  const prose = runs.proseReply(db, storyId);
  if (!prose) throw new UserError('There is no text to keep.', 400);
  const thread = threadRepo.active(db, storyId);
  if (!thread) throw new UserError('Story not found', 404);
  return draftFromText(db, thread.id, prose.text, prose.model);
}

/**
 * Stops the story's live ask, if any.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 for another owner's story
 */
export function stopAsk(db: Database, ownerId: number, storyId: number): void {
  ownedStory(db, ownerId, storyId);
  runs.stopAsk(db, storyId);
}


/**
 * The ideas panel's state: the ask bar and the asks of kind next, or null when the story is not the owner's.
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param storyId story id
 */
export function ideas(db: Database, env: Record<string, string | undefined>, ownerId: number, storyId: number): IdeasState | null {
  void env;
  if (!stories.get(db, ownerId, storyId)) return null;
  runs.rereadUnreadable(db, storyId);
  return { ask: runs.askState(db, storyId), runs: runs.askRuns(db, storyId).filter((r) => r.kind === 'next') };
}

/**
 * Resolves what a guide write needs: the story's active thread, once the direction is known to belong to that story.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param id direction id
 * @throws UserError 404 for another owner's story or direction, or a direction of another story
 */
function guideTarget(db: Database, ownerId: number, storyId: number, id: number): number {
  ownedStory(db, ownerId, storyId);
  if (ownedDirection(db, ownerId, id) !== storyId) throw new UserError('Direction not found', 404);
  const thread = threadRepo.active(db, storyId);
  if (!thread) throw new UserError('Story not found', 404);
  return thread.id;
}

/**
 * Adds one beat of a direction to the story's active thread guide (see runs.addBeatToGuide).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param id direction id
 * @param c chapter index in the direction
 * @param b beat index
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @throws UserError 404 for another owner's story or direction or a beat that is gone, 409 for a rework, or a beat already used
 */
export function guideAddBeat(db: Database, ownerId: number, storyId: number, id: number, c: number, b: number, currentGuide?: string): { guide: string } {
  return runs.addBeatToGuide(db, id, c, b, guideTarget(db, ownerId, storyId, id), currentGuide);
}

/**
 * Adds the unused beats of one chapter of a direction to the story's active thread guide (see runs.addChapterToGuide).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param id direction id
 * @param c chapter index in the direction
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @throws UserError 404 for another owner's story or direction or a chapter that is gone, 409 for a rework, or every beat used
 */
export function guideAddChapter(db: Database, ownerId: number, storyId: number, id: number, c: number, currentGuide?: string): { guide: string; added: number } {
  return runs.addChapterToGuide(db, id, c, guideTarget(db, ownerId, storyId, id), currentGuide);
}

/**
 * Takes one beat back out of the story's active thread guide (see runs.removeBeatFromGuide).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param id direction id
 * @param c chapter index in the direction
 * @param b beat index
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @throws UserError 404 for another owner's story or direction or a beat not in a guide, 409 for an earlier chapter's beat
 */
export function guideRemoveBeat(db: Database, ownerId: number, storyId: number, id: number, c: number, b: number, currentGuide?: string): { guide: string; removed: boolean } {
  return runs.removeBeatFromGuide(db, id, c, b, guideTarget(db, ownerId, storyId, id), currentGuide);
}

/**
 * Use in guide: adds a planned card's title and beats to the story's active thread guide and marks that thread as
 * writing the card.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param planChapterId planned card id
 * @param currentGuide the guide box's current text (so text typed since its last autosave is kept); undefined uses the saved guide
 * @returns the guide after the addition
 * @throws UserError 404 for another owner's story, or whatever draftFromPlanCard refuses with
 */
export function useInGuide(db: Database, ownerId: number, storyId: number, planChapterId: number, currentGuide?: string): { guide: string } {
  ownedStory(db, ownerId, storyId);
  const thread = threadRepo.active(db, storyId);
  if (!thread) throw new UserError('Story not found', 404);
  return draftFromPlanCard(db, thread.id, planChapterId, currentGuide);
}

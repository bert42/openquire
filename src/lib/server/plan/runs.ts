import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { stories } from '../stories/repo';
import { abortGeneration, getGeneration, latestGenerationFor, liveStoryGenerationId, type EndStatus } from '../workbench/generations';
import { replyOutcome, startRun } from '../workbench/runs';
import { assertOpen, refuseRework } from '../workbench/actions';
import { drafts } from '../workbench/drafts';
import { contextFor, threads as threadRepo } from '../workbench/threads';
import { beatsOf, outline } from './outline';
import { chapters as chapterRepo } from '../storyline/repo';
import { PLAN_INSTRUCTION, planRequest } from './prompts';
import { parseDirections, type Direction } from './reply';

type Env = Record<string, string | undefined>;

/** One direction as the page shows it, chapters already read from their stored JSON. */
export type DirectionView = { id: number; title: string; pitch: string; chapters: { title: string; used: boolean; beats: { text: string; used: boolean; added: boolean; guideThread: number | null }[] }[] };

/** One ask's directions, newest asks first. */
export type AskRunView = { id: number; kind: 'next' | 'ending'; lean: string; count: number; createdAt: string; directions: DirectionView[] };

/** What the ask bar shows: the live run, the latest run's failure when it left no directions, and the last sent request. */
export type AskState = {
  live: boolean;
  generationId: number | null;
  lean: string;
  failure: 'unreadable' | 'cut' | 'error' | null;
  /** With failure 'unreadable': the writer answered in prose (a chapter, most often), which can be kept as a draft. */
  prose: boolean;
  error: string | null;
  sentId: number | null;
};

/** One plan run row and its stored text. */
type RunRow = { id: number; story_id: number; kind: 'next' | 'ending'; lean: string; count: number; reply: string; outcome: 'ok' | 'unreadable' | 'cut' | null; created_at: string };

/** The live plan generation of a story (its live story-scoped run, when that is an ask), or null. */
function liveGenerationId(db: Database, storyId: number): number | null {
  const id = liveStoryGenerationId(db, storyId);
  return id !== null && getGeneration(db, id)?.kind === 'plan' ? id : null;
}

/** One direction row, or null. */
function directionOf(db: Database, id: number): { id: number; story_id: number; run_id: number; chapters_json: string } | null {
  return db.query('SELECT id, story_id, run_id, chapters_json FROM plan_directions WHERE id = ?').get(id) as { id: number; story_id: number; run_id: number; chapters_json: string } | null;
}

/** The chapters stored in a direction's JSON, or [] when it does not read. */
function chaptersOf(json: string): { title: string; beats: string[] }[] {
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter((c): c is { title?: unknown; beats?: unknown } => !!c && typeof c === 'object')
      .map((c) => ({ title: typeof c.title === 'string' ? c.title : '', beats: Array.isArray(c.beats) ? c.beats.filter((b): b is string => typeof b === 'string') : [] }));
  } catch {
    return [];
  }
}

/**
 * One used mark: a beat of a direction chapter that was added to the plan, or (b null) the whole chapter. card is the
 * planned card it went to (marks from before that was kept have none); made says the add created that card. A mark
 * with thread is a beat that went into that thread's guide instead of a card.
 */
export type UsedMark = { c: number; b: number | null; card?: number; made?: boolean; thread?: number };

/** The used marks stored on a direction; JSON that does not read counts as none. */
function marksOf(json: string): UsedMark[] {
  try {
    const v = JSON.parse(json) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((m): m is UsedMark => !!m && typeof m === 'object' && Number.isInteger(m.c) && (m.b === null || Number.isInteger(m.b)));
  } catch {
    return [];
  }
}

/**
 * Appends one beat to a beats text: empty text becomes the beat; otherwise trailing whitespace goes and the beat is
 * added as a new line, with the "- " or "• " prefix of the last non-blank line when it has one.
 * @param text the beats text as stored
 * @param beat the beat to add
 * @returns the new text
 */
export function appendBeat(text: string, beat: string): string {
  if (text.trim() === '') return beat;
  const body = text.trimEnd();
  const last = body.split('\n').filter((l) => l.trim() !== '').pop() ?? '';
  const prefix = last.startsWith('- ') ? '- ' : last.startsWith('• ') ? '• ' : '';
  return `${body}\n${prefix}${beat}`;
}

/** The chapter number the Plan page shows for a planned card: written chapters plus its place among the planned. */
function numberOf(db: Database, storyId: number, cardId: number): number {
  const at = outline.planned(db, storyId).findIndex((c) => c.id === cardId);
  return chapterRepo.list(db, storyId).length + at + 1;
}

/** The refusal for a beat that already went into a guide. */
const GUIDE_TAKEN_TEXT = 'That beat is already in a guide.';

/** The used marks stored on a direction row. */
function marksOn(db: Database, id: number): UsedMark[] {
  return marksOf((db.query('SELECT used_json FROM plan_directions WHERE id = ?').get(id) as { used_json: string }).used_json);
}

/** Takes a used mark off a direction. */
function unmark(db: Database, id: number, c: number, b: number | null): void {
  db.query('UPDATE plan_directions SET used_json = ? WHERE id = ?').run(JSON.stringify(marksOn(db, id).filter((m) => !(m.c === c && m.b === b))), id);
}

/** A beats line as a beat: trimmed, without a leading "- " or "• ". */
const bare = (line: string) => line.trim().replace(/^[-•]\s*/, '').trim();

/**
 * Takes one beat out of a beats text: the last line that reads as that beat goes.
 * @param text the beats text as stored
 * @param beat the beat to take out
 * @returns the new text, or null when no line reads as that beat
 */
export function dropBeat(text: string, beat: string): string | null {
  const lines = text.split('\n');
  const at = lines.findLastIndex((line) => line.trim() !== '' && bare(line) === beat.trim());
  if (at < 0) return null;
  lines.splice(at, 1);
  return lines.join('\n');
}

/** Records a used mark on a direction once. */
function mark(db: Database, id: number, add: UsedMark): void {
  const row = db.query('SELECT used_json FROM plan_directions WHERE id = ?').get(id) as { used_json: string };
  const marks = marksOf(row.used_json);
  if (marks.some((m) => m.c === add.c && m.b === add.b)) return;
  db.query('UPDATE plan_directions SET used_json = ? WHERE id = ?').run(JSON.stringify([...marks, add]), id);
}

/**
 * Adds one beat of a direction to the plan: appended to a planned card's stored beats, or as a new card at the end
 * titled with the direction chapter's title. Records the used mark. One transaction.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @param b beat index in that chapter
 * @param target a planned card id, or 'new'
 * @returns the card's id and its number as the Plan page shows it
 * @throws UserError 404 (direction gone, or c or b not there), 409 (target card missing, of another story or written)
 */
export function addBeat(db: Database, directionId: number, c: number, b: number, target: number | 'new'): { cardId: number; number: number } {
  return db.transaction(() => {
    const direction = directionOf(db, directionId);
    if (!direction) throw new UserError('Direction not found', 404);
    const chapter = Number.isInteger(c) ? chaptersOf(direction.chapters_json)[c] : undefined;
    const beat = chapter && Number.isInteger(b) ? chapter.beats[b] : undefined;
    if (!chapter || beat === undefined) throw new UserError('That beat is no longer there.', 404);
    const taken = marksOn(db, directionId).find((m) => m.c === c && m.b === b);
    if (taken) throw new UserError(taken.thread !== undefined ? GUIDE_TAKEN_TEXT : 'That beat is already in the plan. Remove it first to add it somewhere else.', 409);
    let cardId: number;
    if (target === 'new') {
      cardId = outline.add(db, direction.story_id, { title: chapter.title, beats: beat }).id;
    } else {
      const card = outline.planned(db, direction.story_id).find((row) => row.id === target);
      if (!card) throw new UserError('That chapter is already written. Choose another one.', 409);
      outline.save(db, card.id, 'beats', appendBeat(card.beats, beat));
      cardId = card.id;
    }
    mark(db, directionId, { c, b, card: cardId, ...(target === 'new' ? { made: true } : {}) });
    return { cardId, number: numberOf(db, direction.story_id, cardId) };
  })();
}

/**
 * Adds one chapter of a direction to the plan as a new card at the end (title kept, beats one per line). Records the
 * whole-chapter used mark. One transaction.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @returns the card's id and its number as the Plan page shows it
 * @throws UserError 404 (direction gone, or c not there)
 */
export function addDirectionChapter(db: Database, directionId: number, c: number): { cardId: number; number: number } {
  return db.transaction(() => {
    const direction = directionOf(db, directionId);
    if (!direction) throw new UserError('Direction not found', 404);
    const chapter = Number.isInteger(c) ? chaptersOf(direction.chapters_json)[c] : undefined;
    if (!chapter) throw new UserError('That beat is no longer there.', 404);
    if (marksOn(db, directionId).some((m) => m.c === c && m.b === null)) throw new UserError('That chapter is already in the plan. Remove it first to add it again.', 409);
    const cardId = outline.add(db, direction.story_id, { title: chapter.title, beats: chapter.beats.join('\n') }).id;
    mark(db, directionId, { c, b: null, card: cardId, made: true });
    return { cardId, number: numberOf(db, direction.story_id, cardId) };
  })();
}

/**
 * Undoes the add of one beat: the line goes from the card it was added to (for a mark that names no card, from the last
 * planned card that holds it), a card that add created and that is now empty with its title unchanged goes too, and the
 * used mark is cleared. A line that was edited or deleted since is left alone; the mark is cleared all the same.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @param b beat index in that chapter
 * @returns whether a line was removed, and the number of the card it was in (null when none was, or the card went)
 * @throws UserError 404 (direction gone, c or b not there, or the beat is not marked as added)
 */
export function removeBeat(db: Database, directionId: number, c: number, b: number): { removed: boolean; number: number | null } {
  return db.transaction(() => {
    const direction = directionOf(db, directionId);
    if (!direction) throw new UserError('Direction not found', 404);
    const chapter = Number.isInteger(c) ? chaptersOf(direction.chapters_json)[c] : undefined;
    const beat = chapter && Number.isInteger(b) ? chapter.beats[b] : undefined;
    const own = marksOn(db, directionId).find((m) => m.c === c && m.b === b);
    if (!chapter || beat === undefined || !own || own.thread !== undefined) throw new UserError('That beat is no longer there.', 404);
    const planned = outline.planned(db, direction.story_id);
    const candidates = own.card === undefined ? [...planned].reverse() : planned.filter((row) => row.id === own.card);
    let result: { removed: boolean; number: number | null } = { removed: false, number: null };
    for (const card of candidates) {
      const next = dropBeat(card.beats, beat);
      if (next === null) continue;
      if (own.made && next.trim() === '' && card.title === chapter.title) outline.remove(db, card.id);
      else {
        outline.save(db, card.id, 'beats', next);
        result = { removed: true, number: numberOf(db, direction.story_id, card.id) };
        break;
      }
      result = { removed: true, number: null };
      break;
    }
    unmark(db, directionId, c, b);
    return result;
  })();
}

/**
 * Undoes the add of a whole chapter: the card it made goes when it is still planned and its title and beats are as
 * added; an edited, written or deleted card is left alone. The used mark is cleared either way.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @returns whether the card was removed
 * @throws UserError 404 (direction gone, c not there, or the chapter is not marked as added)
 */
export function removeDirectionChapter(db: Database, directionId: number, c: number): { removed: boolean } {
  return db.transaction(() => {
    const direction = directionOf(db, directionId);
    if (!direction) throw new UserError('Direction not found', 404);
    const chapter = Number.isInteger(c) ? chaptersOf(direction.chapters_json)[c] : undefined;
    const own = marksOn(db, directionId).find((m) => m.c === c && m.b === null);
    if (!chapter || !own) throw new UserError('That beat is no longer there.', 404);
    const card = outline.planned(db, direction.story_id).find((row) => row.id === own.card);
    const same = !!card && card.title === chapter.title && JSON.stringify(beatsOf(card.beats)) === JSON.stringify(beatsOf(chapter.beats.join('\n')));
    if (card && same) outline.remove(db, card.id);
    unmark(db, directionId, c, null);
    return { removed: same };
  })();
}

/**
 * Loads what a guide add or removal needs: the direction, its chapter (at c) and the open, non-rework thread.
 */
function guideContext(db: Database, directionId: number, c: number, threadId: number) {
  const direction = directionOf(db, directionId);
  if (!direction) throw new UserError('Direction not found', 404);
  const thread = threadRepo.get(db, threadId);
  if (!thread || thread.story_id !== direction.story_id) throw new UserError('Thread not found', 404);
  refuseRework(thread);
  assertOpen(thread);
  const chapter = Number.isInteger(c) ? chaptersOf(direction.chapters_json)[c] : undefined;
  return { direction, thread, chapter };
}

/**
 * Adds one beat of a direction to a thread's guide as a new last line and marks it with that thread. The posted guide
 * (text typed since the last autosave) wins over the saved one. One transaction.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @param b beat index in that chapter
 * @param threadId the thread whose guide takes the beat
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @returns the guide after the addition
 * @throws UserError 404 (direction or thread gone, c or b not there), 409 (a rework, an accepted thread, or the beat already has a mark)
 */
export function addBeatToGuide(db: Database, directionId: number, c: number, b: number, threadId: number, currentGuide?: string): { guide: string } {
  return db.transaction(() => {
    const { thread, chapter } = guideContext(db, directionId, c, threadId);
    const beat = chapter && Number.isInteger(b) ? chapter.beats[b] : undefined;
    if (!chapter || beat === undefined) throw new UserError('That beat is no longer there.', 404);
    const taken = marksOn(db, directionId).find((m) => m.c === c && (m.b === b || m.b === null));
    if (taken) throw new UserError(taken.thread !== undefined ? GUIDE_TAKEN_TEXT : 'That beat is already in the plan. Remove it first to add it somewhere else.', 409);
    const guide = appendBeat(currentGuide ?? thread.guide, beat);
    drafts.setGuide(db, thread.id, guide);
    mark(db, directionId, { c, b, thread: thread.id });
    return { guide };
  })();
}

/**
 * Adds every unused beat of one chapter of a direction to a thread's guide, each as its own line with its own thread
 * mark (never a whole-chapter mark). On a blank guide the chapter's title is the first line. One transaction.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @param threadId the thread whose guide takes the beats
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @returns the guide after the addition and how many beats went in
 * @throws UserError 404 (direction or thread gone, c not there), 409 (a rework, an accepted thread, or every beat already used)
 */
export function addChapterToGuide(db: Database, directionId: number, c: number, threadId: number, currentGuide?: string): { guide: string; added: number } {
  return db.transaction(() => {
    const { thread, chapter } = guideContext(db, directionId, c, threadId);
    if (!chapter) throw new UserError('That beat is no longer there.', 404);
    const marks = marksOn(db, directionId);
    const free = chapter.beats.map((text, b) => ({ text, b })).filter(({ b }) => !marks.some((m) => m.c === c && (m.b === b || m.b === null)));
    if (free.length === 0) throw new UserError('Every beat of that chapter is already used.', 409);
    let guide = currentGuide ?? thread.guide;
    if (guide.trim() === '') guide = chapter.title.trim();
    for (const { text, b } of free) {
      guide = appendBeat(guide, text);
      mark(db, directionId, { c, b, thread: thread.id });
    }
    drafts.setGuide(db, thread.id, guide);
    return { guide, added: free.length };
  })();
}

/**
 * Takes one beat back out of a thread's guide: the last line that reads as the beat goes (an edited line is left
 * alone) and the mark is cleared either way. Only the thread that took the beat may take it back.
 * @param db open database
 * @param directionId direction id
 * @param c chapter index in the direction
 * @param b beat index in that chapter
 * @param threadId the thread whose guide holds the beat
 * @param currentGuide the guide box's current text; undefined uses the saved guide
 * @returns the guide after the removal and whether a line went
 * @throws UserError 404 (direction or thread gone, c or b not there, or the beat has no mark of its own with a thread), 409 (a rework, an accepted thread, or the beat went into another thread's guide)
 */
export function removeBeatFromGuide(db: Database, directionId: number, c: number, b: number, threadId: number, currentGuide?: string): { guide: string; removed: boolean } {
  return db.transaction(() => {
    const { thread, chapter } = guideContext(db, directionId, c, threadId);
    const beat = chapter && Number.isInteger(b) ? chapter.beats[b] : undefined;
    const own = marksOn(db, directionId).find((m) => m.c === c && m.b === b);
    if (!chapter || beat === undefined || !own || own.thread === undefined) throw new UserError('That beat is no longer there.', 404);
    if (own.thread !== thread.id) throw new UserError('That beat belongs to an earlier chapter.', 409);
    const current = currentGuide ?? thread.guide;
    const next = dropBeat(current, beat);
    const guide = next ?? current;
    drafts.setGuide(db, thread.id, guide);
    unmark(db, directionId, c, b);
    return { guide, removed: next !== null };
  })();
}

/**
 * A direction's chapters with their used flags: a beat is used by its own mark or its chapter's whole mark, added
 * when the mark is its own and went to a card (so its add can be undone on its own), and guideThread names the thread
 * whose guide took it.
 */
function viewChapters(chaptersJson: string, usedJson: string): DirectionView['chapters'] {
  const marks = marksOf(usedJson);
  return chaptersOf(chaptersJson).map((chapter, c) => {
    const whole = marks.some((m) => m.c === c && m.b === null);
    return { title: chapter.title, used: whole, beats: chapter.beats.map((text, b) => {
        const own = marks.find((m) => m.c === c && m.b === b);
        return { text, used: whole || !!own, added: !!own && own.thread === undefined, guideThread: own?.thread ?? null };
      }),
    };
  });
}

/**
 * Asks the writer for directions: saves the lean on the story, builds the writer request (premise, cast, notes, written
 * chapters and planned ahead), inserts a plan run and starts a story-scoped writer generation into it.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param storyId story id
 * @param input next or ending, 2–6 chapters, and the author's optional lean
 * @returns the new run and generation ids
 * @throws UserError 400 (bad count, lean over 500 characters, writer not configured, request over its context), 404
 *   (no story), 409 (a notes run or another ask is already live: the live run's sentence, toUserError)
 */
export function startAsk(db: Database, env: Env, storyId: number, input: { kind: 'next' | 'ending'; count: number; lean: string }): { runId: number; generationId: number } {
  const { id, generationId } = startRun(db, () => {
    if (!Number.isInteger(input.count) || input.count < 2 || input.count > 6) throw new UserError('Ask for 2 to 6 chapters.', 400);
    const lean = input.lean.trim();
    if (lean.length > 500) throw new UserError('The lean can be 500 characters at most.', 400);
    const story = stories.byId(db, storyId);
    if (!story) throw new UserError('Story not found', 404);
    db.query('UPDATE stories SET plan_lean = ? WHERE id = ?').run(lean, storyId);
    const { request, conn } = contextFor(db, storyId, { kind: 'plan', instruction: PLAN_INSTRUCTION, request: planRequest(input.kind, input.count, lean) }, env);
    return {
      scope: { storyId },
      kind: 'plan',
      conn,
      request,
      insert: () => Number(db.query('INSERT INTO plan_runs (story_id, kind, lean, count) VALUES (?, ?, ?, ?)').run(storyId, input.kind, lean, input.count).lastInsertRowid),
      finish: (runId, status) => finishAsk(db, runId, status),
    };
  });
  return { runId: id, generationId };
}

/**
 * Stores the outcome of a plan run that ended (the generation's onEnd). Only a 'done' run is read: an unreadable reply
 * records 'cut' when it used the whole output limit, else 'unreadable'. A readable one records 'ok' and inserts its
 * directions in reply order; earlier directions stay. An error or abort changes nothing.
 * @param db open database
 * @param runId plan run id
 * @param status how the generation ended
 */
export function finishAsk(db: Database, runId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const run = db.query('SELECT id, story_id, kind, lean, count, reply, outcome, created_at FROM plan_runs WHERE id = ?').get(runId) as RunRow | null;
  if (!run || run.outcome !== null) return;
  const parsed = parseDirections(run.reply);
  if (!parsed.readable) {
    db.query('UPDATE plan_runs SET outcome = ? WHERE id = ?').run(replyOutcome(db, 'plan', runId, false), runId);
    return;
  }
  storeDirections(db, run, parsed.directions);
}

/** Marks a run readable and stores its directions in reply order, in one transaction. */
function storeDirections(db: Database, run: RunRow, list: Direction[]): void {
  db.transaction(() => {
    db.query("UPDATE plan_runs SET outcome = 'ok' WHERE id = ?").run(run.id);
    const add = db.query('INSERT INTO plan_directions (story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    list.forEach((direction, seq) => add.run(run.story_id, run.id, run.kind, run.lean, run.count, seq, direction.title, direction.pitch, JSON.stringify(direction.chapters)));
  })();
}

/**
 * Reads again the story's asks whose reply could not be read when they ended, and stores the directions of those that
 * read now (the reader has learned to put miscounted brackets right; a reply already paid for should not be lost to
 * that). Changes nothing for a run that still does not read.
 * @param db open database
 * @param storyId story id
 */
export function rereadUnreadable(db: Database, storyId: number): void {
  const runs = db.query("SELECT id, story_id, kind, lean, count, reply, outcome, created_at FROM plan_runs WHERE story_id = ? AND outcome = 'unreadable' ORDER BY id").all(storyId) as RunRow[];
  for (const run of runs) {
    const parsed = parseDirections(run.reply);
    if (parsed.readable) storeDirections(db, run, parsed.directions);
  }
}

/**
 * The ask bar's state: whether a plan generation is live, the newest run's failure when it left no directions (a
 * stopped ask is not a failure), and the
 * latest generation's id for "what was sent".
 * @param db open database
 * @param storyId story id
 */
export function askState(db: Database, storyId: number): AskState {
  const story = stories.byId(db, storyId);
  const live = liveGenerationId(db, storyId);
  const latest = db.query('SELECT id, outcome FROM plan_runs WHERE story_id = ? ORDER BY id DESC LIMIT 1').get(storyId) as { id: number; outcome: 'ok' | 'unreadable' | 'cut' | null } | null;
  const gen = latest ? latestGenerationFor(db, 'plan', latest.id) : null;
  let failure: AskState['failure'] = null;
  let error: string | null = null;
  if (latest && live === null) {
    if (latest.outcome === 'unreadable' || latest.outcome === 'cut') failure = latest.outcome;
    else if (gen?.status === 'error') {
      failure = 'error';
      error = gen.error;
    }
    // a stopped ask says nothing: the author stopped it
  }
  return {
    prose: failure === 'unreadable' && proseReply(db, storyId) !== null,
    live: live !== null,
    generationId: live,
    lean: story?.plan_lean ?? '',
    failure,
    error,
    sentId: gen?.id ?? live,
  };
}

/** The least text that counts as prose worth keeping. */
const PROSE_MIN = 400;

/**
 * The newest ask's reply when it could not be read as directions because the writer wrote prose: text with no JSON
 * object in it, long enough to be worth keeping. Null otherwise.
 * @param db open database
 * @param storyId story id
 */
export function proseReply(db: Database, storyId: number): { text: string; model: string | null } | null {
  const run = db.query('SELECT reply, outcome, model FROM plan_runs WHERE story_id = ? ORDER BY id DESC LIMIT 1').get(storyId) as { reply: string; outcome: string | null; model: string | null } | null;
  if (!run || run.outcome !== 'unreadable') return null;
  const text = run.reply.trim();
  if (text.length < PROSE_MIN || /\{\s*"directions"/.test(text)) return null;
  return { text, model: run.model };
}

/**
 * Every ask with directions, newest ask first.
 * @param db open database
 * @param storyId story id
 */
export function askRuns(db: Database, storyId: number): AskRunView[] {
  const runs = db.query("SELECT id, kind, lean, count, created_at FROM plan_runs WHERE story_id = ? AND outcome = 'ok' ORDER BY id DESC").all(storyId) as Omit<RunRow, 'reply' | 'outcome' | 'story_id'>[];
  const directions = db.query('SELECT id, run_id, title, pitch, chapters_json, used_json FROM plan_directions WHERE story_id = ? ORDER BY run_id DESC, seq').all(storyId) as {
    id: number;
    run_id: number;
    title: string;
    pitch: string;
    chapters_json: string;
    used_json: string;
  }[];
  return runs
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      lean: r.lean,
      count: r.count,
      createdAt: r.created_at,
      directions: directions.filter((d) => d.run_id === r.id).map((d) => ({ id: d.id, title: d.title, pitch: d.pitch, chapters: viewChapters(d.chapters_json, d.used_json) })),
    }))
    .filter((r) => r.directions.length > 0);
}

/**
 * Takes a direction: appends each of its chapters to the outline (title kept, beats one per line) and deletes the
 * direction, in one transaction.
 * @param db open database
 * @param id direction id
 * @returns how many chapters were added
 * @throws UserError 404 when the direction no longer exists
 */
export function takeDirection(db: Database, id: number): { added: number } {
  const direction = directionOf(db, id);
  if (!direction) throw new UserError('Direction not found', 404);
  const chapters = chaptersOf(direction.chapters_json);
  db.transaction(() => {
    for (const chapter of chapters) outline.add(db, direction.story_id, { title: chapter.title, beats: chapter.beats.join('\n') });
    db.query('DELETE FROM plan_directions WHERE id = ?').run(id);
  })();
  return { added: chapters.length };
}

/**
 * Dismisses one direction.
 * @param db open database
 * @param id direction id
 */
export function dismissDirection(db: Database, id: number): void {
  db.query('DELETE FROM plan_directions WHERE id = ?').run(id);
}

/**
 * Dismisses every direction of one ask.
 * @param db open database
 * @param storyId story id
 * @param runId plan run id
 */
export function dismissRun(db: Database, storyId: number, runId: number): void {
  db.query('DELETE FROM plan_directions WHERE story_id = ? AND run_id = ?').run(storyId, runId);
}

/**
 * Stops the story's live plan ask, if there is one.
 * @param db open database
 * @param storyId story id
 */
export function stopAsk(db: Database, storyId: number): void {
  const id = liveGenerationId(db, storyId);
  if (id !== null) abortGeneration(db, id);
}

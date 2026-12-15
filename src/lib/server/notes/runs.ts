import type { Database } from 'bun:sqlite';
import { UserError, toUserError } from '../errors';
import type { ChatParams } from '../llm/client';
import { usedWholeLimit } from '../review/checks';
import { resolveModel } from '../models/settings';
import { castInputFor } from '../cast/repo';
import { stories } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { estimateTokens } from '../workbench/context';
import { startGeneration, type EndStatus } from '../workbench/generations';
import { parseSuggestions } from './reply';
import { buildNotesMessages } from './prompts';
import type { Op } from './apply';

type Env = Record<string, string | undefined>;

/** One notes run: what it read, its raw reply and reasoning, and how the reply read. */
export type NotesRunRow = {
  id: number;
  story_id: number;
  kind: 'chapter' | 'distill';
  chapter_id: number | null;
  reply: string;
  reasoning: string;
  outcome: 'ok' | 'unreadable' | 'cut' | null;
  snapshot_id: number | null;
  notes_after: string | null;
  created_at: string;
};

/** One suggestion of a run. */
export type SuggestionRow = {
  id: number;
  run_id: number;
  seq: number;
  op: Op;
  section: string;
  old_line: string;
  new_line: string;
  reason: string;
  state: 'pending' | 'applied' | 'skipped';
};

const RUN_COLS = 'id, story_id, kind, chapter_id, reply, reasoning, outcome, snapshot_id, notes_after, created_at';
const SUGGESTION_COLS = 'id, run_id, seq, op, section, old_line, new_line, reason, state';

/**
 * The story's newest notes run, or null before the first.
 * @param db open database
 * @param storyId story id
 */
export function latestRun(db: Database, storyId: number): NotesRunRow | null {
  return (db.query(`SELECT ${RUN_COLS} FROM notes_runs WHERE story_id = ? ORDER BY id DESC LIMIT 1`).get(storyId) as NotesRunRow | null) ?? null;
}

/**
 * The story's undecided suggestions: the pending ones of its newest run that ended 'ok'. A newer run that failed or
 * could not be read leaves the older set in place.
 * @param db open database
 * @param storyId story id
 */
export function pendingSuggestions(db: Database, storyId: number): SuggestionRow[] {
  const run = db.query("SELECT id FROM notes_runs WHERE story_id = ? AND outcome = 'ok' ORDER BY id DESC LIMIT 1").get(storyId) as { id: number } | null;
  if (!run) return [];
  return db.query(`SELECT ${SUGGESTION_COLS} FROM notes_suggestions WHERE run_id = ? AND state = 'pending' ORDER BY seq`).all(run.id) as SuggestionRow[];
}

/**
 * The newest run of the story that ended 'ok' (the set on screen), or null.
 * @param db open database
 * @param storyId story id
 */
export function newestOkRun(db: Database, storyId: number): NotesRunRow | null {
  return (db.query(`SELECT ${RUN_COLS} FROM notes_runs WHERE story_id = ? AND outcome = 'ok' ORDER BY id DESC LIMIT 1`).get(storyId) as NotesRunRow | null) ?? null;
}

/** Refuses with a 409 while the story has undecided suggestions, unless the caller asked to replace them. */
function refusePending(db: Database, storyId: number, replace: boolean): void {
  if (replace) return;
  const pending = pendingSuggestions(db, storyId);
  if (pending.length === 0) return;
  const message = pending.length === 1 ? 'There is 1 suggestion you have not decided on.' : `There are ${pending.length} suggestions you have not decided on.`;
  throw new UserError(message, 409, { code: 'pending', count: pending.length });
}

/** The chapters a notes run reads, and whether any chapter follows the one it reads from. */
function readFrom(db: Database, storyId: number, input: { mode: 'chapter'; chapterId: number } | { mode: 'distill' }): {
  chapterId: number | null;
  chapters: { number: number; body: string }[];
  laterExist: boolean;
} {
  if (input.mode === 'distill') {
    const all = chapters.list(db, storyId);
    if (all.length === 0) throw new UserError('There are no chapters to build notes from yet.', 400);
    return { chapterId: null, chapters: all.map((c) => ({ number: c.position, body: c.body })), laterExist: false };
  }
  const own = chapters.get(db, input.chapterId);
  if (!own || own.story_id !== storyId || own.deleted_at !== null) throw new UserError('Chapter not found', 404);
  const all = chapters.list(db, storyId);
  return {
    chapterId: own.id,
    chapters: [{ number: own.position, body: own.body }],
    laterExist: all.some((c) => c.position > own.position),
  };
}

/**
 * Starts a notes run: inserts the run and starts an editor generation into it; finishNotesRun stores its suggestions
 * when it ends. Refuses while the story already has a live notes run, and while it has undecided suggestions unless
 * replace is true.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param storyId story id
 * @param input the chapter to read from, or every chapter
 * @param replace true to start over a set of undecided suggestions
 * @returns the new run id and the generation id
 * @throws UserError 404 (story or chapter not found), 400 (no chapters, editor not configured, key unresolved, request
 *   over the editor model's context length), 409 (a notes run is live, or suggestions are undecided)
 */
export function startNotesRun(
  db: Database,
  env: Env,
  storyId: number,
  input: { mode: 'chapter'; chapterId: number } | { mode: 'distill' },
  replace: boolean,
): { runId: number; generationId: number } {
  try {
    const story = stories.byId(db, storyId);
    if (!story) throw new UserError('Story not found', 404);
    const from = readFrom(db, storyId, input);
    const { settings, conn } = resolveModel('editor', db, storyId, env);
    const cast = castInputFor(db, storyId);
    const messages = buildNotesMessages({
      editorPrompt: settings.prompt,
      cast,
      userName: story.user_name,
      notes: story.notes,
      mode: input.mode,
      chapters: from.chapters,
      laterExist: from.laterExist,
    });
    const estimate = estimateTokens(messages);
    const limit = settings.context_length;
    if (limit !== null && estimate > limit) {
      throw new UserError(
        `This needs about ${estimate.toLocaleString('en')} tokens, but the editor model takes ${limit.toLocaleString('en')}. Choose a model with a larger context in the editor settings.`,
        400,
      );
    }
    // asked last: there is no point in confirming a start-over for a run that cannot start
    refusePending(db, storyId, replace);
    const params: ChatParams = { model: settings.model!, messages, temperature: settings.temperature, maxTokens: settings.max_tokens, reasoningEffort: settings.reasoning_effort };
    return db.transaction(() => {
      const runId = Number(db.query('INSERT INTO notes_runs (story_id, kind, chapter_id) VALUES (?, ?, ?)').run(storyId, input.mode, from.chapterId).lastInsertRowid);
      const generationId = startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId }, conn, params, onEnd: (s) => finishNotesRun(db, runId, s) });
      return { runId, generationId };
    })();
  } catch (e) {
    throw toUserError(e) ?? e;
  }
}

/**
 * Stores the outcome of a notes run that ended (the generation's onEnd). Only a 'done' run is read: an unreadable
 * reply records 'cut' when it used the whole output limit, else 'unreadable', and changes nothing else. A readable one
 * records 'ok' and, in one transaction, marks every pending suggestion of the story's earlier runs skipped and inserts
 * the new ones in reply order. An error or abort changes nothing, so an older undecided set stays.
 * @param db open database
 * @param runId notes run id
 * @param status how the generation ended
 */
export function finishNotesRun(db: Database, runId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const run = db.query(`SELECT ${RUN_COLS} FROM notes_runs WHERE id = ?`).get(runId) as NotesRunRow | null;
  if (!run) return;
  const parsed = parseSuggestions(run.reply);
  if (!parsed.readable) {
    db.query('UPDATE notes_runs SET outcome = ? WHERE id = ?').run(usedWholeLimit(db, 'notes', runId) ? 'cut' : 'unreadable', runId);
    return;
  }
  db.transaction(() => {
    db.query("UPDATE notes_runs SET outcome = 'ok' WHERE id = ?").run(runId);
    db.query("UPDATE notes_suggestions SET state = 'skipped' WHERE state = 'pending' AND run_id IN (SELECT id FROM notes_runs WHERE story_id = ? AND id <> ?)").run(run.story_id, runId);
    const insert = db.query('INSERT INTO notes_suggestions (run_id, seq, op, section, old_line, new_line, reason) VALUES (?, ?, ?, ?, ?, ?, ?)');
    let seq = 0;
    for (const s of parsed.suggestions) insert.run(runId, ++seq, s.op, s.section, s.old, s.next, s.reason);
  })();
}

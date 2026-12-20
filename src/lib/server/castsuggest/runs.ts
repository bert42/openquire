import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { resolveModel } from '../models/settings';
import { modelRequest } from '../models/request';
import { cast, castInputFor } from '../cast/repo';
import { stories } from '../stories/repo';
import { chapters } from '../storyline/repo';
import type { EndStatus } from '../workbench/generations';
import { replyOutcome, startRun } from '../workbench/runs';
import type { CastChange, CastField } from './apply';
import { nameKey, parseCastSuggestions } from './reply';
import { buildCastMessages } from './prompts';

type Env = Record<string, string | undefined>;

/** One cast run: what it read (up to which chapter number), its raw reply and reasoning, and how the reply read. */
export type CastRunRow = {
  id: number;
  story_id: number;
  kind: 'chapter' | 'distill';
  chapter_id: number | null;
  read_to: number;
  reply: string;
  reasoning: string;
  outcome: 'ok' | 'unreadable' | 'cut' | null;
  created_at: string;
};

/** One suggestion of a run, for one cast member and one of her four texts. */
export type CastSuggestionRow = {
  id: number;
  run_id: number;
  seq: number;
  character_id: number;
  field: CastField;
  op: CastChange['op'];
  old_text: string;
  new_text: string;
  reason: string;
  chapter: number | null;
  state: 'pending' | 'applied' | 'skipped';
  snapshot_id: number | null;
};

export const RUN_COLS = 'id, story_id, kind, chapter_id, read_to, reply, reasoning, outcome, created_at';
export const SUGGESTION_COLS = 'id, run_id, seq, character_id, field, op, old_text, new_text, reason, chapter, state, snapshot_id';

/** Refused when the story has no chapter to read. */
export const NO_CHAPTER_TEXT = 'There is no chapter to read yet.';
/** Refused when the story's cast is empty. */
export const NO_CAST_TEXT = 'Add a character to the cast first.';

/**
 * The story's newest cast run, or null before the first.
 * @param db open database
 * @param storyId story id
 */
export function latestRun(db: Database, storyId: number): CastRunRow | null {
  return (db.query(`SELECT ${RUN_COLS} FROM cast_runs WHERE story_id = ? ORDER BY id DESC LIMIT 1`).get(storyId) as CastRunRow | null) ?? null;
}

/**
 * The newest run of the story that ended 'ok' (the set on screen), or null.
 * @param db open database
 * @param storyId story id
 */
export function newestOkRun(db: Database, storyId: number): CastRunRow | null {
  return (db.query(`SELECT ${RUN_COLS} FROM cast_runs WHERE story_id = ? AND outcome = 'ok' ORDER BY id DESC LIMIT 1`).get(storyId) as CastRunRow | null) ?? null;
}

/**
 * The story's undecided suggestions: the pending ones of its newest run that ended 'ok', in seq order. A newer run that
 * failed or could not be read leaves the older set in place.
 * @param db open database
 * @param storyId story id
 */
export function pendingSuggestions(db: Database, storyId: number): CastSuggestionRow[] {
  const run = newestOkRun(db, storyId);
  if (!run) return [];
  return db.query(`SELECT ${SUGGESTION_COLS} FROM cast_suggestions WHERE run_id = ? AND state = 'pending' ORDER BY seq`).all(run.id) as CastSuggestionRow[];
}

/** Refuses with a 409 while the story has undecided suggestions, unless the caller asked to replace them. */
function refusePending(db: Database, storyId: number, replace: boolean): void {
  if (replace) return;
  const pending = pendingSuggestions(db, storyId);
  if (pending.length === 0) return;
  const message = pending.length === 1 ? 'There is 1 suggestion you have not decided on.' : `There are ${pending.length} suggestions you have not decided on.`;
  throw new UserError(message, 409, { code: 'pending', count: pending.length });
}

/**
 * The chapters a cast run reads (the newest one, or every one in position order), the newest chapter's id for a
 * chapter run, and the highest chapter number read.
 * @throws UserError 409 when the story has no chapter
 */
function readFrom(db: Database, storyId: number, mode: 'chapter' | 'distill'): { chapterId: number | null; chapters: { number: number; body: string }[]; readTo: number } {
  const all = chapters.list(db, storyId);
  const newest = all.at(-1);
  if (!newest) throw new UserError(NO_CHAPTER_TEXT, 409);
  if (mode === 'chapter') return { chapterId: newest.id, chapters: [{ number: newest.position, body: newest.body }], readTo: newest.position };
  return { chapterId: null, chapters: all.map((c) => ({ number: c.position, body: c.body })), readTo: Math.max(...all.map((c) => c.position)) };
}

/**
 * Starts a cast run: inserts the run and starts an editor generation (purpose 'other', so never on the free trial)
 * into it; finishCastRun stores its suggestions when it ends. The caller has checked the owner.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param storyId story id
 * @param mode 'chapter' reads the newest chapter, 'distill' every chapter
 * @param replace true to start over a set of undecided suggestions
 * @returns the new run id and the generation id
 * @throws UserError 404 (story not found), 409 (no chapter; no cast, with a link to add one; a story-scoped run is
 *   live; suggestions are undecided), 400 (editor not configured, needs the author's own key, key unresolved, request
 *   over the editor model's context length)
 */
export function startCastRun(db: Database, env: Env, storyId: number, mode: 'chapter' | 'distill', replace: boolean): { runId: number; generationId: number } {
  const { id, generationId } = startRun(db, () => {
    const story = stories.byId(db, storyId);
    if (!story) throw new UserError('Story not found', 404);
    const from = readFrom(db, storyId, mode);
    if (cast.list(db, storyId).length === 0) throw new UserError(NO_CAST_TEXT, 409, { link: { href: `/stories/${storyId}/cast?add=1`, label: 'add a character' } });
    const { settings, conn } = resolveModel('editor', db, storyId, env, 'other');
    const messages = buildCastMessages({
      editorPrompt: settings.prompt,
      cast: castInputFor(db, storyId),
      userName: story.user_name,
      notes: story.notes,
      mode,
      chapters: from.chapters,
      // a chapter run always reads the newest chapter, and a distill reads them all: nothing comes later
      laterExist: false,
    });
    return {
      scope: { storyId },
      kind: 'cast',
      conn,
      request: modelRequest(settings, messages),
      insert: () => {
        // asked after the context check: there is no point in confirming a start-over for a run that cannot start
        refusePending(db, storyId, replace);
        return Number(db.query('INSERT INTO cast_runs (story_id, kind, chapter_id, read_to) VALUES (?, ?, ?, ?)').run(storyId, mode, from.chapterId, from.readTo).lastInsertRowid);
      },
      finish: (runId, status) => finishCastRun(db, runId, status),
    };
  });
  return { runId: id, generationId };
}

/**
 * Stores the outcome of a cast run that ended (the generation's onEnd). Only a 'done' run is read: an unreadable reply
 * records 'cut' when it used the whole output limit, else 'unreadable', and changes nothing else. A readable one records
 * 'ok' and, in one transaction, marks every pending suggestion of the story's earlier runs skipped and inserts the new
 * ones in reply order, each matched to a cast member by name (`nameKey`: case and spaces folded); one naming nobody in
 * the cast as it is now, or a name two members share once folded, is dropped. An error or abort changes nothing, so an older undecided set stays.
 * @param db open database
 * @param runId cast run id
 * @param status how the generation ended
 */
export function finishCastRun(db: Database, runId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const run = db.query(`SELECT ${RUN_COLS} FROM cast_runs WHERE id = ?`).get(runId) as CastRunRow | null;
  if (!run) return;
  const parsed = parseCastSuggestions(run.reply);
  if (parsed === null) {
    db.query('UPDATE cast_runs SET outcome = ? WHERE id = ?').run(replyOutcome(db, 'cast', runId, false), runId);
    return;
  }
  // a name two members share once folded names nobody for sure: null, and its suggestions are dropped like a stranger's
  const members = new Map<string, number | null>();
  for (const m of cast.list(db, run.story_id)) members.set(nameKey(m.name), members.has(nameKey(m.name)) ? null : m.characterId);
  db.transaction(() => {
    db.query("UPDATE cast_runs SET outcome = 'ok' WHERE id = ?").run(runId);
    db.query("UPDATE cast_suggestions SET state = 'skipped' WHERE state = 'pending' AND run_id IN (SELECT id FROM cast_runs WHERE story_id = ? AND id <> ?)").run(run.story_id, runId);
    const insert = db.query('INSERT INTO cast_suggestions (run_id, seq, character_id, field, op, old_text, new_text, reason, chapter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let seq = 0;
    for (const s of parsed) {
      const characterId = members.get(nameKey(s.character));
      if (characterId === undefined || characterId === null) continue;
      insert.run(runId, ++seq, characterId, s.field, s.op, s.old, s.new, s.reason, s.chapter);
    }
  })();
}

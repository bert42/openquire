import type { Database } from 'bun:sqlite';
import { UserError, toUserError } from '../errors';
import { resolveModel } from '../models/settings';
import { modelRequest, type ModelRequest } from '../models/request';
import { cast, castInputFor } from '../cast/repo';
import { characters } from '../characters/repo';
import { stories, type StoryRow } from '../stories/repo';
import { chapters } from '../storyline/repo';
import type { Conn } from '../llm/client';
import { estimateTokens } from '../workbench/context';
import type { EndStatus } from '../workbench/generations';
import { replyOutcome, startRun } from '../workbench/runs';
import type { CastChange, CastField } from './apply';
import { nameKey, parseCastPeople, parseCastSuggestions } from './reply';
import { buildCastMessages, type EarlierProposal } from './prompts';

type Env = Record<string, string | undefined>;

/**
 * One cast run: what it read, its raw reply and reasoning (of its newest part), and how the reply read. A run that reads
 * every chapter of a story longer than the editor's context reads it in parts, one generation after the other:
 * read_from to read_to are the chapter numbers of the part it reads now, and once it has ended read_to is the highest
 * chapter number it read.
 */
export type CastRunRow = {
  id: number;
  story_id: number;
  kind: 'chapter' | 'distill';
  chapter_id: number | null;
  read_from: number;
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

/** One person a run proposes for the cast: a name, a drafted sheet and where they stand in this story. */
export type CastPersonRow = {
  id: number;
  run_id: number;
  seq: number;
  name: string;
  personality: string;
  looks: string;
  voice: string;
  story: string;
  reason: string;
  chapter: number | null;
  state: 'pending' | 'added' | 'skipped';
  /** The character an Add created or added, or null. */
  character_id: number | null;
};

export const PEOPLE_COLS = 'id, run_id, seq, name, personality, looks, voice, story, reason, chapter, state, character_id';
/** At most this many library names are sent with a cast request. */
const LIBRARY_NAMES = 200;

export const RUN_COLS = 'id, story_id, kind, chapter_id, read_from, read_to, reply, reasoning, outcome, created_at';

/** A part of a story read in parts is filled to this share of the editor's context, which leaves room for the estimate being rough. */
export const PART_FILL = 0.85;
export const SUGGESTION_COLS = 'id, run_id, seq, character_id, field, op, old_text, new_text, reason, chapter, state, snapshot_id';

/** Refused when the story has no chapter to read. */
export const NO_CHAPTER_TEXT = 'There is no chapter to read yet.';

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

/**
 * The story's undecided new people: the pending ones of its newest run that ended 'ok', in seq order.
 * @param db open database
 * @param storyId story id
 */
export function pendingPeople(db: Database, storyId: number): CastPersonRow[] {
  const run = newestOkRun(db, storyId);
  if (!run) return [];
  return db.query(`SELECT ${PEOPLE_COLS} FROM cast_people WHERE run_id = ? AND state = 'pending' ORDER BY seq`).all(run.id) as CastPersonRow[];
}

/** Refuses with a 409 while the story has undecided suggestions or new people (counted together), unless the caller asked to replace them. */
function refusePending(db: Database, storyId: number, replace: boolean): void {
  if (replace) return;
  const count = pendingSuggestions(db, storyId).length + pendingPeople(db, storyId).length;
  if (count === 0) return;
  const message = count === 1 ? 'There is 1 suggestion you have not decided on.' : `There are ${count} suggestions you have not decided on.`;
  throw new UserError(message, 409, { code: 'pending', count });
}

/** What one generation of a cast run reads and sends. */
type Part = { chapterId: number | null; readFrom: number; readTo: number; conn: Conn; request: ModelRequest };

/**
 * The next generation of a cast run: the newest chapter for a chapter run; for a distill, the chapters after `after` in
 * position order, all of them when the request fits the editor's context (or its length is unknown), else as many as fit
 * PART_FILL of it (at least one, so a single chapter over the context is left to the caller's context check).
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param story the story
 * @param mode 'chapter' reads the newest chapter, 'distill' every chapter
 * @param after the highest chapter number an earlier part of the run read (0 for the first part)
 * @param earlier what the earlier parts proposed
 * @param earlierPeople names of the people the earlier parts proposed
 * @throws UserError 409 (no chapter to read), 400 (editor not configured, needs the author's own key, key unresolved)
 */
function planPart(db: Database, env: Env, story: StoryRow, mode: 'chapter' | 'distill', after: number, earlier: EarlierProposal[], earlierPeople: string[]): Part {
  const all = chapters.list(db, story.id);
  const newest = all.at(-1);
  const rest = all.filter((c) => c.position > after).map((c) => ({ number: c.position, body: c.body }));
  if (!newest || rest.length === 0) throw new UserError(NO_CHAPTER_TEXT, 409);
  // the author's library characters outside this cast, by name: someone in the chapters under one of them is proposed as her
  const inCast = new Set(cast.list(db, story.id).map((m) => m.characterId));
  const library = characters
    .list(db, story.owner_id)
    .filter((c) => !inCast.has(c.id))
    .slice(0, LIBRARY_NAMES)
    .map((c) => c.name);
  const { settings, conn } = resolveModel('editor', db, story.id, env, 'other');
  const requestFor = (read: { number: number; body: string }[]): ModelRequest =>
    modelRequest(
      settings,
      buildCastMessages({
        editorPrompt: settings.prompt,
        cast: castInputFor(db, story.id),
        userName: story.user_name,
        notes: story.notes,
        mode,
        chapters: read,
        // a chapter run always reads the newest chapter; a part of a distill may have chapters after it
        laterExist: mode === 'distill' && read.at(-1)!.number < newest.position,
        partial: mode === 'distill' && read.length < all.length,
        earlier,
        library,
        earlierPeople,
      }),
    );
  if (mode === 'chapter') {
    return { chapterId: newest.id, readFrom: newest.position, readTo: newest.position, conn, request: requestFor([{ number: newest.position, body: newest.body }]) };
  }
  let read = rest;
  let request = requestFor(read);
  if (request.limit !== null && (request.estimate > request.limit || after > 0)) {
    // too long for one request (or already being read in parts): the chapters that fit, in order
    const budget = Math.floor(request.limit * PART_FILL);
    let size = requestFor([rest[0]!]).estimate;
    let n = 1;
    while (n < rest.length) {
      const more = estimateTokens([{ role: 'user', content: `\n\n## Chapter ${rest[n]!.number}\n${rest[n]!.body}` }]);
      if (size + more > budget) break;
      size += more;
      n++;
    }
    read = rest.slice(0, n);
    request = requestFor(read);
  }
  return { chapterId: null, readFrom: read[0]!.number, readTo: read.at(-1)!.number, conn, request };
}

/**
 * Starts a cast run: inserts the run and starts an editor generation (purpose 'other', so never on the free trial)
 * into it; finishCastRun stores its suggestions when it ends. A distill of a story too long for the editor's context
 * starts with the first chapters that fit, and finishCastRun goes on with the rest. The caller has checked the owner.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param storyId story id
 * @param mode 'chapter' reads the newest chapter, 'distill' every chapter
 * @param replace true to start over a set of undecided suggestions
 * @returns the new run id and the generation id
 * @throws UserError 404 (story not found), 409 (no chapter; a story-scoped run is live; suggestions or new people are
 *   undecided), 400 (editor not configured, needs the author's own key, key unresolved, a single
 *   chapter over the editor model's context length)
 */
export function startCastRun(db: Database, env: Env, storyId: number, mode: 'chapter' | 'distill', replace: boolean): { runId: number; generationId: number } {
  const { id, generationId } = startRun(db, () => {
    const story = stories.byId(db, storyId);
    if (!story) throw new UserError('Story not found', 404);
    const part = planPart(db, env, story, mode, 0, [], []);
    return {
      scope: { storyId },
      kind: 'cast',
      conn: part.conn,
      request: part.request,
      insert: () => {
        // asked after the context check: there is no point in confirming a start-over for a run that cannot start
        refusePending(db, storyId, replace);
        return Number(
          db.query('INSERT INTO cast_runs (story_id, kind, chapter_id, read_from, read_to) VALUES (?, ?, ?, ?, ?)').run(storyId, mode, part.chapterId, part.readFrom, part.readTo).lastInsertRowid,
        );
      },
      finish: (runId, status) => finishCastRun(db, runId, status, env),
    };
  });
  return { runId: id, generationId };
}

/**
 * Closes a run as read: outcome 'ok', read_to the highest chapter number it read, and every pending suggestion and new
 * person of the story's earlier runs skipped. Called inside a transaction.
 */
function closeRun(db: Database, run: CastRunRow, readTo: number): void {
  db.query("UPDATE cast_runs SET outcome = 'ok', read_to = ? WHERE id = ?").run(readTo, run.id);
  db.query("UPDATE cast_suggestions SET state = 'skipped' WHERE state = 'pending' AND run_id IN (SELECT id FROM cast_runs WHERE story_id = ? AND id <> ?)").run(run.story_id, run.id);
  db.query("UPDATE cast_people SET state = 'skipped' WHERE state = 'pending' AND run_id IN (SELECT id FROM cast_runs WHERE story_id = ? AND id <> ?)").run(run.story_id, run.id);
}

/**
 * Starts the next part of a distill that has chapters left: the same run row, a new generation into it, told what the
 * earlier parts proposed.
 * @returns false when no part could start (the editor is no longer set up, another run of the story is live, or the next
 *   chapter alone is over the editor's context)
 */
function startNextPart(db: Database, env: Env, run: CastRunRow): boolean {
  try {
    startRun(db, () => {
      const story = stories.byId(db, run.story_id);
      if (!story) throw new UserError('Story not found', 404);
      const names = new Map(cast.list(db, run.story_id).map((m) => [m.characterId, m.name]));
      const stored = db.query(`SELECT ${SUGGESTION_COLS} FROM cast_suggestions WHERE run_id = ? ORDER BY seq`).all(run.id) as CastSuggestionRow[];
      const earlier = stored.flatMap((s) => (names.has(s.character_id) ? [{ character: names.get(s.character_id)!, field: s.field, op: s.op, old: s.old_text, new: s.new_text }] : []));
      const people = (db.query('SELECT name FROM cast_people WHERE run_id = ? ORDER BY seq').all(run.id) as { name: string }[]).map((p) => p.name);
      const part = planPart(db, env, story, 'distill', run.read_to, earlier, people);
      return {
        scope: { storyId: run.story_id },
        kind: 'cast',
        conn: part.conn,
        request: part.request,
        insert: () => {
          db.query("UPDATE cast_runs SET read_from = ?, read_to = ?, reply = '', reasoning = '' WHERE id = ?").run(part.readFrom, part.readTo, run.id);
          return run.id;
        },
        finish: (runId, status) => finishCastRun(db, runId, status, env),
      };
    });
    return true;
  } catch (e) {
    if (!toUserError(e)) console.error(e);
    return false;
  }
}

/**
 * Stores the outcome of a generation of a cast run that ended (its onEnd). Only a 'done' one is read: an unreadable reply
 * records 'cut' when it used the whole output limit, else 'unreadable', and changes nothing else. A readable one stores
 * its suggestions after those the run already has, in reply order, each matched to a cast member by name (`nameKey`:
 * case and spaces folded); one naming nobody in the cast as it is now, a name two members share once folded, and a
 * change the run already holds are dropped. The people it proposes for the cast (parseCastPeople) are stored after those
 * the run holds; one whose name is a cast member's now, or that the run already holds, is dropped. A reply with a people
 * list and no suggestions list is readable too. Then a distill with chapters left starts its next part; otherwise the run
 * is closed: outcome 'ok', and every pending suggestion of the story's earlier runs skipped.
 *
 * A part after the first that fails, is stopped, cannot be read or cannot start closes the run with what the earlier
 * parts found, read_to the last chapter they read. An error or abort of a run's first (or only) generation changes
 * nothing, so an older undecided set stays.
 * @param db open database
 * @param runId cast run id
 * @param status how the generation ended
 * @param env environment variables, for the connection of a next part
 */
export function finishCastRun(db: Database, runId: number, status: EndStatus, env: Env = {}): void {
  const run = db.query(`SELECT ${RUN_COLS} FROM cast_runs WHERE id = ?`).get(runId) as CastRunRow | null;
  if (!run || run.outcome !== null) return;
  // the last chapter the earlier parts of the run read, or null when this is its first (or only) generation
  const before = run.kind === 'distill' ? ((db.query('SELECT MAX(position) AS n FROM chapters WHERE story_id = ? AND position < ?').get(run.story_id, run.read_from) as { n: number | null }).n ?? null) : null;
  const keepEarlier = (): void => {
    if (before !== null) db.transaction(() => closeRun(db, run, before))();
  };
  if (status !== 'done') return keepEarlier();
  const people = parseCastPeople(run.reply);
  const parsed = parseCastSuggestions(run.reply) ?? (people === null ? null : []);
  if (parsed === null) {
    if (before !== null) keepEarlier();
    else db.query('UPDATE cast_runs SET outcome = ? WHERE id = ?').run(replyOutcome(db, 'cast', runId, false), runId);
    return;
  }
  // a name two members share once folded names nobody for sure: null, and its suggestions are dropped like a stranger's
  const members = new Map<string, number | null>();
  for (const m of cast.list(db, run.story_id)) members.set(nameKey(m.name), members.has(nameKey(m.name)) ? null : m.characterId);
  const more = run.kind === 'distill' && (db.query('SELECT COUNT(*) AS n FROM chapters WHERE story_id = ? AND position > ?').get(run.story_id, run.read_to) as { n: number }).n > 0;
  db.transaction(() => {
    const held = db.query(`SELECT ${SUGGESTION_COLS} FROM cast_suggestions WHERE run_id = ? ORDER BY seq`).all(runId) as CastSuggestionRow[];
    const keyOf = (characterId: number, field: string, op: string, old: string, text: string): string => JSON.stringify([characterId, field, op, old, text]);
    const seen = new Set(held.map((s) => keyOf(s.character_id, s.field, s.op, s.old_text, s.new_text)));
    const insert = db.query('INSERT INTO cast_suggestions (run_id, seq, character_id, field, op, old_text, new_text, reason, chapter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let seq = held.reduce((max, s) => Math.max(max, s.seq), 0);
    for (const s of parsed) {
      const characterId = members.get(nameKey(s.character));
      if (characterId === undefined || characterId === null) continue;
      const key = keyOf(characterId, s.field, s.op, s.old, s.new);
      if (seen.has(key)) continue;
      seen.add(key);
      insert.run(runId, ++seq, characterId, s.field, s.op, s.old, s.new, s.reason, s.chapter);
    }
    const heldPeople = db.query('SELECT seq, name FROM cast_people WHERE run_id = ? ORDER BY seq').all(runId) as { seq: number; name: string }[];
    const known = new Set([...members.keys(), ...heldPeople.map((p) => nameKey(p.name))]);
    const insertPerson = db.query('INSERT INTO cast_people (run_id, seq, name, personality, looks, voice, story, reason, chapter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let personSeq = heldPeople.reduce((max, p) => Math.max(max, p.seq), 0);
    for (const p of people ?? []) {
      if (known.has(nameKey(p.name))) continue;
      known.add(nameKey(p.name));
      insertPerson.run(runId, ++personSeq, p.name, p.personality, p.looks, p.voice, p.story, p.reason, p.chapter);
    }
    if (!more) closeRun(db, run, run.read_to);
  })();
  if (more && !startNextPart(db, env, run)) db.transaction(() => closeRun(db, run, run.read_to))();
}

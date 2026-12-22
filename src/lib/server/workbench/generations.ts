import type { Database } from 'bun:sqlite';
import { LlmError, buildRequestBody, chatStream, type ChatParams, type Conn, type Usage } from '../llm/client';
import { UserError } from '../errors';
import { checkPicture, checkRoom, checkRuns, noteRun } from '../policy/limits';
import type { TrialTicket } from '../policy/trial';
import { MAX_IMAGE_URL_BYTES, buildImageBody, generateImage, type ImageRequest } from '../pictures/images';

/** What a generation writes into: a brainstorm reply (messages), a draft version (drafts), an editor check (checks), a partial rewrite (rewrites), a notes run (notes_runs), a character draft (character_drafts), a picture draft (picture_drafts), a plan ask (plan_runs), a story picture candidate (story_picture_drafts: its scene, then its picture), a cast run (cast_runs), a chapter summary (summary_runs), or the story map (map_runs). */
export type Target =
  | { kind: 'brainstorm'; messageId: number }
  | { kind: 'draft'; draftId: number }
  | { kind: 'check'; checkId: number }
  | { kind: 'rewrite'; rewriteId: number }
  | { kind: 'notes'; runId: number }
  | { kind: 'sheet'; draftId: number }
  | { kind: 'picture'; draftId: number }
  | { kind: 'plan'; runId: number }
  | { kind: 'scene'; draftId: number }
  | { kind: 'story_picture'; draftId: number }
  | { kind: 'cast'; runId: number }
  | { kind: 'summary'; runId: number }
  | { kind: 'map'; runId: number };
/** The kinds a target can be started for. */
export type TargetKind = Target['kind'];
/** The kinds of run that send an image request instead of a chat request: a portrait and a story picture. */
export type PictureKind = 'picture' | 'story_picture';
/** The targets a chat run can write into; a picture target has its own start. */
export type ChatTarget = Exclude<Target, { kind: PictureKind }>;
/** The kinds of run a generation row can have: one per target kind. */
export type GenerationKind = TargetKind;
export type GenerationStatus = 'pending' | 'streaming' | 'done' | 'error' | 'aborted';
export type EndStatus = 'done' | 'error' | 'aborted';
export type Delta = { content?: string; reasoning?: string };
export type Listener = { onDelta(d: Delta): void; onEnd(status: EndStatus, error?: string): void };

/** What a generation belongs to: a thread's work (writing, checking, rewriting), a story's notes run, or the owner's library (a character draft). */
export type Scope = { threadId: number } | { storyId: number } | { ownerId: number };

export type GenerationRow = {
  id: number;
  kind: GenerationKind;
  thread_id: number | null;
  story_id: number | null;
  owner_id: number | null;
  target_id: number;
  status: GenerationStatus;
  request_json: string;
  error: string | null;
};

/**
 * Thrown when the thread already has a generation pending or streaming (startGeneration, and the actions that need an
 * idle thread). kind is the live run's kind; reviewDraftId is the draft whose review screen runs it (a check or a
 * rewrite), so the refusal can point there.
 */
export class BusyError extends Error {
  /**
   * @param threadId the busy thread
   * @param kind what the live run is, when known
   * @param reviewDraftId the draft a live check or rewrite works on, else null
   */
  constructor(
    readonly threadId: number,
    readonly kind: GenerationKind | null = null,
    readonly reviewDraftId: number | null = null,
  ) {
    super(`Thread ${threadId} is already generating; wait for it to finish or stop it first.`);
    this.name = 'BusyError';
  }
}

/**
 * Thrown when a story already has a live story-scoped generation (a notes run, a cast run or a plan ask) and another such run is
 * started. A story picture's scene and picture runs neither throw it nor cause it. kind is the live run's kind, so the refusal can name it and point to its page. It does not affect the
 * story's threads: a story-scoped run does not block writing.
 */
export class StoryBusyError extends Error {
  /**
   * @param storyId the story whose story-scoped run is live
   * @param kind what the live run is ('notes', 'cast' or 'plan')
   */
  constructor(
    readonly storyId: number,
    readonly kind: GenerationKind,
  ) {
    super(`Story ${storyId} already has a live ${kind} run; wait for it to finish or stop it first.`);
    this.name = 'StoryBusyError';
  }
}

/**
 * Thrown when a character draft already has a sheet run pending or streaming. It does not affect other drafts or any
 * thread or story run: the busy rule is checked on the draft, not on the scope.
 */
export class DraftBusyError extends Error {
  /**
   * @param draftId the draft whose sheet run is live
   */
  constructor(readonly draftId: number) {
    super(`Draft ${draftId} is already being written; wait for it to finish or stop it first.`);
    this.name = 'DraftBusyError';
  }
}

/**
 * Thrown when a picture draft already has an image run pending or streaming. It does not affect any other draft or
 * thread run.
 */
export class PictureBusyError extends Error {
  /**
   * @param draftId the draft whose picture run is live
   */
  constructor(readonly draftId: number) {
    super(`Draft ${draftId} is already having a picture made; wait for it to finish or stop it first.`);
    this.name = 'PictureBusyError';
  }
}

/**
 * The BusyError describing the thread's live generation (its kind, and the draft of a check or a rewrite), or null when
 * the thread is idle.
 * @param db open database
 * @param threadId thread id
 */
export function busyError(db: Database, threadId: number): BusyError | null {
  const id = liveGenerationId(db, threadId);
  if (id === null) return null;
  const g = getGeneration(db, id)!;
  const table = g.kind === 'check' ? 'checks' : g.kind === 'rewrite' ? 'rewrites' : null;
  const row = table ? (db.query(`SELECT draft_id FROM ${table} WHERE id = ?`).get(g.target_id) as { draft_id: number } | null) : null;
  return new BusyError(threadId, g.kind, row?.draft_id ?? null);
}

/** How often (ms) accumulated text is written to the target row while streaming. */
const FLUSH_MS = 1000;
const INTERRUPTED = 'Interrupted (server restarted)';

/** One in-flight generation, held in memory until it ends. */
type Run = {
  db: Database;
  kind: TargetKind;
  targetId: number;
  text: string;
  reasoning: string;
  dirty: boolean;
  listeners: Set<Listener>;
  ctrl: AbortController;
  onEnd?: (status: EndStatus) => void;
  /** Set by abandonRuns: the database is being closed, so the run's end writes nothing to it and calls no onEnd. */
  gone?: boolean;
};
/** A run that streams chat text; a picture run has no text to flush. */
type ChatKind = Exclude<TargetKind, PictureKind>;
type ChatRun = Run & { kind: ChatKind };

/**
 * In-flight runs per database, shared by every instance of this module in the process (Vite's dev server can load it
 * more than once). Each database has its own map, so a run of one database is never visible through another, and the
 * map goes when its database does.
 */
const RUNS_KEY = Symbol.for('openquire.generation.runs-by-db');
type RunsByDb = WeakMap<Database, Map<number, Run>>;
const runsByDb: RunsByDb = ((globalThis as Record<symbol, unknown>)[RUNS_KEY] ??= new WeakMap<Database, Map<number, Run>>()) as RunsByDb;

/**
 * The in-flight runs of one database (created empty on first use).
 * @param db open database
 */
function runsOf(db: Database): Map<number, Run> {
  let runs = runsByDb.get(db);
  if (!runs) {
    runs = new Map<number, Run>();
    runsByDb.set(db, runs);
  }
  return runs;
}

/** The target row's text column per kind (the model's own text; hand edits live elsewhere). */
const TABLES: Record<ChatKind, { table: string; text: string }> = {
  brainstorm: { table: 'messages', text: 'content' },
  draft: { table: 'drafts', text: 'generated_text' },
  check: { table: 'checks', text: 'reply' },
  rewrite: { table: 'rewrites', text: 'text' },
  notes: { table: 'notes_runs', text: 'reply' },
  sheet: { table: 'character_drafts', text: 'reply' },
  plan: { table: 'plan_runs', text: 'reply' },
  scene: { table: 'story_picture_drafts', text: 'reply' },
  cast: { table: 'cast_runs', text: 'reply' },
  summary: { table: 'summary_runs', text: 'reply' },
  map: { table: 'map_runs', text: 'reply' },
};

/**
 * Fetches a generation row.
 * @param db open database
 * @param id generation id
 */
export function getGeneration(db: Database, id: number): GenerationRow | null {
  return (
    (db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error FROM generations WHERE id = ?').get(id) as GenerationRow | null) ??
    null
  );
}

/**
 * Whether the thread has a generation that is pending or streaming.
 * @param db open database
 * @param threadId thread id
 */
export function isThreadBusy(db: Database, threadId: number): boolean {
  return db.query("SELECT 1 FROM generations WHERE thread_id = ? AND status IN ('pending','streaming') LIMIT 1").get(threadId) !== null;
}

/**
 * The id of the thread's generation that is pending or streaming, or null when it has none.
 * @param db open database
 * @param threadId thread id
 */
export function liveGenerationId(db: Database, threadId: number): number | null {
  const row = db.query("SELECT id FROM generations WHERE thread_id = ? AND status IN ('pending','streaming') ORDER BY id DESC LIMIT 1").get(threadId) as { id: number } | null;
  return row?.id ?? null;
}

/**
 * The id of the story's story-scoped generation that is pending or streaming (a notes run, a cast run or a plan ask), or
 * null when it has none. A story picture's runs and a chapter summary do not count: they never make a notes run, a cast
 * run or a plan ask wait.
 * @param db open database
 * @param storyId story id
 */
export function liveStoryGenerationId(db: Database, storyId: number): number | null {
  const row = db
    .query("SELECT id FROM generations WHERE story_id = ? AND status IN ('pending','streaming') AND kind NOT IN ('scene','story_picture','summary','map') ORDER BY id DESC LIMIT 1")
    .get(storyId) as { id: number } | null;
  return row?.id ?? null;
}

/**
 * The id of the newest generation of a kind that writes into a target row and is pending or streaming, or null when it
 * has none (a sheet run on a character draft, a picture run, a rewrite).
 * @param db open database
 * @param kind what the target is
 * @param targetId the row the generation writes into
 */
export function liveGenerationFor(db: Database, kind: GenerationKind, targetId: number): number | null {
  const row = db
    .query("SELECT id FROM generations WHERE kind = ? AND target_id = ? AND status IN ('pending','streaming') ORDER BY id DESC LIMIT 1")
    .get(kind, targetId) as { id: number } | null;
  return row?.id ?? null;
}

/**
 * The newest generation that wrote into a target row (a brainstorm answer message or a draft version), or null.
 * @param db open database
 * @param kind what the target is
 * @param targetId the messages row (brainstorm) or drafts row (draft)
 */
export function latestGenerationFor(db: Database, kind: GenerationKind, targetId: number): GenerationRow | null {
  return (
    (db
      .query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error FROM generations WHERE kind = ? AND target_id = ? ORDER BY id DESC LIMIT 1')
      .get(kind, targetId) as GenerationRow | null) ?? null
  );
}

/** A run that is pending or streaming, with the page where it shows. */
export type LiveRun = { id: number; kind: GenerationKind; href: string };

/**
 * The owner's generations that are pending or streaming, newest first, each with the page where it shows: the story's
 * Workspace for a draft or a brainstorm answer, the draft's review screen for a check or a rewrite, the story's notes
 * suggestions for a notes run, the story's cast for a cast run, the story's settings for a story picture's scene or picture, and a character draft for a library sheet run. A sheet run whose draft is gone (its
 * character was deleted while it ran) is left out: it has no page.
 * @param db open database
 * @param ownerId whose stories count, and whose library runs count
 */
export function liveRuns(db: Database, ownerId: number): LiveRun[] {
  const rows = db
    .query(
      `SELECT g.id, g.kind, g.target_id, s.id AS story_id, COALESCE(c.draft_id, r.draft_id) AS draft_id, d.character_id AS draft_character_id,
              p.character_id AS picture_character_id, sr.chapter_id AS summary_chapter_id
       FROM generations g
       LEFT JOIN threads t ON t.id = g.thread_id
       LEFT JOIN stories s ON s.id = COALESCE(t.story_id, g.story_id)
       LEFT JOIN checks c ON g.kind = 'check' AND c.id = g.target_id
       LEFT JOIN rewrites r ON g.kind = 'rewrite' AND r.id = g.target_id
       LEFT JOIN character_drafts d ON g.kind = 'sheet' AND d.id = g.target_id
       LEFT JOIN picture_drafts p ON g.kind = 'picture' AND p.id = g.target_id
       LEFT JOIN summary_runs sr ON g.kind = 'summary' AND sr.id = g.target_id
       WHERE g.status IN ('pending','streaming') AND (s.owner_id = ? OR g.owner_id = ?)
         AND (g.kind <> 'sheet' OR d.id IS NOT NULL) -- a draft that went with its deleted character has no page to show
         AND (g.kind <> 'picture' OR p.id IS NOT NULL) -- likewise a picture draft
       ORDER BY g.id DESC`,
    )
    .all(ownerId, ownerId) as {
    id: number;
    kind: GenerationKind;
    target_id: number;
    story_id: number | null;
    draft_id: number | null;
    draft_character_id: number | null;
    picture_character_id: number | null;
    summary_chapter_id: number | null;
  }[];
  return rows.map((g) => {
    if (g.kind === 'sheet') {
      return {
        id: g.id,
        kind: g.kind,
        href: g.draft_character_id === null ? `/characters/new?draft=${g.target_id}` : `/characters/${g.draft_character_id}`,
      };
    }
    if (g.kind === 'picture') return { id: g.id, kind: g.kind, href: `/characters/${g.picture_character_id}` };
    if (g.kind === 'notes') return { id: g.id, kind: g.kind, href: `/stories/${g.story_id}/notes` };
    if (g.kind === 'plan') return { id: g.id, kind: g.kind, href: `/stories/${g.story_id}/plan` };
    if (g.kind === 'cast') return { id: g.id, kind: g.kind, href: `/stories/${g.story_id}/cast` };
    if (g.kind === 'summary') return { id: g.id, kind: g.kind, href: g.summary_chapter_id !== null ? `/chapters/${g.summary_chapter_id}` : `/stories/${g.story_id}/writer` };
    if (g.kind === 'map') return { id: g.id, kind: g.kind, href: `/stories/${g.story_id}/map` };
    if (g.kind === 'scene' || g.kind === 'story_picture') return { id: g.id, kind: g.kind, href: `/stories/${g.story_id}/settings` };
    return { id: g.id, kind: g.kind, href: g.draft_id !== null ? `/review/${g.draft_id}` : `/stories/${g.story_id}` };
  });
}

/**
 * Whether the database's generation is running in this process (so subscribe will deliver deltas and an end).
 * @param db the database the generation belongs to
 * @param genId generation id
 */
export function isRunning(db: Database, genId: number): boolean {
  return runsByDb.get(db)?.has(genId) ?? false;
}

/**
 * Whether the database has any generation running in this process (a stream subscriber only exists on a running one).
 * @param db open database
 */
export function hasLiveRuns(db: Database): boolean {
  return (runsByDb.get(db)?.size ?? 0) > 0;
}

/** The id of the row a target writes into. */
function targetIdOf(t: Target): number {
  switch (t.kind) {
    case 'brainstorm':
      return t.messageId;
    case 'draft':
    case 'sheet':
    case 'picture':
    case 'scene':
    case 'story_picture':
      return t.draftId;
    case 'plan':
      return t.runId;
    case 'check':
      return t.checkId;
    case 'rewrite':
      return t.rewriteId;
    case 'notes':
    case 'cast':
    case 'summary':
    case 'map':
      return t.runId;
  }
}

/**
 * Inserts a generation row and starts streaming it in the background.
 * Text is flushed to the target row at least every second and at the end; the browser going away does not stop it.
 * @param db open database
 * @param opts the scope (a thread's work, a story's notes run, or the owner's library), the row to write into, the
 *   resolved connection and the chat parameters; onEnd runs once when the run ends, after its outcome is stored and
 *   before listeners get their end (a throw in it is logged, never propagated). trial, for a run on the free trial:
 *   its begin is the last step of the transaction that adds the generation row (a refusal rolls the row back, and with
 *   it the caller's rows when the caller's transaction wraps this call); its finish runs exactly once when the run ends
 *   in any way, after the outcome is stored and before onEnd (a throw in it is logged, never propagated)
 * @returns the generation id
 * @throws DraftBusyError when the draft already has a live sheet run
 * @throws BusyError when the thread already has a running generation
 * @throws StoryBusyError when the story already has a running story-scoped generation (carrying its kind); never for a
 *   story picture's scene run
 * @throws UserError 409 when a hosted account already has as many runs going as it may
 * @throws UserError a trial refusal from trial.begin (running, used, spent, or today's budget)
 */
export function startGeneration(
  db: Database,
  opts: { scope: Scope; target: ChatTarget; conn: Conn; params: ChatParams; onEnd?: (status: EndStatus) => void; trial?: TrialTicket | null },
): number {
  const kind = opts.target.kind;
  const targetId = targetIdOf(opts.target);
  const threadId = 'threadId' in opts.scope ? opts.scope.threadId : null;
  const storyId = 'storyId' in opts.scope ? opts.scope.storyId : null;
  const ownerId = 'ownerId' in opts.scope ? opts.scope.ownerId : null;
  clearOldRequestsHourly(db);
  const id = db.transaction(() => {
    if (kind === 'sheet' && liveGenerationFor(db, 'sheet', targetId) !== null) throw new DraftBusyError(targetId);
    if (threadId !== null) {
      if (isThreadBusy(db, threadId)) throw busyError(db, threadId) ?? new BusyError(threadId);
    } else if (storyId !== null && kind !== 'scene' && kind !== 'summary' && kind !== 'map') {
      const live = liveStoryGenerationId(db, storyId);
      if (live !== null) throw new StoryBusyError(storyId, getGeneration(db, live)!.kind);
    }
    checkRuns(db, runsOf(db).size);
    const requestJson = JSON.stringify(buildRequestBody(opts.conn, opts.params, true));
    const r = db
      .query("INSERT INTO generations (kind, thread_id, story_id, owner_id, target_id, status, request_json) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
      .run(kind, threadId, storyId, ownerId, targetId, requestJson);
    // last: a refusal rolls the row back, and nothing after it can fail once the trial has counted the attempt
    opts.trial?.begin();
    return Number(r.lastInsertRowid);
  })();
  noteRun(db);
  const run: ChatRun = { db, kind, targetId, text: '', reasoning: '', dirty: false, listeners: new Set(), ctrl: new AbortController(), onEnd: opts.onEnd };
  runsOf(db).set(id, run);
  void execute(id, run, opts.conn, opts.params, opts.trial ?? null);
  return id;
}

/**
 * Inserts a picture generation and starts making the image in the background. The bytes are written to the picture
 * draft only on success; the draft or its character may be gone by then, and then nothing is written.
 * @param db open database
 * @param opts the owner's library, the picture draft, the resolved connection, the image request, and onEnd (called
 *   once when the run ends, after its outcome and any bytes are stored)
 * @returns the generation id
 * @throws PictureBusyError when the draft already has a live picture run
 * @throws UserError 409 when a hosted account already has as many runs going as it may
 */
export function startPictureGeneration(db: Database, opts: { ownerId: number; draftId: number; conn: Conn; request: ImageRequest; onEnd?: (status: EndStatus) => void }): number {
  return startImageRun(db, 'picture', { ownerId: opts.ownerId }, opts);
}

/**
 * Inserts a story picture generation (story-scoped, writing into a story picture candidate) and starts making the image
 * in the background. As startPictureGeneration, except that the raw picture is not held to the hosted picture limit
 * (only to the 20 MB download ceiling and the account's room): the browser shrinks it before it is kept.
 * @param db open database
 * @param opts the story, the candidate (story_picture_drafts), the resolved connection, the image request, and onEnd
 * @returns the generation id
 * @throws PictureBusyError when the candidate already has a live picture run
 * @throws UserError 409 when a hosted account already has as many runs going as it may
 */
export function startStoryPictureGeneration(db: Database, opts: { storyId: number; draftId: number; conn: Conn; request: ImageRequest; onEnd?: (status: EndStatus) => void }): number {
  return startImageRun(db, 'story_picture', { storyId: opts.storyId }, opts);
}

/**
 * The shared start of an image run: the busy and run-limit checks and the generation row in one transaction, then the
 * run in the background.
 * @param db open database
 * @param kind a portrait or a story picture
 * @param scope the owner's library (a portrait) or the story (a story picture)
 * @param opts the draft, the resolved connection, the image request and onEnd
 */
function startImageRun(
  db: Database,
  kind: PictureKind,
  scope: { ownerId: number } | { storyId: number },
  opts: { draftId: number; conn: Conn; request: ImageRequest; onEnd?: (status: EndStatus) => void },
): number {
  const ownerId = 'ownerId' in scope ? scope.ownerId : null;
  const storyId = 'storyId' in scope ? scope.storyId : null;
  clearOldRequestsHourly(db);
  const id = db.transaction(() => {
    if (liveGenerationFor(db, kind, opts.draftId) !== null) throw new PictureBusyError(opts.draftId);
    checkRuns(db, runsOf(db).size);
    const requestJson = JSON.stringify(buildImageBody(opts.request));
    const r = db
      .query("INSERT INTO generations (kind, story_id, owner_id, target_id, status, request_json) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(kind, storyId, ownerId, opts.draftId, requestJson);
    return Number(r.lastInsertRowid);
  })();
  noteRun(db);
  const run: Run = { db, kind, targetId: opts.draftId, text: '', reasoning: '', dirty: false, listeners: new Set(), ctrl: new AbortController(), onEnd: opts.onEnd };
  runsOf(db).set(id, run);
  void executePicture(id, run, opts.conn, opts.request);
  return id;
}

/** Writes the accumulated text and reasoning to the target row. */
function flush(run: ChatRun): void {
  if (!run.dirty || run.gone) return;
  const t = TABLES[run.kind];
  run.db.query(`UPDATE ${t.table} SET ${t.text} = ?, reasoning = ? WHERE id = ?`).run(run.text, run.reasoning, run.targetId);
  run.dirty = false;
}

/**
 * Stores a run's outcome and writes its result, then tells its onEnd and listeners. Never rejects.
 * @param id generation id
 * @param run the run
 * @param status how it ended
 * @param error the message to keep, if it failed
 * @param write stores the result in the same transaction as the status (called only here)
 * @param stored runs once after the outcome is stored, before onEnd and the listeners (a throw is logged)
 */
function settle(id: number, run: Run, status: EndStatus, error: string | undefined, write?: () => void, stored?: () => void): void {
  // an abandoned run's database is closed (its account deleted): nothing is written to it
  if (!run.gone) {
    try {
      run.db.transaction(() => {
        write?.();
        run.db.query("UPDATE generations SET status = ?, error = ?, finished_at = datetime('now') WHERE id = ?").run(status, error ?? null, id);
      })();
    } catch (e) {
      console.error(e);
    }
  }
  try {
    stored?.();
  } catch (e) {
    console.error(e);
  }
  runsOf(run.db).delete(id);
  try {
    if (!run.gone) run.onEnd?.(status);
  } catch (e) {
    console.error(e);
  }
  for (const l of run.listeners) {
    try {
      l.onEnd(status, error);
    } catch (e) {
      console.error(e);
    }
  }
  run.listeners.clear();
}

/** What a failed trial run shows instead of the provider's error. */
const TRIAL_ERROR = 'The free trial could not answer just now. Try again in a moment.';

/** Streams one chat generation to completion, recording the outcome and then finishing its trial run, if any. Never rejects. */
async function execute(id: number, run: ChatRun, conn: Conn, params: ChatParams, trial: TrialTicket | null): Promise<void> {
  const { db } = run;
  let status: EndStatus = 'done';
  let error: string | undefined;
  let usage: Usage = null;
  const timer = setInterval(() => {
    try {
      flush(run);
    } catch (e) {
      console.error(e);
    }
  }, FLUSH_MS);
  try {
    db.query("UPDATE generations SET status = 'streaming' WHERE id = ?").run(id);
    const result = await chatStream(
      conn,
      params,
      (d) => {
        if (d.content) run.text += d.content;
        if (d.reasoning) run.reasoning += d.reasoning;
        run.dirty = true;
        for (const l of run.listeners) {
          try {
            l.onDelta(d);
          } catch (e) {
            console.error(e);
          }
        }
      },
      run.ctrl.signal,
      db,
    );
    usage = result.usage;
  } catch (e) {
    if (run.ctrl.signal.aborted) {
      status = 'aborted';
    } else {
      status = 'error';
      if (trial) {
        // the provider's own text can name the operator's gateway, model or a masked key: keep it in the log only
        console.error(e);
        error = TRIAL_ERROR;
      } else if (e instanceof LlmError) {
        error = e.message;
      } else {
        console.error(e);
        error = `${conn.name}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  } finally {
    clearInterval(timer);
  }
  settle(id, run, status, error, () => {
    flush(run);
    if (status === 'done') {
      const t = TABLES[run.kind];
      db.query(`UPDATE ${t.table} SET model = ?, usage_json = ? WHERE id = ?`).run(params.model, usage ? JSON.stringify(usage) : null, run.targetId);
    }
  }, trial ? () => trial.finish({ text: run.text, usage }) : undefined);
}

/**
 * Makes one picture to completion, recording the outcome and the bytes on success. A portrait candidate is held to the
 * picture limit; a story picture candidate only to the 20 MB download ceiling (it is shrunk before it is kept). Both
 * are held to the account's room. Never rejects.
 */
async function executePicture(id: number, run: Run, conn: Conn, request: ImageRequest): Promise<void> {
  const { db } = run;
  const story = run.kind === 'story_picture';
  let status: EndStatus = 'done';
  let error: string | undefined;
  let image: { mime: string; bytes: Uint8Array } | null = null;
  try {
    db.query("UPDATE generations SET status = 'streaming' WHERE id = ?").run(id);
    image = await generateImage(conn, request, run.ctrl.signal, db, story ? MAX_IMAGE_URL_BYTES : undefined);
    // a candidate is kept in the database, so it is held to a size and the account's room
    if (story) {
      if (image.bytes.byteLength > MAX_IMAGE_URL_BYTES) throw new LlmError(`${conn.name}: the picture is over 20 MB`, conn.name, null, 'too-large');
    } else {
      checkPicture(db, image.bytes.byteLength);
    }
    checkRoom(db);
    if (run.ctrl.signal.aborted) status = 'aborted';
  } catch (e) {
    if (run.ctrl.signal.aborted) {
      status = 'aborted';
    } else {
      status = 'error';
      if (e instanceof LlmError || e instanceof UserError) {
        error = e.message;
      } else {
        console.error(e);
        error = `${conn.name}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  settle(id, run, status, error, () => {
    if (status !== 'done' || !image) return;
    if (story) {
      // the candidate may have been discarded or replaced (its ids are never reused), or gone with its story
      const newer = db.query("SELECT 1 FROM generations WHERE kind = 'story_picture' AND target_id = ? AND id > ? LIMIT 1").get(run.targetId, id);
      if (!newer) db.query('UPDATE story_picture_drafts SET mime = ?, bytes = ? WHERE id = ?').run(image.mime, image.bytes, run.targetId);
      return;
    }
    // The draft may have gone with a deleted character, and its id (or its character's) may already belong to someone
    // else: write only into the draft this run was started for, with no newer picture run on the same id.
    const current = db.query('SELECT 1 FROM picture_drafts WHERE id = ? AND prompt = ?').get(run.targetId, request.prompt);
    const newer = db.query("SELECT 1 FROM generations WHERE kind = 'picture' AND target_id = ? AND id > ? LIMIT 1").get(run.targetId, id);
    if (!current || newer) return;
    db.query('UPDATE picture_drafts SET mime = ?, bytes = ? WHERE id = ?').run(image.mime, image.bytes, run.targetId);
  });
}

/**
 * Listens to a running generation: first one replay of everything so far (content, then reasoning), then live deltas, then the end.
 * Does nothing when the generation is not running in this process (check isRunning or the DB status).
 * @param db the database the generation belongs to
 * @param genId generation id
 * @param l delta and end callbacks
 * @returns a function that stops listening
 */
export function subscribe(db: Database, genId: number, l: Listener): () => void {
  const run = runsByDb.get(db)?.get(genId);
  if (!run) return () => {};
  if (run.text) l.onDelta({ content: run.text });
  if (run.reasoning) l.onDelta({ reasoning: run.reasoning });
  run.listeners.add(l);
  return () => {
    run.listeners.delete(l);
  };
}

/**
 * Stops a running generation; its partial text is kept and its status becomes 'aborted'. No-op when not running.
 * @param db the database the generation belongs to
 * @param genId generation id
 */
export function abortGeneration(db: Database, genId: number): void {
  runsByDb.get(db)?.get(genId)?.ctrl.abort();
}

/**
 * Stops every run of a database the normal way (as abortGeneration does: partial text kept, status 'aborted').
 * @param db the database
 * @returns how many runs were told to stop (one already stopping is not counted again)
 */
export function abortRuns(db: Database): number {
  let n = 0;
  for (const run of runsByDb.get(db)?.values() ?? []) {
    if (run.ctrl.signal.aborted) continue;
    run.ctrl.abort();
    n++;
  }
  return n;
}

/**
 * Stops every run of a database that is about to be closed (its account is being deleted): each is aborted, and when it
 * ends it writes nothing to the database and calls no onEnd; its listeners still hear the end, and a free-trial run is
 * still finished (that is counted in the accounts database).
 * @param db the database
 */
export function abandonRuns(db: Database): void {
  for (const run of runsByDb.get(db)?.values() ?? []) {
    run.gone = true;
    run.ctrl.abort();
  }
}

/**
 * The usage the provider reported for a generation, stored on its target row; null when none was reported.
 * @param db open database
 * @param gen the generation row
 */
export function generationUsage(db: Database, gen: GenerationRow): Usage {
  if (gen.kind === 'picture' || gen.kind === 'story_picture') return null;
  const t = TABLES[gen.kind];
  const row = db.query(`SELECT usage_json FROM ${t.table} WHERE id = ?`).get(gen.target_id) as { usage_json: string | null } | null;
  return row?.usage_json ? (JSON.parse(row.usage_json) as Usage) : null;
}

/**
 * Marks generations left pending or streaming by a crash as errors. Call once on startup.
 * @param db open database
 */
export function markInterrupted(db: Database): void {
  db.query("UPDATE generations SET status = 'error', error = ?, finished_at = datetime('now') WHERE status IN ('pending','streaming')").run(INTERRUPTED);
}

/** How many days the stored copy of a model request is kept before its body is cleared. */
export const REQUEST_KEEP_DAYS = 7;

/** Free pages above this many bytes make opening a database worth a VACUUM. */
const VACUUM_FREE_BYTES = 2 * 1024 * 1024;

/** How often a running server clears old request bodies when a run starts, per database. */
const CLEAR_EVERY_MS = 60 * 60 * 1000;

/** When each database last had its old request bodies cleared by a run start. */
const lastCleared = new WeakMap<Database, number>();

/**
 * The sentence "what was sent" shows for a request whose stored copy was cleared.
 * @param days how long requests are kept
 */
export function requestClearedText(days: number = REQUEST_KEEP_DAYS): string {
  return `The copy of this request was cleared. Requests are kept for ${days} days.`;
}

/**
 * Replaces the stored request body of every finished generation older than `days` days with the stub
 * `{"cleared":true,"max_tokens":n}` (max_tokens only when the body had a numeric one). The rows stay, as other code
 * looks them up by kind and target. Rows already cleared, pending or streaming rows and newer rows are left alone; a
 * body that is not valid JSON is cleared to a stub without max_tokens.
 * @param db open database
 * @param now the current time
 * @param days the age in days past which a body is cleared
 * @returns how many bodies were cleared
 */
export function clearOldRequests(db: Database, now: Date = new Date(), days: number = REQUEST_KEEP_DAYS): number {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = db
    .query("SELECT id, request_json FROM generations WHERE status NOT IN ('pending','streaming') AND created_at < ? AND request_json NOT LIKE '{\"cleared\":true%'")
    .all(cutoff) as { id: number; request_json: string }[];
  const update = db.query('UPDATE generations SET request_json = ? WHERE id = ?');
  db.transaction(() => {
    for (const row of rows) {
      let max: unknown;
      try {
        max = (JSON.parse(row.request_json) as { max_tokens?: unknown } | null)?.max_tokens;
      } catch {
        max = undefined;
      }
      update.run(JSON.stringify(typeof max === 'number' ? { cleared: true, max_tokens: max } : { cleared: true }), row.id);
    }
  })();
  return rows.length;
}

/**
 * Clears old request bodies when a run starts, at most once an hour per database (so a server that runs for weeks
 * still cleans up). A failure is logged and never stops the run.
 * @param db open database
 * @param now the current time
 */
function clearOldRequestsHourly(db: Database, now: Date = new Date()): void {
  const last = lastCleared.get(db);
  if (last !== undefined && now.getTime() - last < CLEAR_EVERY_MS) return;
  lastCleared.set(db, now.getTime());
  try {
    clearOldRequests(db, now);
  } catch (e) {
    console.error('Could not clear old request copies:', e);
  }
}

/**
 * What a database does when the app opens it: clears request bodies older than REQUEST_KEEP_DAYS and, when that leaves
 * more than 2 MB of free pages, runs VACUUM so the file shrinks. A failure (the database being busy, say) is logged and
 * never stops startup.
 * @param db open database
 * @param now the current time
 */
export function tidyOnOpen(db: Database, now: Date = new Date()): void {
  try {
    clearOldRequests(db, now);
    lastCleared.set(db, now.getTime());
    const free = (db.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
    const size = (db.query('PRAGMA page_size').get() as { page_size: number }).page_size;
    if (free * size > VACUUM_FREE_BYTES) db.exec('VACUUM');
  } catch (e) {
    console.error('Could not tidy the database on open:', e);
  }
}

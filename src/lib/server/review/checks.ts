import type { Database } from 'bun:sqlite';
import { ACCEPTED_TEXT, REWORK_SAVED_TEXT, REWRITE_PENDING_TEXT, UserError, refuseBusy, toUserError } from '../errors';
import type { ChatParams, Usage } from '../llm/client';
import { castInputFor } from '../cast/repo';
import { stories } from '../stories/repo';
import { estimateTokens } from '../workbench/context';
import { currentText, drafts, type DraftRow } from '../workbench/drafts';
import { latestGenerationFor, startGeneration, type EndStatus } from '../workbench/generations';
import { chaptersBefore, threads, type ThreadRow } from '../workbench/threads';
import { locateQuote, normaliseQuote, replaceQuote, splitText } from './paragraphs';
import { pendingRewrite } from './pending';
import { buildCheckMessages } from './prompts';
import { parseFindings, type Category, type Confidence } from './reply';
import { editorSettings, resolveModel } from '../models/settings';
import { steps, type StepRow } from './steps';

type Env = Record<string, string | undefined>;

/** One editor check of a draft: the step it read, the raw reply, the model's reasoning text, and how the reply read (null until it ends well). */
export type CheckRow = { id: number; draft_id: number; step_id: number; reply: string; reasoning: string; outcome: 'ok' | 'unreadable' | 'cut' | null };

/** One finding on a draft. Outdated is never stored: see isOutdated. */
export type FindingRow = {
  id: number;
  draft_id: number;
  check_id: number | null;
  seq: number;
  paragraph: number;
  quote: string;
  category: Category;
  /** 'possible': the editor was in doubt (shown more quietly). */
  confidence: Confidence;
  title: string;
  explanation: string;
  patch: string | null;
  state: 'open' | 'kept' | 'fixed';
  fixed_step_id: number | null;
};

const CHECK_COLS = 'id, draft_id, step_id, reply, reasoning, outcome';
const FINDING_COLS = 'id, draft_id, check_id, seq, paragraph, quote, category, confidence, title, explanation, patch, state, fixed_step_id';

/** Finding data access. */
export const findings = {
  /**
   * The draft's findings in the order they arrived.
   * @param db open database
   * @param draftId draft id
   */
  list(db: Database, draftId: number): FindingRow[] {
    return db.query(`SELECT ${FINDING_COLS} FROM findings WHERE draft_id = ? ORDER BY seq`).all(draftId) as FindingRow[];
  },

  /**
   * Fetches one finding.
   * @param db open database
   * @param id finding id
   */
  get(db: Database, id: number): FindingRow | null {
    return (db.query(`SELECT ${FINDING_COLS} FROM findings WHERE id = ?`).get(id) as FindingRow | null) ?? null;
  },
};

/**
 * The draft's newest check, or null before the first.
 * @param db open database
 * @param draftId draft id
 */
export function latestCheck(db: Database, draftId: number): CheckRow | null {
  return (db.query(`SELECT ${CHECK_COLS} FROM checks WHERE draft_id = ? ORDER BY id DESC LIMIT 1`).get(draftId) as CheckRow | null) ?? null;
}

/** Loads a draft and its thread, or refuses with a 404. */
function draftAndThread(db: Database, draftId: number): { draft: DraftRow; thread: ThreadRow } {
  const draft = drafts.get(db, draftId);
  if (!draft) throw new UserError('Draft not found', 404);
  return { draft, thread: threads.get(db, draft.thread_id)! };
}

/** The messages of a check of `text` (the draft's current text) with the given editor prompt. */
function checkMessages(db: Database, thread: ThreadRow, draftId: number, text: string, editorPrompt: string) {
  const story = stories.byId(db, thread.story_id);
  if (!story) throw new Error(`Story ${thread.story_id} does not exist`);
  const cast = castInputFor(db, thread.story_id);
  const before = chaptersBefore(db, thread);
  const kept = db.query("SELECT quote, title FROM findings WHERE draft_id = ? AND state = 'kept' ORDER BY seq").all(draftId) as { quote: string; title: string }[];
  return buildCheckMessages({
    editorPrompt,
    cast,
    notes: story.notes,
    userName: story.user_name,
    earlier: before.chapters.map((c) => ({ number: c.position, body: c.body })),
    chapterNumber: before.chapterNumber,
    isLatest: before.isLatest,
    text,
    kept,
  });
}

/**
 * The check meter's numbers for the draft as it stands; works before the editor is configured (limit is then the
 * effective settings' context length, null when unknown).
 * @param db open database
 * @param _env environment variables (unused: nothing is resolved for the meter)
 * @param draftId draft id
 * @throws UserError 404 when the draft does not exist
 */
export function checkMeter(db: Database, _env: Env, draftId: number): { estimate: number; limit: number | null } {
  const { draft, thread } = draftAndThread(db, draftId);
  const settings = editorSettings.effective(db, thread.story_id);
  return { estimate: estimateTokens(checkMessages(db, thread, draftId, currentText(draft), settings.prompt)), limit: settings.context_length };
}

/**
 * Refuses with a 409 while the draft has a rewrite awaiting a decision (also while it is still streaming).
 * @param db open database
 * @param draftId draft id
 */
function refusePendingRewrite(db: Database, draftId: number): void {
  if (pendingRewrite(db, draftId)) throw new UserError(REWRITE_PENDING_TEXT, 409);
}

/**
 * Refuses with a 409 when the thread is archived: its draft was accepted as a chapter (next) or its rework was saved
 * to its chapter (rework).
 * @param thread the draft's thread
 */
export function refuseArchived(thread: ThreadRow): void {
  if (thread.archived_at !== null) throw new UserError(thread.kind === 'rework' ? REWORK_SAVED_TEXT : ACCEPTED_TEXT, 409);
}

/**
 * Loads a draft that its text may be changed or a check started on, or refuses.
 * @param db open database
 * @param draftId draft id
 * @returns the draft
 * @throws UserError 404 (no draft); 409 (accepted or rework saved, a run is live, or a rewrite is pending)
 */
export function assertEditable(db: Database, draftId: number): DraftRow {
  const { draft, thread } = draftAndThread(db, draftId);
  refuseArchived(thread);
  // Before the busy check: while the rewrite streams, "decide on the rewrite first" is the useful sentence.
  refusePendingRewrite(db, draftId);
  refuseBusy(db, thread.id, draft.id);
  return draft;
}

/**
 * Starts an editor check of the draft's current text (its latest step): inserts the checks row and starts a 'check'
 * generation into it with the editor's settings; finishCheck stores the findings when it ends.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param draftId draft id
 * @returns the new check id and the generation id
 * @throws UserError 404 (no draft); 409 (accepted, or busy); 400 (empty text, editor not configured, key unresolved,
 *   request over the editor model's context length)
 */
export function startCheck(db: Database, env: Env, draftId: number): { checkId: number; generationId: number } {
  try {
    const thread = threads.get(db, assertEditable(db, draftId).thread_id)!;
    const step = steps.latest(db, draftId);
    if (step.text.trim() === '') throw new UserError('There is no text to check yet.', 400);
    const { settings, conn } = resolveModel('editor', db, thread.story_id, env);
    const messages = checkMessages(db, thread, draftId, step.text, settings.prompt);
    const estimate = estimateTokens(messages);
    const limit = settings.context_length;
    if (limit !== null && estimate > limit) {
      throw new UserError(
        `This check needs about ${estimate.toLocaleString('en')} tokens, but the editor model takes ${limit.toLocaleString('en')}. Choose a model with a larger context in the editor settings.`,
        400,
      );
    }
    const params: ChatParams = { model: settings.model!, messages, temperature: settings.temperature, maxTokens: settings.max_tokens, reasoningEffort: settings.reasoning_effort };
    return db.transaction(() => {
      const checkId = Number(db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, ?)').run(draftId, step.id).lastInsertRowid);
      const generationId = startGeneration(db, { scope: { threadId: thread.id }, target: { kind: 'check', checkId }, conn, params, onEnd: (s) => finishCheck(db, checkId, s) });
      return { checkId, generationId };
    })();
  } catch (e) {
    throw toUserError(e) ?? e;
  }
}

/**
 * Whether a run's reply used the whole output limit of its request: the provider's completion tokens reached the
 * request's max_tokens.
 * @param db open database
 * @param target where the reply and usage live: an editor check or a notes run
 * @param id the checks or notes_runs row
 */
export function usedWholeLimit(db: Database, target: 'check' | 'notes' | 'plan', id: number): boolean {
  const table = target === 'check' ? 'checks' : target === 'notes' ? 'notes_runs' : 'plan_runs';
  const row = db.query(`SELECT usage_json FROM ${table} WHERE id = ?`).get(id) as { usage_json: string | null };
  const usage = row.usage_json ? (JSON.parse(row.usage_json) as Usage) : null;
  const gen = latestGenerationFor(db, target, id);
  const maxTokens = gen ? (JSON.parse(gen.request_json) as { max_tokens?: unknown }).max_tokens : undefined;
  return usage !== null && typeof maxTokens === 'number' && usage.completionTokens >= maxTokens;
}

/** The key under which two findings count as the same: category and normalised quote. */
const sameKey = (f: { category: string; quote: string }): string => `${f.category}\u0000${normaliseQuote(f.quote)}`;

/**
 * Stores the outcome of a check that ended (the generation's onEnd). Only a 'done' run is read: an unreadable reply
 * records 'cut' when it used the whole output limit, else 'unreadable', and leaves the findings alone. A readable one
 * records 'ok' and, in one transaction, deletes the draft's open findings, the kept ones whose quote is no longer in
 * the current text and the fixed ones whose quote is in it again (the new reply reports them again or not), then adds
 * the new findings in reply order (seq continuing), skipping any with the same normalised quote and category as a
 * remaining kept finding. An error or abort changes nothing.
 * @param db open database
 * @param checkId check id
 * @param status how the generation ended
 */
export function finishCheck(db: Database, checkId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const check = db.query(`SELECT ${CHECK_COLS} FROM checks WHERE id = ?`).get(checkId) as CheckRow | null;
  if (!check) return;
  const step = db.query('SELECT text FROM draft_steps WHERE id = ?').get(check.step_id) as { text: string } | null;
  const parsed = parseFindings(check.reply, splitText(step?.text ?? '').paragraphs.length);
  if (!parsed.readable) {
    db.query('UPDATE checks SET outcome = ? WHERE id = ?').run(usedWholeLimit(db, 'check', check.id) ? 'cut' : 'unreadable', checkId);
    return;
  }
  db.transaction(() => {
    const draft = drafts.get(db, check.draft_id);
    if (!draft) return;
    const text = currentText(draft);
    let seq = (db.query('SELECT COALESCE(MAX(seq), 0) AS s FROM findings WHERE draft_id = ?').get(draft.id) as { s: number }).s;
    db.query("UPDATE checks SET outcome = 'ok' WHERE id = ?").run(checkId);
    db.query("DELETE FROM findings WHERE draft_id = ? AND state = 'open'").run(draft.id);
    for (const f of findings.list(db, draft.id)) {
      const there = locateQuote(text, f.paragraph, f.quote) !== null;
      // a kept finding whose quote left the text is done with; a fixed one whose quote is back is for this run to judge
      if ((f.state === 'kept' && !there) || (f.state === 'fixed' && there)) db.query('DELETE FROM findings WHERE id = ?').run(f.id);
    }
    const settled = new Set(findings.list(db, draft.id).filter((f) => f.state === 'kept').map(sameKey));
    const insert = db.query('INSERT INTO findings (draft_id, check_id, seq, paragraph, quote, category, confidence, title, explanation, patch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const f of parsed.findings) {
      if (settled.has(sameKey(f))) continue;
      insert.run(draft.id, checkId, ++seq, f.paragraph, f.quote, f.category, f.confidence, f.title, f.explanation, f.patch);
    }
  })();
}

/**
 * Whether a finding is outdated: open, its quote was in the text its check read, and it is no longer in the current
 * text. A quote that was never in the checked text is not outdated (the finding stays open, unlocated). A finding with
 * no check (carried over into a rework, where its quote was found in the chapter) counts as having been located.
 * Never stored.
 * @param text the draft's current text
 * @param f the finding
 * @param checkedText the text its check read (see checkedTexts), or null when it has no check
 */
export function isOutdated(text: string, f: Pick<FindingRow, 'paragraph' | 'quote' | 'state'>, checkedText: string | null): boolean {
  if (f.state !== 'open' || locateQuote(text, f.paragraph, f.quote) !== null) return false;
  return checkedText === null || locateQuote(checkedText, f.paragraph, f.quote) !== null;
}

/**
 * The text each check of a draft read (the text of the step `checks.step_id` points at), by check id.
 * @param db open database
 * @param draftId draft id
 */
export function checkedTexts(db: Database, draftId: number): Map<number, string> {
  const rows = db.query('SELECT c.id AS id, s.text AS text FROM checks c JOIN draft_steps s ON s.id = c.step_id WHERE c.draft_id = ?').all(draftId) as { id: number; text: string }[];
  return new Map(rows.map((r) => [r.id, r.text]));
}

/**
 * Whether a finding is outdated, looking up the text its check read (see isOutdated).
 * @param text the draft's current text
 * @param f the finding
 * @param checked the draft's checked texts (checkedTexts)
 */
export function isOutdatedIn(text: string, f: Pick<FindingRow, 'paragraph' | 'quote' | 'state' | 'check_id'>, checked: Map<number, string>): boolean {
  return isOutdated(text, f, f.check_id === null ? null : (checked.get(f.check_id) ?? null));
}

/**
 * Whether a finding that a step once fixed is fixed in the text of `step`: its fixed step is at or before the step's
 * origin (origin_seq) and its quote is not found in the step's text; otherwise it is open.
 * @param db open database
 * @param f the finding (with a fixed_step_id)
 * @param step the step the text is now at
 */
function fixedOrOpen(db: Database, f: FindingRow, step: Pick<StepRow, 'origin_seq' | 'text'>): 'fixed' | 'open' {
  if (f.fixed_step_id === null) return 'open';
  const fixer = db.query('SELECT seq FROM draft_steps WHERE id = ?').get(f.fixed_step_id) as { seq: number } | null;
  return fixer !== null && fixer.seq <= step.origin_seq && locateQuote(step.text, f.paragraph, f.quote) === null ? 'fixed' : 'open';
}

/**
 * Re-derives fixed/open for every finding of the draft that a step once fixed (fixed_step_id set), after the text moved
 * to `step` (going back, or Revert to generated): fixed only when its fixed step is at or before the step's origin and
 * its quote is not in the step's text, else open. Kept findings are untouched. Callers run it in the transaction that
 * recorded the step.
 * @param db open database
 * @param draftId draft id
 * @param step the step the text is now at (the latest)
 */
export function settleFixed(db: Database, draftId: number, step: Pick<StepRow, 'origin_seq' | 'text'>): void {
  const update = db.query('UPDATE findings SET state = ? WHERE id = ?');
  for (const f of findings.list(db, draftId)) {
    if (f.fixed_step_id === null || f.state === 'kept') continue;
    const next = fixedOrOpen(db, f, step);
    if (next !== f.state) update.run(next, f.id);
  }
}

/** The finding, or a 409 when it no longer exists (a newer check replaced it). */
function findingOrGone(db: Database, findingId: number): FindingRow {
  const f = findings.get(db, findingId);
  if (!f) throw new UserError('This finding is gone; reload the page', 409);
  return f;
}

/**
 * Applies a finding's patch to the draft: replaces the quoted span in its paragraph, records a 'patch' step noted
 * with the finding's title, and marks the finding fixed by that step. One transaction.
 * @param db open database
 * @param findingId finding id
 * @throws UserError 409 (finding gone, already fixed, no patch, the quote is no longer in the text, or the draft is not
 *   editable)
 */
export function applyPatch(db: Database, findingId: number): void {
  db.transaction(() => {
    const f = findingOrGone(db, findingId);
    const draft = assertEditable(db, f.draft_id);
    if (f.state === 'fixed') throw new UserError('This finding is already fixed.', 409);
    if (f.patch === null) throw new UserError('This finding has no patch.', 409);
    const next = replaceQuote(currentText(draft), f.paragraph, f.quote, f.patch);
    if (next === null) throw new UserError('This passage has changed since the check. Check again.', 409);
    const step = steps.record(db, draft.id, 'patch', next, { note: f.title });
    db.query("UPDATE findings SET state = 'fixed', fixed_step_id = ? WHERE id = ?").run(step.id, f.id);
  })();
}

/**
 * Keeps a finding as it is, or reopens a kept one: reopened, it is fixed or open by the rule of settleFixed (one that a
 * step still in the text fixed stays fixed).
 * @param db open database
 * @param findingId finding id
 * @param kept true to keep, false to reopen
 * @throws UserError 409 (finding gone, already fixed, or the draft is not editable)
 */
export function setKept(db: Database, findingId: number, kept: boolean): void {
  db.transaction(() => {
    const f = findingOrGone(db, findingId);
    assertEditable(db, f.draft_id);
    if (f.state === 'fixed') throw new UserError('This finding is already fixed.', 409);
    db.query('UPDATE findings SET state = ? WHERE id = ?').run(kept ? 'kept' : fixedOrOpen(db, f, steps.latest(db, f.draft_id)), f.id);
  })();
}

/**
 * Goes back to an earlier step of the draft's history (recorded as a new 'back' step) and re-derives which findings
 * are fixed (settleFixed). fixed_step_id is kept, so going forward again restores it. Kept findings are untouched.
 * @param db open database
 * @param draftId draft id
 * @param stepId the step to return to
 * @throws UserError 404 (no draft, or the step is not this draft's); 409 (the draft is not editable)
 */
export function goBack(db: Database, draftId: number, stepId: number): void {
  db.transaction(() => {
    assertEditable(db, draftId);
    const target = steps.list(db, draftId).find((s) => s.id === stepId);
    if (!target) throw new UserError('Step not found', 404);
    settleFixed(db, draftId, steps.goBack(db, draftId, stepId));
  })();
}

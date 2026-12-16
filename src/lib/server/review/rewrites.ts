import type { Database } from 'bun:sqlite';
import { BUSY_TEXT, UserError } from '../errors';
import { liveGenerationFor } from '../workbench/generations';
import { startRun, stopRun, untilEnded } from '../workbench/runs';
import { drafts } from '../workbench/drafts';
import { rewriteContextFor, threads } from '../workbench/threads';
import { assertEditable, refuseArchived } from './checks';
import { markRun, replaceRun, runText, splitText } from './paragraphs';
import { REWRITE_COLS, pendingRewrite, type RewriteRow } from './pending';
import { steps } from './steps';

export { pendingRewrite, type RewriteRow };

type Env = Record<string, string | undefined>;

/** The rewrite, or a 409 unless it exists and awaits a decision. */
function pendingOrGone(db: Database, rewriteId: number): RewriteRow {
  const r = db.query(`SELECT ${REWRITE_COLS} FROM rewrites WHERE id = ?`).get(rewriteId) as RewriteRow | null;
  if (!r || r.state !== 'pending') throw new UserError('This rewrite is gone; reload the page', 409);
  return r;
}

/**
 * Starts the writer's rewrite of paragraphs from..to of the draft's current text (its latest step): stores the run as
 * `original` with that step, then starts a 'rewrite' generation into the new row with the character's settings. The
 * rewrite is pending (and the draft locked) until it is used or discarded.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param draftId draft id
 * @param input the run (1-based, inclusive), what to change, and the finding it was started from
 * @returns the new rewrite id and the generation id
 * @throws UserError 404 (no draft); 409 (accepted, busy, or a rewrite already pending); 400 (bad range, character not
 *   configured, key unresolved)
 */
export function startRewrite(db: Database, env: Env, draftId: number, input: { from: number; to: number; instruction: string; findingId?: number }): { rewriteId: number; generationId: number } {
  const { id, generationId } = startRun(db, () => {
    const thread = threads.get(db, assertEditable(db, draftId).thread_id)!;
    const step = steps.latest(db, draftId);
    const { from, to } = input;
    const count = splitText(step.text).paragraphs.length;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > count) {
      throw new UserError('Choose at least one paragraph to rewrite.', 400);
    }
    const instruction = input.instruction.trim();
    const ctx = rewriteContextFor(db, thread, markRun(step.text, from, to), instruction, env);
    return {
      scope: { threadId: thread.id },
      kind: 'rewrite',
      conn: ctx.conn,
      request: ctx.request,
      // a partial rewrite has never been refused for its length; that is kept
      overContext: 'allow',
      insert: () =>
        Number(
          db
            .query('INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction, finding_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(draftId, step.id, from, to, runText(step.text, from, to), instruction, input.findingId ?? null).lastInsertRowid,
        ),
    };
  });
  return { rewriteId: id, generationId };
}

/**
 * Uses a finished rewrite: in one transaction replaces its run in the draft's text with the writer's text (a 'rewrite'
 * step noted with the instruction), marks it used, and marks the finding it was started from fixed by that step when
 * that finding is still open.
 * @param db open database
 * @param rewriteId rewrite id
 * @throws UserError 409 (gone or not pending, the draft was accepted or its rework saved, still being written, blank
 *   reply, or the text changed since it was made)
 */
export function useRewrite(db: Database, rewriteId: number): void {
  db.transaction(() => {
    const r = pendingOrGone(db, rewriteId);
    refuseArchived(threads.get(db, drafts.get(db, r.draft_id)!.thread_id)!);
    if (liveGenerationFor(db, 'rewrite', r.id) !== null) throw new UserError(BUSY_TEXT, 409);
    if (r.text.trim() === '') throw new UserError('The writer returned nothing. Try again or discard it.', 409);
    const latest = steps.latest(db, r.draft_id);
    if (latest.id !== r.step_id) throw new UserError('The text changed since this rewrite was made. Discard it and try again.', 409);
    const step = steps.record(db, r.draft_id, 'rewrite', replaceRun(latest.text, r.from_par, r.to_par, r.text), { note: r.instruction });
    db.query("UPDATE rewrites SET state = 'used' WHERE id = ?").run(r.id);
    if (r.finding_id !== null) {
      db.query("UPDATE findings SET state = 'fixed', fixed_step_id = ? WHERE id = ? AND draft_id = ? AND state = 'open'").run(step.id, r.finding_id, r.draft_id);
    }
  })();
}

/** How long Try again waits for the discarded rewrite's generation to stop, in milliseconds. */
const RETRY_WAIT_MS = 5000;

/**
 * Try again: discards the pending rewrite, waits (up to RETRY_WAIT_MS) until its generation has ended (untilEnded) —
 * discard only signals the abort, and the thread counts as busy until the run has noticed it — then starts a new
 * rewrite of the same run from the same finding with the given instruction. Each step is synchronous; no transaction
 * spans the wait.
 * @param db open database
 * @param env environment variables
 * @param rewriteId the rewrite to replace
 * @param instruction what to change this time
 * @param waitMs how long to wait for the old generation to stop
 * @returns the new rewrite id and the generation id
 * @throws UserError 409 when the rewrite is gone or no longer pending; otherwise as discardRewrite and startRewrite (a
 *   generation still live after the wait answers BUSY_TEXT)
 */
export async function retryRewrite(db: Database, env: Env, rewriteId: number, instruction: string, waitMs = RETRY_WAIT_MS): Promise<{ rewriteId: number; generationId: number }> {
  const r = pendingOrGone(db, rewriteId);
  const live = liveGenerationFor(db, 'rewrite', r.id);
  discardRewrite(db, r.id);
  if (live !== null) await untilEnded(db, live, waitMs);
  return startRewrite(db, env, r.draft_id, { from: r.from_par, to: r.to_par, instruction, ...(r.finding_id !== null ? { findingId: r.finding_id } : {}) });
}

/**
 * Discards a pending rewrite, stopping its generation when it is still running; the draft's text is untouched. Allowed
 * on an archived thread too, so a stale rewrite can always be cleared.
 * "Try again" is retryRewrite: a discard, a wait for the generation to stop, then a new start.
 * @param db open database
 * @param rewriteId rewrite id
 * @throws UserError 409 when the rewrite is gone or no longer pending
 */
export function discardRewrite(db: Database, rewriteId: number): void {
  const r = pendingOrGone(db, rewriteId);
  stopRun(db, 'rewrite', r.id);
  db.query("UPDATE rewrites SET state = 'discarded' WHERE id = ?").run(r.id);
}

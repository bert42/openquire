import type { Database } from 'bun:sqlite';
import { toUserError } from '../errors';
import type { Conn } from '../llm/client';
import { refuseOverContext, type ModelRequest } from '../models/request';
import type { TrialTicket } from '../policy/trial';
import {
  abortGeneration,
  generationUsage,
  isRunning,
  latestGenerationFor,
  liveGenerationFor,
  startGeneration,
  subscribe,
  type ChatTarget,
  type EndStatus,
  type GenerationKind,
  type GenerationRow,
  type Scope,
} from './generations';

/** The kinds of run that send a chat request (a picture run has its own start: startPictureGeneration). */
export type RunKind = ChatTarget['kind'];

/**
 * What a kind of run states to start one. insert adds the kind's own row (the target) and returns its id; it runs in
 * the transaction that adds the generation row, so a refusal there or at the start leaves nothing behind. finish is the
 * kind's onEnd. overContext: 'refuse' (the default) refuses a request over the model's context (refuseOverContext);
 * 'allow' is for the runs whose page shows the budget instead (the writer's brainstorm, draft and rewrite).
 */
export type RunPlan = {
  scope: Scope;
  kind: RunKind;
  conn: Conn;
  request: ModelRequest;
  overContext?: 'refuse' | 'allow';
  trial?: TrialTicket | null;
  insert(): number;
  finish?(id: number, status: EndStatus): void;
};

/**
 * The generation target of a kind's row.
 * @param kind the run's kind
 * @param id the row it writes into
 */
function targetOf(kind: RunKind, id: number): ChatTarget {
  switch (kind) {
    case 'brainstorm':
      return { kind, messageId: id };
    case 'draft':
    case 'sheet':
    case 'scene':
      return { kind, draftId: id };
    case 'check':
      return { kind, checkId: id };
    case 'rewrite':
      return { kind, rewriteId: id };
    case 'notes':
    case 'plan':
    case 'cast':
    case 'summary':
    case 'map':
      return { kind, runId: id };
  }
}

/**
 * Starts a run of any chat kind: prepares it (the kind's own checks, the resolved model and its request), refuses a
 * request over the model's context unless the plan allows it, then in one transaction inserts the kind's row and starts
 * the generation into it with finish as its onEnd. Every refusal on the way, the kind's own included, comes out as the
 * user's sentence (toUserError); an unexpected error is rethrown as it is.
 * @param db open database
 * @param prepare the kind's checks and request; called once, before anything is stored
 * @returns the kind's new row id and the generation id
 * @throws UserError any refusal: the kind's own, not configured, over the context, busy (the live run's sentence), a
 *   hosted account's run limit or a trial refusal
 */
export function startRun(db: Database, prepare: () => RunPlan): { id: number; generationId: number } {
  try {
    const plan = prepare();
    if (plan.overContext !== 'allow') refuseOverContext(plan.request);
    return db.transaction(() => {
      const id = plan.insert();
      const finish = plan.finish;
      const generationId = startGeneration(db, {
        scope: plan.scope,
        target: targetOf(plan.kind, id),
        conn: plan.conn,
        params: plan.request.params,
        trial: plan.trial ?? null,
        onEnd: finish ? (status) => finish(id, status) : undefined,
      });
      return { id, generationId };
    })();
  } catch (e) {
    throw toUserError(e) ?? e;
  }
}

/** How a reply that ended well read: ok, unreadable, or cut (unreadable because it used the whole output limit). */
export type Outcome = 'ok' | 'unreadable' | 'cut';

/**
 * The outcome of a run that ended 'done': ok when its reply reads; otherwise cut when the provider's completion tokens
 * reached the max_tokens of the request as sent (stored on its newest generation), else unreadable.
 * @param db open database
 * @param kind the run's kind
 * @param id the row the run wrote into
 * @param readable whether the kind's reader could read the reply
 */
export function replyOutcome(db: Database, kind: RunKind, id: number, readable: boolean): Outcome {
  if (readable) return 'ok';
  const gen = latestGenerationFor(db, kind, id);
  if (!gen) return 'unreadable';
  const usage = generationUsage(db, gen);
  const maxTokens = (JSON.parse(gen.request_json) as { max_tokens?: unknown }).max_tokens;
  return usage !== null && typeof maxTokens === 'number' && usage.completionTokens >= maxTokens ? 'cut' : 'unreadable';
}

/** Where a target's newest run is: none yet, running (pending or streaming), failed, stopped, or done. */
export type RunState = 'none' | 'running' | 'failed' | 'stopped' | 'done';

/**
 * The newest run that wrote into a target and where it is.
 * @param db open database
 * @param kind what the target is
 * @param targetId the row the runs write into
 */
export function runState(db: Database, kind: GenerationKind, targetId: number): { generation: GenerationRow | null; state: RunState } {
  const generation = latestGenerationFor(db, kind, targetId);
  if (!generation) return { generation, state: 'none' };
  const s = generation.status;
  const state: RunState = s === 'pending' || s === 'streaming' ? 'running' : s === 'error' ? 'failed' : s === 'aborted' ? 'stopped' : 'done';
  return { generation, state };
}

/**
 * Stops the target's live run, if it has one; its partial text is kept and its status becomes 'aborted'.
 * @param db open database
 * @param kind what the target is
 * @param targetId the row the run writes into
 */
export function stopRun(db: Database, kind: GenerationKind, targetId: number): void {
  const live = liveGenerationFor(db, kind, targetId);
  if (live !== null) abortGeneration(db, live);
}

/**
 * Stops the target's live run and deletes every generation row that wrote into it, so nothing dangles when the caller
 * deletes the target row itself.
 * @param db open database
 * @param kind what the target is
 * @param targetId the row the runs wrote into
 */
export function discardRuns(db: Database, kind: GenerationKind, targetId: number): void {
  stopRun(db, kind, targetId);
  db.query('DELETE FROM generations WHERE kind = ? AND target_id = ?').run(kind, targetId);
}

/**
 * Resolves once a generation has ended in this process (at once when it is not running here), or after timeoutMs,
 * whichever comes first. Built on subscribe: no polling.
 * @param db the database the generation belongs to
 * @param generationId generation id
 * @param timeoutMs the longest wait
 */
export function untilEnded(db: Database, generationId: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (!isRunning(db, generationId)) return resolve();
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve();
    }, timeoutMs);
    stop = subscribe(db, generationId, {
      onDelta() {},
      onEnd() {
        clearTimeout(timer);
        resolve();
      },
    });
  });
}

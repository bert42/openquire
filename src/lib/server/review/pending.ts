import type { Database } from 'bun:sqlite';

/** One writer rewrite of a run of a draft's paragraphs, made from the step it read. */
export type RewriteRow = {
  id: number;
  draft_id: number;
  step_id: number;
  from_par: number;
  to_par: number;
  original: string;
  instruction: string;
  finding_id: number | null;
  text: string;
  state: 'pending' | 'used' | 'discarded';
};

export const REWRITE_COLS = 'id, draft_id, step_id, from_par, to_par, original, instruction, finding_id, text, state';

/**
 * The draft's rewrite that awaits a decision (state 'pending', whatever its generation's status), or null. Lives
 * apart from rewrites.ts so checks.ts and workbench/actions.ts can refuse on it without an import cycle.
 * @param db open database
 * @param draftId draft id
 */
export function pendingRewrite(db: Database, draftId: number): RewriteRow | null {
  return (db.query(`SELECT ${REWRITE_COLS} FROM rewrites WHERE draft_id = ? AND state = 'pending' ORDER BY id DESC LIMIT 1`).get(draftId) as RewriteRow | null) ?? null;
}

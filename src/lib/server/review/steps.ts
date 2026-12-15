import type { Database } from 'bun:sqlite';
import { currentText, drafts } from '../workbench/drafts';

export type StepKind = 'generated' | 'seeded' | 'edit' | 'patch' | 'rewrite' | 'back';
/** rev counts the times the step was overwritten by a coalesced edit (0 for a step never overwritten). */
export type StepRow = { id: number; draft_id: number; seq: number; origin_seq: number; kind: StepKind; text: string; note: string; rev: number; created_at: string };

const STEP_COLS = 'id, draft_id, seq, origin_seq, kind, text, note, rev, created_at';

/**
 * The base token of a step, "<id>.<rev>": what a page sends with a whole-text write to say which text it is based on.
 * It changes on every write, also when an edit is coalesced into the same step.
 * @param s the step
 */
export const tokenOf = (s: Pick<StepRow, 'id' | 'rev'>): string => `${s.id}.${s.rev}`;

/** Edits closer together than this share one step (same rule and value as COALESCE_MS in storyline/repo.ts). */
const COALESCE_MS = 5 * 60 * 1000;

/** SQLite datetime text (UTC) for a Date, matching datetime('now'). */
const sqlTime = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

/** Reads a draft's steps oldest first, without creating any. */
function rows(db: Database, draftId: number): StepRow[] {
  return db.query(`SELECT ${STEP_COLS} FROM draft_steps WHERE draft_id = ? ORDER BY seq`).all(draftId) as StepRow[];
}

/** The draft, or an Error when it does not exist. */
function draftOrThrow(db: Database, draftId: number) {
  const d = drafts.get(db, draftId);
  if (!d) throw new Error(`Draft ${draftId} does not exist`);
  return d;
}

/** Inserts the step at seq + 1 (origin_seq defaults to its own seq). */
function insert(db: Database, draftId: number, seq: number, originSeq: number | null, kind: StepKind, text: string, note: string, now: Date): StepRow {
  const r = db
    .query('INSERT INTO draft_steps (draft_id, seq, origin_seq, kind, text, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(draftId, seq, originSeq ?? seq, kind, text, note, sqlTime(now));
  return db.query(`SELECT ${STEP_COLS} FROM draft_steps WHERE id = ?`).get(Number(r.lastInsertRowid)) as StepRow;
}

/**
 * Whether a check or a rewrite read the step: its text must then stay as it was, so an edit is not merged into it.
 * @param db open database
 * @param stepId step id
 */
function isReferenced(db: Database, stepId: number): boolean {
  return db.query('SELECT 1 FROM checks WHERE step_id = ? UNION ALL SELECT 1 FROM rewrites WHERE step_id = ? LIMIT 1').get(stepId, stepId) !== null;
}

/** Shared body of record and goBack; callers wrap it in a transaction. originSeq null derives it. */
function write(db: Database, draftId: number, kind: StepKind, text: string, originSeq: number | null, opts: { note?: string; now?: Date; coalesce?: boolean }): StepRow {
  const now = opts.now ?? new Date();
  const d = draftOrThrow(db, draftId);
  steps.ensure(db, draftId);
  const all = rows(db, draftId);
  const last = all.at(-1)!;
  if (text === last.text && text === currentText(d)) return last;
  db.query('UPDATE drafts SET edited_text = ? WHERE id = ?').run(text === d.generated_text ? null : text, draftId);
  if (opts.coalesce && last.kind === 'edit' && kind === 'edit' && !isReferenced(db, last.id)) {
    const age = now.getTime() - Date.parse(last.created_at.replace(' ', 'T') + 'Z');
    if (age < COALESCE_MS) {
      // rev moves on, so a page still based on the overwritten text no longer matches the step (see tokenOf)
      db.query('UPDATE draft_steps SET text = ?, note = ?, created_at = ?, rev = rev + 1 WHERE id = ?').run(text, opts.note ?? '', sqlTime(now), last.id);
      return { ...last, text, note: opts.note ?? '', rev: last.rev + 1, created_at: sqlTime(now) };
    }
  }
  // A bare 'back' (revert) points at the earliest step that already had this text.
  const origin = originSeq ?? (kind === 'back' ? (all.find((s) => s.text === text)?.origin_seq ?? null) : null);
  return insert(db, draftId, last.seq + 1, origin, kind, text, opts.note ?? '', now);
}

/**
 * The step history of a draft's text. Invariant: after ensure, the latest step's text equals currentText(draft);
 * record and goBack keep it by writing drafts.edited_text and the step in one transaction. This module and
 * acceptDraft (through record) are the only writers of edited_text.
 */
export const steps = {
  /**
   * Creates the first step(s) when the draft has none: seq 1 is generated_text ('seeded' in a rework thread, else
   * 'generated'), plus seq 2 'edit' when a hand edit differs. Must not run while the draft is still being generated.
   * @param db open database
   * @param draftId draft id
   * @throws Error when the draft does not exist
   */
  ensure(db: Database, draftId: number): void {
    db.transaction(() => {
      const d = draftOrThrow(db, draftId);
      if (db.query('SELECT 1 FROM draft_steps WHERE draft_id = ? LIMIT 1').get(draftId)) return;
      const thread = db.query('SELECT kind FROM threads WHERE id = ?').get(d.thread_id) as { kind: string } | null;
      const now = new Date();
      insert(db, draftId, 1, null, thread?.kind === 'rework' ? 'seeded' : 'generated', d.generated_text, '', now);
      if (d.edited_text !== null && d.edited_text !== d.generated_text) insert(db, draftId, 2, null, 'edit', d.edited_text, '', now);
    })();
  },

  /**
   * The draft's steps, oldest first.
   * @param db open database
   * @param draftId draft id
   */
  list(db: Database, draftId: number): StepRow[] {
    steps.ensure(db, draftId);
    return rows(db, draftId);
  },

  /**
   * The base token ("<id>.<rev>", tokenOf) of the draft's newest step without creating any: null while it has none
   * (before the first visit of an old draft's history). Safe while the draft is still being generated.
   * @param db open database
   * @param draftId draft id
   */
  token(db: Database, draftId: number): string | null {
    const row = db.query('SELECT id, rev FROM draft_steps WHERE draft_id = ? ORDER BY seq DESC LIMIT 1').get(draftId) as { id: number; rev: number } | null;
    return row ? tokenOf(row) : null;
  },

  /**
   * The draft's newest step (its current text).
   * @param db open database
   * @param draftId draft id
   */
  latest(db: Database, draftId: number): StepRow {
    return steps.list(db, draftId).at(-1)!;
  },

  /**
   * Makes `text` the draft's current text and records it as a step. edited_text becomes NULL when the text equals
   * generated_text. Text equal to the latest step's adds nothing. With coalesce, a latest 'edit' step younger than
   * 5 minutes is overwritten instead of adding one (its rev goes up by one), unless a check or a rewrite read it.
   * @param db open database
   * @param draftId draft id
   * @param kind what produced the text
   * @param text the new full text
   * @param opts note: shown with the step; now: clock for tests; coalesce: merge into a young 'edit' step
   * @returns the new (or overwritten, or unchanged latest) step
   */
  record(db: Database, draftId: number, kind: StepKind, text: string, opts: { note?: string; now?: Date; coalesce?: boolean } = {}): StepRow {
    return db.transaction(() => write(db, draftId, kind, text, null, opts))();
  },

  /**
   * Goes back to an earlier step: records a 'back' step with that step's text, whose origin_seq is the target's.
   * @param db open database
   * @param draftId draft id
   * @param stepId the step to return to
   * @throws Error when the step is not this draft's
   */
  goBack(db: Database, draftId: number, stepId: number): StepRow {
    return db.transaction(() => {
      const target = db.query(`SELECT ${STEP_COLS} FROM draft_steps WHERE id = ?`).get(stepId) as StepRow | null;
      if (!target || target.draft_id !== draftId) throw new Error(`Step ${stepId} is not in draft ${draftId}`);
      return write(db, draftId, 'back', target.text, target.origin_seq, {});
    })();
  },

};

import type { Database } from 'bun:sqlite';
import { trialStatus, type TrialStatus } from '../policy/trial';

/** The seven steps of the getting-started guide, in order. */
export type GuideStepKey = 'connection' | 'models' | 'character' | 'story' | 'generate' | 'edit' | 'save';

/** What the guide shows: each step done or not, whether the loop is finished, and where the next steps point. */
export type GuideProgress = {
  steps: { key: GuideStepKey; done: boolean }[];
  /** True when a chapter is saved (the edit step may still be open). */
  finished: boolean;
  /** The owner's most recently created story, or null when there is none. */
  newestStoryId: number | null;
  /** Which global model setting the models step is waiting on. */
  modelsTarget: 'writer' | 'editor';
  /** The free trial as the pages show it; null in local mode and when no trial is configured. */
  trial: TrialStatus | null;
  /**
   * Whether the person is on the trial's key now: it is active, the account has no connection, and at least one kind
   * (brainstorm, chapter, editor check) is left or running. Then the connection and models steps count as done; once
   * every kind is used or spent they follow the usual rules again.
   */
  onTrial: boolean;
};

/** The step keys in their fixed order. */
const ORDER: GuideStepKey[] = ['connection', 'models', 'character', 'story', 'generate', 'edit', 'save'];

/**
 * Whether the global settings of a role have a connection and a non-empty model.
 * @param db open database
 * @param role 'writer' or 'editor'
 */
function modelSet(db: Database, role: 'writer' | 'editor'): boolean {
  const row = db.query("SELECT connection_id, model FROM model_settings WHERE role = ? AND story_id IS NULL").get(role) as { connection_id: number | null; model: string | null } | null;
  return !!row && row.connection_id !== null && (row.model ?? '').trim() !== '';
}

/**
 * Reads how far an owner has got along the seven steps, from counts of what exists (no text is read).
 * @param db open database
 * @param ownerId the owner
 */
export function progress(db: Database, ownerId: number): GuideProgress {
  const count = (sql: string): number => (db.query(sql).get(ownerId) as { n: number }).n;
  const writerSet = modelSet(db, 'writer');
  const chapterCount = count('SELECT COUNT(*) AS n FROM chapters c JOIN stories s ON s.id = c.story_id WHERE s.owner_id = ? AND c.deleted_at IS NULL');
  const generatedDrafts = count(
    "SELECT COUNT(*) AS n FROM drafts d JOIN threads t ON t.id = d.thread_id JOIN stories s ON s.id = t.story_id WHERE s.owner_id = ? AND d.generated_text <> ''",
  );
  const editedDrafts = count('SELECT COUNT(*) AS n FROM drafts d JOIN threads t ON t.id = d.thread_id JOIN stories s ON s.id = t.story_id WHERE s.owner_id = ? AND d.edited_text IS NOT NULL');
  const revisedChapters = count(
    'SELECT COUNT(*) AS n FROM chapters c JOIN stories s ON s.id = c.story_id WHERE s.owner_id = ? AND c.deleted_at IS NULL AND (SELECT COUNT(*) FROM chapter_revisions r WHERE r.chapter_id = c.id) > 1',
  );
  const trial = trialStatus(db);
  const hasConnection = (db.query('SELECT COUNT(*) AS n FROM connections').get() as { n: number }).n > 0;
  // on the trial's key the first two steps need nothing from the person, while something of the trial is left
  const open = (s: TrialStatus['brainstorm']) => s === 'left' || s === 'running';
  const onTrial = trial !== null && trial.active && !hasConnection && (open(trial.brainstorm) || open(trial.chapter) || open(trial.check));
  const doneBy: Record<GuideStepKey, boolean> = {
    connection: hasConnection || onTrial,
    models: (writerSet && modelSet(db, 'editor')) || onTrial,
    character: count('SELECT COUNT(*) AS n FROM characters WHERE owner_id = ?') > 0,
    story: count('SELECT COUNT(*) AS n FROM stories WHERE owner_id = ?') > 0,
    generate: generatedDrafts > 0 || chapterCount > 0,
    edit: editedDrafts > 0 || revisedChapters > 0,
    save: chapterCount > 0,
  };
  const newest = db.query('SELECT id FROM stories WHERE owner_id = ? ORDER BY id DESC LIMIT 1').get(ownerId) as { id: number } | null;
  return {
    steps: ORDER.map((key) => ({ key, done: doneBy[key] })),
    finished: doneBy.save,
    newestStoryId: newest?.id ?? null,
    modelsTarget: writerSet ? 'editor' : 'writer',
    trial,
    onTrial,
  };
}

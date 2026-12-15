import type { Database } from 'bun:sqlite';
import { connections } from '../connections/repo';
import { UserError } from '../errors';
import { stories } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { genInfo, type GenInfo } from '../workbench/actions';
import { latestGenerationFor } from '../workbench/generations';
import { applicable, applyChange, type Change, type Op } from './apply';
import { parseSuggestions } from './reply';
import { latestRun, newestOkRun, startNotesRun, type NotesRunRow, type SuggestionRow } from './runs';
import { editorSettings } from '../models/settings';

type Env = Record<string, string | undefined>;

/** One suggestion as the suggestions screen shows it. */
export type SuggestionView = {
  id: number;
  /** Its number on the screen: the position among the shown suggestions, from 1. */
  n: number;
  op: Op;
  section: string;
  old: string;
  next: string;
  reason: string;
  state: 'pending' | 'applied' | 'skipped';
  /** Whether the change can be applied to the notes as they are now. */
  applicable: boolean;
};

/** Everything the story's suggestions screen shows, loaded in one go. */
export type NotesState = {
  story: { id: number; title: string; notes: string };
  /** The newest run. reply only when unreadable or cut; found only when ok. */
  run: {
    id: number;
    kind: 'chapter' | 'distill';
    chapter: { id: number; number: number } | null;
    outcome: 'ok' | 'unreadable' | 'cut' | null;
    generation: GenInfo | null;
    reply: string | null;
    reasoning: string;
    found: number | null;
  } | null;
  /** Of the newest run that ended ok, in seq order. */
  suggestions: SuggestionView[];
  counts: { pending: number; applied: number; skipped: number };
  /** Newest first. current: its text equals the notes now. */
  snapshots: { id: number; createdAt: string; reason: 'suggestions' | 'restore'; current: boolean }[];
  /** Undo for the shown set: its snapshot, and whether the notes were changed since its latest apply. */
  restore: { snapshotId: number; changedSince: boolean } | null;
  chapters: { id: number; number: number; title: string | null }[];
  editor: { configured: boolean; settingsHref: string };
};

/** The change a stored suggestion asks for (with an edited new line, when given). */
function changeOf(s: Pick<SuggestionRow, 'op' | 'section' | 'old_line' | 'new_line'>, next?: string): Change {
  return { op: s.op, section: s.section, old: s.old_line, next: next ?? s.new_line };
}

/** Refuses with a 404 unless the story exists and belongs to the owner. */
function ownStory(db: Database, ownerId: number, storyId: number) {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/** A suggestion and its run, or null when the suggestion no longer exists. */
function suggestionWithRun(db: Database, suggestionId: number): { suggestion: SuggestionRow; run: NotesRunRow } | null {
  const suggestion = db
    .query('SELECT id, run_id, seq, op, section, old_line, new_line, reason, state FROM notes_suggestions WHERE id = ?')
    .get(suggestionId) as SuggestionRow | null;
  if (!suggestion) return null;
  const run = db
    .query('SELECT id, story_id, kind, chapter_id, reply, reasoning, outcome, snapshot_id, notes_after, created_at FROM notes_runs WHERE id = ?')
    .get(suggestion.run_id) as NotesRunRow | null;
  if (!run) return null;
  return { suggestion, run };
}

/** Refuses with a 404 unless the suggestion belongs to one of the owner's stories. A missing one is a 409. */
function ownSuggestion(db: Database, ownerId: number, suggestionId: number): { suggestion: SuggestionRow; run: NotesRunRow; story: ReturnType<typeof ownStory> } {
  const found = suggestionWithRun(db, suggestionId);
  if (!found) throw new UserError('This suggestion is gone; reload the page', 409);
  const story = stories.get(db, ownerId, found.run.story_id);
  if (!story) throw new UserError('Suggestion not found', 404);
  return { ...found, story };
}

/** The refusal for a suggestion whose state is no longer pending. */
function refuseDecided(state: SuggestionRow['state']): void {
  if (state === 'applied') throw new UserError('This suggestion was already applied.', 409);
  if (state === 'skipped') throw new UserError('This suggestion was skipped.', 409);
}

/**
 * Loads the suggestions screen of a story.
 * @param db open database
 * @param _env environment variables (unused: nothing is resolved for the state)
 * @param ownerId owning user
 * @param storyId story id
 * @returns the state, or null when the story does not exist or belongs to someone else
 */
export function state(db: Database, _env: Env, ownerId: number, storyId: number): NotesState | null {
  const story = stories.get(db, ownerId, storyId);
  if (!story) return null;
  const run = latestRun(db, story.id);
  const generation = run ? latestGenerationFor(db, 'notes', run.id) : null;
  const ok = newestOkRun(db, story.id);
  const rows = ok
    ? (db.query('SELECT id, run_id, seq, op, section, old_line, new_line, reason, state FROM notes_suggestions WHERE run_id = ? ORDER BY seq').all(ok.id) as SuggestionRow[])
    : [];
  const suggestions: SuggestionView[] = rows.map((s, i) => ({
    id: s.id,
    n: i + 1,
    op: s.op,
    section: s.section,
    old: s.old_line,
    next: s.new_line,
    reason: s.reason,
    state: s.state,
    applicable: applicable(story.notes, changeOf(s)),
  }));
  const count = (state: SuggestionRow['state']) => suggestions.filter((s) => s.state === state).length;
  const snapshots = (db.query('SELECT id, notes, reason, created_at FROM notes_snapshots WHERE story_id = ? ORDER BY id DESC').all(story.id) as {
    id: number;
    notes: string;
    reason: 'suggestions' | 'restore';
    created_at: string;
  }[]).map((s) => ({ id: s.id, createdAt: s.created_at, reason: s.reason, current: s.notes === story.notes }));
  const chapter = run?.chapter_id != null ? chapters.get(db, run.chapter_id) : null;
  const settings = editorSettings.effective(db, story.id);
  return {
    story: { id: story.id, title: story.title, notes: story.notes },
    run: run
      ? {
          id: run.id,
          kind: run.kind,
          chapter: chapter ? { id: chapter.id, number: chapter.position } : null,
          outcome: run.outcome,
          generation: genInfo(generation),
          reply: run.outcome === 'unreadable' || run.outcome === 'cut' ? run.reply : null,
          reasoning: run.reasoning,
          found: run.outcome === 'ok' ? parseSuggestions(run.reply).suggestions.length : null,
        }
      : null,
    suggestions,
    counts: { pending: count('pending'), applied: count('applied'), skipped: count('skipped') },
    snapshots,
    restore: ok?.snapshot_id != null ? { snapshotId: ok.snapshot_id, changedSince: ok.notes_after !== null && story.notes !== ok.notes_after } : null,
    chapters: chapters.list(db, story.id).map((c) => ({ id: c.id, number: c.position, title: c.title })),
    editor: {
      configured: settings.model !== null && settings.model !== '' && settings.connection_id !== null && connections.get(db, settings.connection_id) !== null,
      settingsHref: settings.story_id !== null ? `/stories/${story.id}/editor` : '/settings/editor',
    },
  };
}

/**
 * The chapter an offer after Accept or Save names: only when it belongs to the owner's story, is not in the trash, and
 * the story has an editor configured (so the offer can actually run). Null otherwise.
 * @param db open database
 * @param ownerId owning user
 * @param storyId the story the page is about
 * @param chapterId the chapter the query parameter names
 */
export function offer(db: Database, ownerId: number, storyId: number, chapterId: number): { chapterId: number; number: number } | null {
  const story = stories.get(db, ownerId, storyId);
  if (!story) return null;
  const chapter = chapters.get(db, chapterId);
  if (!chapter || chapter.story_id !== storyId || chapter.deleted_at !== null) return null;
  const settings = editorSettings.effective(db, storyId);
  const configured = settings.model !== null && settings.model !== '' && settings.connection_id !== null && connections.get(db, settings.connection_id) !== null;
  return configured ? { chapterId, number: chapter.position } : null;
}

/**
 * Starts a notes run that reads one chapter (see startNotesRun).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param chapterId the chapter to read from
 * @param replace true to start over undecided suggestions
 * @returns the story, the new run and the generation
 * @throws UserError 404 unless the chapter is the owner's, not in the trash; otherwise as startNotesRun
 */
export function suggest(db: Database, env: Env, ownerId: number, chapterId: number, replace: boolean): { storyId: number; runId: number; generationId: number } {
  const chapter = chapters.get(db, chapterId);
  if (!chapter || chapter.deleted_at !== null || !stories.get(db, ownerId, chapter.story_id)) throw new UserError('Chapter not found', 404);
  return { storyId: chapter.story_id, ...startNotesRun(db, env, chapter.story_id, { mode: 'chapter', chapterId }, replace) };
}

/**
 * Starts a notes run that distills every chapter of the owner's story (see startNotesRun).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param storyId story id
 * @param replace true to start over undecided suggestions
 * @returns the new run and the generation
 * @throws UserError 404 unless the story is the owner's; otherwise as startNotesRun
 */
export function distill(db: Database, env: Env, ownerId: number, storyId: number, replace: boolean): { runId: number; generationId: number } {
  ownStory(db, ownerId, storyId);
  return startNotesRun(db, env, storyId, { mode: 'distill' }, replace);
}

/**
 * Applies one suggestion to the story's notes, snapshotting the notes before the run's first apply. Nothing is written
 * when the line is no longer there.
 * @param db open database
 * @param ownerId owning user
 * @param suggestionId suggestion id
 * @param next an edited new line (Edit, then Apply); omitted means as proposed
 * @throws UserError 404 when the suggestion is not the owner's; 409 (already applied or skipped, replaced by a newer
 *   run, or the line is no longer in the notes); 400 when an edited line is blank
 */
export function apply(db: Database, ownerId: number, suggestionId: number, next?: string): void {
  db.transaction(() => {
    const { suggestion: s, run, story } = ownSuggestion(db, ownerId, suggestionId);
    refuseDecided(s.state);
    const newest = newestOkRun(db, story.id);
    if (!newest || newest.id !== run.id) throw new UserError('These suggestions were replaced by a newer run; reload the page', 409);
    if (next !== undefined && next.trim() === '') throw new UserError('The new line is empty.', 400);
    const after = applyChange(story.notes, changeOf(s, next));
    if (after === null) throw new UserError('This line is no longer in the notes.', 409);
    let snapshotId = run.snapshot_id;
    if (snapshotId === null) {
      snapshotId = Number(db.query("INSERT INTO notes_snapshots (story_id, notes, reason) VALUES (?, ?, 'suggestions')").run(story.id, story.notes).lastInsertRowid);
      db.query('UPDATE notes_runs SET snapshot_id = ? WHERE id = ?').run(snapshotId, run.id);
    }
    stories.update(db, ownerId, story.id, { notes: after });
    db.query('UPDATE notes_runs SET notes_after = ? WHERE id = ?').run(after, run.id);
    db.query("UPDATE notes_suggestions SET state = 'applied', new_line = ? WHERE id = ?").run(next ?? s.new_line, s.id);
  })();
}

/**
 * Skips one suggestion.
 * @param db open database
 * @param ownerId owning user
 * @param suggestionId suggestion id
 * @throws UserError 404 when it is not the owner's; 409 when it was already applied or skipped
 */
export function skip(db: Database, ownerId: number, suggestionId: number): void {
  db.transaction(() => {
    const { suggestion: s } = ownSuggestion(db, ownerId, suggestionId);
    refuseDecided(s.state);
    db.query("UPDATE notes_suggestions SET state = 'skipped' WHERE id = ?").run(s.id);
  })();
}

/**
 * Applies every pending suggestion of the shown set, in seq order, each against the notes the previous one left. One
 * that is no longer applicable stays pending. One transaction and one snapshot.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @returns how many were applied and how many are still pending
 * @throws UserError 404 unless the story is the owner's
 */
export function applyAll(db: Database, ownerId: number, storyId: number): { applied: number; left: number } {
  return db.transaction(() => {
    const story = ownStory(db, ownerId, storyId);
    const run = newestOkRun(db, story.id);
    if (!run) return { applied: 0, left: 0 };
    const list = db.query("SELECT id, run_id, seq, op, section, old_line, new_line, reason, state FROM notes_suggestions WHERE run_id = ? AND state = 'pending' ORDER BY seq").all(run.id) as SuggestionRow[];
    const before = story.notes;
    let notes = before;
    let snapshotId = run.snapshot_id;
    let applied = 0;
    for (const s of list) {
      const after = applyChange(notes, changeOf(s));
      if (after === null) continue;
      if (snapshotId === null) {
        snapshotId = Number(db.query("INSERT INTO notes_snapshots (story_id, notes, reason) VALUES (?, ?, 'suggestions')").run(story.id, before).lastInsertRowid);
        db.query('UPDATE notes_runs SET snapshot_id = ? WHERE id = ?').run(snapshotId, run.id);
      }
      notes = after;
      applied++;
      db.query("UPDATE notes_suggestions SET state = 'applied' WHERE id = ?").run(s.id);
    }
    if (applied > 0) {
      stories.update(db, ownerId, story.id, { notes });
      db.query('UPDATE notes_runs SET notes_after = ? WHERE id = ?').run(notes, run.id);
    }
    const left = (db.query("SELECT COUNT(*) AS n FROM notes_suggestions WHERE run_id = ? AND state = 'pending'").get(run.id) as { n: number }).n;
    return { applied, left };
  })();
}

/**
 * Puts the notes back to a snapshot, keeping the notes as they are now in a new snapshot of their own. Suggestion
 * states are not changed.
 * @param db open database
 * @param ownerId owning user
 * @param snapshotId the snapshot to restore
 * @throws UserError 404 when the snapshot is not the owner's
 */
export function restore(db: Database, ownerId: number, snapshotId: number): void {
  db.transaction(() => {
    const snapshot = db.query('SELECT id, story_id, notes FROM notes_snapshots WHERE id = ?').get(snapshotId) as { id: number; story_id: number; notes: string } | null;
    if (!snapshot) throw new UserError('Snapshot not found', 404);
    const story = stories.get(db, ownerId, snapshot.story_id);
    if (!story) throw new UserError('Snapshot not found', 404);
    db.query("INSERT INTO notes_snapshots (story_id, notes, reason) VALUES (?, ?, 'restore')").run(story.id, story.notes);
    stories.update(db, ownerId, story.id, { notes: snapshot.notes });
  })();
}

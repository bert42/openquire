import type { Database } from 'bun:sqlite';
import { connections } from '../connections/repo';
import { UserError } from '../errors';
import { editorSettings } from '../models/settings';
import { castInputFor, cast } from '../cast/repo';
import { charName } from '../cast/block';
import { characters } from '../characters/repo';
import { stories, type StoryRow } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { fillNames } from '../workbench/context';
import { genInfo, type GenInfo } from '../workbench/actions';
import { latestGenerationFor } from '../workbench/generations';
import { stopRun } from '../workbench/runs';
import { applyChange, type CastChange, type CastField } from './apply';
import { RUN_COLS, SUGGESTION_COLS, latestRun, newestOkRun, startCastRun, type CastRunRow, type CastSuggestionRow } from './runs';

type Env = Record<string, string | undefined>;

/** Refused when the passage a replace or remove quotes is no longer in the text. */
export const CANNOT_APPLY_TEXT = 'This passage is no longer in the text, so the change cannot be applied.';
/** Refused when the suggestion's character is no longer in the story's cast. */
export const GONE_MEMBER_TEXT = "This character is no longer in the story's cast.";
/** Refused when the suggestion belongs to a run that is no longer the story's newest readable one. */
export const REPLACED_TEXT = 'These suggestions were replaced by a newer run; reload the page';

/** How many snapshots the story's history shows. */
const HISTORY_LIMIT = 10;

/** One suggestion as the Cast page shows it. */
export type CastSuggestionView = {
  id: number;
  characterId: number;
  characterName: string;
  field: CastField;
  op: CastChange['op'];
  old: string;
  new: string;
  reason: string;
  /** The chapter the editor says shows it, or null. */
  chapter: number | null;
  state: 'pending' | 'applied' | 'skipped';
  /** Whether the change can be applied to her text as it is now (false too when she left the cast). */
  applicable: boolean;
  /** The change lands on the library sheet, shared by every story she is in (every field but story). */
  shared: boolean;
  /** Titles of the owner's other stories whose cast holds her; empty for story. */
  alsoIn: string[];
};

/** One snapshot in the story's history: a character's four texts before a run's first apply to her, or before a restore. */
export type CastHistoryEntry = {
  id: number;
  characterId: number;
  characterName: string;
  reason: 'suggestions' | 'restore';
  createdAt: string;
  /** Her texts were changed (by hand, elsewhere, or by a later apply) since the latest apply or restore that used it left them. */
  changedSince: boolean;
};

/** Everything the Cast page's "From the chapters" block shows, loaded in one go. */
export type CastSuggestState = {
  /** The story's editor has a model and a connection. */
  configured: boolean;
  /** Where the story's editor is set: the story's own editor page when it has its own settings, else the global one. */
  settingsHref: string;
  /** The newest chapter (what Suggest from chapter N reads), or null without chapters. */
  newest: { id: number; number: number } | null;
  /** The highest chapter number the newest run that ended ok read, or null. */
  lastRead: number | null;
  /** The newest run. reply only when unreadable or cut; found (suggestions stored) only when ok. */
  run: {
    id: number;
    kind: 'chapter' | 'distill';
    chapter: { id: number; number: number } | null;
    /** The chapter numbers the run reads now (a story read in parts) or, once it has ended, readTo is the highest it read. */
    readFrom: number;
    readTo: number;
    outcome: 'ok' | 'unreadable' | 'cut' | null;
    generation: GenInfo | null;
    reply: string | null;
    reasoning: string;
    found: number | null;
  } | null;
  /** Of the newest run that ended ok, in seq order. */
  suggestions: CastSuggestionView[];
  counts: { pending: number; applied: number; skipped: number };
  /** The story's snapshots, newest first, at most 10. */
  history: CastHistoryEntry[];
};

/** A cast member's four texts in one story (story is her layer). */
type Texts = { personality: string; looks: string; voice: string; layer: string };

/** The column a field is stored in. */
const columnOf = (field: CastField): keyof Texts => (field === 'story' ? 'layer' : field);

/** The change a stored suggestion asks for. */
const changeOf = (s: Pick<CastSuggestionRow, 'op' | 'old_text' | 'new_text'>): CastChange => ({ op: s.op, old: s.old_text, new: s.new_text });

/**
 * Refuses with a 404 unless the story exists and belongs to the owner.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 */
function ownStory(db: Database, ownerId: number, storyId: number): StoryRow {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/**
 * A member's four texts as they are now, or null when she is not in the story's cast or is not the owner's.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param characterId character id
 */
function memberTexts(db: Database, ownerId: number, storyId: number, characterId: number): Texts | null {
  return (
    (db
      .query(
        'SELECT c.personality, c.looks, c.voice, sc.layer FROM story_characters sc JOIN characters c ON c.id = sc.character_id WHERE sc.story_id = ? AND sc.character_id = ? AND c.owner_id = ?',
      )
      .get(storyId, characterId, ownerId) as Texts | null) ?? null
  );
}

/**
 * Fills name placeholders the way a cast request shows them (the cast's {{char}} name and the story's user name), piece
 * by piece and without trimming, as applyChange needs.
 * @param db open database
 * @param story the story
 */
function fillFor(db: Database, story: StoryRow): (raw: string) => string {
  const char = charName(castInputFor(db, story.id));
  return (raw) => fillNames(raw, char, story.user_name);
}

/**
 * Writes one text of a member: the library sheet for personality, looks and voice; her layer for story.
 * @param db open database
 * @param storyId story id
 * @param characterId character id
 * @param column the column to write
 * @param text the new text
 */
function writeText(db: Database, storyId: number, characterId: number, column: keyof Texts, text: string): void {
  if (column === 'layer') cast.setLayer(db, storyId, characterId, text);
  else characters.update(db, characterId, { [column]: text });
}

/**
 * The snapshot a run's apply to a character uses: the one an earlier apply of the run to her made, else a new one of
 * her texts as they are (reason 'suggestions').
 * @param db open database
 * @param runId the run
 * @param storyId story id
 * @param characterId character id
 * @param before her texts before this apply
 */
function snapshotFor(db: Database, runId: number, storyId: number, characterId: number, before: Texts): number {
  const used = db
    .query('SELECT snapshot_id FROM cast_suggestions WHERE run_id = ? AND character_id = ? AND snapshot_id IS NOT NULL ORDER BY seq LIMIT 1')
    .get(runId, characterId) as { snapshot_id: number } | null;
  if (used) {
    // her texts changed since the run's last apply to her (a hand edit, another story's apply): the next texts_after
    // includes that change, so remember it, or a restore would undo it without a warning
    const snap = db.query('SELECT texts_after FROM cast_snapshots WHERE id = ?').get(used.snapshot_id) as { texts_after: string | null } | null;
    if (snap?.texts_after != null && differsFrom(before, JSON.parse(snap.texts_after) as Texts)) {
      db.query('UPDATE cast_snapshots SET drifted = 1 WHERE id = ?').run(used.snapshot_id);
    }
    return used.snapshot_id;
  }
  return Number(
    db
      .query("INSERT INTO cast_snapshots (story_id, character_id, personality, looks, voice, layer, reason) VALUES (?, ?, ?, ?, ?, ?, 'suggestions')")
      .run(storyId, characterId, before.personality, before.looks, before.voice, before.layer).lastInsertRowid,
  );
}

/**
 * Whether two sets of a member's four texts differ.
 * @param a one set
 * @param b the other
 */
function differsFrom(a: Texts, b: Texts): boolean {
  return a.personality !== b.personality || a.looks !== b.looks || a.voice !== b.voice || a.layer !== b.layer;
}

/** A suggestion with its run, or null when the suggestion no longer exists. */
function suggestionWithRun(db: Database, suggestionId: number): { suggestion: CastSuggestionRow; run: CastRunRow } | null {
  const suggestion = db.query(`SELECT ${SUGGESTION_COLS} FROM cast_suggestions WHERE id = ?`).get(suggestionId) as CastSuggestionRow | null;
  if (!suggestion) return null;
  const run = db.query(`SELECT ${RUN_COLS} FROM cast_runs WHERE id = ?`).get(suggestion.run_id) as CastRunRow | null;
  return run ? { suggestion, run } : null;
}

/**
 * Refuses with a 404 unless the suggestion's story and character are the owner's. A missing suggestion (her character
 * was deleted, or the story) is a 409.
 */
function ownSuggestion(db: Database, ownerId: number, suggestionId: number): { suggestion: CastSuggestionRow; run: CastRunRow; story: StoryRow } {
  const found = suggestionWithRun(db, suggestionId);
  if (!found) throw new UserError('This suggestion is gone; reload the page', 409);
  const story = stories.get(db, ownerId, found.run.story_id);
  if (!story || !characters.owned(db, ownerId, found.suggestion.character_id)) throw new UserError('Suggestion not found', 404);
  return { ...found, story };
}

/** The refusal for a suggestion whose state is no longer pending. */
function refuseDecided(state: CastSuggestionRow['state']): void {
  if (state === 'applied') throw new UserError('This suggestion was already applied.', 409);
  if (state === 'skipped') throw new UserError('This suggestion was skipped.', 409);
}

/** Whether the story's editor has a model and a connection that exists. */
function editorConfigured(db: Database, storyId: number): boolean {
  const settings = editorSettings.effective(db, storyId);
  return settings.model !== null && settings.model !== '' && settings.connection_id !== null && connections.get(db, settings.connection_id) !== null;
}

/**
 * Whether a character's texts were changed since the latest apply or restore that used a snapshot left them: they differ
 * from the snapshot itself (when they equal it, a restore loses nothing), and either from what it left or an apply in
 * between already found them changed (drifted: that change is in texts_after now). Her layer counts only while she is
 * in the story's cast.
 * @param db open database
 * @param snap the snapshot's story, character, texts, the stored texts_after JSON (null when nothing has used it yet) and drifted
 */
function changedSince(db: Database, snap: Texts & { story_id: number; character_id: number; texts_after: string | null; drifted: number }): boolean {
  if (snap.texts_after === null) return false;
  const c = db.query('SELECT personality, looks, voice FROM characters WHERE id = ?').get(snap.character_id) as Omit<Texts, 'layer'> | null;
  if (!c) return false;
  const member = db.query('SELECT layer FROM story_characters WHERE story_id = ? AND character_id = ?').get(snap.story_id, snap.character_id) as { layer: string } | null;
  const differs = (t: Texts) => c.personality !== t.personality || c.looks !== t.looks || c.voice !== t.voice || (member !== null && member.layer !== t.layer);
  return differs(snap) && (snap.drifted === 1 || differs(JSON.parse(snap.texts_after) as Texts));
}

/**
 * Loads the "From the chapters" block of a story's Cast page.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 unless the story is the owner's
 */
export function state(db: Database, ownerId: number, storyId: number): CastSuggestState {
  const story = ownStory(db, ownerId, storyId);
  const run = latestRun(db, story.id);
  const ok = newestOkRun(db, story.id);
  const rows = ok
    ? (db
        .query(`SELECT ${SUGGESTION_COLS.split(', ').map((c) => 's.' + c).join(', ')}, c.name FROM cast_suggestions s JOIN characters c ON c.id = s.character_id WHERE s.run_id = ? ORDER BY s.seq`)
        .all(ok.id) as (CastSuggestionRow & { name: string })[])
    : [];
  const fill = fillFor(db, story);
  const textsOf = new Map<number, Texts | null>();
  const alsoInOf = new Map<number, string[]>();
  const suggestions: CastSuggestionView[] = rows.map((s) => {
    if (!textsOf.has(s.character_id)) textsOf.set(s.character_id, memberTexts(db, ownerId, story.id, s.character_id));
    if (!alsoInOf.has(s.character_id)) alsoInOf.set(s.character_id, characters.usedIn(db, ownerId, s.character_id).filter((o) => o.id !== story.id).map((o) => o.title));
    const texts = textsOf.get(s.character_id)!;
    const shared = s.field !== 'story';
    return {
      id: s.id,
      characterId: s.character_id,
      characterName: s.name,
      field: s.field,
      op: s.op,
      old: s.old_text,
      new: s.new_text,
      reason: s.reason,
      chapter: s.chapter,
      state: s.state,
      applicable: texts !== null && applyChange(texts[columnOf(s.field)], changeOf(s), fill) !== null,
      shared,
      alsoIn: shared ? alsoInOf.get(s.character_id)! : [],
    };
  });
  const count = (state: CastSuggestionRow['state']) => suggestions.filter((s) => s.state === state).length;
  const history = (
    db
      .query(
        'SELECT s.id, s.story_id, s.character_id, c.name, s.personality, s.looks, s.voice, s.layer, s.reason, s.created_at, s.texts_after, s.drifted FROM cast_snapshots s JOIN characters c ON c.id = s.character_id WHERE s.story_id = ? ORDER BY s.id DESC LIMIT ?',
      )
      .all(story.id, HISTORY_LIMIT) as (Texts & { id: number; story_id: number; character_id: number; name: string; reason: 'suggestions' | 'restore'; created_at: string; texts_after: string | null; drifted: number })[]
  ).map((h) => ({
    id: h.id,
    characterId: h.character_id,
    characterName: h.name,
    reason: h.reason,
    createdAt: h.created_at,
    changedSince: changedSince(db, h),
  }));
  const all = chapters.list(db, story.id);
  const newest = all.at(-1);
  const chapter = run?.chapter_id != null ? chapters.get(db, run.chapter_id) : null;
  const found = run?.outcome === 'ok' ? (db.query('SELECT COUNT(*) AS n FROM cast_suggestions WHERE run_id = ?').get(run.id) as { n: number }).n : null;
  return {
    configured: editorConfigured(db, story.id),
    settingsHref: editorSettings.effective(db, story.id).story_id !== null ? `/stories/${story.id}/editor` : '/settings/editor',
    newest: newest ? { id: newest.id, number: newest.position } : null,
    lastRead: ok?.read_to ?? null,
    run: run
      ? {
          id: run.id,
          kind: run.kind,
          chapter: chapter ? { id: chapter.id, number: chapter.position } : null,
          readFrom: run.read_from,
          readTo: run.read_to,
          outcome: run.outcome,
          generation: genInfo(latestGenerationFor(db, 'cast', run.id)),
          reply: run.outcome === 'unreadable' || run.outcome === 'cut' ? run.reply : null,
          reasoning: run.reasoning,
          found,
        }
      : null,
    suggestions,
    counts: { pending: count('pending'), applied: count('applied'), skipped: count('skipped') },
    history,
  };
}

/**
 * Starts a cast run that reads the newest chapter of the owner's story (see startCastRun).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param storyId story id
 * @param replace true to start over undecided suggestions
 * @returns the new run and the generation
 * @throws UserError 404 unless the story is the owner's; otherwise as startCastRun
 */
export function suggest(db: Database, env: Env, ownerId: number, storyId: number, replace: boolean): { runId: number; generationId: number } {
  ownStory(db, ownerId, storyId);
  return startCastRun(db, env, storyId, 'chapter', replace);
}

/**
 * Starts a cast run that reads every chapter of the owner's story (see startCastRun).
 * @param db open database
 * @param env environment variables
 * @param ownerId owning user
 * @param storyId story id
 * @param replace true to start over undecided suggestions
 * @returns the new run and the generation
 * @throws UserError 404 unless the story is the owner's; otherwise as startCastRun
 */
export function distill(db: Database, env: Env, ownerId: number, storyId: number, replace: boolean): { runId: number; generationId: number } {
  ownStory(db, ownerId, storyId);
  return startCastRun(db, env, storyId, 'distill', replace);
}

/**
 * Stops the story's live cast run, if it has one (its partial reply is kept; nothing is stored from it).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 unless the story is the owner's
 */
export function stop(db: Database, ownerId: number, storyId: number): void {
  ownStory(db, ownerId, storyId);
  const run = latestRun(db, storyId);
  if (run) stopRun(db, 'cast', run.id);
}

/**
 * Applies one suggestion to her text as it is now (the library sheet for personality, looks and voice; her layer in
 * this story for story). The run's first apply to her snapshots her four texts; later ones reuse that snapshot. Nothing
 * is written when the change cannot be applied.
 * @param db open database
 * @param ownerId owning user
 * @param suggestionId suggestion id
 * @throws UserError 404 when the suggestion's story or character is not the owner's; 409 (gone, already applied or
 *   skipped, replaced by a newer run, she left the cast, or the passage is no longer in the text)
 */
export function apply(db: Database, ownerId: number, suggestionId: number): void {
  db.transaction(() => {
    const { suggestion: s, run, story } = ownSuggestion(db, ownerId, suggestionId);
    refuseDecided(s.state);
    const newest = newestOkRun(db, story.id);
    if (!newest || newest.id !== run.id) throw new UserError(REPLACED_TEXT, 409);
    const before = memberTexts(db, ownerId, story.id, s.character_id);
    if (!before) throw new UserError(GONE_MEMBER_TEXT, 409);
    const column = columnOf(s.field);
    const after = applyChange(before[column], changeOf(s), fillFor(db, story));
    if (after === null) throw new UserError(CANNOT_APPLY_TEXT, 409);
    const snapshotId = snapshotFor(db, run.id, story.id, s.character_id, before);
    writeText(db, story.id, s.character_id, column, after);
    db.query('UPDATE cast_snapshots SET texts_after = ? WHERE id = ?').run(JSON.stringify({ ...before, [column]: after }), snapshotId);
    db.query("UPDATE cast_suggestions SET state = 'applied', snapshot_id = ? WHERE id = ?").run(snapshotId, s.id);
  })();
}

/**
 * Skips one suggestion.
 * @param db open database
 * @param ownerId owning user
 * @param suggestionId suggestion id
 * @throws UserError 404 when it is not the owner's; 409 when it is gone, or was already applied or skipped
 */
export function skip(db: Database, ownerId: number, suggestionId: number): void {
  db.transaction(() => {
    const { suggestion: s } = ownSuggestion(db, ownerId, suggestionId);
    refuseDecided(s.state);
    db.query("UPDATE cast_suggestions SET state = 'skipped' WHERE id = ?").run(s.id);
  })();
}

/**
 * Applies every pending suggestion of the shown set, in seq order, each against the text the previous one left. One
 * that cannot be applied (her passage is gone, or she left the cast) stays pending. One transaction, and one snapshot
 * per character for the run.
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
    const list = db.query(`SELECT ${SUGGESTION_COLS} FROM cast_suggestions WHERE run_id = ? AND state = 'pending' ORDER BY seq`).all(run.id) as CastSuggestionRow[];
    const fill = fillFor(db, story);
    const now = new Map<number, Texts | null>();
    const touched = new Map<number, { snapshotId: number; columns: Set<keyof Texts> }>();
    let applied = 0;
    for (const s of list) {
      if (!now.has(s.character_id)) now.set(s.character_id, memberTexts(db, ownerId, story.id, s.character_id));
      const texts = now.get(s.character_id)!;
      if (!texts) continue;
      const column = columnOf(s.field);
      const after = applyChange(texts[column], changeOf(s), fill);
      if (after === null) continue;
      let t = touched.get(s.character_id);
      if (!t) {
        t = { snapshotId: snapshotFor(db, run.id, story.id, s.character_id, texts), columns: new Set() };
        touched.set(s.character_id, t);
      }
      now.set(s.character_id, { ...texts, [column]: after });
      t.columns.add(column);
      applied++;
      db.query("UPDATE cast_suggestions SET state = 'applied', snapshot_id = ? WHERE id = ?").run(t.snapshotId, s.id);
    }
    for (const [characterId, t] of touched) {
      const texts = now.get(characterId)!;
      for (const column of t.columns) writeText(db, story.id, characterId, column, texts[column]);
      db.query('UPDATE cast_snapshots SET texts_after = ? WHERE id = ?').run(JSON.stringify(texts), t.snapshotId);
    }
    const left = (db.query("SELECT COUNT(*) AS n FROM cast_suggestions WHERE run_id = ? AND state = 'pending'").get(run.id) as { n: number }).n;
    return { applied, left };
  })();
}

/**
 * Puts a character's four texts back to a snapshot, keeping her texts as they are now in a new snapshot of their own
 * (reason 'restore'), so a restore can itself be undone. Her layer is written back only while she is still in the
 * story's cast. Suggestion states are not changed.
 * @param db open database
 * @param ownerId owning user
 * @param snapshotId the snapshot to restore
 * @throws UserError 404 when the snapshot, its story or its character is not the owner's
 */
export function restore(db: Database, ownerId: number, snapshotId: number): void {
  db.transaction(() => {
    const snap = db.query('SELECT id, story_id, character_id, personality, looks, voice, layer FROM cast_snapshots WHERE id = ?').get(snapshotId) as
      | (Texts & { id: number; story_id: number; character_id: number })
      | null;
    if (!snap || !stories.get(db, ownerId, snap.story_id)) throw new UserError('Snapshot not found', 404);
    const character = characters.owned(db, ownerId, snap.character_id);
    if (!character) throw new UserError('Snapshot not found', 404);
    const member = memberTexts(db, ownerId, snap.story_id, snap.character_id);
    const current: Texts = member ?? { personality: character.personality, looks: character.looks, voice: character.voice, layer: '' };
    const restored: Texts = { personality: snap.personality, looks: snap.looks, voice: snap.voice, layer: member ? snap.layer : '' };
    db.query("INSERT INTO cast_snapshots (story_id, character_id, personality, looks, voice, layer, reason, texts_after) VALUES (?, ?, ?, ?, ?, ?, 'restore', ?)").run(
      snap.story_id,
      snap.character_id,
      current.personality,
      current.looks,
      current.voice,
      current.layer,
      JSON.stringify(restored),
    );
    characters.update(db, snap.character_id, { personality: restored.personality, looks: restored.looks, voice: restored.voice });
    if (member) cast.setLayer(db, snap.story_id, snap.character_id, restored.layer);
  })();
}

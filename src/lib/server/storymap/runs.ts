import type { Database } from 'bun:sqlite';
import { castInputFor } from '../cast/repo';
import { UserError } from '../errors';
import { resolveModel } from '../models/settings';
import { modelRequest } from '../models/request';
import { stories } from '../stories/repo';
import { chapters, type ChapterRow } from '../storyline/repo';
import { abortGeneration, type EndStatus } from '../workbench/generations';
import { startRun } from '../workbench/runs';
import { parseFacts, parseThemes, storedFacts } from '#lib/text/story-map';
import { fingerprint } from '../summaries/runs';
import { buildMapMessages, buildThemesMessages, type ThemesChapter } from './prompts';

type Env = Record<string, string | undefined>;

/** Said when the map is asked to draw while it is already being drawn. */
export const MAP_BUSY_TEXT = 'The map is already being drawn. Wait for it or press Stop.';

/**
 * The live chapters that need the editor: those with text whose facts are blank or whose fingerprint differs from the
 * text now, in story order (the trash left out, empty chapters skipped).
 * @param db open database
 * @param storyId story id
 */
export function pendingChapters(db: Database, storyId: number): ChapterRow[] {
  return chapters
    .list(db, storyId)
    .filter((c) => c.body.trim() !== '' && (c.map_facts.trim() === '' || c.map_of !== fingerprint(c.body)));
}

/**
 * The fingerprint of the chapters the themes are made from: the live chapters that have facts, as `id:map_of` joined
 * by `|`, in story order, hashed.
 * @param db open database
 * @param storyId story id
 */
export function themesFingerprint(db: Database, storyId: number): string {
  const parts = chapters
    .list(db, storyId)
    .filter((c) => c.map_facts.trim() !== '')
    .map((c) => `${c.id}:${c.map_of}`);
  return fingerprint(parts.join('|'));
}

/**
 * Whether the story's themes should be asked for: at least four live chapters have facts, and the stored themes were
 * made from a different set of chapters.
 * @param db open database
 * @param storyId story id
 */
export function themesDue(db: Database, storyId: number): boolean {
  const story = stories.byId(db, storyId);
  if (!story) return false;
  const count = chapters.list(db, storyId).filter((c) => c.map_facts.trim() !== '').length;
  return count >= 4 && story.map_themes_of !== themesFingerprint(db, storyId);
}

/** The story's pending or streaming map generation, with the chapter it reads (null for a themes run). */
export type LiveMap = { generationId: number; chapterId: number | null };

/**
 * The story's pending or streaming map run, or null when none is live.
 * @param db open database
 * @param storyId story id
 */
export function liveMap(db: Database, storyId: number): LiveMap | null {
  const row = db
    .query(
      "SELECT g.id AS generationId, r.chapter_id AS chapterId FROM generations g JOIN map_runs r ON r.id = g.target_id WHERE g.kind = 'map' AND g.story_id = ? AND g.status IN ('pending','streaming') ORDER BY g.id DESC LIMIT 1",
    )
    .get(storyId) as { generationId: number; chapterId: number | null } | null;
  return row ?? null;
}

/**
 * The names found in the facts of chapters before the given position, in story order, for the editor to reuse.
 * @param db open database
 * @param storyId story id
 * @param beforePosition the chapter's current position
 */
function knownNamesBefore(db: Database, storyId: number, beforePosition: number): string[] {
  const names: string[] = [];
  for (const chapter of chapters.list(db, storyId)) {
    if (chapter.position >= beforePosition) break;
    const facts = storedFacts(chapter.map_facts);
    if (facts) names.push(...facts.people);
  }
  return names;
}

/**
 * The chapters that have facts, as a themes request lists them: their current number, title, place and event.
 * @param db open database
 * @param storyId story id
 */
function themesChapters(db: Database, storyId: number): ThemesChapter[] {
  const list: ThemesChapter[] = [];
  for (const chapter of chapters.list(db, storyId)) {
    const facts = storedFacts(chapter.map_facts);
    if (!facts) continue;
    list.push({ number: chapter.position, title: chapter.title, place: facts.place, event: facts.event });
  }
  return list;
}

/**
 * Starts the next map run of a story: the first chapter that is new or changed; when none is, the themes if at least
 * four chapters have facts and the stored themes are older; otherwise nothing. The run belongs to the story and is no
 * notes, cast, plan or summary run: it neither waits for one nor makes one wait. Only one map run runs per story.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param storyId story id
 * @returns the new generation to follow, or null when there is nothing to draw
 * @throws UserError 404 (no such story or chapter), 400 (the editor is not set up, the chapter is over the editor
 *   model's context, or the hosted needs-key sentence), 409 (the map is already being drawn, or a hosted account's run
 *   limit)
 */
export function startNext(db: Database, env: Env, storyId: number): { generationId: number } | null {
  if (liveMap(db, storyId) !== null) throw new UserError(MAP_BUSY_TEXT, 409);
  const pending = pendingChapters(db, storyId)[0];
  if (!pending && !themesDue(db, storyId)) return null;
  const story = stories.byId(db, storyId);
  if (!story) throw new UserError('Story not found', 404);

  if (pending) {
    const chapterId = pending.id;
    const { generationId } = startRun(db, () => {
      const chapter = chapters.get(db, chapterId);
      if (!chapter || chapter.deleted_at !== null) throw new UserError('Chapter not found', 404);
      if (chapter.body.trim() === '') throw new UserError('This chapter has no text to map.', 400);
      const { settings, conn } = resolveModel('editor', db, story.id, env);
      const messages = buildMapMessages({
        editorPrompt: settings.prompt,
        castNames: castInputFor(db, story.id).members.map((m) => m.name),
        knownNames: knownNamesBefore(db, story.id, chapter.position),
        number: chapter.position,
        title: chapter.title,
        body: chapter.body,
      });
      return {
        scope: { storyId: story.id },
        kind: 'map',
        conn,
        request: modelRequest(settings, messages),
        insert: () => Number(db.query('INSERT INTO map_runs (story_id, chapter_id, body_of) VALUES (?, ?, ?)').run(story.id, chapter.id, fingerprint(chapter.body)).lastInsertRowid),
        finish: (runId, status) => finishMap(db, env, runId, status),
      };
    });
    return { generationId };
  }

  const { generationId } = startRun(db, () => {
    const { settings, conn } = resolveModel('editor', db, story.id, env);
    const messages = buildThemesMessages({ editorPrompt: settings.prompt, chapters: themesChapters(db, story.id) });
    return {
      scope: { storyId: story.id },
      kind: 'map',
      conn,
      request: modelRequest(settings, messages),
      insert: () => Number(db.query('INSERT INTO map_runs (story_id, chapter_id, body_of) VALUES (?, NULL, ?)').run(story.id, themesFingerprint(db, story.id)).lastInsertRowid),
      finish: (runId, status) => finishMap(db, env, runId, status),
    };
  });
  return { generationId };
}

/**
 * Stores the outcome of a map run that ended (the generation's onEnd). Only a 'done' run stores anything: a chapter
 * run with readable facts writes them and the fingerprint of the text sent, then starts the next run of the chain
 * (a refusal there ends the chain quietly); a themes run writes its valid themes by chapter id and their fingerprint,
 * an empty list included. An unreadable reply stores nothing. Neither touches the chapter's time or revisions.
 * @param db open database
 * @param env environment variables, for the next run of the chain
 * @param runId map run id
 * @param status how the generation ended
 */
export function finishMap(db: Database, env: Env, runId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const run = db.query('SELECT story_id, chapter_id, body_of, reply FROM map_runs WHERE id = ?').get(runId) as {
    story_id: number;
    chapter_id: number | null;
    body_of: string;
    reply: string;
  } | null;
  if (!run) return;
  if (run.chapter_id !== null) {
    const facts = parseFacts(run.reply);
    if (!facts) return;
    db.transaction(() => {
      db.query('UPDATE chapters SET map_facts = ?, map_of = ? WHERE id = ?').run(JSON.stringify(facts), run.body_of, run.chapter_id);
      db.query('UPDATE map_runs SET stored = 1 WHERE id = ?').run(runId);
    })();
    try {
      startNext(db, env, run.story_id);
    } catch {
      // the chain ends here; the page says which chapters are still to read
    }
    return;
  }
  const list = chapters.list(db, run.story_id);
  const themes = parseThemes(run.reply, list.length).map((theme) => ({
    name: theme.name,
    fromId: list[theme.from - 1]!.id,
    toId: list[theme.to - 1]!.id,
  }));
  db.transaction(() => {
    db.query('UPDATE stories SET map_themes = ?, map_themes_of = ? WHERE id = ?').run(JSON.stringify(themes), run.body_of, run.story_id);
    db.query('UPDATE map_runs SET stored = 1 WHERE id = ?').run(runId);
  })();
}

/**
 * Stops the story's live map run; what is already stored stays and the chain ends.
 * @param db open database
 * @param storyId story id
 */
export function stopMap(db: Database, storyId: number): void {
  const live = liveMap(db, storyId);
  if (live) abortGeneration(db, live.generationId);
}

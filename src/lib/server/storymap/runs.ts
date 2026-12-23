import type { Database } from 'bun:sqlite';
import { castInputFor } from '../cast/repo';
import { UserError } from '../errors';
import { resolveModel } from '../models/settings';
import { modelRequest } from '../models/request';
import { stories } from '../stories/repo';
import { chapters, type ChapterRow } from '../storyline/repo';
import { abortGeneration, type EndStatus } from '../workbench/generations';
import { startRun } from '../workbench/runs';
import { circlePeople, mergeNames, parseBonds, parseFacts, parseThemes, storedFacts } from '#lib/text/story-map';
import { fingerprint } from '../summaries/runs';
import { buildMapMessages, buildPeopleMessages, buildThemesMessages, type PeopleChapter, type ThemesChapter } from './prompts';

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

/** The Circle of a story as its facts give it: the centre, and the other people with the numbers of their chapters. */
export type CircleInput = { center: string | null; people: { name: string; chapters: number[] }[] };

/**
 * Who the story's Circle is drawn around and who stands around them, from the chapters that have facts.
 * @param db open database
 * @param storyId story id
 */
export function circleInput(db: Database, storyId: number): CircleInput {
  const withFacts = chapters.list(db, storyId).flatMap((c) => {
    const facts = storedFacts(c.map_facts);
    return facts ? [{ number: c.position, people: facts.people }] : [];
  });
  const castNames = castInputFor(db, storyId).members.map((m) => m.name);
  const circle = circlePeople(
    mergeNames(
      withFacts.map((c) => c.people),
      castNames,
    ),
    castNames,
  );
  return { center: circle.center, people: circle.people.map((p) => ({ name: p.name, chapters: p.chapters.map((i) => withFacts[i]!.number) })) };
}

/**
 * The fingerprint of what the Circle is judged from: the chapters' facts and who is at the centre.
 * @param db open database
 * @param storyId story id
 * @param center the central character's name
 */
export function circleFingerprint(db: Database, storyId: number, center: string): string {
  return fingerprint(themesFingerprint(db, storyId) + '|' + center.toLowerCase());
}

/**
 * Whether the story's Circle should be judged: there is a centre with at least one other person, and the stored Circle
 * was judged from different facts.
 * @param db open database
 * @param storyId story id
 */
export function circleDue(db: Database, storyId: number): boolean {
  const story = stories.byId(db, storyId);
  if (!story) return false;
  const circle = circleInput(db, storyId);
  if (circle.center === null || circle.people.length === 0) return false;
  return story.map_people_of !== circleFingerprint(db, storyId, circle.center);
}

/** The story's pending or streaming map generation: the chapter it reads, or which story-level part it is. */
export type LiveMap = { generationId: number; chapterId: number | null; part: 'chapter' | 'themes' | 'people' };

/**
 * The story's pending or streaming map run, or null when none is live.
 * @param db open database
 * @param storyId story id
 */
export function liveMap(db: Database, storyId: number): LiveMap | null {
  const row = db
    .query(
      "SELECT g.id AS generationId, r.chapter_id AS chapterId, r.part AS part FROM generations g JOIN map_runs r ON r.id = g.target_id WHERE g.kind = 'map' AND g.story_id = ? AND g.status IN ('pending','streaming') ORDER BY g.id DESC LIMIT 1",
    )
    .get(storyId) as { generationId: number; chapterId: number | null; part: string } | null;
  if (!row) return null;
  return { generationId: row.generationId, chapterId: row.chapterId, part: row.chapterId !== null ? 'chapter' : row.part === 'people' ? 'people' : 'themes' };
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
 * The chapters that have facts, as a Circle request tells them: the chapter's summary when it has one, else its key
 * event.
 * @param db open database
 * @param storyId story id
 */
function peopleChapters(db: Database, storyId: number): PeopleChapter[] {
  const list: PeopleChapter[] = [];
  for (const chapter of chapters.list(db, storyId)) {
    const facts = storedFacts(chapter.map_facts);
    if (!facts) continue;
    list.push({ number: chapter.position, title: chapter.title, told: chapter.summary.trim() !== '' ? chapter.summary : facts.event });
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
  const themes = !pending && themesDue(db, storyId);
  const people = !pending && !themes && circleDue(db, storyId);
  if (!pending && !themes && !people) return null;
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

  if (people) {
    const { generationId } = startRun(db, () => {
      const { settings, conn } = resolveModel('editor', db, story.id, env);
      const circle = circleInput(db, story.id);
      if (circle.center === null) throw new UserError('The story has nobody to draw the circle around yet.', 400);
      const center = circle.center;
      const messages = buildPeopleMessages({ editorPrompt: settings.prompt, center, people: circle.people, chapters: peopleChapters(db, story.id) });
      return {
        scope: { storyId: story.id },
        kind: 'map',
        conn,
        request: modelRequest(settings, messages),
        insert: () =>
          Number(
            db
              .query("INSERT INTO map_runs (story_id, chapter_id, body_of, part) VALUES (?, NULL, ?, 'people')")
              .run(story.id, JSON.stringify({ of: circleFingerprint(db, story.id, center), center, names: circle.people.map((p) => p.name) })).lastInsertRowid,
          ),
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
  const run = db.query('SELECT story_id, chapter_id, body_of, reply, part FROM map_runs WHERE id = ?').get(runId) as {
    story_id: number;
    chapter_id: number | null;
    body_of: string;
    reply: string;
    part: string;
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
  /** Starts whatever the chain still owes; a refusal ends it quietly. */
  const next = (): void => {
    try {
      startNext(db, env, run.story_id);
    } catch {
      // the chain ends here; the page says what is still out of date
    }
  };
  if (run.part === 'people') {
    let sent: { of: string; center: string; names: string[] };
    try {
      sent = JSON.parse(run.body_of) as { of: string; center: string; names: string[] };
    } catch {
      return;
    }
    const bonds = parseBonds(run.reply, sent.names);
    if (bonds === null) return;
    db.transaction(() => {
      db.query('UPDATE stories SET map_people = ?, map_people_of = ? WHERE id = ?').run(JSON.stringify({ center: sent.center, people: bonds }), sent.of, run.story_id);
      db.query('UPDATE map_runs SET stored = 1 WHERE id = ?').run(runId);
    })();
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
  next();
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

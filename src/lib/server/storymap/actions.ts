import type { Database } from 'bun:sqlite';
import { castInputFor } from '../cast/repo';
import { UserError } from '../errors';
import { stories, type StoryRow } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { availability } from '../summaries/actions';
import { fingerprint } from '../summaries/runs';
import { storedFacts, storedThemes, type ChapterFacts, type Theme } from '#lib/text/story-map';
import { liveMap, MAP_BUSY_TEXT, pendingChapters, startNext, stopMap, themesDue } from './runs';

type Env = Record<string, string | undefined>;

/** Where a story stands with its map: what the Map page's header says and what its buttons do. */
export type MapStanding = {
  /** The story's live chapters (the trash left out). */
  total: number;
  /** The chapters that have facts. */
  read: number;
  /** The chapters with text that are new or changed since their facts were written. */
  pending: number;
  /** Whether the themes should be named again (re-ordering or new facts make them older). */
  themesStale: boolean;
  /** Whether the editor can draw the map: ok, not on the free trial, or the editor is not set up. */
  available: 'ok' | 'trial' | 'no-editor';
  /** The live run to follow; chapterNumber is null for a themes run; left counts the chapters still to read after it. */
  running: { generationId: number; chapterNumber: number | null; left: number } | null;
  /** Why the newest map run failed, or that its answer could not be read; null otherwise. */
  failed: string | null;
};

/** One chapter as the map draws it. */
export type MapChapter = {
  id: number;
  number: number;
  title: string;
  facts: ChapterFacts | null;
  /** The chapter text changed since these facts were written. */
  stale: boolean;
};

/** Everything the Map page shows. */
export type MapView = {
  standing: MapStanding;
  chapters: MapChapter[];
  /** The themes in story order, as current chapter numbers (only unbroken runs of live chapters). */
  themes: Theme[];
  /** Cast members named in every chapter that has facts (the author's spelling). */
  always: string[];
};

/** The owner's story, or a 404. */
function ownedStory(db: Database, ownerId: number, storyId: number): StoryRow {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/**
 * Why the newest map run failed, when it is not live: its error text for an error, or the unreadable-answer sentence
 * for a run that ended done without storing anything; null otherwise.
 * @param db open database
 * @param storyId story id
 * @param live whether a map run is live (then there is no failure to show)
 */
function failedOf(db: Database, storyId: number, live: boolean): string | null {
  if (live) return null;
  const newest = db
    .query(
      "SELECT g.status, g.error, r.chapter_id AS chapterId, r.stored AS stored FROM generations g LEFT JOIN map_runs r ON r.id = g.target_id WHERE g.kind = 'map' AND g.story_id = ? ORDER BY g.id DESC LIMIT 1",
    )
    .get(storyId) as { status: string; error: string | null; chapterId: number | null; stored: number | null } | null;
  if (!newest) return null;
  if (newest.status === 'error') return newest.error ?? null;
  if (newest.status !== 'done' || newest.stored === null || newest.stored !== 0) return null;
  if (newest.chapterId === null) return "The model's answer for the themes could not be read. Try again.";
  const chapter = chapters.get(db, newest.chapterId);
  if (!chapter) return null;
  return `The model's answer for chapter ${chapter.position} could not be read. Try again.`;
}

/**
 * Where the story stands with its map.
 * @param db open database
 * @param story the story
 * @param list its live chapters in story order
 */
function standingOf(db: Database, story: StoryRow, list: ReturnType<typeof chapters.list>): MapStanding {
  const live = liveMap(db, story.id);
  let running: MapStanding['running'] = null;
  if (live) {
    if (live.chapterId === null) {
      running = { generationId: live.generationId, chapterNumber: null, left: 0 };
    } else {
      const chapter = chapters.get(db, live.chapterId);
      const pending = pendingChapters(db, story.id);
      running = {
        generationId: live.generationId,
        chapterNumber: chapter ? chapter.position : null,
        left: pending.filter((c) => c.id !== live.chapterId).length,
      };
    }
  }
  return {
    total: list.length,
    read: list.filter((c) => storedFacts(c.map_facts) !== null).length,
    pending: pendingChapters(db, story.id).length,
    themesStale: themesDue(db, story.id),
    available: availability(db, story.id),
    running,
    failed: failedOf(db, story.id, live !== null),
  };
}

/**
 * Everything the Map page shows for its owner: the standing, the chapters with their facts, the themes as current
 * chapter numbers and the cast members in every chapter that has facts.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the owner's
 */
export function view(db: Database, ownerId: number, storyId: number): MapView {
  const story = ownedStory(db, ownerId, storyId);
  const list = chapters.list(db, storyId);
  const chaptersView: MapChapter[] = list.map((c) => {
    const facts = storedFacts(c.map_facts);
    return {
      id: c.id,
      number: c.position,
      title: c.title,
      facts,
      stale: facts !== null && c.map_of !== fingerprint(c.body),
    };
  });
  const indexOf = new Map(list.map((c, i) => [c.id, i]));
  const themes: Theme[] = [];
  for (const theme of storedThemes(story.map_themes)) {
    const from = indexOf.get(theme.fromId);
    const to = indexOf.get(theme.toId);
    if (from === undefined || to === undefined || from >= to) continue;
    themes.push({ name: theme.name, from: list[from]!.position, to: list[to]!.position });
  }
  const withFacts = chaptersView.map((c) => c.facts).filter((facts): facts is ChapterFacts => facts !== null);
  const castNames = castInputFor(db, storyId).members.map((m) => m.name);
  const always =
    withFacts.length === 0
      ? []
      : castNames.filter((name) => withFacts.every((facts) => facts.people.some((person) => person.toLowerCase() === name.trim().toLowerCase())));
  return {
    standing: standingOf(db, story, list),
    chapters: chaptersView,
    themes,
    always,
  };
}

/**
 * Starts drawing the map: reads the chapters that are new or changed, oldest first, one after another, then names the
 * themes when at least four chapters have facts.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId story id
 * @returns the first run's generation, or null when there is nothing to draw
 * @throws UserError 404 (not the owner's story), 409 while the map is being drawn, and startNext's refusals
 */
export function draw(db: Database, env: Env, ownerId: number, storyId: number): { generationId: number } | null {
  ownedStory(db, ownerId, storyId);
  return startNext(db, env, storyId);
}

/**
 * Reads every chapter again: marks the facts of all the story's chapters as out of date (they stay drawn until
 * replaced), then starts the chain as `draw` does, ending with the themes.
 * @param db open database
 * @param env environment variables, for connections whose key comes from an env var
 * @param ownerId owning user
 * @param storyId story id
 * @returns the first run's generation, or null when the story has no chapter with text
 * @throws UserError 404 (not the owner's story), 409 while the map is being drawn, and startNext's refusals (the
 *   chapters then stay marked, so Update the map reads them)
 */
export function redraw(db: Database, env: Env, ownerId: number, storyId: number): { generationId: number } | null {
  ownedStory(db, ownerId, storyId);
  if (liveMap(db, storyId) !== null) throw new UserError(MAP_BUSY_TEXT, 409);
  db.query("UPDATE chapters SET map_of = '' WHERE story_id = ? AND deleted_at IS NULL AND map_facts <> ''").run(storyId);
  return startNext(db, env, storyId);
}

/**
 * Stops the story's live map run; what is already stored stays.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the owner's
 */
export function stop(db: Database, ownerId: number, storyId: number): void {
  ownedStory(db, ownerId, storyId);
  stopMap(db, storyId);
}

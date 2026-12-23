import type { Database } from 'bun:sqlite';
import { cast, castInputFor } from '../cast/repo';
import { UserError } from '../errors';
import { stories, type StoryRow } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { availability } from '../summaries/actions';
import { fingerprint } from '../summaries/runs';
import { mergeNames, storedCircle, storedFacts, storedThemes, type ChapterFacts, type Side, type Theme } from '#lib/text/story-map';
import { circleDue, circleInput, liveMap, MAP_BUSY_TEXT, pendingChapters, startNext, stopMap, themesDue } from './runs';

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
  /** Whether the Circle should be judged again (new facts, or someone else at the centre). */
  circleStale: boolean;
  /** Whether the editor can draw the map: ok, not on the free trial, or the editor is not set up. */
  available: 'ok' | 'trial' | 'no-editor';
  /** The live run to follow: which part it is, the chapter's number for a chapter run, and the chapters still to read after it. */
  running: { generationId: number; part: 'chapter' | 'themes' | 'people'; chapterNumber: number | null; left: number } | null;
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
  /** The Circle: the central character and everyone around them; null when no chapter names anybody. */
  circle: MapCircle | null;
};

/** One person around the centre of the Circle. */
export type CirclePerson = {
  name: string;
  /** The numbers of the chapters they are in, in story order. */
  chapters: number[];
  /** The chapter they first appear in. */
  firstChapterId: number;
  /** How much they matter to the centre (1 to 5), which side they are on and a few words; null until the editor judged them. */
  bond: number | null;
  side: Side | null;
  words: string;
};

/** The Circle as the Map page draws it. */
export type MapCircle = {
  /** The central character; characterId and pictureVersion are set for a cast member (pictureVersion 0: no portrait). */
  center: { name: string; characterId: number | null; pictureVersion: number };
  people: CirclePerson[];
  /** Pairs of people (indexes into people) who are in a chapter together. */
  pairs: [number, number][];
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
      "SELECT g.status, g.error, r.chapter_id AS chapterId, r.stored AS stored, r.part AS part FROM generations g LEFT JOIN map_runs r ON r.id = g.target_id WHERE g.kind = 'map' AND g.story_id = ? ORDER BY g.id DESC LIMIT 1",
    )
    .get(storyId) as { status: string; error: string | null; chapterId: number | null; stored: number | null; part: string | null } | null;
  if (!newest) return null;
  if (newest.status === 'error') return newest.error ?? null;
  if (newest.status !== 'done' || newest.stored === null || newest.stored !== 0) return null;
  if (newest.chapterId === null) return newest.part === 'people' ? "The model's answer for the circle could not be read. Try again." : "The model's answer for the themes could not be read. Try again.";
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
      running = { generationId: live.generationId, part: live.part, chapterNumber: null, left: 0 };
    } else {
      const chapter = chapters.get(db, live.chapterId);
      const pending = pendingChapters(db, story.id);
      running = {
        generationId: live.generationId,
        part: 'chapter',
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
    circleStale: circleDue(db, story.id),
    available: availability(db, story.id),
    running,
    failed: failedOf(db, story.id, live !== null),
  };
}

/**
 * The story's Circle: the centre and the people from the facts as they are now, each with the editor's judgement when
 * the stored Circle has one for that name and was judged around the same centre.
 * @param db open database
 * @param story the story
 * @param list its live chapters in story order
 */
function circleOf(db: Database, story: StoryRow, list: ReturnType<typeof chapters.list>): MapCircle | null {
  const input = circleInput(db, story.id);
  if (input.center === null) return null;
  const centerKey = input.center.toLowerCase();
  const member = cast.list(db, story.id).find((m) => m.name.trim().toLowerCase() === centerKey);
  const stored = storedCircle(story.map_people);
  const judged = new Map((stored && stored.center.toLowerCase() === centerKey ? stored.people : []).map((b) => [b.name.toLowerCase(), b]));
  const idOf = new Map(list.map((c) => [c.position, c.id]));
  const people: CirclePerson[] = input.people.map((p) => {
    const bond = judged.get(p.name.toLowerCase());
    return { name: p.name, chapters: p.chapters, firstChapterId: idOf.get(p.chapters[0]!)!, bond: bond?.bond ?? null, side: bond?.side ?? null, words: bond?.words ?? '' };
  });
  const pairs: [number, number][] = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      if (people[i]!.chapters.some((n) => people[j]!.chapters.includes(n))) pairs.push([i, j]);
    }
  }
  return { center: { name: member?.name ?? input.center, characterId: member?.characterId ?? null, pictureVersion: member?.pictureVersion ?? 0 }, people, pairs };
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
  const castNames = castInputFor(db, storyId).members.map((m) => m.name);
  // one person, one name: the names of every chapter are merged before anything is drawn from them
  const stored = list.map((c) => storedFacts(c.map_facts));
  const merged = mergeNames(
    stored.map((facts) => facts?.people ?? []),
    castNames,
  );
  const chaptersView: MapChapter[] = list.map((c, i) => {
    const facts = stored[i] ? { ...stored[i]!, people: merged[i]! } : null;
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
  const always =
    withFacts.length === 0
      ? []
      : castNames.filter((name) => withFacts.every((facts) => facts.people.some((person) => person.toLowerCase() === name.trim().toLowerCase())));
  return {
    standing: standingOf(db, story, list),
    chapters: chaptersView,
    themes,
    always,
    circle: circleOf(db, story, list),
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

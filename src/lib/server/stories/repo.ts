import type { Database } from 'bun:sqlite';
import { characters } from '../characters/repo';
import { DEFAULT_BRAINSTORM_TEMPLATE } from '../db';
import { checkCount, checkRoom } from '../policy/limits';

export const DEFAULT_GENERATE_TEMPLATE = 'Write Chapter {n} of the story, following the guide below. Begin with a heading in the form "# <title>": the title only, without a chapter number.\n\nGUIDE:\n{guide}';

export type StoryRow = {
  id: number;
  title: string;
  kicker: string;
  byline: string;
  lede: string;
  notes: string;
  idea_pad: string;
  /** What this story is, sent with every writer request when set. */
  premise: string;
  /** The lean the author last typed beside the plan asks; kept per story. */
  plan_lean: string;
  generate_template: string;
  brainstorm_template: string;
  user_name: string;
  owner_id: number;
  /** The point-of-view character, or null for the narrator. */
  pov_character_id: number | null;
  /** 1: the writer gets older chapters as summaries (see workbench/window.ts). */
  summarize_older: number;
  /** How many of the newest chapters go in full when summarize_older is on (1 to 50). */
  full_chapters: number;
  /** Words and phrases the writer is told never to use, one per line as typed (see #lib/text/banned). */
  banned_phrases: string;
  /** The story map's themes as JSON (chapter ids); blank: none. */
  map_themes: string;
  /** The fingerprint of the chapters the themes were made from; blank: none. */
  map_themes_of: string;
  /** The story map's Circle as JSON (the centre's name and the judged people); blank: none. */
  map_people: string;
  /** The fingerprint of what the Circle was judged from; blank: none. */
  map_people_of: string;
  created_at: string;
  updated_at: string;
};

/** One card on the Stories page. */
export type StoryCardRow = {
  id: number;
  title: string;
  /** The cast, in cast order (empty: no cast yet): id, name and the portrait's version (0: none). Never bytes. */
  cast: { id: number; name: string; pictureVersion: number }[];
  /** The kept story picture's version (0: none kept). Its bytes are served at /stories/<id>/picture. */
  pictureVersion: number;
  /** Where the story picture sits behind the card, 0 (top) to 100 (bottom); 50 when none is kept. */
  picturePosition: number;
  /** Chapters not in the trash. */
  chapters: number;
  /** The open next-chapter thread has a selected draft. */
  draft: boolean;
  /** The newest work on the story (UTC, YYYY-MM-DD HH:MM:SS). */
  workedAt: string;
};

type StoryPatch = Partial<Pick<StoryRow, 'title' | 'kicker' | 'byline' | 'lede' | 'notes' | 'idea_pad' | 'premise' | 'plan_lean' | 'generate_template' | 'brainstorm_template' | 'user_name' | 'banned_phrases'>>;

const STORY_FIELDS = ['title', 'kicker', 'byline', 'lede', 'notes', 'idea_pad', 'premise', 'plan_lean', 'generate_template', 'brainstorm_template', 'user_name', 'banned_phrases'] as const;

/**
 * The Stories page's card rows (see stories.cards), for every story of the owner or just one.
 * @param db open database
 * @param ownerId owning user
 * @param only the one story to read, or null for all of the owner's
 */
function cardsOf(db: Database, ownerId: number, only: number | null): StoryCardRow[] {
  const rows = db
    .query(
      `SELECT s.id AS id, s.title AS title,
         coalesce(sp.version, 0) AS pictureVersion, coalesce(sp.position, 50) AS picturePosition,
         (SELECT COUNT(*) FROM chapters ch WHERE ch.story_id = s.id AND ch.deleted_at IS NULL) AS chapters,
         CASE WHEN EXISTS (
           SELECT 1 FROM threads t
           WHERE t.story_id = s.id AND t.kind = 'next' AND t.archived_at IS NULL AND t.selected_draft_id IS NOT NULL
         ) THEN 1 ELSE 0 END AS draft,
         max(
           coalesce(s.updated_at, ''),
           coalesce((SELECT max(max(ch.updated_at, ch.created_at)) FROM chapters ch WHERE ch.story_id = s.id), ''),
           coalesce((SELECT max(cr.created_at) FROM chapter_revisions cr JOIN chapters ch ON ch.id = cr.chapter_id WHERE ch.story_id = s.id), ''),
           coalesce((SELECT max(g.created_at) FROM generations g LEFT JOIN threads t ON t.id = g.thread_id WHERE (t.story_id = s.id OR g.story_id = s.id) AND g.kind NOT IN ('scene','story_picture','summary','map')), ''),
           coalesce((SELECT max(ds.created_at) FROM draft_steps ds JOIN drafts d ON d.id = ds.draft_id JOIN threads t ON t.id = d.thread_id WHERE t.story_id = s.id), '')
         ) AS workedAt
       FROM stories s LEFT JOIN story_pictures sp ON sp.story_id = s.id
       WHERE s.owner_id = ? AND (? IS NULL OR s.id = ?)
       ORDER BY workedAt DESC, s.id DESC`,
    )
    .all(ownerId, only, only) as (Omit<StoryCardRow, 'draft' | 'cast'> & { draft: number })[];
  const names = db
    .query('SELECT sc.story_id, c.id, c.name, c.picture_version FROM story_characters sc JOIN characters c ON c.id = sc.character_id JOIN stories s ON s.id = sc.story_id WHERE s.owner_id = ? AND (? IS NULL OR sc.story_id = ?) ORDER BY sc.story_id, sc.position')
    .all(ownerId, only, only) as { story_id: number; id: number; name: string; picture_version: number }[];
  const castOf = new Map<number, StoryCardRow['cast']>();
  for (const n of names) castOf.set(n.story_id, [...(castOf.get(n.story_id) ?? []), { id: n.id, name: n.name, pictureVersion: n.picture_version }]);
  return rows.map((r) => ({ ...r, cast: castOf.get(r.id) ?? [], draft: r.draft === 1 }));
 }

/** Story data access. Every method but byId is scoped to the owning user. */
export const stories = {
  /**
   * Creates a story with its cast and its first active thread, in one transaction. The cast is the given characters in
   * order, then one new library character per name in newCharacters. The story gets the default generate and
   * brainstorm instructions written out. Ownership of the given ids is the caller's check.
   * @param db open database
   * @param ownerId owning user
   * @param input the title, the owner's characters to cast (ids) and names of characters to create and cast
   * @returns the new story id
   * @throws UserError when a hosted account is at its story or character limit or its directory is full
   */
  create(db: Database, ownerId: number, input: { title: string; cast?: number[]; newCharacters?: string[] }): number {
    return db.transaction(() => {
      checkRoom(db);
      checkCount(db, 'stories', (db.query('SELECT COUNT(*) AS n FROM stories WHERE owner_id = ?').get(ownerId) as { n: number }).n);
      const made = (input.newCharacters ?? []).map((name) => characters.create(db, ownerId, { name }));
      const members = [...new Set([...(input.cast ?? []), ...made])];
      const st = db
        .query('INSERT INTO stories (title, generate_template, brainstorm_template, owner_id) VALUES (?, ?, ?, ?)')
        .run(input.title, DEFAULT_GENERATE_TEMPLATE, DEFAULT_BRAINSTORM_TEMPLATE, ownerId);
      const id = Number(st.lastInsertRowid);
      db.query('INSERT INTO threads (story_id) VALUES (?)').run(id);
      const add = db.query("INSERT INTO story_characters (story_id, character_id, position, layer) VALUES (?, ?, ?, '')");
      members.forEach((characterId, i) => add.run(id, characterId, i + 1));
      return id;
    })();
  },

  /**
   * Fetches one story owned by the given user.
   * @param db open database
   * @param ownerId owning user
   * @param id story id
   * @returns the story, or null when it does not exist or belongs to someone else
   */
  get(db: Database, ownerId: number, id: number): StoryRow | null {
    return (db.query('SELECT * FROM stories WHERE id = ? AND owner_id = ?').get(id, ownerId) as StoryRow | null) ?? null;
  },

  /**
   * Fetches a story by id without an ownership check, for engine code that already holds the id of a child row.
   * @param db open database
   * @param id story id
   */
  byId(db: Database, id: number): StoryRow | null {
    return (db.query('SELECT * FROM stories WHERE id = ?').get(id) as StoryRow | null) ?? null;
  },

  /**
   * Lists the user's stories, most recently updated first.
   * @param db open database
   * @param ownerId owning user
   */
  list(db: Database, ownerId: number): StoryRow[] {
    return db.query('SELECT * FROM stories WHERE owner_id = ? ORDER BY updated_at DESC, id DESC').all(ownerId) as StoryRow[];
  },

  /**
   * The Stories page's cards: one row per story with its cast (id, name, portrait version) in cast order, its story
   * picture's version and position, its chapter count (trash excluded), whether a draft is in progress and the newest
   * work anywhere on the story (a story picture's scene and picture runs are not work on the story: they do not count). Two queries (the cards, then every cast member of the owner's stories); newest work
   * first. No picture bytes are selected.
   * @param db open database
   * @param ownerId owning user
   */
  cards(db: Database, ownerId: number): StoryCardRow[] {
    return cardsOf(db, ownerId, null);
  },

  /**
   * One story's card, the same row `cards` gives for it (for the settings page's preview), read without the other stories.
   * @param db open database
   * @param ownerId owning user
   * @param id story id
   * @returns the card, or null when the story is not the owner's
   */
  card(db: Database, ownerId: number, id: number): StoryCardRow | null {
    return cardsOf(db, ownerId, id)[0] ?? null;
  },

  /**
   * Updates the given story fields (unknown keys are ignored) and bumps updated_at. Does nothing for another owner's story.
   * @param db open database
   * @param ownerId owning user
   * @param id story id
   * @param patch fields to change
   */
  update(db: Database, ownerId: number, id: number, patch: StoryPatch): void {
    const keys = STORY_FIELDS.filter((k) => patch[k] !== undefined);
    if (keys.length === 0) return;
    db.query(`UPDATE stories SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ? AND owner_id = ?`).run(...keys.map((k) => patch[k] as string), id, ownerId);
  },

  /**
   * Appends a brainstorm idea to the idea pad under a dated heading line.
   * @param db open database
   * @param ownerId owning user
   * @param id story id
   * @param text the idea text
   * @param chapterNumber chapter the brainstorm was about
   * @param now clock override for tests
   * @throws Error when the story does not exist for this owner
   */
  appendToPad(db: Database, ownerId: number, id: number, text: string, chapterNumber: number, now: Date = new Date()): void {
    const story = stories.get(db, ownerId, id);
    if (!story) throw new Error(`Story ${id} does not exist`);
    const entry = `*From the chapter ${chapterNumber} brainstorm, ${now.toISOString().slice(0, 10)}:*\n\n${text}`;
    const next = story.idea_pad === '' ? entry : `${story.idea_pad}\n\n---\n${entry}`;
    stories.update(db, ownerId, id, { idea_pad: next });
  },
};



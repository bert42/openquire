import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cast } from '#lib/server/cast/repo';
import { characters } from '#lib/server/characters/repo';
import { setPicture } from '#lib/server/characters/service';
import { connections } from '#lib/server/connections/repo';
import { editorSettings, writerSettings } from '#lib/server/models/settings';
import { LOCAL_OWNER_ID, openDb } from '#lib/server/db';
import { stories } from '#lib/server/stories/repo';
import { chapters } from '#lib/server/storyline/repo';
import { accept } from '#lib/server/workbench/actions';
import { drafts } from '#lib/server/workbench/drafts';
import { threads } from '#lib/server/workbench/threads';
import { CAST_CHAPTERS, CAST_STORY_TITLE, CAST_TEXTS, IDEA_PAD, stripedPng, NOTES_SHAPE, NOTES_STORY_TITLE, REVIEW_DRAFT, REVIEW_STORY_TITLE, SEEDED_EDITOR, SEEDED_REQUEST, STORY_NOTES, type SeedIdsShape } from './fixtures';
import { MOCK_PORT } from './mock';

const CHAPTERS = [
  '# Chapter One · Low Tide\n\nThe lamp room smelled of salt and cold brass. Mara counted the ledger twice.',
  '# Chapter Two · The Missing Page\n\nA page had been cut from the ledger, neatly, close to the spine.',
  '# Chapter Three · High Water\n\nBy evening the causeway was gone and the keeper had not come back.',
];

/** The notes story's chapters, in position order. */
const NOTES_CHAPTERS = [
  '# Chapter One · Slack Water\n\nAt slack water the causeway showed its stones, and Mara counted them from the lamp room.',
  '# Chapter Two · The Tally\n\nShe wrote the tide down twice, once for the ledger and once for herself.',
];

/** The review story's chapters, before the draft of its fourth. */
const REVIEW_CHAPTERS = [
  '# Chapter One · The Green Light\n\nEwan saw the green light from the cliff path and knew the smugglers were back.',
  '# Chapter Two · Two Men\n\nTwo men took him at the foot of the tower and tied his hands behind him with tarred cord.',
  '# Chapter Three · The Last Oil\n\nHe emptied the last of the oil can into the reservoir and set the empty can on the shelf.',
];

/**
 * What seed() made, also written as SEED_FILE next to the database for pages of the e2e build that need the ids:
 * the full story, the empty story, the full story's archived thread, the generation of its third chapter, the mock
 * connection, and the review story with its finished draft.
 */
export type SeedIds = SeedIdsShape;

/** File name of the seeded ids, in the scratch database's directory (read by the /dev/kit demo page). */
export const SEED_FILE = 'seed.json';

/**
 * Turns a synthetic draft into the story's next chapter through the engine's Accept, as if the co-author had written
 * it: the thread it was written in is archived.
 * @param db open database
 * @param storyId story id
 * @param text the chapter text
 * @returns the id of the archived thread and of the generation that wrote the draft
 */
function acceptChapter(db: ReturnType<typeof openDb>, storyId: number, text: string): { threadId: number; generationId: number } {
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'Bring the tide in.');
  db.query('UPDATE drafts SET generated_text = ?, model = ? WHERE id = ?').run(text, 'mock-large', draft.id);
  const generation = db
    .query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, finished_at) VALUES ('draft', ?, ?, 'done', ?, datetime('now'))")
    .run(thread.id, draft.id, JSON.stringify(SEEDED_REQUEST));
  accept(db, draft.id, undefined);
  return { threadId: thread.id, generationId: Number(generation.lastInsertRowid) };
}

/**
 * Adds the review story: three imported chapters, on the global writer settings (the mock connection), and in its
 * active thread a finished draft of chapter four holding REVIEW_DRAFT (the text the mock editor's findings point at).
 * @param db open database
 * @returns the story id and the draft id
 */
function addReviewStory(db: ReturnType<typeof openDb>): { reviewStoryId: number; reviewDraftId: number } {
  const reviewStoryId = stories.create(db, LOCAL_OWNER_ID, { title: REVIEW_STORY_TITLE, newCharacters: ['Ewan Hale'] });
  for (const body of REVIEW_CHAPTERS) chapters.add(db, reviewStoryId, body, 'imported');
  const thread = threads.active(db, reviewStoryId);
  const draft = drafts.create(db, thread.id, 'The smugglers wait for the light to fail.');
  db.query('UPDATE drafts SET generated_text = ?, model = ? WHERE id = ?').run(REVIEW_DRAFT, 'mock-large', draft.id);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, finished_at) VALUES ('draft', ?, ?, 'done', ?, datetime('now'))").run(
    thread.id,
    draft.id,
    JSON.stringify({ model: 'mock-large', messages: [{ role: 'user', content: 'Write the next chapter.' }], stream: true }),
  );
  return { reviewStoryId, reviewDraftId: draft.id };
}

/**
 * Adds the notes suggestions story: two chapters and notes in the caps-heading shape, on the global writer settings
 * (the mock connection), cast with the library's Mara Quill (the full story's).
 * @param db open database
 * @param maraId the library character Mara Quill
 * @returns its story id
 */
function addNotesStory(db: ReturnType<typeof openDb>, maraId: number): number {
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: NOTES_STORY_TITLE, cast: [maraId] });
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: NOTES_SHAPE });
  for (const body of NOTES_CHAPTERS) chapters.add(db, storyId, body, 'imported');
  return storyId;
}

/**
 * Fills a fresh database with synthetic fixtures: a mock connection, the global writer settings on it (model
 * mock-large, context length 32000), a story with three chapters, a second empty story whose own writer settings have
 * no connection, model or context length (cast: Unnamed), the review story (see addReviewStory) and the notes story (see
 * addNotesStory, which shares the full story's Mara Quill: names are unique in a library). Chapters One and Two are
 * imported; Chapter Three was accepted from a draft, so the story has one archived thread (and a fresh active one, with no draft). The global editor is the mock connection with SEEDED_EDITOR's model. The ids are also written to
 * SEED_FILE next to the database.
 * @param dbPath path of the scratch database to create
 * @returns the seeded ids (see SeedIds)
 */
export function seed(dbPath: string): SeedIds {
  const db = openDb(dbPath);
  try {
    const connectionId = connections.save(db, { name: 'Mock', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1` });
    writerSettings.update(db, writerSettings.global(db).id, { connection_id: connectionId, model: 'mock-large', context_length: 32000 });
    const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse Ledger', newCharacters: ['Mara Quill'] });
    const maraId = cast.list(db, storyId)[0]!.characterId;
    stories.update(db, LOCAL_OWNER_ID, storyId, {
      notes: STORY_NOTES,
      idea_pad: IDEA_PAD,
    });
    for (const body of CHAPTERS.slice(0, 2)) chapters.add(db, storyId, body, 'imported');
    const { threadId: archivedThreadId, generationId } = acceptChapter(db, storyId, CHAPTERS[2]!);
    const clearedGenerationId = Number(
      db
        .query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, finished_at) VALUES ('draft', ?, 999999, 'done', ?, datetime('now'))")
        .run(archivedThreadId, JSON.stringify({ cleared: true, max_tokens: 4000 })).lastInsertRowid,
    );
    const emptyStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Empty Shelf', newCharacters: ['Unnamed'] });
    // the empty story keeps having no model: it overrides the global writer settings with none
    writerSettings.setOverride(db, emptyStoryId, true);
    writerSettings.update(db, writerSettings.override(db, emptyStoryId)!.id, { connection_id: null, model: null, context_length: null });
    const review = addReviewStory(db);
    const notesStoryId = addNotesStory(db, maraId);
    editorSettings.update(db, editorSettings.global(db).id, { connection_id: connectionId, model: SEEDED_EDITOR.model, context_length: SEEDED_EDITOR.contextLength });
    const ids: SeedIds = { storyId, emptyStoryId, notesStoryId, archivedThreadId, generationId, clearedGenerationId, connectionId, ...review };
    writeFileSync(join(dirname(dbPath), SEED_FILE), JSON.stringify(ids));
    return ids;
  } finally {
    db.close();
  }
}

/** The cast suggestions story's ids: what addCastStory() made. */
export type CastStoryIds = { castStoryId: number; maraId: number; ivoId: number };

/**
 * Adds the cast suggestions story (CAST_STORY_TITLE): the seeded Mara Quill (so she is in two other stories too) and a
 * new Ivo Brand, both with CAST_TEXTS, and CAST_CHAPTERS, on the global settings (the mock connection). Run after seed()
 * on the same database.
 * @param dbPath path of the seeded scratch database
 * @returns the ids of the story and its two members
 */
export function addCastStory(dbPath: string): CastStoryIds {
  const db = openDb(dbPath);
  try {
    const mara = characters.list(db, LOCAL_OWNER_ID).find((c) => c.name === 'Mara Quill');
    if (!mara) throw new Error('addCastStory runs after seed(): Mara Quill is missing');
    const castStoryId = stories.create(db, LOCAL_OWNER_ID, { title: CAST_STORY_TITLE, cast: [mara.id], newCharacters: ['Ivo Brand'] });
    const ivoId = cast.list(db, castStoryId).find((m) => m.name === 'Ivo Brand')!.characterId;
    for (const [id, t] of [
      [mara.id, CAST_TEXTS.mara],
      [ivoId, CAST_TEXTS.ivo],
    ] as const) {
      characters.update(db, id, { personality: t.personality, looks: t.looks, voice: t.voice });
      cast.setLayer(db, castStoryId, id, t.story);
    }
    for (const body of CAST_CHAPTERS) chapters.add(db, castStoryId, body, 'imported');
    return { castStoryId, maraId: mara.id, ivoId };
  } finally {
    db.close();
  }
}

/** One paragraph of the long synthetic chapter (about 300 characters). */
const LONG_PARAGRAPH =
  'The tide came over the causeway stones in long grey folds, and Mara wrote each one down in the ledger: the hour, the height, the colour of the water against the lamp. She did not know whom the numbers were for any more. The keeper had kept them, so she kept them too, and the lamp turned above her.';

/** The parity suite's extra story: what addLongStory() made. */
export type LongStoryIds = { longStoryId: number; longChapterId: number };

/**
 * Adds a story whose only chapter is a synthetic text of more than 20 000 characters (a heading, a few Markdown
 * marks to copy, then plain paragraphs), on the global writer settings, for the parity checks of the long-text
 * screens, cast with the seeded Mara Quill. Run after seed() on the same database.
 * @param dbPath path of the seeded scratch database
 * @returns the ids of the story and its chapter
 */
export function addLongStory(dbPath: string): LongStoryIds {
  const db = openDb(dbPath);
  try {
    const mara = characters.list(db, LOCAL_OWNER_ID).find((c) => c.name === 'Mara Quill');
    const longStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Long Watch', ...(mara ? { cast: [mara.id] } : { newCharacters: ['Mara Quill'] }) });
    const opening = '# The Long Watch\n\nShe wrote **every tide** down, and *every lamp*:\n\n- the hour\n- the height\n\n';
    const paragraphs: string[] = [];
    for (let i = 1; opening.length + paragraphs.join('\n\n').length < 20_500; i++) paragraphs.push(`Watch ${i}: ${LONG_PARAGRAPH}`);
    const longChapterId = chapters.add(db, longStoryId, opening + paragraphs.join('\n\n'), 'imported').id;
    return { longStoryId, longChapterId };
  } finally {
    db.close();
  }
}

/** What seedStoriesPage made. */
export type StoriesPageIds = { stripedId: number; plainTwinId: number; longId: number };

/**
 * Fills a fresh database with the stories the Stories page layout tests read, all synthetic: "Two Faces" (two portraits),
 * "One Plain" (one character without a portrait), "Seven Hands" (a cast of seven, no portraits), "Nobody" (no cast),
 * and "Striped" and "Plain Twin" (the same cast of one with a portrait; the test gives Striped its picture), and one with a
 * very long title and long names, for the contrast tests.
 * @param dbPath path of the scratch database to create
 * @returns the ids of Striped, Plain Twin and the long story
 */
export function seedStoriesPage(dbPath: string): StoriesPageIds {
  const db = openDb(dbPath);
  try {
    const face = (name: string, portrait: boolean): number => {
      const id = characters.create(db, LOCAL_OWNER_ID, { name });
      if (portrait) setPicture(db, LOCAL_OWNER_ID, id, { mime: 'image/png', bytes: stripedPng(40, 40, 4) });
      return id;
    };
    const ada = face('Ada Vale', true);
    const ben = face('Ben Rook', true);
    const petra = face('Petra Moon', false);
    const seven = ['Iris Cole', 'Jon Pike', 'Kara Dunn', 'Leo March', 'Mina Frost', 'Nils Hart', 'Orla Beck'].map((n) => face(n, false));
    stories.create(db, LOCAL_OWNER_ID, { title: 'Two Faces', cast: [ada, ben] });
    stories.create(db, LOCAL_OWNER_ID, { title: 'One Plain', cast: [petra] });
    stories.create(db, LOCAL_OWNER_ID, { title: 'Seven Hands', cast: seven });
    stories.create(db, LOCAL_OWNER_ID, { title: 'Nobody' });
    const stripedId = stories.create(db, LOCAL_OWNER_ID, { title: 'Striped', cast: [ada] });
    const plainTwinId = stories.create(db, LOCAL_OWNER_ID, { title: 'Plain Twin', cast: [ada] });
    const longCast = ['Bartholomew Featherstonehaugh-Smythe', 'Wilhelmina Oglethorpe-Cavendish', 'Konstantinos Papadopoulos-Ngata'].map((n) => face(n, false));
    const longId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Extraordinarily Long and Winding Chronicle of the Lighthouse Keeper and the Tide', cast: longCast });
    return { stripedId, plainTwinId, longId };
  } finally {
    db.close();
  }
}

/** The chapter summaries story's ids: what addSummaryStory() made. */
export type SummaryStoryIds = { summaryStoryId: number; chapterIds: number[] };

/**
 * Adds the chapter summaries story ("The Seven Tides"): the seeded Mara Quill and seven short chapters ("# Tide n"), on
 * the global settings (the mock connection). Run after seed() on the same database.
 * @param dbPath path of the seeded scratch database
 * @returns the ids of the story and its chapters, in story order
 */
export function addSummaryStory(dbPath: string): SummaryStoryIds {
  const db = openDb(dbPath);
  try {
    const mara = characters.list(db, LOCAL_OWNER_ID).find((c) => c.name === 'Mara Quill');
    if (!mara) throw new Error('addSummaryStory runs after seed(): Mara Quill is missing');
    const summaryStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Seven Tides', cast: [mara.id] });
    const chapterIds = Array.from({ length: 7 }, (_, i) => chapters.add(db, summaryStoryId, `# Tide ${i + 1}\n\nMara counted tide ${i + 1} from the gallery rail and wrote it in the ledger.`, 'imported').id);
    return { summaryStoryId, chapterIds };
  } finally {
    db.close();
  }
}

/** The story map stories' ids: what addMapStory() made. */
export type MapStoryIds = {
  mapStoryId: number;
  mapChapterIds: number[];
  mapFailStoryId: number;
  mapFailChapterIds: number[];
  mapSlowStoryId: number;
  mapSlowChapterIds: number[];
};

/**
 * Adds the story map stories: four chapters to draw and theme ("The Salt Road"), a two-chapter story whose second
 * chapter garbles the map answer ("The Garbled Road"), and a three-chapter story whose second chapter answers slowly
 * ("The Slow Road"); all on the global settings (the mock connection). Run after seed() on the same database.
 * @param dbPath path of the seeded scratch database
 * @returns the ids of the stories and their chapters, in story order
 */
export function addMapStory(dbPath: string): MapStoryIds {
  const db = openDb(dbPath);
  try {
    const mapStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Salt Road' });
    const mapChapterIds = Array.from({ length: 4 }, (_, i) => chapters.add(db, mapStoryId, `# Chapter ${i + 1}\n\nChapter ${i + 1} of the salt road.`, 'imported').id);
    const mapFailStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Garbled Road' });
    const mapFailChapterIds = [chapters.add(db, mapFailStoryId, '# Chapter 1\n\nThe first chapter is clear.', 'imported').id, chapters.add(db, mapFailStoryId, '# Chapter 2\n\n[garblemap] The second chapter garbles.', 'imported').id];
    const mapSlowStoryId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Slow Road' });
    const mapSlowChapterIds = [
      chapters.add(db, mapSlowStoryId, '# Chapter 1\n\nThe first chapter comes quickly.', 'imported').id,
      chapters.add(db, mapSlowStoryId, '# Chapter 2\n\n[slowmap] The second chapter waits.', 'imported').id,
      chapters.add(db, mapSlowStoryId, '# Chapter 3\n\nThe third chapter is never reached.', 'imported').id,
    ];
    return { mapStoryId, mapChapterIds, mapFailStoryId, mapFailChapterIds, mapSlowStoryId, mapSlowChapterIds };
  } finally {
    db.close();
  }
}

import { Database } from 'bun:sqlite';
import { existsSync, linkSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

/** Owner of every story in the single-user local app. */
export const LOCAL_OWNER_ID = 1;

/**
 * Default brainstorm instruction for new stories (sent just before the user's message in brainstorm requests).
 * `stories.create` writes it explicitly; the column default stays what migration 2 set (BRAINSTORM_TEMPLATE_V2).
 */
export const DEFAULT_BRAINSTORM_TEMPLATE =
  "This is a planning conversation between chapters, not a chapter. Answer as the story's co-author: discuss, propose options and ideas, critique. Reply as a plan, in short paragraphs or points: what happens, why, and what could go differently. Do not write the chapter, a scene, narration or dialogue, however detailed the message is: a detailed message is material for the plan, not a request to write it out. The chapter is written later, from a guide. Only when a sample of prose is asked for in so many words, give a few lines of it.";

/** The default brainstorm instruction of slices 2 to 14 (frozen: migration 15 replaces it where a story still has it unchanged). */
export const BRAINSTORM_TEMPLATE_V10 =
  "This is a planning conversation between chapters, not a chapter. Answer as the story's co-author: discuss, propose options and ideas, critique. Do not write the next chapter or any prose scene unless explicitly asked.";

/** The brainstorm instruction migration 15 gives the stories that still had an unchanged earlier default (frozen). */
export const BRAINSTORM_TEMPLATE_V15 =
  "This is a planning conversation between chapters, not a chapter. Answer as the story's co-author: discuss, propose options and ideas, critique. Reply as a plan, in short paragraphs or points: what happens, why, and what could go differently. Do not write the chapter, a scene, narration or dialogue, however detailed the message is: a detailed message is material for the plan, not a request to write it out. The chapter is written later, from a guide. Only when a sample of prose is asked for in so many words, give a few lines of it.";

/** The brainstorm instruction as migration 2 shipped it (frozen: the column default; stories made before slice 2 keep it). */
export const BRAINSTORM_TEMPLATE_V2 =
  "This is a planning conversation between chapters, not a chapter. Answer as {{char}}'s co-author: discuss, propose options and ideas, critique. Do not write the next chapter or any prose scene unless explicitly asked.";

/** Default per-story name for {{user}}. */
export const DEFAULT_USER_NAME = 'the author';

/** The writer prompt a fresh install starts with (spec §8.6; the live default is kept equal by a test). */
export const DEFAULT_WRITER_PROMPT =
  "You are a novelist writing a story together with its author, chapter by chapter. Write vivid, concrete prose in the voice and tense the story has established. Keep to what the story notes and the earlier chapters establish, and follow the author's guide for each chapter.";

const sqlString = (s: string): string => "'" + s.replaceAll("'", "''") + "'";

/** The default editor prompt as migration 5 shipped it (frozen: migration 6 looks for it). */
const EDITOR_PROMPT_V5 =
  "You are the story's editor: a careful, restrained reader working with the author. You read closely and remember what the text has already established. You report real problems, not matters of taste, and you never rewrite more than is needed. When something could be deliberate, you say so briefly instead of insisting.";
/** The default editor prompt from migration 6 on (frozen here; review/prompts.ts holds the live default, kept equal by a test). */
const EDITOR_PROMPT_V6 =
  "You are the story's editor: a careful reader working with the author. You read closely and remember what the text has already established. You report inconsistencies, not matters of taste, and you never rewrite more than is needed. When you are unsure, or something could be deliberate, you still report it and say so briefly: the author decides.";

/**
 * One migration: its SQL, or its SQL with `foreignKeysOff` for a migration that rebuilds a table other tables refer to
 * (https://www.sqlite.org/lang_altertable.html section 7): `migrate` then turns foreign keys off around its
 * transaction and runs `PRAGMA foreign_key_check` before committing.
 */
export type Migration = string | { sql: string; foreignKeysOff: true };

/** Ordered migrations; index + 1 is the PRAGMA user_version after applying. */
export const MIGRATIONS: Migration[] = [`
CREATE TABLE connections (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, base_url TEXT NOT NULL,
  api_key TEXT, api_key_env TEXT, timeout_ms INTEGER NOT NULL DEFAULT 120000,
  extra_headers TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE characters (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL, model TEXT,
  temperature REAL NOT NULL DEFAULT 0.8, max_tokens INTEGER NOT NULL DEFAULT 24000,
  reasoning_effort TEXT NOT NULL DEFAULT 'medium' CHECK (reasoning_effort IN ('off','low','medium','high')),
  context_length INTEGER);
CREATE TABLE stories (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, kicker TEXT NOT NULL DEFAULT '',
  byline TEXT NOT NULL DEFAULT '', lede TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', idea_pad TEXT NOT NULL DEFAULT '',
  generate_template TEXT NOT NULL,
  character_id INTEGER NOT NULL REFERENCES characters(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE chapters (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('imported','generated')), deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE chapter_revisions (
  id INTEGER PRIMARY KEY, chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create','edit','delete','restore')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE threads (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  guide TEXT NOT NULL DEFAULT '', selected_draft_id INTEGER,
  chapter_id INTEGER REFERENCES chapters(id), archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE UNIQUE INDEX one_active_thread ON threads(story_id) WHERE archived_at IS NULL;
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, generated_text TEXT NOT NULL DEFAULT '', edited_text TEXT,
  reasoning TEXT NOT NULL DEFAULT '', guide_snapshot TEXT NOT NULL, model TEXT, usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (thread_id, version));
CREATE TABLE generations (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft')),
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL,          -- messages.id or drafts.id
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,          -- the exact request body sent
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT);
`, `
ALTER TABLE stories ADD COLUMN brainstorm_template TEXT NOT NULL DEFAULT ${sqlString(BRAINSTORM_TEMPLATE_V2)};
ALTER TABLE stories ADD COLUMN user_name TEXT NOT NULL DEFAULT ${sqlString(DEFAULT_USER_NAME)};
`, `
ALTER TABLE threads ADD COLUMN question TEXT NOT NULL DEFAULT '';
`, `
ALTER TABLE stories ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 1;
`, `
ALTER TABLE threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'next' CHECK (kind IN ('next','rework'));
DROP INDEX one_active_thread;
CREATE UNIQUE INDEX one_active_thread ON threads(story_id) WHERE archived_at IS NULL AND kind = 'next';
CREATE UNIQUE INDEX one_rework_per_chapter ON threads(chapter_id) WHERE archived_at IS NULL AND kind = 'rework';
CREATE TABLE draft_steps (
  id INTEGER PRIMARY KEY, draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, origin_seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('generated','seeded','edit','patch','rewrite','back')),
  text TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', rev INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (draft_id, seq));
CREATE TABLE checks (
  id INTEGER PRIMARY KEY, draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL, reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
  model TEXT, usage_json TEXT, outcome TEXT CHECK (outcome IN ('ok','unreadable','cut')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  check_id INTEGER REFERENCES checks(id) ON DELETE SET NULL, seq INTEGER NOT NULL,
  paragraph INTEGER NOT NULL, quote TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('physical_state','count','voice','continuity','other')),
  title TEXT NOT NULL, explanation TEXT NOT NULL, patch TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','kept','fixed')), fixed_step_id INTEGER);
CREATE TABLE rewrites (
  id INTEGER PRIMARY KEY, draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL, from_par INTEGER NOT NULL, to_par INTEGER NOT NULL, original TEXT NOT NULL,
  instruction TEXT NOT NULL, finding_id INTEGER, text TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
  model TEXT, usage_json TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','used','discarded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE model_settings (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('editor')),
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,          -- NULL = the global set
  connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL, model TEXT,
  temperature REAL NOT NULL DEFAULT 0.2, max_tokens INTEGER NOT NULL DEFAULT 8000,
  reasoning_effort TEXT NOT NULL DEFAULT 'medium' CHECK (reasoning_effort IN ('off','low','medium','high')),
  context_length INTEGER, prompt TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX model_settings_story ON model_settings(role, story_id) WHERE story_id IS NOT NULL;
CREATE UNIQUE INDEX model_settings_global ON model_settings(role) WHERE story_id IS NULL;
CREATE TABLE generations_new (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite')),
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL,          -- messages.id, drafts.id, checks.id or rewrites.id
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,          -- the exact request body sent
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT);
INSERT INTO generations_new (id, kind, thread_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_new RENAME TO generations;
`, `
ALTER TABLE findings ADD COLUMN confidence TEXT NOT NULL DEFAULT 'sure' CHECK (confidence IN ('sure','possible'));
-- the first default editor prompt told the editor to hold back; rows still holding it word for word get the new default
UPDATE model_settings SET prompt = ${sqlString(EDITOR_PROMPT_V6)} WHERE prompt = ${sqlString(EDITOR_PROMPT_V5)};
`, `
CREATE TABLE notes_snapshots (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  notes TEXT NOT NULL, reason TEXT NOT NULL CHECK (reason IN ('suggestions','restore')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE notes_runs (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('chapter','distill')), chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  outcome TEXT CHECK (outcome IN ('ok','unreadable','cut')),
  snapshot_id INTEGER REFERENCES notes_snapshots(id) ON DELETE SET NULL,  -- the notes before this run's first apply
  notes_after TEXT,                                                       -- the notes after this run's latest apply
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE notes_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES notes_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, op TEXT NOT NULL CHECK (op IN ('add','replace','remove')),
  section TEXT NOT NULL DEFAULT '', old_line TEXT NOT NULL DEFAULT '', new_line TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','skipped')));
CREATE TABLE generations_v7 (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL,          -- messages.id, drafts.id, checks.id, rewrites.id or notes_runs.id
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,          -- the exact request body sent
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NULL) <> (story_id IS NULL)));
INSERT INTO generations_v7 (id, kind, thread_id, story_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, NULL, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v7 RENAME TO generations;
`, `
ALTER TABLE connections ADD COLUMN test_status TEXT CHECK (test_status IN ('works','failing'));
ALTER TABLE connections ADD COLUMN tested_at TEXT;
ALTER TABLE connections ADD COLUMN model_count INTEGER;
ALTER TABLE connections ADD COLUMN test_error TEXT;
`, `
ALTER TABLE characters RENAME COLUMN description TO personality;
ALTER TABLE characters ADD COLUMN voice TEXT NOT NULL DEFAULT '';
ALTER TABLE characters ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE characters ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE characters ADD COLUMN picture_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE character_pictures (
  character_id INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')), bytes BLOB NOT NULL);
CREATE TABLE story_characters (
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, layer TEXT NOT NULL DEFAULT '', PRIMARY KEY (story_id, character_id));
ALTER TABLE stories ADD COLUMN pov_character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;

CREATE TABLE model_settings_v9 (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('editor','writer')),
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL, model TEXT,
  temperature REAL NOT NULL DEFAULT 0.2, max_tokens INTEGER NOT NULL DEFAULT 8000,
  reasoning_effort TEXT NOT NULL DEFAULT 'medium' CHECK (reasoning_effort IN ('off','low','medium','high')),
  context_length INTEGER, prompt TEXT NOT NULL DEFAULT '');
INSERT INTO model_settings_v9 (id, role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt)
  SELECT id, role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt FROM model_settings;
DROP TABLE model_settings;
ALTER TABLE model_settings_v9 RENAME TO model_settings;
CREATE UNIQUE INDEX model_settings_story ON model_settings(role, story_id) WHERE story_id IS NOT NULL;
CREATE UNIQUE INDEX model_settings_global ON model_settings(role) WHERE story_id IS NULL;

-- the library owner comes from the story that uses the character (lowest id), else the local user
UPDATE characters SET owner_id = COALESCE(
  (SELECT s.owner_id FROM stories s WHERE s.character_id = characters.id ORDER BY s.id LIMIT 1), 1);

INSERT INTO story_characters (story_id, character_id, position, layer)
  SELECT id, character_id, 1, '' FROM stories;

INSERT INTO model_settings (role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt)
  SELECT 'writer', s.id, c.connection_id, c.model, c.temperature, c.max_tokens, c.reasoning_effort, c.context_length, c.system_prompt
  FROM stories s JOIN characters c ON c.id = s.character_id;

-- the global writer copies the most recently worked-on story's writer row
INSERT INTO model_settings (role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt)
  SELECT 'writer', NULL, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt
  FROM model_settings
  WHERE role = 'writer' AND story_id = (SELECT id FROM stories ORDER BY updated_at DESC, id DESC LIMIT 1);
`, {
  foreignKeysOff: true,
  sql: `
-- stories without the legacy character_id; every other column, default and constraint as it was (column order kept)
CREATE TABLE stories_v10 (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, kicker TEXT NOT NULL DEFAULT '',
  byline TEXT NOT NULL DEFAULT '', lede TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', idea_pad TEXT NOT NULL DEFAULT '',
  generate_template TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  brainstorm_template TEXT NOT NULL DEFAULT ${sqlString(BRAINSTORM_TEMPLATE_V2)},
  user_name TEXT NOT NULL DEFAULT 'the author',
  owner_id INTEGER NOT NULL DEFAULT 1,
  pov_character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL);
INSERT INTO stories_v10 (id, title, kicker, byline, lede, notes, idea_pad, generate_template, created_at, updated_at, brainstorm_template, user_name, owner_id, pov_character_id)
  SELECT id, title, kicker, byline, lede, notes, idea_pad, generate_template, created_at, updated_at, brainstorm_template, user_name, owner_id, pov_character_id FROM stories;
DROP TABLE stories;
ALTER TABLE stories_v10 RENAME TO stories;

-- the hidden placeholders (name '') only filled the legacy column; one in a cast or a point of view is kept
DELETE FROM character_pictures WHERE character_id IN (
  SELECT id FROM characters WHERE name = ''
    AND id NOT IN (SELECT character_id FROM story_characters)
    AND id NOT IN (SELECT pov_character_id FROM stories WHERE pov_character_id IS NOT NULL));
DELETE FROM characters WHERE name = ''
  AND id NOT IN (SELECT character_id FROM story_characters)
  AND id NOT IN (SELECT pov_character_id FROM stories WHERE pov_character_id IS NOT NULL);

-- characters: the library fields only (the model settings moved to the writer rows in migration 9)
CREATE TABLE characters_v10 (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL DEFAULT 1, name TEXT NOT NULL,
  personality TEXT NOT NULL DEFAULT '', voice TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
  picture_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
INSERT INTO characters_v10 (id, owner_id, name, personality, voice, tags, picture_version)
  SELECT id, owner_id, name, personality, voice, tags, picture_version FROM characters;
DROP TABLE characters;
ALTER TABLE characters_v10 RENAME TO characters;
`,
}, `
ALTER TABLE threads ADD COLUMN pov_mode TEXT NOT NULL DEFAULT 'story' CHECK (pov_mode IN ('story','narrator','character'));
ALTER TABLE threads ADD COLUMN pov_character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;
ALTER TABLE chapters ADD COLUMN pov_character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;  -- NULL = narrator; fixed
UPDATE chapters SET pov_character_id = (SELECT pov_character_id FROM stories WHERE stories.id = chapters.story_id);
UPDATE threads SET pov_mode = CASE WHEN (SELECT pov_character_id FROM chapters WHERE chapters.id = threads.chapter_id) IS NULL THEN 'narrator' ELSE 'character' END,
  pov_character_id = (SELECT pov_character_id FROM chapters WHERE chapters.id = threads.chapter_id)
  WHERE kind = 'rework';
`, `
ALTER TABLE characters ADD COLUMN looks TEXT NOT NULL DEFAULT '';
`, `
CREATE TABLE character_drafts (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL,
  character_id INTEGER REFERENCES characters(id) ON DELETE CASCADE,
  description TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
  model TEXT, usage_json TEXT, outcome TEXT CHECK (outcome IN ('ok','unreadable')),
  proposal_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE generations_v13 (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,          -- messages.id, drafts.id, checks.id, rewrites.id, notes_runs.id or character_drafts.id
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,          -- the exact request body sent
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v13 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, NULL, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v13 RENAME TO generations;
`, `
CREATE TABLE picture_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL,
  model TEXT,
  size TEXT NOT NULL DEFAULT '1024x1024' CHECK (size IN ('1024x1024','1024x1536','1536x1024')),
  style TEXT NOT NULL);
CREATE TABLE picture_drafts (
  id INTEGER PRIMARY KEY,
  character_id INTEGER NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  mime TEXT,
  bytes BLOB,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
`, `
-- The earlier default let a detailed brainstorm message be answered with the whole chapter. Stories whose instruction
-- is still an unchanged earlier default get the firmer one; an instruction the author edited is left alone.
UPDATE stories SET brainstorm_template = ${sqlString(BRAINSTORM_TEMPLATE_V15)}
  WHERE brainstorm_template IN (${sqlString(BRAINSTORM_TEMPLATE_V2)}, ${sqlString(BRAINSTORM_TEMPLATE_V10)});
`, {
  foreignKeysOff: true,
  sql: `
ALTER TABLE stories ADD COLUMN premise TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN plan_lean TEXT NOT NULL DEFAULT '';

CREATE TABLE plan_chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  beats TEXT NOT NULL DEFAULT '',
  chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX plan_chapters_story_position ON plan_chapters(story_id, position);

CREATE TABLE plan_runs (
  id INTEGER PRIMARY KEY,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('next','ending')),
  lean TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL,
  reply TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  model TEXT,
  usage_json TEXT,
  outcome TEXT CHECK (outcome IN ('ok','unreadable','cut')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE plan_directions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('next','ending')),
  lean TEXT NOT NULL,
  count INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  pitch TEXT NOT NULL,
  chapters_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX plan_directions_story ON plan_directions(story_id, run_id, seq);

ALTER TABLE threads ADD COLUMN plan_chapter_id INTEGER REFERENCES plan_chapters(id) ON DELETE SET NULL;

CREATE TABLE generations_v16 (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture','plan')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v16 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v16 RENAME TO generations;
`},
  "ALTER TABLE plan_directions ADD COLUMN used_json TEXT NOT NULL DEFAULT '[]';",
  `
CREATE TABLE story_pictures (
  story_id INTEGER PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  bytes BLOB NOT NULL,
  version INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 50 CHECK (position BETWEEN 0 AND 100));
`,
  `
CREATE TABLE story_picture_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL UNIQUE REFERENCES stories(id) ON DELETE CASCADE,
  angle TEXT NOT NULL,
  reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  prompt TEXT,
  error TEXT,
  mime TEXT,
  bytes BLOB,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
ALTER TABLE picture_settings ADD COLUMN scene_style TEXT NOT NULL DEFAULT '';
CREATE TABLE generations_v19 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture','plan','scene','story_picture')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v19 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v19 RENAME TO generations;
`,
  // 20: stories still on the old default generate instruction (which asked for a "# Chapter N · <title>" heading) get
  // the new default, which asks for the title alone; an instruction the author changed is left as it is
  `UPDATE stories SET generate_template = 'Write Chapter {n} of the story, following the guide below. Begin with a heading in the form "# <title>": the title only, without a chapter number.' || char(10) || '' || char(10) || 'GUIDE:' || char(10) || '{guide}'
  WHERE generate_template = 'Write Chapter {n} of the story, following the guide below. Begin with a heading in the form "# Chapter {n} · <title>".' || char(10) || '' || char(10) || 'GUIDE:' || char(10) || '{guide}';`,
  // 21: the editor's cast suggestions: the `cast` generation kind (generations rebuilt as in 19, ids still never reused),
  // a run per ask, its suggestions, and a snapshot of one character's four texts before a run's first apply to her
  `
CREATE TABLE generations_v21 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture','plan','scene','story_picture','cast')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v21 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v21 RENAME TO generations;
CREATE TABLE cast_snapshots (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  personality TEXT NOT NULL, looks TEXT NOT NULL, voice TEXT NOT NULL, layer TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('suggestions','restore')),
  texts_after TEXT,                                                       -- JSON of her four texts as the latest apply (or the restore) left them
  drifted INTEGER NOT NULL DEFAULT 0,                                     -- 1 once a later apply found her texts changed since texts_after
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cast_runs (
  id INTEGER PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('chapter','distill')), chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  read_to INTEGER NOT NULL,                                               -- the highest chapter number this run read
  reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  outcome TEXT CHECK (outcome IN ('ok','unreadable','cut')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cast_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES cast_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN ('personality','looks','voice','story')),
  op TEXT NOT NULL CHECK (op IN ('add','replace','remove')),
  old_text TEXT NOT NULL DEFAULT '', new_text TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
  chapter INTEGER,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','skipped','applied')),
  snapshot_id INTEGER REFERENCES cast_snapshots(id) ON DELETE SET NULL);       -- her texts before this run's first apply to her
`,
  // 22: a cast run that reads every chapter may read them in parts (a story longer than the editor's context):
  // read_from is the first chapter number of the part it reads now (or read last), read_to its last
  `ALTER TABLE cast_runs ADD COLUMN read_from INTEGER NOT NULL DEFAULT 1;`,
  // 23: a cast run also proposes the people of the chapters who are not in the cast, each with a drafted sheet;
  // character_id is the character an Add created or added
  `CREATE TABLE cast_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES cast_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, name TEXT NOT NULL,
  personality TEXT NOT NULL DEFAULT '', looks TEXT NOT NULL DEFAULT '', voice TEXT NOT NULL DEFAULT '', story TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '', chapter INTEGER,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','skipped','added')),
  character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL);
CREATE INDEX cast_people_run ON cast_people(run_id);`,
  // 24: a character's gallery: many pictures, shrunk in the browser (the view picture and a thumb), one of them marked
  // as the portrait; each existing portrait is copied in as that character's first picture, marked, with no thumb
  `
CREATE TABLE character_gallery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  bytes BLOB NOT NULL,
  thumb BLOB,
  is_portrait INTEGER NOT NULL DEFAULT 0 CHECK (is_portrait IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX character_gallery_character ON character_gallery(character_id);
INSERT INTO character_gallery (character_id, mime, bytes, is_portrait)
  SELECT character_id, mime, bytes, 1 FROM character_pictures ORDER BY character_id;
`,
  // 25: chapter summaries: a chapter's summary and the fingerprint of the text it was written from, the story's switch
  // and how many chapters stay in full, the `summary` generation kind (generations rebuilt as in 21, ids still never
  // reused) and a run per summary the editor writes
  `
ALTER TABLE chapters ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN summary_of TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN summarize_older INTEGER NOT NULL DEFAULT 0 CHECK (summarize_older IN (0,1));
ALTER TABLE stories ADD COLUMN full_chapters INTEGER NOT NULL DEFAULT 5;
CREATE TABLE generations_v25 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture','plan','scene','story_picture','cast','summary')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v25 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v25 RENAME TO generations;
CREATE TABLE summary_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  body_of TEXT NOT NULL,                                                  -- the fingerprint of the chapter text that was sent
  chain INTEGER NOT NULL DEFAULT 0 CHECK (chain IN (0,1)),                -- 1: started by a catch-up, so its end starts the next chapter
  reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX summary_runs_chapter ON summary_runs(chapter_id);
`,
  // 26: a story's banned phrases, one per line as typed (see #lib/text/banned)
  `
ALTER TABLE stories ADD COLUMN banned_phrases TEXT NOT NULL DEFAULT '';
`,
  // 27: the story map: facts and their fingerprint per chapter, themes and their fingerprint per story, the `map`
  // generation kind (generations rebuilt as in 25, ids still never reused) and a run per chapter or themes ask
  `
ALTER TABLE chapters ADD COLUMN map_facts TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN map_of TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN map_themes TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN map_themes_of TEXT NOT NULL DEFAULT '';
CREATE TABLE generations_v27 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('brainstorm','draft','check','rewrite','notes','sheet','picture','plan','scene','story_picture','cast','summary','map')),
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  owner_id INTEGER,
  target_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','streaming','done','error','aborted')),
  request_json TEXT NOT NULL,
  error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  CHECK ((thread_id IS NOT NULL) + (story_id IS NOT NULL) + (owner_id IS NOT NULL) = 1));
INSERT INTO generations_v27 (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at)
  SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations;
DROP TABLE generations;
ALTER TABLE generations_v27 RENAME TO generations;
CREATE TABLE map_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  chapter_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,            -- null: a themes run
  body_of TEXT NOT NULL,                                                  -- the fingerprint of what was sent (a chapter's text, or the themes' chapters)
  stored INTEGER NOT NULL DEFAULT 0 CHECK (stored IN (0,1)),
  reply TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', model TEXT, usage_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX map_runs_story ON map_runs(story_id);
`,
  // 28: the story map's Circle: who stands around the central character and what they are to them (JSON), the
  // fingerprint of what it was judged from, and which story-level part a map run without a chapter is ('' themes,
  // 'people' the Circle)
  `
ALTER TABLE stories ADD COLUMN map_people TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN map_people_of TEXT NOT NULL DEFAULT '';
ALTER TABLE map_runs ADD COLUMN part TEXT NOT NULL DEFAULT '' CHECK (part IN ('','people'));
`,
];

/**
 * Applies any migrations not yet applied, tracked by PRAGMA user_version. Idempotent. Each migration and its
 * user_version run in one transaction. For a migration with `foreignKeysOff` foreign keys are turned off before the
 * transaction (the pragma does nothing inside one), `PRAGMA foreign_key_check` runs before the commit (any row rolls
 * the migration back), and foreign keys are turned on again afterwards, whatever happened.
 * @param db an open database, not inside a transaction
 * @param migrations the migrations to apply (tests pass a prefix or a broken copy)
 * @throws Error when a foreign-key-off migration is asked to run inside an open transaction, or leaves a reference
 *   that points nowhere (the table is named); the database then stays at the version before it
 */
export function migrate(db: Database, migrations: readonly Migration[] = MIGRATIONS): void {
  const current = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = current; v < migrations.length; v++) {
    const m = migrations[v]!;
    if (typeof m === 'string') {
      db.transaction(() => {
        db.exec(m);
        db.exec(`PRAGMA user_version = ${v + 1}`);
      })();
      continue;
    }
    if (db.inTransaction) throw new Error(`Migration ${v + 1} must turn foreign keys off, which cannot be done inside an open transaction.`);
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        const dangling = db.query('PRAGMA foreign_key_check').all() as { table: string; rowid: number | null; parent: string }[];
        if (dangling.length > 0) {
          const first = dangling[0]!;
          throw new Error(
            `Migration ${v + 1} was rolled back: ${dangling.length} row(s) would refer to rows that do not exist (first: table ${first.table}, row ${first.rowid}, refers to ${first.parent}).`,
          );
        }
      })();
    } finally {
      db.exec('PRAGMA foreign_keys=ON');
    }
  }
}

/**
 * Whether a file is a sound SQLite database at the given user_version (opened read-only, so it is never changed).
 * @param file the file to check
 * @param version the user_version it must have
 */
function isBackupOf(file: string, version: number): boolean {
  let bak: Database | undefined;
  try {
    bak = new Database(file, { readonly: true });
    const v = (bak.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    const check = (bak.query('PRAGMA quick_check').get() as { quick_check: string }).quick_check;
    return v === version && check === 'ok';
  } catch {
    return false;
  } finally {
    bak?.close();
  }
}

/**
 * Copies a database that is about to be migrated to `<path>.bak-v<user_version>` with VACUUM INTO, so a migration
 * never runs without a valid backup. The copy is written under a temporary name in the same directory, checked, and
 * only then put in place (a hard link, which never replaces an existing file). An existing `.bak-v<N>` that opens as a
 * database of that version is reused; anything else there (empty, partial, foreign) is left untouched and the new
 * backup goes to `<path>.bak-v<N>-<timestamp>`. A database that is empty or already current is not backed up.
 * @param db the open database, not yet migrated
 * @param path the database file path
 * @throws Error in plain words when no backup could be written (the database is then left as it is)
 */
function backupBeforeMigrate(db: Database, path: string): void {
  const current = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (current <= 0 || current >= MIGRATIONS.length) return;
  const backup = `${path}.bak-v${current}`;
  let target = backup;
  if (existsSync(backup)) {
    if (isBackupOf(backup, current)) return;
    target = `${backup}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  }
  const partial = `${target}.partial-${process.pid}`;
  try {
    rmSync(partial, { force: true });
    db.exec(`VACUUM INTO ${sqlString(partial)}`);
    if (!isBackupOf(partial, current)) throw new Error('the copy did not read back as a database');
    linkSync(partial, target);
  } catch (e) {
    throw new Error(
      `OpenQuire could not back up the database before updating it, so the database was left unchanged (${e instanceof Error ? e.message : String(e)}). ` +
        `Check that there is free disk space and that the folder ${dirname(path)} is writable, then start OpenQuire again.`,
    );
  } finally {
    try {
      rmSync(partial, { force: true });
    } catch {
      // a leftover partial copy is harmless: it is never taken for a backup
    }
  }
}

/**
 * Opens (creating if needed) the database at path, enabling foreign keys and WAL, and migrates it.
 * @param path file path, or ':memory:'
 * @returns the migrated database
 */
export function openDb(path: string): Database {
  const existed = path !== ':memory:' && existsSync(path);
  const db = new Database(path, { create: true });
  db.exec('PRAGMA foreign_keys=ON');
  db.exec('PRAGMA journal_mode=WAL');
  if (existed) {
    try {
      backupBeforeMigrate(db, path);
    } catch (e) {
      db.close();
      throw e;
    }
  }
  migrate(db);
  return db;
}

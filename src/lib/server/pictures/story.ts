import type { Database } from 'bun:sqlite';
import { castInputFor } from '../cast/repo';
import { connections } from '../connections/repo';
import { UserError, toUserError } from '../errors';
import { modelRequest } from '../models/request';
import { resolveModel, writerSettings, type ModelSettingsRow } from '../models/settings';
import { CONNECTIONS_LINK, trialOf } from '../policy/trial';
import { storyPicture } from '../stories/picture';
import { stories, type StoryRow } from '../stories/repo';
import { chapters } from '../storyline/repo';
import { startStoryPictureGeneration, type EndStatus, type GenerationKind, type GenerationStatus } from '../workbench/generations';
import { discardRuns, startRun, stopRun } from '../workbench/runs';
import { SCENE_ANGLES, buildSceneMessages, scenePrompt } from './scene';
import { STORY_PICTURE_SIZE, pictureSettings, resolvePictureModel } from './settings';

type Env = Record<string, string | undefined>;

/** Refused before any request when the story has no notes, no premise and no chapter with text. */
export const NOTHING_TO_READ = 'Write some notes or a chapter first, so there is a story to picture.';
/** A candidate whose scene reply was blank. */
export const NO_SCENE = 'The co-author gave no scene. Try again.';
/** A candidate whose scene was written but whose picture never started (the server stopped in between). */
export const INTERRUPTED = 'The picture was interrupted. Try again.';
/** Shown and refused on a hosted account whose writer would be the free trial. */
export const TRIAL_TEXT = 'Not available on the free trial. Add your own API key to make a story picture.';

/** A story's picture candidate: the scene the co-author wrote, and where its newest run is. */
export type StoryPictureDraft = {
  id: number;
  /** The scene as written so far (trimmed); the whole scene once the picture is being made. */
  scene: string;
  status: 'writing' | 'painting' | 'ready' | 'failed' | 'stopped';
  /** The newest run of either kind (the scene, then the picture): what Stop acts on and what streams. */
  generationId: number | null;
  error: string | null;
  /** Changes with every new candidate and every run's end; the candidate's URL carries it. */
  stamp: string;
};

/**
 * A story's picture state: whether pictures are set up, whether the story would be on the free trial (then nothing can
 * be made), whether there is anything to read, the kept picture (no bytes) and the one candidate.
 */
export type StoryPictureState = {
  configured: boolean;
  trial: boolean;
  hasSource: boolean;
  /** The refusal the maker shows on the free trial (its sentence and the link that fixes it), else null: the one source of that line. */
  trialRefusal: { text: string; link: { href: string; label: string } } | null;
  /** NOTHING_TO_READ while the story has nothing for the co-author to read (then Make a picture is disabled), else null. */
  nothingToRead: string | null;
  picture: { version: number; position: number } | null;
  draft: StoryPictureDraft | null;
};

/** The candidate row as kept (without its bytes). */
type DraftRow = { id: number; story_id: number; reply: string; error: string | null };

/** The newest run of a candidate. */
type RunRow = { id: number; kind: GenerationKind; status: GenerationStatus; error: string | null; finished_at: string | null };

/**
 * The owner's story, or a 404.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when it is not the user's story
 */
function ownedStory(db: Database, ownerId: number, storyId: number): StoryRow {
  const story = stories.get(db, ownerId, storyId);
  if (!story) throw new UserError('Story not found', 404);
  return story;
}

/**
 * The candidate, when it belongs to a story of this owner.
 * @param db open database
 * @param ownerId owning user
 * @param draftId candidate id
 * @throws UserError 404 when it is not the owner's
 */
function ownedDraft(db: Database, ownerId: number, draftId: number): DraftRow {
  const row = db
    .query('SELECT d.id, d.story_id, d.reply, d.error FROM story_picture_drafts d JOIN stories s ON s.id = d.story_id WHERE d.id = ? AND s.owner_id = ?')
    .get(draftId, ownerId) as DraftRow | null;
  if (!row) throw new UserError('Story picture not found', 404);
  return row;
}

/**
 * The newest chapter outside the trash that has text, or null.
 * @param db open database
 * @param storyId story id
 */
function newestChapter(db: Database, storyId: number): { number: number; body: string } | null {
  const found = chapters
    .list(db, storyId)
    .filter((c) => c.body.trim() !== '')
    .at(-1);
  return found ? { number: found.position, body: found.body } : null;
}

/**
 * Whether a story has anything for the co-author to read: notes, a premise or a chapter with text. Asks the database
 * whether a chapter has non-blank text, so no chapter body is read.
 * @param db open database
 * @param story the story
 */
function hasSourceFor(db: Database, story: StoryRow): boolean {
  if (story.notes.trim() !== '' || story.premise.trim() !== '') return true;
  return (
    db
      .query("SELECT 1 FROM chapters WHERE story_id = ? AND deleted_at IS NULL AND trim(body, ' ' || char(9, 10, 13)) <> '' LIMIT 1")
      .get(story.id) !== null
  );
}

/**
 * Whether a writer settings row names a connection that exists.
 * @param db open database
 * @param row the settings
 */
function namesConnection(db: Database, row: ModelSettingsRow): boolean {
  return row.connection_id !== null && connections.get(db, row.connection_id) !== null;
}

/**
 * Whether the story's writer would be the free trial: a hosted account (a trial policy) where neither the story's
 * effective writer settings nor the global ones name a connection, the case in which resolveModel turns to the trial.
 * @param db open database
 * @param storyId story id
 */
function onTrial(db: Database, storyId: number): boolean {
  if (!trialOf(db)) return false;
  return !namesConnection(db, writerSettings.effective(db, storyId)) && !namesConnection(db, writerSettings.global(db));
}

/**
 * The candidate's view: its status comes from its newest run of either kind, never from a stored status. A scene that
 * ended well with no picture run after it is a failure: the reason the scene run's end stored (a blank scene, a picture
 * that could not start), else the interrupted sentence.
 * @param db open database
 * @param storyId story id
 */
function draftView(db: Database, storyId: number): StoryPictureDraft | null {
  const row = db.query('SELECT id, story_id, reply, error FROM story_picture_drafts WHERE story_id = ?').get(storyId) as DraftRow | null;
  if (!row) return null;
  const gen = db
    .query("SELECT id, kind, status, error, finished_at FROM generations WHERE kind IN ('scene','story_picture') AND target_id = ? ORDER BY id DESC LIMIT 1")
    .get(row.id) as RunRow | null;
  let status: StoryPictureDraft['status'];
  let error: string | null = null;
  if (!gen) {
    status = 'failed';
    error = INTERRUPTED;
  } else if (gen.status === 'pending' || gen.status === 'streaming') {
    status = gen.kind === 'scene' ? 'writing' : 'painting';
  } else if (gen.status === 'error') {
    status = 'failed';
    error = gen.error;
  } else if (gen.status === 'aborted') {
    status = 'stopped';
  } else if (gen.kind === 'story_picture') {
    status = 'ready';
  } else {
    status = 'failed';
    error = row.error ?? INTERRUPTED;
  }
  const stamp = `${row.id}-${gen?.id ?? 0}-${(gen?.finished_at ?? '').replace(/\D/g, '')}`;
  return { id: row.id, scene: row.reply.trim(), status, generationId: gen?.id ?? null, error, stamp };
}

/**
 * One story's picture state.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the owner's
 */
export function state(db: Database, ownerId: number, storyId: number): StoryPictureState {
  const story = ownedStory(db, ownerId, storyId);
  const settings = pictureSettings.get(db);
  const connection = settings.connectionId === null ? null : connections.get(db, settings.connectionId);
  const trial = onTrial(db, storyId);
  const hasSource = hasSourceFor(db, story);
  return {
    configured: settings.model !== null && connection !== null,
    trial,
    trialRefusal: trial ? { text: TRIAL_TEXT, link: CONNECTIONS_LINK } : null,
    hasSource,
    nothingToRead: hasSource ? null : NOTHING_TO_READ,
    picture: storyPicture.info(db, ownerId, storyId),
    draft: draftView(db, storyId),
  };
}

/** Picks one of SCENE_ANGLES at random. */
export function randomAngle(): string {
  return SCENE_ANGLES[Math.floor(Math.random() * SCENE_ANGLES.length)]!;
}

/**
 * Drops a story's candidate: stops a live run of either kind and deletes the runs and the candidate.
 * @param db open database
 * @param draftId candidate id
 */
function drop(db: Database, draftId: number): void {
  discardRuns(db, 'scene', draftId);
  discardRuns(db, 'story_picture', draftId);
  db.query('DELETE FROM story_picture_drafts WHERE id = ?').run(draftId);
}

/**
 * Starts a new story picture: a scene run to the story's effective writer (the story notes, the premise, the end of the
 * newest chapter, one angle and the fixed instruction); when it ends well, finishScene starts the picture. Both runs
 * are story-scoped but stand outside the story's one-live-run rule and its "worked on" time. Whatever candidate the
 * story had is replaced (a live run of either kind stopped) only once the new run can start; the kept picture is never
 * touched.
 * @param db open database
 * @param env environment variables, for a connection whose key comes from an env var
 * @param ownerId owning user
 * @param storyId story id
 * @param pick picks the angle (random by default; tests pass their own)
 * @returns the new candidate id and the scene run's generation id
 * @throws UserError 404 (not the owner's story), 400 (the free trial; nothing to read; the writer not configured; over
 *   the writer's context), 409 (a hosted account's run limit)
 * @throws PicturesNotConfiguredError when pictures have no connection or model
 */
export function start(db: Database, env: Env, ownerId: number, storyId: number, pick: () => string = randomAngle): { draftId: number; generationId: number } {
  const story = ownedStory(db, ownerId, storyId);
  if (onTrial(db, storyId)) throw new UserError(TRIAL_TEXT, 400, { link: CONNECTIONS_LINK });
  const chapter = newestChapter(db, storyId);
  if (story.notes.trim() === '' && story.premise.trim() === '' && chapter === null) throw new UserError(NOTHING_TO_READ, 400);
  resolvePictureModel(db, env);
  const angle = pick();
  const { id, generationId } = startRun(db, () => {
    const { settings, conn } = resolveModel('writer', db, storyId, env);
    const messages = buildSceneMessages({
      writerPrompt: settings.prompt,
      cast: castInputFor(db, storyId),
      userName: story.user_name,
      notes: story.notes,
      premise: story.premise,
      chapter,
      angle,
    });
    return {
      scope: { storyId },
      kind: 'scene',
      conn,
      request: modelRequest(settings, messages),
      insert: () => {
        const old = db.query('SELECT id FROM story_picture_drafts WHERE story_id = ?').get(storyId) as { id: number } | null;
        if (old) drop(db, old.id);
        return Number(db.query('INSERT INTO story_picture_drafts (story_id, angle) VALUES (?, ?)').run(storyId, angle).lastInsertRowid);
      },
      finish: (draftId, status) => finishScene(db, env, storyId, draftId, status),
    };
  });
  return { draftId: id, generationId };
}

/**
 * A scene run's onEnd: when it ended well, starts the picture of the trimmed scene (the scene, a blank line, the scene
 * style) at STORY_PICTURE_SIZE. A blank scene, or a picture that cannot start, is stored as the candidate's error. A
 * stopped or failed scene, and a candidate that is gone, are left alone.
 * @param db open database
 * @param env environment variables, for a connection whose key comes from an env var
 * @param storyId the candidate's story
 * @param draftId the candidate
 * @param status how the scene run ended
 */
export function finishScene(db: Database, env: Env, storyId: number, draftId: number, status: EndStatus): void {
  if (status !== 'done') return;
  const row = db.query('SELECT reply FROM story_picture_drafts WHERE id = ?').get(draftId) as { reply: string } | null;
  if (!row) return;
  const scene = row.reply.trim();
  if (scene === '') {
    db.query('UPDATE story_picture_drafts SET error = ? WHERE id = ?').run(NO_SCENE, draftId);
    return;
  }
  try {
    const { settings, conn } = resolvePictureModel(db, env);
    const prompt = scenePrompt(scene, settings.sceneStyle);
    db.query('UPDATE story_picture_drafts SET prompt = ? WHERE id = ?').run(prompt, draftId);
    startStoryPictureGeneration(db, { storyId, draftId, conn, request: { model: settings.model!, prompt, size: STORY_PICTURE_SIZE } });
  } catch (e) {
    const refusal = toUserError(e);
    if (!refusal) console.error(e);
    db.query('UPDATE story_picture_drafts SET error = ? WHERE id = ?').run(refusal?.message ?? INTERRUPTED, draftId);
  }
}

/**
 * Stops the candidate's live run (the scene or the picture), keeping the candidate.
 * @param db open database
 * @param ownerId owning user
 * @param draftId candidate id
 * @throws UserError 404 when the candidate is not the owner's
 */
export function stop(db: Database, ownerId: number, draftId: number): void {
  ownedDraft(db, ownerId, draftId);
  stopRun(db, 'scene', draftId);
  stopRun(db, 'story_picture', draftId);
}

/**
 * Discards the candidate: stops a live run and deletes its runs and the candidate. The kept picture stays.
 * @param db open database
 * @param ownerId owning user
 * @param draftId candidate id
 * @throws UserError 404 when the candidate is not the owner's
 */
export function discard(db: Database, ownerId: number, draftId: number): void {
  ownedDraft(db, ownerId, draftId);
  db.transaction(() => drop(db, draftId))();
}

/**
 * The candidate's picture bytes, for the maker's preview and Keep.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @returns its MIME and bytes, or null when there is no candidate with a picture
 * @throws UserError 404 when the story is not the owner's
 */
export function candidate(db: Database, ownerId: number, storyId: number): { mime: string; bytes: Uint8Array } | null {
  ownedStory(db, ownerId, storyId);
  return (
    (db.query('SELECT mime, bytes FROM story_picture_drafts WHERE story_id = ? AND mime IS NOT NULL AND bytes IS NOT NULL').get(storyId) as {
      mime: string;
      bytes: Uint8Array;
    } | null) ?? null
  );
}

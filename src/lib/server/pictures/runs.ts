import type { Database } from 'bun:sqlite';
import { characters } from '../characters/repo';
import { connections } from '../connections/repo';
import { UserError } from '../errors';
import { abortGeneration, latestGenerationFor, startPictureGeneration, type EndStatus } from '../workbench/generations';
import { pictureSettings, resolvePictureModel } from './settings';

/** A picture draft as the sheet sees it: its prompt, the derived run state, and the candidate once there is one. */
export type PictureDraftView = {
  id: number;
  characterId: number;
  prompt: string;
  status: 'empty' | 'running' | 'ready' | 'failed' | 'stopped';
  generationId: number | null;
  mime: string | null;
  error: string | null;
  /**
   * Changes with every new candidate (the run, when the draft was made, when the run ended, and the size of its bytes). Draft and run ids
   * are reused after a delete, so they alone do not tell two candidates apart; the candidate's URL carries this.
   */
  stamp: string;
};

/**
 * The picture state of one character: whether pictures can be made at all, whether she has Looks, the prompt a new
 * picture would start from (her Looks, a blank line, the style), and its one draft.
 */
export type PicturesState = { configured: boolean; hasLooks: boolean; prompt: string; draft: PictureDraftView | null };

/** The longest prompt accepted, in characters. */
export const MAX_PROMPT = 4000;

/**
 * The prompt a picture starts from: the trimmed Looks, a blank line, the trimmed style.
 * @param looks the character's Looks
 * @param style the saved picture style
 */
export function promptFor(looks: string, style: string): string {
  return `${looks.trim()}\n\n${style.trim()}`;
}

/** The draft row plus the character's owner, as kept. */
type DraftRow = { id: number; character_id: number; prompt: string; mime: string | null; bytes: Uint8Array | null };

/**
 * The draft, when it belongs to a character of this owner.
 * @param db open database
 * @param ownerId whose character
 * @param draftId picture draft id
 * @throws UserError 404 when it is not the owner's
 */
function ownedDraft(db: Database, ownerId: number, draftId: number): DraftRow {
  const row = db
    .query('SELECT d.id, d.character_id, d.prompt, d.mime, d.bytes FROM picture_drafts d JOIN characters c ON c.id = d.character_id WHERE d.id = ? AND c.owner_id = ?')
    .get(draftId, ownerId) as DraftRow | null;
  if (!row) throw new UserError('Picture draft not found', 404);
  return row;
}

/**
 * The id of the draft's picture run that is pending or streaming, or null.
 * @param db open database
 * @param draftId picture draft id
 */
function liveRunId(db: Database, draftId: number): number | null {
  const row = db.query("SELECT id FROM generations WHERE kind = 'picture' AND target_id = ? AND status IN ('pending','streaming') ORDER BY id DESC LIMIT 1").get(draftId) as { id: number } | null;
  return row?.id ?? null;
}

/**
 * When a run ended, as digits ('' while it runs or when there is none); part of a candidate's stamp.
 * @param db open database
 * @param generationId the run
 */
function finishedAt(db: Database, generationId: number | null): string {
  if (generationId === null) return '';
  const row = db.query('SELECT finished_at FROM generations WHERE id = ?').get(generationId) as { finished_at: string | null } | null;
  return (row?.finished_at ?? '').replace(/\D/g, '');
}

/**
 * One character's picture state. `configured` is whether the picture settings name a connection that still exists and
 * a model; the draft's status is derived from its newest run, never stored on the draft.
 * @param db open database
 * @param ownerId whose character
 * @param characterId the character
 * @throws UserError 404 when the character is not the owner's
 */
export function state(db: Database, ownerId: number, characterId: number): PicturesState {
  const character = characters.owned(db, ownerId, characterId);
  if (!character) throw new UserError('Character not found', 404);
  const settings = pictureSettings.get(db);
  const hasLooks = character.looks.trim() !== '';
  const prompt = hasLooks ? promptFor(character.looks, settings.style) : '';
  const connection = settings.connectionId === null ? null : connections.get(db, settings.connectionId);
  const configured = settings.model !== null && connection !== null;
  const row = db.query('SELECT id, character_id, prompt, mime, created_at, length(bytes) AS size FROM picture_drafts WHERE character_id = ?').get(characterId) as
    | (Omit<DraftRow, 'bytes'> & { created_at: string; size: number | null })
    | null;
  if (!row) return { configured, hasLooks, prompt, draft: null };
  const gen = latestGenerationFor(db, 'picture', row.id);
  const status: PictureDraftView['status'] =
    gen === null ? 'empty' : gen.status === 'pending' || gen.status === 'streaming' ? 'running' : gen.status === 'error' ? 'failed' : gen.status === 'aborted' ? 'stopped' : 'ready';
  return {
    configured,
    hasLooks,
    prompt,
    draft: { id: row.id, characterId: row.character_id, prompt: row.prompt, status, generationId: gen?.id ?? null, mime: row.mime, error: gen?.error ?? null, stamp: `${gen?.id ?? 0}-${row.created_at.replace(/\D/g, '')}-${finishedAt(db, gen?.id ?? null)}-${row.size ?? 0}` },
  };
}

/**
 * Replaces a character's picture candidate and starts making a new one. Without a prompt it is her Looks, then a blank
 * line, then the picture style; a given prompt is sent as typed (trimmed) and changes neither her Looks nor the style.
 * A live run is aborted and the old draft (and its runs) deleted before the new one is made.
 * @param db open database
 * @param env environment variables, for a connection whose key comes from an env var
 * @param ownerId whose character
 * @param characterId the character
 * @param typed the prompt as the author edited it for this one picture, if any
 * @returns the new draft and generation ids
 * @throws UserError 400 when no prompt is given and her Looks are blank, or the given prompt is blank or over 4000
 *   characters; 404 when the character is not the owner's
 * @throws PicturesNotConfiguredError when pictures have no connection or model
 */
export function startPictureRun(db: Database, env: Record<string, string | undefined>, ownerId: number, characterId: number, typed?: string): { draftId: number; generationId: number } {
  const character = characters.owned(db, ownerId, characterId);
  if (!character) throw new UserError('Character not found', 404);
  if (typed === undefined && !character.looks.trim()) throw new UserError('Fill in Looks first, or expand the character', 400, { field: 'looks' });
  if (typed !== undefined && !typed.trim()) throw new UserError('The prompt cannot be blank.', 400, { field: 'prompt' });
  if (typed !== undefined && typed.trim().length > MAX_PROMPT) throw new UserError(`A prompt can be ${MAX_PROMPT} characters at most.`, 400, { field: 'prompt' });
  const { settings, conn } = resolvePictureModel(db, env);
  const prompt = typed !== undefined ? typed.trim() : promptFor(character.looks, settings.style);
  const existing = db.query('SELECT id FROM picture_drafts WHERE character_id = ?').get(characterId) as { id: number } | null;
  if (existing) {
    const live = liveRunId(db, existing.id);
    if (live !== null) abortGeneration(db, live);
    db.transaction(() => {
      db.query("DELETE FROM generations WHERE kind = 'picture' AND target_id = ?").run(existing.id);
      db.query('DELETE FROM picture_drafts WHERE id = ?').run(existing.id);
    })();
  }
  return db.transaction(() => {
    const draftId = Number(db.query('INSERT INTO picture_drafts (character_id, prompt) VALUES (?, ?)').run(characterId, prompt).lastInsertRowid);
    const generationId = startPictureGeneration(db, {
      ownerId,
      draftId,
      conn,
      request: { model: settings.model!, prompt, size: settings.size },
      onEnd: (status: EndStatus) => finishPictureRun(db, draftId, status),
    });
    return { draftId, generationId };
  })();
}

/**
 * A picture run's onEnd. The bytes (or the failure) are already stored by the run; there is nothing left to record, and
 * a draft that went with its deleted character is left alone.
 * @param db open database
 * @param draftId the picture draft
 * @param _status how the run ended
 */
export function finishPictureRun(db: Database, draftId: number, _status: EndStatus): void {
  // The generation row and the draft's bytes carry the outcome; this exists so the lifecycle is named in one place.
  void db;
  void draftId;
}

/**
 * A character's ready candidate bytes, for the picture maker's preview.
 * @param db open database
 * @param ownerId whose character
 * @param characterId the character
 * @returns its stored MIME and bytes, or null when there is no candidate with bytes
 * @throws UserError 404 when the character is not the owner's
 */
export function candidate(db: Database, ownerId: number, characterId: number): { mime: string; bytes: Uint8Array } | null {
  if (!characters.owned(db, ownerId, characterId)) throw new UserError('Character not found', 404);
  return (
    (db.query('SELECT mime, bytes FROM picture_drafts WHERE character_id = ? AND mime IS NOT NULL AND bytes IS NOT NULL').get(characterId) as {
      mime: string;
      bytes: Uint8Array;
    } | null) ?? null
  );
}

/**
 * Discards a candidate, aborting a live run and deleting the draft and its runs.
 * @param db open database
 * @param ownerId whose draft
 * @param draftId picture draft id
 * @throws UserError 404 when the draft is not the owner's
 */
export function discard(db: Database, ownerId: number, draftId: number): void {
  ownedDraft(db, ownerId, draftId);
  const live = liveRunId(db, draftId);
  if (live !== null) abortGeneration(db, live);
  db.transaction(() => {
    db.query("DELETE FROM generations WHERE kind = 'picture' AND target_id = ?").run(draftId);
    db.query('DELETE FROM picture_drafts WHERE id = ?').run(draftId);
  })();
}

/**
 * Stops a live picture run, keeping the draft and its prompt.
 * @param db open database
 * @param ownerId whose draft
 * @param draftId picture draft id
 * @throws UserError 404 when the draft is not the owner's
 */
export function stop(db: Database, ownerId: number, draftId: number): void {
  ownedDraft(db, ownerId, draftId);
  const live = liveRunId(db, draftId);
  if (live !== null) abortGeneration(db, live);
}

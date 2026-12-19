import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { pictureType } from '../media/bytes';
import { nextPictureVersion } from '../media/version';
import { checkPicture, checkRoom } from '../policy/limits';
import { stories } from './repo';

/** The largest picture accepted, in bytes. */
const PICTURE_MAX_BYTES = 5 * 1024 * 1024;

/** Where a new picture sits when the author has not moved it: the middle. */
export const DEFAULT_POSITION = 50;

/**
 * The owner's story, or a 404.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 "Story not found" when it is not the user's
 */
function owned(db: Database, ownerId: number, storyId: number): void {
  if (!stories.get(db, ownerId, storyId)) throw new UserError('Story not found', 404);
}

/**
 * Checks a position.
 * @param position the value to check
 * @throws UserError 400 unless it is an integer from 0 to 100
 */
function checkPosition(position: number): void {
  if (!Number.isInteger(position) || position < 0 || position > 100) throw new UserError('The position must be between 0 and 100.', 400);
}

/** A story's kept picture: one per story, owner-checked on every call. */
export const storyPicture = {
  /**
   * Keeps (or replaces) a story's picture. The type comes from the bytes, never the claimed type. The version is a new
   * one on every set (see nextPictureVersion). The position is the given one, else the one the story's picture had,
   * else 50.
   * @param db open database
   * @param ownerId owning user
   * @param storyId story id
   * @param input the picture bytes, the claimed MIME (ignored) and the position 0..100 (optional)
   * @returns the new picture version
   * @throws UserError 404 (not the user's story), 400 (bad position, not an image, over 5 MB), 413 (a hosted account's
   *   picture limit, or its directory is full)
   */
  set(db: Database, ownerId: number, storyId: number, input: { mime: string; bytes: Uint8Array; position?: number }): number {
    owned(db, ownerId, storyId);
    if (input.position !== undefined) checkPosition(input.position);
    const mime = pictureType(input.bytes);
    if (!mime) throw new UserError('A picture must be a PNG, JPEG or WebP image.', 400);
    checkPicture(db, input.bytes.byteLength);
    checkRoom(db);
    if (input.bytes.byteLength > PICTURE_MAX_BYTES) throw new UserError('A picture can be 5 MB at most.', 400);
    const before = db.query('SELECT version, position FROM story_pictures WHERE story_id = ?').get(storyId) as { version: number; position: number } | null;
    const version = nextPictureVersion(before?.version ?? 0);
    const position = input.position ?? before?.position ?? DEFAULT_POSITION;
    db.query(
      'INSERT INTO story_pictures (story_id, mime, bytes, version, position) VALUES (?, ?, ?, ?, ?) ON CONFLICT(story_id) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, version = excluded.version, position = excluded.position',
    ).run(storyId, mime, input.bytes, version, position);
    return version;
  },

  /**
   * Moves the kept picture's position. The version stays (the picture's bytes did not change).
   * @param db open database
   * @param ownerId owning user
   * @param storyId story id
   * @param position 0 (top) to 100 (bottom), an integer
   * @throws UserError 404 (not the user's story, or no picture kept), 400 (bad position)
   */
  setPosition(db: Database, ownerId: number, storyId: number, position: number): void {
    owned(db, ownerId, storyId);
    checkPosition(position);
    const done = db.query('UPDATE story_pictures SET position = ? WHERE story_id = ?').run(position, storyId);
    if (done.changes === 0) throw new UserError('This story has no picture.', 404);
  },

  /**
   * Drops the kept picture. Nothing kept is not an error.
   * @param db open database
   * @param ownerId owning user
   * @param storyId story id
   * @throws UserError 404 when it is not the user's story
   */
  remove(db: Database, ownerId: number, storyId: number): void {
    owned(db, ownerId, storyId);
    db.query('DELETE FROM story_pictures WHERE story_id = ?').run(storyId);
  },

  /**
   * The kept picture for its owner.
   * @param db open database
   * @param ownerId owning user
   * @param storyId story id
   * @returns its stored MIME and bytes, or null (none kept, or not the user's story)
   */
  get(db: Database, ownerId: number, storyId: number): { mime: string; bytes: Uint8Array } | null {
    if (!stories.get(db, ownerId, storyId)) return null;
    return (db.query('SELECT mime, bytes FROM story_pictures WHERE story_id = ?').get(storyId) as { mime: string; bytes: Uint8Array } | null) ?? null;
  },

  /**
   * The kept picture's version and position, without its bytes.
   * @param db open database
   * @param ownerId owning user
   * @param storyId story id
   * @returns null when none is kept or the story is not the user's
   */
  info(db: Database, ownerId: number, storyId: number): { version: number; position: number } | null {
    if (!stories.get(db, ownerId, storyId)) return null;
    return (db.query('SELECT version, position FROM story_pictures WHERE story_id = ?').get(storyId) as { version: number; position: number } | null) ?? null;
  },
};

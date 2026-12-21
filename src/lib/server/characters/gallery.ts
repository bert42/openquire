import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';
import { pictureType } from '../media/bytes';
import { checkGallery, checkPicture, checkRoom } from '../policy/limits';
import { characters } from './repo';
import { ownedRow, PICTURE_MAX_BYTES } from './service';

/** One gallery picture as the sheet lists it: never its bytes. */
export type GalleryItem = { id: number; isPortrait: boolean; createdAt: string };

/** The largest thumb stored, in bytes; a bigger one is stored as no thumb. */
const THUMB_MAX_BYTES = 262_144;

/**
 * The character's gallery pictures, oldest first. Never selects bytes.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 * @returns the pictures with their portrait mark and creation time
 * @throws UserError 404 when the character is not the owner's
 */
export function list(db: Database, ownerId: number, characterId: number): GalleryItem[] {
  ownedRow(db, ownerId, characterId);
  const rows = db.query('SELECT id, is_portrait, created_at FROM character_gallery WHERE character_id = ? ORDER BY id').all(characterId) as {
    id: number;
    is_portrait: number;
    created_at: string;
  }[];
  return rows.map((r) => ({ id: r.id, isPortrait: r.is_portrait === 1, createdAt: r.created_at }));
}

/**
 * Adds a picture to the character's gallery. Types come from the bytes, never the claimed type; the picture is held
 * to the portrait rules (PNG/JPEG/WebP, 5 MB, a hosted account's picture limit and room) and the per-character gallery
 * limit. A thumb over 256 KiB is dropped: the picture is still added without one.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 * @param picture the view-size picture bytes
 * @param thumb the thumb bytes, or null
 * @returns the new gallery picture id
 * @throws UserError 404 (not the user's), 400 (picture or thumb not an image, or picture over 5 MB), 413 (a hosted
 *   account's picture limit, or its directory is full), 409 (the character's gallery is full)
 */
export function add(db: Database, ownerId: number, characterId: number, picture: Uint8Array, thumb: Uint8Array | null): number {
  ownedRow(db, ownerId, characterId);
  const mime = pictureType(picture);
  if (!mime) throw new UserError('A picture must be a PNG, JPEG or WebP image.', 400);
  if (thumb !== null && pictureType(thumb) === null) throw new UserError('A picture must be a PNG, JPEG or WebP image.', 400);
  checkPicture(db, picture.byteLength);
  checkRoom(db);
  if (picture.byteLength > PICTURE_MAX_BYTES) throw new UserError('A picture can be 5 MB at most.', 400);
  const current = (db.query('SELECT COUNT(*) AS n FROM character_gallery WHERE character_id = ?').get(characterId) as { n: number }).n;
  checkGallery(db, current);
  const storedThumb = thumb !== null && thumb.byteLength <= THUMB_MAX_BYTES ? thumb : null;
  const id = Number(db.query('INSERT INTO character_gallery (character_id, mime, bytes, thumb) VALUES (?, ?, ?, ?)').run(characterId, mime, picture, storedThumb).lastInsertRowid);
  return id;
}

/**
 * Deletes one picture from the character's gallery. The portrait and its version are left as they are.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 * @param pictureId gallery picture id
 * @throws UserError 404 when the character is not the owner's or the picture is not this character's
 */
export function remove(db: Database, ownerId: number, characterId: number, pictureId: number): void {
  ownedRow(db, ownerId, characterId);
  const found = db.query('SELECT 1 FROM character_gallery WHERE id = ? AND character_id = ?').get(pictureId, characterId);
  if (!found) throw new UserError('Picture not found', 404);
  db.query('DELETE FROM character_gallery WHERE id = ?').run(pictureId);
}

/**
 * A gallery picture's bytes for its owner: the view picture or its thumb (falling back to the picture when the row has
 * no thumb). The type is read from the stored bytes.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 * @param pictureId gallery picture id
 * @param which 'picture' for the view picture, 'thumb' for the thumb
 * @returns the MIME and bytes, or null when the character is not the owner's or the picture is not this character's
 */
export function bytes(db: Database, ownerId: number, characterId: number, pictureId: number, which: 'picture' | 'thumb'): { mime: string; bytes: Uint8Array } | null {
  if (!characters.owned(db, ownerId, characterId)) return null;
  const row = db.query('SELECT mime, bytes, thumb FROM character_gallery WHERE id = ? AND character_id = ?').get(pictureId, characterId) as {
    mime: string;
    bytes: Uint8Array;
    thumb: Uint8Array | null;
  } | null;
  if (!row) return null;
  if (which === 'thumb' && row.thumb !== null) return { mime: pictureType(row.thumb) ?? row.mime, bytes: row.thumb };
  return { mime: row.mime, bytes: row.bytes };
}

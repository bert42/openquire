import type { Database } from 'bun:sqlite';
import { cast } from '../cast/repo';
import { UserError } from '../errors';
import { parseStCard } from '../import/st-card';
import { pictureType } from '../media/bytes';
import { nextPictureVersion } from '../media/version';
import { checkPicture, checkRoom } from '../policy/limits';
import { CONNECTIONS_LINK, trialOf } from '../policy/trial';
import { stories } from '../stories/repo';
import { characters, type CharacterRow } from './repo';
import type { FormFields } from '../services';
import type { Starter } from '../starters/index';
import { nameKey } from '#lib/text/same-name';

/** One card on the Characters page: her library fields, picture version and the stories that cast her. */
export type CharacterCard = { id: number; name: string; tags: string[]; pictureVersion: number; stories: { id: number; title: string }[] };
/** The sheet: the card plus the full personality, looks and voice. */
export type CharacterDetail = CharacterCard & { personality: string; looks: string; voice: string };

/** The largest picture accepted, in bytes. */
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;

/** Reads tags JSON, tolerating old or bad data. */
function tagsOf(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

/** The user's cast rows, grouped by character id, newest story first. */
function storiesOf(db: Database, ownerId: number): Map<number, { id: number; title: string }[]> {
  const rows = db
    .query('SELECT sc.character_id, s.id, s.title FROM story_characters sc JOIN stories s ON s.id = sc.story_id WHERE s.owner_id = ? ORDER BY s.updated_at DESC, s.id DESC')
    .all(ownerId) as { character_id: number; id: number; title: string }[];
  const map = new Map<number, { id: number; title: string }[]>();
  for (const r of rows) {
    const list = map.get(r.character_id) ?? [];
    list.push({ id: r.id, title: r.title });
    map.set(r.character_id, list);
  }
  return map;
}

/** The card shape of a row. */
function cardOf(row: CharacterRow, storiesFor: Map<number, { id: number; title: string }[]>): CharacterCard {
  return { id: row.id, name: row.name, tags: tagsOf(row.tags), pictureVersion: row.picture_version, stories: storiesFor.get(row.id) ?? [] };
}

/** The sheet shape of a row. */
function detailOf(row: CharacterRow, storiesFor: Map<number, { id: number; title: string }[]>): CharacterDetail {
  return { ...cardOf(row, storiesFor), personality: row.personality, looks: row.looks, voice: row.voice };
}

/**
 * The stored character's view of a field, refusing someone else's.
 * @throws UserError 404 when the character is not the owner's
 */
export function ownedRow(db: Database, ownerId: number, id: number): CharacterRow {
  const row = characters.owned(db, ownerId, id);
  if (!row) throw new UserError('Character not found', 404);
  return row;
}

/**
 * Refuses a name another of the user's characters already has (compared by nameKey: trimmed, inner spaces collapsed,
 * ignoring case). Old rows that already share a name are not touched; only setting a clashing name is refused.
 * @param db open database
 * @param ownerId owning user
 * @param name the name as typed
 * @param exceptId the character being renamed (she never clashes with herself)
 * @throws UserError 409 when another of the user's characters has that name
 */
export function refuseTakenName(db: Database, ownerId: number, name: string, exceptId?: number): void {
  const key = nameKey(name);
  if (characters.list(db, ownerId).some((c) => c.id !== exceptId && nameKey(c.name) === key)) throw new UserError(`A character named "${name.trim()}" already exists.`, 409);
}

/** Reads text from a form, or ''. */
const field = (form: FormFields, k: string) => {
  const v = form[k];
  return typeof v === 'string' ? v : '';
};

/**
 * The user's characters as cards, by name (case-insensitive). Never selects picture bytes.
 * @param db open database
 * @param ownerId owning user
 */
export function list(db: Database, ownerId: number): CharacterCard[] {
  const storiesFor = storiesOf(db, ownerId);
  return characters.list(db, ownerId).map((r) => cardOf(r, storiesFor));
}

/**
 * One character's sheet, or null when it is not the user's.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 */
export function get(db: Database, ownerId: number, id: number): CharacterDetail | null {
  const row = characters.owned(db, ownerId, id);
  return row ? detailOf(row, storiesOf(db, ownerId)) : null;
}

/**
 * Creates a library character.
 * @param db open database
 * @param ownerId owning user
 * @param name the character's name (trimmed)
 * @returns the new id
 * @throws UserError 400 when the name is blank, 409 when the user already has a character of that name
 */
export function create(db: Database, ownerId: number, name: string): number {
  const trimmed = name.trim();
  if (!trimmed) throw new UserError('A character needs a name.', 400);
  refuseTakenName(db, ownerId, trimmed);
  return characters.create(db, ownerId, { name: trimmed });
}

/**
 * Saves one of the sheet's autosaving fields.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 * @param nameField 'name', 'personality', 'looks' or 'voice'
 * @param value the typed value
 * @throws UserError 404 (not the user's), 400 (blank name), 409 (another of the user's characters has that name)
 */
export function saveField(db: Database, ownerId: number, id: number, nameField: 'name' | 'personality' | 'looks' | 'voice', value: string): void {
  ownedRow(db, ownerId, id);
  if (nameField === 'name') {
    const name = value.trim();
    if (!name) throw new UserError('A character needs a name.', 400);
    refuseTakenName(db, ownerId, name, id);
    characters.update(db, id, { name });
    return;
  }
  characters.update(db, id, { [nameField]: value } as Partial<CharacterRow>);
}

/**
 * Normalises and saves the tags: trimmed, blanks dropped, duplicates dropped ignoring case (the first spelling stays),
 * at most 12, each at most 30 characters.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 * @param tags the typed tags
 * @returns the saved tags
 * @throws UserError 404 (not the user's), 400 (too many, or one too long)
 */
export function setTags(db: Database, ownerId: number, id: number, tags: string[]): string[] {
  ownedRow(db, ownerId, id);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  if (out.length > 12) throw new UserError('A character can have 12 tags at most.', 400);
  if (out.some((t) => t.length > 30)) throw new UserError('A tag can be 30 characters at most.', 400);
  characters.update(db, id, { tags: JSON.stringify(out) });
  return out;
}

/**
 * A card's tags made to fit the sheet's rules without refusing the import: trimmed, blanks and repeats dropped, tags
 * over 30 characters dropped, the first 12 kept.
 * @param tags the card's tags
 */
function cardTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (!tag || tag.length > 30 || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out.slice(0, 12);
}

/**
 * Every tag the user's characters use, distinct and sorted, for suggestions.
 * @param db open database
 * @param ownerId owning user
 */
export function allTags(db: Database, ownerId: number): string[] {
  const seen = new Map<string, string>();
  for (const r of characters.list(db, ownerId)) for (const tag of tagsOf(r.tags)) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/**
 * Stores or removes a character's picture. The type comes from the bytes, never the claimed type. Setting raises
 * picture_version to the current Unix second, or by one when that is not higher; removing sets it to 0 ("no picture").
 * The picture is served as immutable under its version, so a version never repeats for an id: not after a removal, and
 * not for a later character that is given a deleted one's id.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 * @param file the picture bytes and claimed MIME, or null to remove
 * @param galleryId the gallery picture this portrait comes from: it becomes the marked one; without it every mark is cleared
 * @returns the new picture version
 * @throws UserError 404 (not the user's, or the gallery picture is not this character's), 400 (not an image, or over
 *   5 MB), 413 (a hosted account's picture limit, or its directory is full)
 */
export function setPicture(db: Database, ownerId: number, id: number, file: { mime: string; bytes: Uint8Array } | null, galleryId?: number): number {
  const row = ownedRow(db, ownerId, id);
  if (galleryId !== undefined && !db.query('SELECT 1 FROM character_gallery WHERE id = ? AND character_id = ?').get(galleryId, id)) {
    throw new UserError('Picture not found', 404);
  }
  if (file === null) {
    db.transaction(() => {
      db.query('DELETE FROM character_pictures WHERE character_id = ?').run(id);
      db.query('UPDATE character_gallery SET is_portrait = 0 WHERE character_id = ?').run(id);
      characters.update(db, id, { picture_version: 0 });
    })();
    return 0;
  }
  const mime = pictureType(file.bytes);
  if (!mime) throw new UserError('A picture must be a PNG, JPEG or WebP image.', 400);
  checkPicture(db, file.bytes.byteLength);
  checkRoom(db);
  if (file.bytes.byteLength > PICTURE_MAX_BYTES) throw new UserError('A picture can be 5 MB at most.', 400);
  const version = nextPictureVersion(row.picture_version);
  db.transaction(() => {
    db.query('INSERT INTO character_pictures (character_id, mime, bytes) VALUES (?, ?, ?) ON CONFLICT(character_id) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes').run(id, mime, file.bytes);
    db.query('UPDATE character_gallery SET is_portrait = 0 WHERE character_id = ?').run(id);
    if (galleryId !== undefined) db.query('UPDATE character_gallery SET is_portrait = 1 WHERE id = ? AND character_id = ?').run(galleryId, id);
    characters.update(db, id, { picture_version: version });
  })();
  return version;
}

/**
 * A character's picture for its owner.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 * @returns its stored MIME and bytes, or null
 */
export function picture(db: Database, ownerId: number, id: number): { mime: string; bytes: Uint8Array } | null {
  if (!characters.owned(db, ownerId, id)) return null;
  return (db.query('SELECT mime, bytes FROM character_pictures WHERE character_id = ?').get(id) as { mime: string; bytes: Uint8Array } | null) ?? null;
}

/**
 * Removes a character from the library. Her cast rows (with their layers) and her picture go with her, and a story
 * she was the point of view of falls back to the narrator, all by foreign keys; chapters stay as they are.
 * @param db open database
 * @param ownerId owning user
 * @param id character id
 * @throws UserError 404 when it is not the user's
 */
export function remove(db: Database, ownerId: number, id: number): void {
  ownedRow(db, ownerId, id);
  db.query('DELETE FROM characters WHERE id = ?').run(id);
}

/**
 * Imports a SillyTavern card into the library. Its description becomes Personality; a system prompt is reported as
 * dropped (the writer's prompt belongs to the story now). With a story id it is added to that story's cast. One
 * transaction: a refused picture leaves no character.
 * @param db open database
 * @param ownerId owning user
 * @param card the card bytes (PNG with embedded JSON, or JSON)
 * @param picture the (shrunk) picture to store, or null
 * @param storyId the owner's story to add the character to, if any
 * @returns the new character id and whether the card's system prompt was dropped
 * @throws UserError 400 (unreadable card, bad picture), 404 (foreign story), 409 (the user already has a character of
 *   the card's name)
 */
export function importCard(db: Database, ownerId: number, card: Uint8Array, pictureFile: { mime: string; bytes: Uint8Array } | null, storyId?: number): { id: number; droppedSystemPrompt: boolean } {
  if (card.length === 0) throw new UserError('Choose a character card (.png or .json) first.', 400);
  let parsed: ReturnType<typeof parseStCard>;
  try {
    parsed = parseStCard(card);
  } catch (e) {
    throw new UserError(`Could not read the card: ${e instanceof Error ? e.message : String(e)}`, 400);
  }
  if (storyId !== undefined && !stories.get(db, ownerId, storyId)) throw new UserError('Story not found', 404);
  const name = parsed.name.trim() || 'Imported character';
  refuseTakenName(db, ownerId, name);
  // one transaction: a refused picture leaves no character behind
  const id = db.transaction(() => {
    const created = parsed.sheet ? characters.create(db, ownerId, { name, ...parsed.sheet, tags: cardTags(parsed.tags ?? []) }) : characters.create(db, ownerId, { name, personality: parsed.description, voice: parsed.voice });
    if (pictureFile) setPicture(db, ownerId, created, pictureFile);
    if (storyId !== undefined) cast.add(db, storyId, created);
    return created;
  })();
  return { id, droppedSystemPrompt: parsed.systemPrompt.trim() !== '' };
}

/** Why a locked starter cannot be added, on its card and as the refusal of a forged Add. */
export const STARTER_LOCKED_TEXT = 'Not available on the free trial. Add your own API key to unlock.';

/**
 * Whether a starter is locked for this database: a mature one on a hosted site (the database has a trial policy) while
 * the account has no connection of its own. Local mode never locks.
 * @param db the user's database
 * @param starter the starter
 */
export function starterLocked(db: Database, starter: Pick<Starter, 'rating'>): boolean {
  if (starter.rating !== 'mature' || trialOf(db) === null) return false;
  return (db.query('SELECT COUNT(*) AS n FROM connections').get() as { n: number }).n === 0;
}

/**
 * A starter as the Characters page offers it: what the card and its detail window show (the full Personality, Looks and
 * Voice, and the sample), and whether the user already has a character of that name. A locked one (starterLocked)
 * carries only what its card shows: the sheet text and the sample are blank.
 */
export type StarterCard = {
  slug: string;
  band: string;
  rating: 'general' | 'mature';
  name: string;
  line: string;
  tags: string[];
  personality: string;
  looks: string;
  voice: string;
  sample: string;
  added: boolean;
  locked: boolean;
};

/**
 * The starters offered to a user, each marked when a character of the same name is already in the library.
 * @param db open database
 * @param ownerId owning user
 * @param offered the starters offered here (see starters/index.ts)
 */
export function starterCards(db: Database, ownerId: number, offered: readonly Starter[]): StarterCard[] {
  const have = new Set(characters.list(db, ownerId).map((c) => nameKey(c.name)));
  return offered.map((s) => {
    const locked = starterLocked(db, s);
    return {
      slug: s.slug,
      band: s.band,
      rating: s.rating,
      name: s.name,
      line: s.line,
      tags: s.tags,
      personality: locked ? '' : s.personality,
      looks: locked ? '' : s.looks,
      voice: locked ? '' : s.voice,
      sample: locked ? '' : s.sample,
      added: have.has(nameKey(s.name)),
      locked,
    };
  });
}

/**
 * Copies a starter into the user's library as an ordinary character: name, Personality, Looks, Voice, tags and, when
 * given, its portrait. One transaction; afterwards nothing links the character to the starter.
 * @param db open database
 * @param ownerId owning user
 * @param starter the starter to copy
 * @param portrait its picture, or null to add it without one
 * @returns the new character's id
 * @throws UserError 409 when the starter is locked here (starterLocked) or the user already has a character of that
 *   name; 400 as setPicture
 */
export function addStarter(db: Database, ownerId: number, starter: Starter, portrait: { mime: string; bytes: Uint8Array } | null): number {
  if (starterLocked(db, starter)) throw new UserError(STARTER_LOCKED_TEXT, 409, { link: CONNECTIONS_LINK });
  return db.transaction(() => {
    if (characters.list(db, ownerId).some((c) => nameKey(c.name) === nameKey(starter.name))) throw new UserError(starter.name + ' is already among your characters.', 409);
    const id = create(db, ownerId, starter.name);
    saveField(db, ownerId, id, 'personality', starter.personality);
    saveField(db, ownerId, id, 'looks', starter.looks);
    saveField(db, ownerId, id, 'voice', starter.voice);
    setTags(db, ownerId, id, starter.tags);
    if (portrait) setPicture(db, ownerId, id, portrait);
    return id;
  })();
}

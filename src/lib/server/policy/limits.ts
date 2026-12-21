import type { Database } from 'bun:sqlite';
import { UserError } from '../errors';

/**
 * What one account is held to. The counts are per database (chapters per story); `usedBytes` is the size of the user's
 * directory (see cachedSize), so a limit can refuse writes that add data.
 */
export type Limits = {
  stories: number;
  chapters: number;
  characters: number;
  gallery: number;
  pictureBytes: number;
  userBytes: number;
  runs: number;
  usedBytes: () => number;
  /** Told which limit a check is about to refuse for (just before it throws). */
  refused?: (what: 'stories' | 'chapters' | 'characters' | 'gallery' | 'picture' | 'room' | 'runs') => void;
  /** Told that a run was started. */
  started?: () => void;
};

const LIMITS_KEY = Symbol.for('openquire.policy.limits');
const slot = globalThis as unknown as Record<symbol, unknown>;
/** The limits per database, shared by every instance of this module (Vite can load it more than once). */
const registry = (slot[LIMITS_KEY] ??= new WeakMap<Database, Limits>()) as WeakMap<Database, Limits>;

const MB = 1024 * 1024;

/**
 * A size as the refusals name it: whole megabytes, or one decimal below 10 MB when it is not whole.
 * @param bytes the size in bytes
 */
export function megabytes(bytes: number): string {
  const mb = bytes / MB;
  if (Number.isInteger(mb)) return String(mb);
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
}

/**
 * Sets (or with null removes) the limits of a database. A database without limits (local mode) is never refused.
 * @param db the user's database
 * @param limits the limits, or null for none
 */
export function setLimits(db: Database, limits: Limits | null): void {
  if (limits) registry.set(db, limits);
  else registry.delete(db);
}

/**
 * The largest picture a database may keep, or null when it has no limits.
 * @param db the database
 */
export function pictureLimit(db: Database): number | null {
  return registry.get(db)?.pictureBytes ?? null;
}

/**
 * Refuses one more story, chapter or character when the account already holds as many as it may.
 * @param db the database
 * @param what what is being added
 * @param current how many the account (the story, for chapters) holds now
 * @throws UserError 409 with the limit sentence
 */
export function checkCount(db: Database, what: 'stories' | 'chapters' | 'characters', current: number): void {
  const limits = registry.get(db);
  if (!limits || current < limits[what]) return;
  limits.refused?.(what);
  const noun = what === 'chapters' ? 'chapters in this story' : what;
  throw new UserError(`You have reached the limit of ${limits[what]} ${noun}. Delete one to make room.`, 409);
}

/**
 * Refuses one more gallery picture when the character already holds as many as the account may.
 * @param db the database
 * @param current how many pictures the character holds now
 * @throws UserError 409 "You have reached the limit of 30 pictures for this character. Delete one to make room."
 */
export function checkGallery(db: Database, current: number): void {
  const limits = registry.get(db);
  if (!limits || current < limits.gallery) return;
  limits.refused?.('gallery');
  throw new UserError(`You have reached the limit of ${limits.gallery} pictures for this character. Delete one to make room.`, 409);
}

/**
 * Refuses a picture over the picture limit.
 * @param db the database
 * @param bytes the picture's size
 * @throws UserError 413 "A picture can be 2 MB at most."
 */
export function checkPicture(db: Database, bytes: number): void {
  const limits = registry.get(db);
  if (limits && bytes > limits.pictureBytes) {
    limits.refused?.('picture');
    throw new UserError(`A picture can be ${megabytes(limits.pictureBytes)} MB at most.`, 413);
  }
}

/**
 * Refuses a write that adds text or a picture when the user's directory is already at its size limit.
 * @param db the database
 * @throws UserError 413 with the full-account sentence
 */
export function checkRoom(db: Database): void {
  const limits = registry.get(db);
  if (limits && limits.usedBytes() >= limits.userBytes) {
    limits.refused?.('room');
    throw new UserError(`Your account is full (${megabytes(limits.userBytes)} MB). Delete stories, characters or pictures to make room.`, 413);
  }
}

/**
 * Refuses a new model run when the account already has as many running as it may.
 * @param db the database
 * @param live how many runs are in flight now
 * @throws UserError 409 "Two things are already running. ..."
 */
export function checkRuns(db: Database, live: number): void {
  const limits = registry.get(db);
  if (limits && live >= limits.runs) {
    limits.refused?.('runs');
    throw new UserError('Two things are already running. Wait for one to finish or stop it.', 409);
  }
}

/**
 * Tells the database's limits that a run was started (a chat or a picture run). A no-op without limits.
 * @param db the database
 */
export function noteRun(db: Database): void {
  registry.get(db)?.started?.();
}

/**
 * Wraps a measurement so it is taken at most once per interval; in between, the last value is returned.
 * @param measure takes the measurement
 * @param ms how long a measurement is kept
 * @param now the clock, in ms
 */
export function cachedSize(measure: () => number, ms = 10_000, now: () => number = Date.now): () => number {
  let at = -Infinity;
  let value = 0;
  return () => {
    const t = now();
    if (t - at >= ms) {
      value = measure();
      at = t;
    }
    return value;
  };
}

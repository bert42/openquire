import type { Database } from 'bun:sqlite';
import { characters } from '../characters/repo';
import { UserError } from '../errors';
import { stories } from '../stories/repo';
import { cast, type CastMember } from './repo';

/** A story's cast as its pages show it: the members in cast order and the point-of-view member's id (null: the narrator). */
export type CastView = { members: CastMember[]; pov: number | null };

/**
 * Refuses a story that is not the user's.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404
 */
function ownStory(db: Database, ownerId: number, storyId: number): void {
  if (!stories.get(db, ownerId, storyId)) throw new UserError('Story not found', 404);
}

/**
 * Refuses a character that is not the user's.
 * @param db open database
 * @param ownerId owning user
 * @param characterId character id
 * @throws UserError 404
 */
function ownCharacter(db: Database, ownerId: number, characterId: number): void {
  if (!characters.owned(db, ownerId, characterId)) throw new UserError('Character not found', 404);
}

/**
 * Refuses a character who is not in the story's cast.
 * @param db open database
 * @param storyId story id
 * @param characterId character id
 * @throws UserError 404
 */
function inCast(db: Database, storyId: number, characterId: number): void {
  if (!cast.list(db, storyId).some((m) => m.characterId === characterId)) throw new UserError('That character is not in this story.', 404);
}

/**
 * The story's cast and point of view.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @throws UserError 404 when the story is not the user's
 */
export function list(db: Database, ownerId: number, storyId: number): CastView {
  ownStory(db, ownerId, storyId);
  return { members: cast.list(db, storyId), pov: cast.pov(db, storyId) };
}

/**
 * Adds one of the user's characters to the end of the story's cast; adding her twice does nothing.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param characterId character id
 * @throws UserError 404 (story or character not the user's)
 */
export function add(db: Database, ownerId: number, storyId: number, characterId: number): void {
  ownStory(db, ownerId, storyId);
  ownCharacter(db, ownerId, characterId);
  cast.add(db, storyId, characterId);
}

/**
 * Takes a character out of the story's cast; her layer goes with her, and the story falls back to the narrator when
 * she was its point of view. The character stays in the library.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param characterId character id
 * @throws UserError 404 (story or character not the user's)
 */
export function remove(db: Database, ownerId: number, storyId: number, characterId: number): void {
  ownStory(db, ownerId, storyId);
  ownCharacter(db, ownerId, characterId);
  cast.remove(db, storyId, characterId);
}

/**
 * Saves what this story adds to one member ("In this story"); '' clears it.
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param characterId the member
 * @param layer the text, stored as typed
 * @throws UserError 404 (story or character not the user's, or she is not in the cast)
 */
export function setLayer(db: Database, ownerId: number, storyId: number, characterId: number, layer: string): void {
  ownStory(db, ownerId, storyId);
  ownCharacter(db, ownerId, characterId);
  inCast(db, storyId, characterId);
  cast.setLayer(db, storyId, characterId, layer);
}

/**
 * Sets the story's point of view: a cast member, or the narrator (null).
 * @param db open database
 * @param ownerId owning user
 * @param storyId story id
 * @param characterId the member, or null for the narrator
 * @throws UserError 404 (story or character not the user's), 400 (she is not in the cast)
 */
export function setPov(db: Database, ownerId: number, storyId: number, characterId: number | null): void {
  ownStory(db, ownerId, storyId);
  if (characterId !== null) {
    ownCharacter(db, ownerId, characterId);
    if (!cast.list(db, storyId).some((m) => m.characterId === characterId)) throw new UserError('The point of view must be someone in the cast.', 400);
  }
  cast.setPov(db, storyId, characterId);
}

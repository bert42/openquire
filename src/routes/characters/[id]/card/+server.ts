import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import type { CardSheet } from '#lib/text/st-card';

/**
 * The sheet as saved right now, for the card export: `{ sheet: { name, personality, looks, voice, tags }, pictureVersion }`.
 * Never cached, so an export always carries the latest autosave.
 * @example GET /characters/12/card -> { "sheet": { "name": "Mara Quill", "personality": "…", "looks": "…", "voice": "…", "tags": ["pilot"] }, "pictureVersion": 1766400000000 }
 */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  const character = Number.isInteger(id) ? await runtime().data.characters.get(locals.ownerId, id) : null;
  if (!character) error(404, 'Character not found');
  const sheet: CardSheet = { name: character.name, personality: character.personality, looks: character.looks, voice: character.voice, tags: character.tags };
  return json({ sheet, pictureVersion: character.pictureVersion }, { headers: { 'cache-control': 'private, no-store' } });
};

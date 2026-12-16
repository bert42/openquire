import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { CastScope } from '#lib/results/scopes';
import { UserError } from '#lib/server/data';

const refuse = refuser<CastScope>();

/**
 * The library characters not in the cast (the picker's chips) and the selected member: `?member=<id>` when she is in the
 * cast, else the first member (null when there is no cast).
 */
export const load: PageServerLoad = async ({ parent, url, locals }) => {
  const { cast } = await parent();
  const library = await runtime().data.characters.list(locals.ownerId);
  const inCast = new Set(cast.members.map((m) => m.characterId));
  const asked = Number(url.searchParams.get('member'));
  const selected = cast.members.find((m) => m.characterId === asked)?.characterId ?? cast.members[0]?.characterId ?? null;
  return {
    candidates: library.filter((c) => !inCast.has(c.id)).map((c) => ({ id: c.id, name: c.name, pictureVersion: c.pictureVersion })),
    selected,
    /** `?add=1` arrives from the context strip's + add chip: open the picker. */
    openPicker: url.searchParams.get('add') === '1',
  };
};

/**
 * A positive whole number from a form field, or null.
 * @param form the posted form
 * @param key the field
 */
function idOf(form: FormData, key: string): number | null {
  const n = Number(form.get(key));
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const actions: Actions = {
  /** Adds one of the user's characters to the cast and shows her panel. */
  add: async ({ request, params, locals }) => {
    const characterId = idOf(await request.formData(), 'characterId');
    if (characterId === null) return refuse(new UserError('Choose a character to add.', 400), 'picker');
    try {
      await runtime().data.cast.add(locals.ownerId, Number(params.id), characterId);
    } catch (e) {
      return refuse(e, 'picker');
    }
    redirect(303, `/stories/${params.id}/cast?member=${characterId}`);
  },

  /** Creates a library character from a name, adds her to the cast and shows her panel; a refusal comes back with the typed name. */
  create: async ({ request, params, locals }) => {
    const name = String((await request.formData()).get('name') ?? '');
    const { data } = runtime();
    const storyId = Number(params.id);
    let characterId: number;
    try {
      // the story first, so a refused story leaves no new character behind
      await data.cast.list(locals.ownerId, storyId);
      characterId = await data.characters.create(locals.ownerId, name);
      await data.cast.add(locals.ownerId, storyId, characterId);
    } catch (e) {
      return refuse(e, 'picker', { name });
    }
    redirect(303, `/stories/${params.id}/cast?member=${characterId}`);
  },

  /** Takes a member out of the cast (her layer with her); the page goes back to the first member. */
  remove: async ({ request, params, locals }) => {
    const characterId = idOf(await request.formData(), 'characterId');
    if (characterId === null) return refuse(new UserError('Choose a member to remove.', 400), 'member');
    try {
      await runtime().data.cast.remove(locals.ownerId, Number(params.id), characterId);
    } catch (e) {
      return refuse(e, 'member');
    }
    redirect(303, `/stories/${params.id}/cast`);
  },

  /** Sets the story's point of view: `narrator` or a member's id. */
  pov: async ({ request, params, locals }) => {
    const value = (await request.formData()).get('pov');
    const characterId = value === 'narrator' ? null : Number(value);
    if (characterId !== null && !(Number.isInteger(characterId) && characterId > 0)) return refuse(new UserError('Choose the narrator or a member.', 400), 'pov');
    try {
      await runtime().data.cast.setPov(locals.ownerId, Number(params.id), characterId);
    } catch (e) {
      return refuse(e, 'pov');
    }
    return { ok: true as const, scope: 'pov' as const };
  },
};

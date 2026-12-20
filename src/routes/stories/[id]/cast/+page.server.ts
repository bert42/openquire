import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { personScope, suggestionScope, type CastScope } from '#lib/results/scopes';
import { UserError } from '#lib/server/data';

const refuse = refuser<CastScope>();

/**
 * The library characters not in the cast (the picker's chips) and the selected member: `?member=<id>` when she is in the
 * cast, else the first member (null when there is no cast); and the "From the chapters" block (the cast suggestions).
 */
export const load: PageServerLoad = async ({ parent, url, locals, params, depends }) => {
  depends('openquire:cast-suggestions');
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
    castSuggestions: await runtime().data.castSuggestions.state(locals.ownerId, Number(params.id)),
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

  /** Starts a cast run that reads the newest chapter; the block follows it. */
  suggestCast: async ({ request, params, locals }) => {
    const replace = (await request.formData()).get('replace') === '1';
    try {
      await runtime().data.castSuggestions.suggest(locals.ownerId, Number(params.id), replace);
    } catch (e) {
      return refuse(e, 'run');
    }
    return { ok: true as const, scope: 'run' as const };
  },

  /** Starts a cast run that reads every chapter. */
  distillCast: async ({ request, params, locals }) => {
    const replace = (await request.formData()).get('replace') === '1';
    try {
      await runtime().data.castSuggestions.distill(locals.ownerId, Number(params.id), replace);
    } catch (e) {
      return refuse(e, 'run');
    }
    return { ok: true as const, scope: 'run' as const };
  },

  /** Stops the story's live cast run (nothing is stored from it). */
  stopCast: async ({ params, locals }) => {
    try {
      await runtime().data.castSuggestions.stop(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'run');
    }
    return { scope: 'run' as const };
  },

  /** Applies one cast suggestion to the member's text as it is now. */
  applyCast: async ({ request, locals }) => {
    const id = idOf(await request.formData(), 'suggestion');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    try {
      await runtime().data.castSuggestions.apply(locals.ownerId, id);
    } catch (e) {
      return refuse(e, suggestionScope(id));
    }
    return { scope: suggestionScope(id) };
  },

  /** Skips one cast suggestion. */
  skipCast: async ({ request, locals }) => {
    const id = idOf(await request.formData(), 'suggestion');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    try {
      await runtime().data.castSuggestions.skip(locals.ownerId, id);
    } catch (e) {
      return refuse(e, suggestionScope(id));
    }
    return { scope: suggestionScope(id) };
  },

  /** Applies every applicable suggestion of the shown set. */
  applyAllCast: async ({ params, locals }) => {
    try {
      const counts = await runtime().data.castSuggestions.applyAll(locals.ownerId, Number(params.id));
      return { ok: true as const, scope: 'cards' as const, ...counts };
    } catch (e) {
      return refuse(e, 'cards');
    }
  },

  /** Adds a proposed person to the cast: the library character of that name, else a new one with the drafted sheet. */
  addPerson: async ({ request, locals }) => {
    const id = idOf(await request.formData(), 'person');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    try {
      const { characterId } = await runtime().data.castSuggestions.addPerson(locals.ownerId, id);
      return { ok: true as const, scope: personScope(id), characterId };
    } catch (e) {
      return refuse(e, personScope(id));
    }
  },

  /** Skips a proposed person. */
  skipPerson: async ({ request, locals }) => {
    const id = idOf(await request.formData(), 'person');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    try {
      await runtime().data.castSuggestions.skipPerson(locals.ownerId, id);
    } catch (e) {
      return refuse(e, personScope(id));
    }
    return { scope: personScope(id) };
  },

  /** Puts one character's four texts back to an earlier version (her texts now are kept as a version first). */
  restoreCast: async ({ request, locals }) => {
    const id = idOf(await request.formData(), 'snapshot');
    if (id === null) return refuse(new UserError('Snapshot not found', 400), 'history');
    try {
      await runtime().data.castSuggestions.restore(locals.ownerId, id);
    } catch (e) {
      return refuse(e, 'history');
    }
    return { scope: 'history' as const };
  },
};

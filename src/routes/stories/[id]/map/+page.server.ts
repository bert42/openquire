import type { Actions, PageServerLoad } from './$types';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { MapScope } from '#lib/results/scopes';

const refuse = refuser<MapScope>();

/** The story's map: its standing, chapters with their facts, themes and always-present cast. */
export const load: PageServerLoad = async ({ params, locals }) => {
  return await runtime().data.storymap.view(locals.ownerId, Number(params.id));
};

export const actions: Actions = {
  /** Starts the map: reads the chapters that are new or changed, then names the themes. */
  draw: async ({ params, locals }) => {
    try {
      await runtime().data.storymap.draw(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'map');
    }
    return { ok: true as const, scope: 'map' as const };
  },

  /** Reads every chapter again, then names the themes; the stored facts stay drawn until replaced. */
  redraw: async ({ params, locals }) => {
    try {
      await runtime().data.storymap.redraw(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'map');
    }
    return { ok: true as const, scope: 'map' as const };
  },

  /** Stops the story's live map run; what is stored stays. */
  stop: async ({ params, locals }) => {
    try {
      await runtime().data.storymap.stop(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'map');
    }
    return { ok: true as const, scope: 'map' as const };
  },
};

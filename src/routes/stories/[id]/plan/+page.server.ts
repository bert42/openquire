import { error, redirect } from '@sveltejs/kit';
import { UserError } from '#lib/server/data';
import type { Actions, PageServerLoad } from './$types';
import { refuse } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/** A posted card id, or null. */
function idOf(form: FormData): number | null {
  const raw = form.get('id');
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

/** A posted non-negative whole number, or null. */
function indexOf(form: FormData, name: string): number | null {
  const raw = form.get(name);
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw);
}

/** The story's plan: premise, written rows and planned cards. */
export const load: PageServerLoad = async ({ params, locals }) => {
  const plan = await runtime().data.plan.state(locals.ownerId, Number(params.id));
  if (!plan) error(404, 'Story not found');
  return { plan };
};

export const actions: Actions = {
  /** Appends an empty planned card. */
  addChapter: async ({ params, locals }) => {
    try {
      await runtime().data.plan.addChapter(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const };
  },

  /** Moves a planned card up or down. */
  moveChapter: async ({ params, request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    const dir = String(form.get('dir') ?? '');
    if (id === null) return refuse(new UserError('Planned chapter not found', 404), 'plan');
    try {
      await runtime().data.plan.moveChapter(locals.ownerId, id, dir);
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const };
  },

  /** Deletes a planned card. */
  removeChapter: async ({ params, request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    if (id === null) return refuse(new UserError('Planned chapter not found', 404), 'plan');
    try {
      await runtime().data.plan.removeChapter(locals.ownerId, id);
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const };
  },

  /** Asks the writer for directions from the count, kind and lean posted. */
  ask: async ({ params, request, locals }) => {
    const form = await request.formData();
    const kind = form.get('kind') === 'ending' ? 'ending' : 'next';
    const count = Number(form.get('count'));
    const lean = String(form.get('lean') ?? '');
    try {
      const { generationId } = await runtime().data.plan.ask(locals.ownerId, Number(params.id), { kind, count, lean });
      return { ok: true, scope: 'ask' as const, generationId };
    } catch (e) {
      return refuse(e, 'ask');
    }
  },

  /** Takes a direction into the outline. */
  takeDirection: async ({ params, request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    try {
      await runtime().data.plan.takeDirection(locals.ownerId, id);
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const, toast: { message: 'Added to the plan', category: 'success' as const } };
  },

  /** Adds one beat of a direction to a planned card (target: its id) or to a new card (target: new). */
  addBeat: async ({ request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    const c = indexOf(form, 'c');
    const b = indexOf(form, 'b');
    const rawTarget = String(form.get('target') ?? '');
    const target = rawTarget === 'new' ? ('new' as const) : indexOf(form, 'target');
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    if (c === null || b === null || target === null) return refuse(new UserError('That beat is no longer there.', 404), 'plan');
    try {
      const { cardId, number } = await runtime().data.plan.addBeat(locals.ownerId, id, c, b, target);
      const message = target === 'new' ? `Added as Chapter ${number}` : `Added to Chapter ${number}`;
      return { ok: true, scope: 'plan' as const, cardId, toast: { message, category: 'success' as const } };
    } catch (e) {
      return refuse(e, 'plan');
    }
  },

  /** Adds one chapter of a direction as a new planned card. */
  addDirectionChapter: async ({ request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    const c = indexOf(form, 'c');
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    if (c === null) return refuse(new UserError('That beat is no longer there.', 404), 'plan');
    try {
      const { cardId, number } = await runtime().data.plan.addDirectionChapter(locals.ownerId, id, c);
      return { ok: true, scope: 'plan' as const, cardId, toast: { message: `Added as Chapter ${number}`, category: 'success' as const } };
    } catch (e) {
      return refuse(e, 'plan');
    }
  },

  /** Undoes the add of one beat of a direction. */
  removeBeat: async ({ request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    const c = indexOf(form, 'c');
    const b = indexOf(form, 'b');
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    if (c === null || b === null) return refuse(new UserError('That beat is no longer there.', 404), 'plan');
    try {
      const { removed, number } = await runtime().data.plan.removeBeat(locals.ownerId, id, c, b);
      const message = !removed ? 'That line was changed or deleted since, so nothing was removed' : number === null ? 'Removed from the plan' : `Removed from Chapter ${number}`;
      return { ok: true, scope: 'plan' as const, toast: { message, category: removed ? ('success' as const) : ('info' as const) } };
    } catch (e) {
      return refuse(e, 'plan');
    }
  },

  /** Undoes the add of a whole chapter of a direction. */
  removeDirectionChapter: async ({ request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    const c = indexOf(form, 'c');
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    if (c === null) return refuse(new UserError('That beat is no longer there.', 404), 'plan');
    try {
      const { removed } = await runtime().data.plan.removeDirectionChapter(locals.ownerId, id, c);
      const message = removed ? 'Removed from the plan' : 'That chapter was changed since, so it stays in the plan';
      return { ok: true, scope: 'plan' as const, toast: { message, category: removed ? ('success' as const) : ('info' as const) } };
    } catch (e) {
      return refuse(e, 'plan');
    }
  },

  /** Dismisses one direction. */
  dismissDirection: async ({ params, request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    if (id === null) return refuse(new UserError('Direction not found', 404), 'plan');
    try {
      await runtime().data.plan.dismissDirection(locals.ownerId, id);
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const };
  },

  /** Dismisses every direction of one ask. */
  dismissRun: async ({ params, request, locals }) => {
    const form = await request.formData();
    const runId = idOf(form);
    if (runId === null) return refuse(new UserError('Ask not found', 404), 'plan');
    try {
      await runtime().data.plan.dismissRun(locals.ownerId, Number(params.id), runId);
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'plan' as const };
  },

  /** Use in guide: adds the card to the story's active guide and goes to the Workspace. */
  useInGuide: async ({ params, request, locals }) => {
    const form = await request.formData();
    const id = idOf(form);
    if (id === null) return refuse(new UserError('Planned chapter not found', 404), 'plan');
    try {
      await runtime().data.plan.useInGuide(locals.ownerId, Number(params.id), id);
    } catch (e) {
      return refuse(e, 'plan');
    }
    throw redirect(303, `/stories/${params.id}`);
  },

  /** Keeps the newest ask's prose reply as a draft and goes to the Workspace, where it shows. */
  useReplyAsDraft: async ({ params, locals }) => {
    try {
      await runtime().data.plan.useReplyAsDraft(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'ask');
    }
    throw redirect(303, `/stories/${params.id}`);
  },

  /** Stops the story's live ask. */
  stopAsk: async ({ params, locals }) => {
    try {
      await runtime().data.plan.stopAsk(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'plan');
    }
    return { ok: true, scope: 'ask' as const };
  },
};

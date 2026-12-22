import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { failure, noticed, refuser } from '#lib/server/respond';
import type { WriterScope } from '#lib/results/scopes';
import { runtime } from '#lib/server/runtime';
import { MODEL_SETTINGS_FIELDS, type ModelSettingsDraft, type ModelSettingsResult } from '#lib/components/settings/types';

const refuse = refuser<WriterScope>();

/**
 * Where the story stands with its chapter summaries (the Older chapters card), its banned phrases as typed, the story's own writer settings (null when it uses the global ones), the global ones, the saved connections and the
 * models of the story's own connection; a listing failure is a warning.
 */
export const load: PageServerLoad = async ({ params, locals }) => {
  const { data } = runtime();
  const [state, global, conns, summaries, story] = await Promise.all([
    data.writer.forStory(locals.ownerId, Number(params.id)),
    data.writer.global(),
    data.connections.list(),
    data.summaries.standing(locals.ownerId, Number(params.id)),
    data.stories.get(locals.ownerId, Number(params.id)),
  ]);
  const listed = state?.override ? await data.connections.models(state.override.connection_id) : { models: [], warning: undefined };
  const connectionId = state?.override ? state.override.connection_id : global.connection_id;
  const connectionStatus = connectionId === null ? null : await data.connections.status(connectionId);
  return {
    override: state?.override ?? null,
    global,
    conns: conns.map((c) => ({ id: c.id, name: c.name })),
    models: listed.models,
    warning: listed.warning ?? null,
    connectionStatus,
    summaries,
    bannedPhrases: story?.banned_phrases ?? '',
  };
};

export const actions: Actions = {
  /** Saves the Older chapters card: whether older chapters go as summaries and how many stay in full. Starts nothing. */
  olderChapters: async ({ request, params, locals }) => {
    const form = await request.formData();
    const raw = form.get('full');
    const full = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
    try {
      await runtime().data.summaries.setOptions(locals.ownerId, Number(params.id), { on: form.get('on') !== null, full });
    } catch (e) {
      return refuse(e, 'older');
    }
    return { ok: true as const, scope: 'older' as const };
  },

  /** Starts the editor on the chapters that have no summary, one after another. */
  catchUp: async ({ params, locals }) => {
    try {
      await runtime().data.summaries.catchUp(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'summaries');
    }
    return { ok: true as const, scope: 'summaries' as const };
  },

  /** Stops the story's summary runs; what is written stays. */
  stopSummaries: async ({ params, locals }) => {
    try {
      await runtime().data.summaries.stop(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'summaries');
    }
    return { ok: true as const, scope: 'summaries' as const };
  },

  /** Switches the story's own writer settings on (a copy of the global ones) or off. */
  override: async ({ request, params, locals }) => {
    const on = (await request.formData()).get('on') !== null;
    try {
      await runtime().data.writer.setOverride(locals.ownerId, Number(params.id), on);
    } catch (e) {
      return failure(e);
    }
    return { ok: true as const };
  },

  /** Validates and saves the story's own writer settings; a refusal carries the typed values and the offending field. */
  save: async ({ request, params, locals }) => {
    const form = await request.formData();
    const text = (k: string) => (typeof form.get(k) === 'string' ? (form.get(k) as string) : '');
    const values = Object.fromEntries(MODEL_SETTINGS_FIELDS.map((k) => [k, text(k)])) as ModelSettingsDraft;
    try {
      await runtime().data.writer.save(locals.ownerId, Number(params.id), Object.fromEntries(form));
    } catch (e) {
      const f = failure(e);
      return fail(f.status, { ...f.data, values } satisfies NonNullable<ModelSettingsResult>);
    }
    return noticed('Writer settings saved') satisfies NonNullable<ModelSettingsResult>;
  },
};

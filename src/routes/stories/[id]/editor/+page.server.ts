import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { failure } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { MODEL_SETTINGS_FIELDS, type ModelSettingsDraft, type ModelSettingsResult } from '#lib/components/settings/types';

/**
 * The story's own editor settings (null when it uses the global ones), the global ones, the saved connections and the
 * models of the story's own connection; a listing failure is a warning.
 */
export const load: PageServerLoad = async ({ params, locals }) => {
  const { data } = runtime();
  const [state, global, conns] = await Promise.all([data.editor.forStory(locals.ownerId, Number(params.id)), data.editor.global(), data.connections.list()]);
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
  };
};

export const actions: Actions = {
  /** Switches the story's own editor settings on (a copy of the global ones) or off. */
  override: async ({ request, params, locals }) => {
    const on = (await request.formData()).get('on') !== null;
    try {
      await runtime().data.editor.setOverride(locals.ownerId, Number(params.id), on);
    } catch (e) {
      return failure(e);
    }
    return { ok: true as const };
  },

  /** Validates and saves the story's own editor settings; a refusal carries the typed values and the offending field. */
  save: async ({ request, params, locals }) => {
    const form = await request.formData();
    const text = (k: string) => (typeof form.get(k) === 'string' ? (form.get(k) as string) : '');
    const values = Object.fromEntries(MODEL_SETTINGS_FIELDS.map((k) => [k, text(k)])) as ModelSettingsDraft;
    try {
      await runtime().data.editor.save(locals.ownerId, Number(params.id), Object.fromEntries(form));
    } catch (e) {
      const f = failure(e);
      return fail(f.status, { ...f.data, values } satisfies NonNullable<ModelSettingsResult>);
    }
    return { ok: true, toast: { message: 'Editor settings saved', category: 'success' } } satisfies NonNullable<ModelSettingsResult>;
  },
};

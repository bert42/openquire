import type { Actions, PageServerLoad } from './$types';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { MODEL_SETTINGS_FIELDS, type ModelSettingsDraft, type SettingsForm } from '#lib/components/settings/types';
import type { SettingsScope } from '#lib/results/scopes';

const refuse = refuser<SettingsScope>();

/** Reads the posted form as a plain object of fields. */
async function fieldsOf(request: Request): Promise<Record<string, FormDataEntryValue>> {
  return Object.fromEntries(await request.formData());
}

/** Reads a posted field as text, or ''. */
function text(fields: Record<string, FormDataEntryValue>, key: string): string {
  const v = fields[key];
  return typeof v === 'string' ? v : '';
}

/**
 * The global editor settings, the saved connections and the models of the editor's connection; a listing failure is a
 * warning.
 */
export const load: PageServerLoad = async () => {
  const { data } = runtime();
  const [rows, editor] = await Promise.all([data.connections.list(), data.editor.global()]);
  const listed = await data.connections.models(editor.connection_id);
  const connectionStatus = editor.connection_id === null ? null : await data.connections.status(editor.connection_id);
  return { rows, editor, models: listed.models, warning: listed.warning ?? null, connectionStatus };
};

export const actions: Actions = {
  /** Validates and saves the global editor settings; a refusal carries the typed values and the offending field. */
  saveEditor: async ({ request, locals }) => {
    const fields = await fieldsOf(request);
    const values = Object.fromEntries(MODEL_SETTINGS_FIELDS.map((k) => [k, text(fields, k)])) as ModelSettingsDraft;
    try {
      await runtime().data.editor.save(locals.ownerId, null, fields);
    } catch (e) {
      return refuse(e, 'editor', { values });
    }
    return noticed('Editor settings saved', { scope: 'editor' as const }) satisfies NonNullable<SettingsForm>;
  },
};

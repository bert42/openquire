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
 * The global writer settings, the saved connections and the models of the writer's connection; a listing failure is a
 * warning.
 */
export const load: PageServerLoad = async () => {
  const { data } = runtime();
  const [rows, writer, trial] = await Promise.all([data.connections.list(), data.writer.global(), data.trial.status()]);
  const listed = await data.connections.models(writer.connection_id);
  const connectionStatus = writer.connection_id === null ? null : await data.connections.status(writer.connection_id);
  return { rows, writer, models: listed.models, warning: listed.warning ?? null, connectionStatus, trial };
};

export const actions: Actions = {
  /** Validates and saves the global writer settings; a refusal carries the typed values and the offending field. */
  saveWriter: async ({ request, locals }) => {
    const fields = await fieldsOf(request);
    const values = Object.fromEntries(MODEL_SETTINGS_FIELDS.map((k) => [k, text(fields, k)])) as ModelSettingsDraft;
    try {
      await runtime().data.writer.save(locals.ownerId, null, fields);
    } catch (e) {
      return refuse(e, 'writer', { values });
    }
    return noticed('Writer settings saved', { scope: 'writer' as const }) satisfies NonNullable<SettingsForm>;
  },
};

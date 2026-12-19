import type { Actions, PageServerLoad } from './$types';
import type { PictureSettingsDraft, PictureSettingsResult } from '#lib/components/settings/types';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { SettingsScope } from '#lib/results/scopes';

const refuse = refuser<SettingsScope>();

/** The form fields the refusal carries back. */
const FIELDS = ['connection_id', 'model', 'model_custom', 'size', 'style', 'sceneStyle'] as const;

/** Reads a posted field as text, or ''. */
function text(fields: Record<string, FormDataEntryValue>, key: string): string {
  const v = fields[key];
  return typeof v === 'string' ? v : '';
}

/** The picture settings, the saved connections, the models of the picture connection and the default styles. */
export const load: PageServerLoad = async () => {
  const { data } = runtime();
  const [rows, settings] = await Promise.all([data.connections.list(), data.pictures.settings()]);
  const listed = await data.connections.models(settings.connectionId);
  return { rows, settings, defaultStyle: await data.pictures.defaultStyle(), defaultSceneStyle: await data.pictures.defaultSceneStyle(), models: listed.models, warning: listed.warning ?? null };
};

export const actions: Actions = {
  /** Validates and saves the global picture settings; a refusal carries the typed values and the offending field. */
  savePictures: async ({ request }) => {
    const form = await request.formData();
    const fields = Object.fromEntries(form);
    const values = Object.fromEntries(FIELDS.map((k) => [k, text(fields, k)])) as PictureSettingsDraft;
    try {
      await runtime().data.pictures.saveSettings(form);
    } catch (e) {
      return refuse(e, 'pictures', { values });
    }
    return noticed('Picture settings saved', { scope: 'pictures' as const }) satisfies NonNullable<PictureSettingsResult>;
  },
};

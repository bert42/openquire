import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { ConnectionDraft, SettingsForm } from '#lib/components/settings/types';
import { connectionScope, testScope, type SettingsScope } from '#lib/results/scopes';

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
 * Parses the connection id of a test or delete post.
 * @param fields the posted fields
 * @throws UserError 404 unless it is a whole number
 */
function idOf(fields: Record<string, FormDataEntryValue>): number {
  const t = text(fields, 'id').trim();
  if (!/^\d+$/.test(t)) throw new UserError('Connection not found.', 404);
  return Number(t);
}

/** The saved connections (keys masked; the full key never leaves the server), and whether this is the hosted mode. */
export const load: PageServerLoad = async () => {
  const rt = runtime();
  return { rows: await rt.data.connections.list(), hosted: rt.config.mode === 'hosted' };
};

export const actions: Actions = {
  /** Adds a connection (or saves the edit when the form carries an id), then tests it and answers with the verdict. */
  save: async ({ request }) => {
    const fields = await fieldsOf(request);
    const idText = text(fields, 'id').trim();
    const draft: ConnectionDraft = {
      ...(idText && /^\d+$/.test(idText) ? { id: Number(idText) } : {}),
      name: text(fields, 'name'),
      baseUrl: text(fields, 'baseUrl'),
      apiKeyEnv: text(fields, 'apiKeyEnv'),
      timeoutMs: text(fields, 'timeoutMs') || '120000',
      extraHeaders: text(fields, 'extraHeaders') || '{}',
    };
    const scope = draft.id === undefined ? ('new' as const) : connectionScope(draft.id);
    try {
      const { verdict } = await runtime().data.connections.saveAndTest(fields);
      const saveVerdict =
        verdict.status === 'works'
          ? { status: 'works' as const, count: verdict.models.length }
          : { status: 'failing' as const, message: verdict.failure.message, hint: verdict.failure.hint };
      return { ok: true, scope, verdict: saveVerdict } satisfies NonNullable<SettingsForm>;
    } catch (e) {
      return refuse(e, scope, { draft });
    }
  },

  /** Deletes a connection. The card goes away with its button, so the page itself shows the notice. */
  delete: async ({ request }) => {
    try {
      await runtime().data.connections.remove(idOf(await fieldsOf(request)));
    } catch (e) {
      return refuse(e, 'delete');
    }
    return noticed('Connection deleted', { scope: 'delete' as const }) satisfies NonNullable<SettingsForm>;
  },

  /** Tests a connection and records its status. */
  test: async ({ request }) => {
    const fields = await fieldsOf(request);
    let id = 0;
    try {
      id = idOf(fields);
      return { ok: true, scope: testScope(id), verdict: await runtime().data.connections.test(id) } satisfies NonNullable<SettingsForm>;
    } catch (e) {
      return refuse(e, testScope(id));
    }
  },

  /** Sends a tiny request to one model of a connection. */
  testModel: async ({ request }) => {
    const fields = await fieldsOf(request);
    let id = 0;
    try {
      id = idOf(fields);
      return { ok: true, scope: testScope(id), tested: await runtime().data.connections.testModel(id, text(fields, 'model')) } satisfies NonNullable<SettingsForm>;
    } catch (e) {
      return refuse(e, testScope(id));
    }
  },
};

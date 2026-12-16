import type { Actions } from './$types';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { ImportScope } from '#lib/results/scopes';

const refuse = refuser<ImportScope>();

/** Chosen files of a form field (empty file inputs post an empty, nameless file), in upload order. */
function filesOf(form: FormData, key: string): File[] {
  return form.getAll(key).filter((v): v is File => v instanceof File && v.size > 0);
}

export const actions: Actions = {
  /** Turns pasted text, .txt/.md files or a SillyTavern chat into chapter candidates for the review table. */
  preview: async ({ request, params, locals }) => {
    const form = await request.formData();
    const source = form.get('source') === 'chat' ? ('chat' as const) : ('text' as const);
    const text = form.get('text');
    try {
      const files = await Promise.all(filesOf(form, 'files').map((f) => f.text()));
      const candidates = await runtime().data.importer.preview(locals.ownerId, Number(params.id), {
        source,
        mode: String(form.get('mode') ?? ''),
        text: typeof text === 'string' ? text : '',
        files,
      });
      return { ok: true, scope: source, candidates };
    } catch (e) {
      return refuse(e, source);
    }
  },

  /** Adds the checked candidates as imported chapters; the page then goes to the story. */
  commit: async ({ request, params, locals }) => {
    let imported: number;
    try {
      imported = await runtime().data.importer.commit(locals.ownerId, Number(params.id), Object.fromEntries(await request.formData()));
    } catch (e) {
      return refuse(e, 'commit');
    }
    return noticed(`Imported ${imported} ${imported === 1 ? 'chapter' : 'chapters'}`, { scope: 'commit' as const, imported });
  },
};

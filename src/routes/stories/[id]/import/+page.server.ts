import type { Actions, PageServerLoad } from './$types';
import { refuser, noticed } from '#lib/server/respond';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';
import type { ImportScope } from '#lib/results/scopes';

const refuse = refuser<ImportScope>();

/** Chosen files of a form field (empty file inputs post an empty, nameless file), in upload order. */
function filesOf(form: FormData, key: string): File[] {
  return form.getAll(key).filter((v): v is File => v instanceof File && v.size > 0);
}

/**
 * Whether the review table offers to build the cast from the imported chapters (the story's editor has a model and a
 * connection), and how many cast suggestions and proposed people are still undecided: building the cast replaces them.
 */
export const load: PageServerLoad = async ({ params, locals }) => {
  const cast = await runtime().data.castSuggestions.state(locals.ownerId, Number(params.id));
  return { canBuildCast: cast.configured, undecidedCast: cast.counts.pending + cast.people.filter((p) => p.state === 'pending').length };
};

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

  /**
   * Adds the checked candidates as imported chapters; the page then goes to the story. With `buildCast` it then starts a
   * cast run over every chapter (starting over any undecided suggestions) and the page goes to the Cast page instead; a
   * run that cannot start leaves the import in place and the notice says why.
   */
  commit: async ({ request, params, locals }) => {
    const form = await request.formData();
    const storyId = Number(params.id);
    let imported: number;
    try {
      imported = await runtime().data.importer.commit(locals.ownerId, storyId, Object.fromEntries(form));
    } catch (e) {
      return refuse(e, 'commit');
    }
    const done = `Imported ${imported} ${imported === 1 ? 'chapter' : 'chapters'}`;
    if (imported === 0 || form.get('buildCast') !== '1') return noticed(done, { scope: 'commit' as const, imported, castStarted: false });
    try {
      await runtime().data.castSuggestions.distill(locals.ownerId, storyId, true);
    } catch (e) {
      const refusal = toUserError(e);
      if (!refusal) throw e;
      return noticed(`${done}. The cast was not built: ${refusal.message}`, { scope: 'commit' as const, imported, castStarted: false }, 'info');
    }
    return noticed(`${done}. The editor is reading them for the cast.`, { scope: 'commit' as const, imported, castStarted: true });
  },
};

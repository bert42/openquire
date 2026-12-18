import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { chapterOfStory } from './chapter';
import { draftOfStory } from './draft';
import { threadOfStory } from './thread';
import type { WorkbenchScope } from '#lib/results/scopes';

const refuse = refuser<WorkbenchScope>();

/** Reads a posted field as text, or ''. */
function text(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === 'string' ? v : '';
}

/** The story id of the route, or a 404 refusal. */
function storyIdOf(param: string): number {
  if (!/^\d+$/.test(param)) throw new UserError('Story not found', 404);
  return Number(param);
}

/** A posted direction id, or a 404 refusal. */
function directionIdOf(form: FormData): number {
  const raw = text(form, 'id').trim();
  if (!/^\d+$/.test(raw)) throw new UserError('Direction not found', 404);
  return Number(raw);
}

/** A posted chapter or beat index (a non-negative whole number), or a 404 refusal. */
function indexOf(form: FormData, key: string): number {
  const raw = text(form, key).trim();
  if (!/^\d+$/.test(raw)) throw new UserError('That beat is no longer there.', 404);
  return Number(raw);
}

/** The guide box's text posted with an add or a removal, or undefined to use the saved guide. */
function guideOf(form: FormData): string | undefined {
  const v = form.get('guide');
  return typeof v === 'string' ? v : undefined;
}

/**
 * Everything the workbench shows, and the Ideas tab's asks and directions; re-read after every autosave on the page
 * ('openquire:workbench').
 */
export const load: PageServerLoad = async ({ params, locals, depends, url }) => {
  depends('openquire:workbench');
  const data = runtime().data;
  const wb = /^\d+$/.test(params.id) ? await data.workbench.state(locals.ownerId, Number(params.id)) : null;
  if (!wb) error(404, 'Story not found');
  const ideas = await data.plan.ideas(locals.ownerId, wb.story.id);
  if (!ideas) error(404, 'Story not found');
  // the offer after Accept: ?offer=<chapterId>, shown only when it can run
  const from = Number(url.searchParams.get('offer'));
  const offer = Number.isInteger(from) && from > 0 ? await data.notes.offer(locals.ownerId, wb.story.id, from) : null;
  // the guide's progress, for the next-step strip
  return { wb, offer, ideas, guide: await data.guide.progress(locals.ownerId) };
};

export const actions: Actions = {
  /** Swaps a chapter with its neighbour above or below. */
  move: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const id = await chapterOfStory(locals.ownerId, params.id, form.get('id'));
      const direction = text(form, 'direction');
      if (direction !== 'up' && direction !== 'down') throw new UserError('Direction must be up or down.', 400);
      await runtime().data.chapters.move(id, direction);
    } catch (e) {
      return refuse(e, 'storyline');
    }
    return { ok: true, scope: 'storyline' as const };
  },

  /**
   * Moves a chapter to a 1-based position (drag and drop in the storyline). A chapter deleted meanwhile (in another
   * tab) is refused with a 409, so the stale storyline puts it back instead of pretending it moved.
   */
  moveTo: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const id = await chapterOfStory(locals.ownerId, params.id, form.get('id'));
      const position = text(form, 'position').trim();
      if (!/^\d+$/.test(position) || Number(position) < 1) throw new UserError('Position must be a positive whole number.', 400);
      if ((await runtime().data.chapters.get(id))?.deleted_at) throw new UserError('This chapter was deleted; reload the page', 409);
      await runtime().data.chapters.moveTo(id, Number(position));
    } catch (e) {
      return refuse(e, 'storyline');
    }
    return { ok: true, scope: 'storyline' as const };
  },

  /** Moves a chapter to the trash (the storyline asks first). */
  delete: async ({ request, params, locals }) => {
    try {
      await runtime().data.chapters.remove(await chapterOfStory(locals.ownerId, params.id, (await request.formData()).get('id')));
    } catch (e) {
      return refuse(e, 'storyline');
    }
    return { ok: true, scope: 'storyline' as const };
  },

  /**
   * Ask: sends the question box's current text (posted with the click, so text typed since the last autosave counts)
   * and starts the answer; the page follows its stream.
   */
  ask: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const question = form.get('question');
      const { generationId } = await runtime().data.workbench.ask(threadId, typeof question === 'string' ? question : undefined);
      return { ok: true, scope: 'brainstorm' as const, generationId };
    } catch (e) {
      return refuse(e, 'brainstorm');
    }
  },

  /**
   * Use as guide: the latest answer becomes the guide, or is added after the guide box's current text (posted with
   * the click). Returns the saved guide.
   */
  useAsGuide: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const current = form.get('guide');
      const { guide } = await runtime().data.workbench.useAsGuide(threadId, typeof current === 'string' ? current : undefined);
      return noticed('Answer copied to the guide', { scope: 'brainstorm' as const, guide });
    } catch (e) {
      return refuse(e, 'brainstorm');
    }
  },

  /** Use as draft: the latest answer becomes the next draft version, as it is; no model runs. */
  useAsDraft: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const { draftId } = await runtime().data.workbench.useAsDraft(threadId);
      return noticed('Answer copied to a new draft version', { scope: 'brainstorm' as const, draftId });
    } catch (e) {
      return refuse(e, 'brainstorm');
    }
  },

  /**
   * Use in guide (the planned line above the guide): the planned chapter's title and beats are added to the guide box's
   * current text (posted with the click), and this thread is marked as writing that card.
   */
  usePlanned: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      if (!/^\d+$/.test(params.id)) throw new UserError('Story not found', 404);
      const card = Number(text(form, 'card'));
      if (!Number.isInteger(card) || card <= 0) throw new UserError('Planned chapter not found', 404);
      const current = form.get('guide');
      const { guide } = await runtime().data.plan.useInGuide(locals.ownerId, Number(params.id), card, typeof current === 'string' ? current : undefined);
      return noticed('Planned chapter copied to the guide', { scope: 'planned' as const, guide });
    } catch (e) {
      return refuse(e, 'planned');
    }
  },

  /**
   * Generate (from the guide block) and Regenerate (from the draft card, posting from=draft so its refusals show under
   * the draft): the guide box's current text travels with the click, is saved, and a new draft version starts; the
   * page follows its stream.
   */
  generate: async ({ request, params, locals }) => {
    const form = await request.formData();
    const scope = form.get('from') === 'draft' ? ('draft' as const) : ('guide' as const);
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const guide = form.get('guide');
      const { generationId } = await runtime().data.workbench.generate(threadId, typeof guide === 'string' ? guide : undefined);
      return { ok: true, scope, generationId };
    } catch (e) {
      return refuse(e, scope);
    }
  },

  /**
   * Sets this chapter's point of view: 'story' (follow the story), 'narrator', or a cast member's id. Sends nothing to
   * a model; the page re-reads the strip and the control.
   */
  setPov: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const raw = text(form, 'choice');
      const choice = raw === 'story' || raw === 'narrator' ? raw : /^\d+$/.test(raw) ? Number(raw) : null;
      if (choice === null) throw new UserError('Choose the narrator or a member.', 400);
      await runtime().data.workbench.setPov(locals.ownerId, threadId, choice);
    } catch (e) {
      return refuse(e, 'pov');
    }
    return { ok: true, scope: 'pov' as const };
  },

  /** ‹ and ›: shows another draft version of the thread. */
  selectDraft: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const threadId = await threadOfStory(locals.ownerId, params.id, form.get('thread'));
      const draft = text(form, 'draft');
      if (!/^\d+$/.test(draft)) throw new UserError('Draft not found', 404);
      await runtime().data.workbench.selectDraft(threadId, Number(draft));
    } catch (e) {
      return refuse(e, 'draft');
    }
    return { ok: true, scope: 'draft' as const };
  },

  /** Revert to generated: drops the draft's hand edit. */
  revert: async ({ request, params, locals }) => {
    try {
      await runtime().data.workbench.revert(await draftOfStory(locals.ownerId, params.id, (await request.formData()).get('draft')));
    } catch (e) {
      return refuse(e, 'draft');
    }
    return { ok: true, scope: 'draft' as const };
  },

  /**
   * Accept as chapter: the draft becomes the story's next chapter and a fresh thread opens. The edit box's text travels
   * with the click while it is open (with `base`, the base token the box knew), so text typed just before is part of
   * the chapter. The draft card is gone
   * afterwards, so the page shows the notice.
   */
  accept: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const draftId = await draftOfStory(locals.ownerId, params.id, form.get('draft'));
      const typed = form.get('text');
      const base = form.get('base');
      // the typed text is based on the latest step the edit box knew; without one it is refused if it would change the text
      const { chapterId, position } = await runtime().data.workbench.accept(draftId, typeof typed === 'string' ? typed : undefined, typeof base === 'string' && /^(0|\d+\.\d+)$/.test(base) ? base : null);
      return noticed(`Chapter ${position} accepted`, { scope: 'draft' as const, offer: chapterId });
    } catch (e) {
      return refuse(e, 'draft');
    }
  },

  /**
   * Where next? from the Ideas tab: asks the writer for directions for the next chapters (count and lean posted); the
   * panel follows the run. Named apart from the brainstorm's `ask`.
   */
  askNext: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const { generationId } = await runtime().data.plan.ask(locals.ownerId, storyIdOf(params.id), { kind: 'next', count: Number(text(form, 'count')), lean: text(form, 'lean') });
      return { ok: true, scope: 'ideas' as const, generationId };
    } catch (e) {
      return refuse(e, 'ideas');
    }
  },

  /** Stops the story's live ask (Stop in the Ideas tab). */
  stopAskNext: async ({ params, locals }) => {
    try {
      await runtime().data.plan.stopAsk(locals.ownerId, storyIdOf(params.id));
    } catch (e) {
      return refuse(e, 'ideas');
    }
    return { ok: true, scope: 'ideas' as const };
  },

  /** Dismisses one direction shown in the Ideas tab. */
  dismissIdea: async ({ request, locals }) => {
    const form = await request.formData();
    try {
      await runtime().data.plan.dismissDirection(locals.ownerId, directionIdOf(form));
    } catch (e) {
      return refuse(e, 'ideas');
    }
    return { ok: true, scope: 'ideas' as const };
  },

  /**
   * "+" on a beat in the Ideas tab: the beat goes on a new last line of the guide box's current text (posted with the
   * click) and is marked used. Returns the saved guide.
   */
  addIdeaBeat: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const { guide } = await runtime().data.plan.guideAddBeat(locals.ownerId, storyIdOf(params.id), directionIdOf(form), indexOf(form, 'c'), indexOf(form, 'b'), guideOf(form));
      return { ok: true, scope: 'ideas' as const, guide };
    } catch (e) {
      return refuse(e, 'ideas');
    }
  },

  /**
   * "+ all" on a direction's chapter in the Ideas tab: every unused beat of it goes into the guide (its title first when
   * the guide is blank). Returns the saved guide.
   */
  addIdeaChapter: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const { guide, added } = await runtime().data.plan.guideAddChapter(locals.ownerId, storyIdOf(params.id), directionIdOf(form), indexOf(form, 'c'), guideOf(form));
      return noticed(added === 1 ? '1 beat added to the guide' : `${added} beats added to the guide`, { scope: 'ideas' as const, guide });
    } catch (e) {
      return refuse(e, 'ideas');
    }
  },

  /**
   * "−" on a beat this chapter's guide took: its line comes out of the guide when it is still unchanged, and the mark is
   * cleared either way. Returns the saved guide.
   */
  removeIdeaBeat: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      const { guide } = await runtime().data.plan.guideRemoveBeat(locals.ownerId, storyIdOf(params.id), directionIdOf(form), indexOf(form, 'c'), indexOf(form, 'b'), guideOf(form));
      return { ok: true, scope: 'ideas' as const, guide };
    } catch (e) {
      return refuse(e, 'ideas');
    }
  },

  /** Appends a brainstorm selection to the idea pad under a heading naming its chapter. */
  appendToPad: async ({ request, params, locals }) => {
    const form = await request.formData();
    try {
      await runtime().data.stories.appendToPad(locals.ownerId, Number(params.id), text(form, 'text'), text(form, 'chapter'));
    } catch (e) {
      return refuse(e, 'pad');
    }
    return noticed('Saved to idea pad', { scope: 'pad' as const });
  },
};

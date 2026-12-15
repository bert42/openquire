import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { failure } from './respond';
import { runtime } from './runtime';

/**
 * The create-story form action of /stories/new: creates the story with its picked and new characters and goes to its
 * page, or refuses with the message and what was typed and picked (the title, the picked ids, the new names).
 * @param event the form action's request event
 */
export async function createStoryAction({ request, locals }: RequestEvent) {
  const form = await request.formData();
  const text = (k: string) => (typeof form.get(k) === 'string' ? (form.get(k) as string) : '');
  const texts = (k: string) => form.getAll(k).filter((v): v is string => typeof v === 'string');
  const fields = { title: text('title'), characters: texts('characters'), newCharacter: texts('newCharacter') };
  let id: number;
  try {
    id = await runtime().data.stories.create(locals.ownerId, fields);
  } catch (e) {
    const f = failure(e);
    return fail(f.status, { ...f.data, values: fields });
  }
  redirect(303, `/stories/${id}`);
}

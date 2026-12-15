import { UserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/**
 * Reads the chapter id posted by a storyline control and checks that the chapter belongs to the story of the URL and
 * that the story belongs to the requester.
 * @param ownerId the requester
 * @param storyIdText the story id from the URL
 * @param idText the posted chapter id
 * @returns the chapter id
 * @throws UserError 404 'Chapter not found' otherwise
 */
export async function chapterOfStory(ownerId: number, storyIdText: string, idText: FormDataEntryValue | null): Promise<number> {
  const { data } = runtime();
  const id = typeof idText === 'string' && /^\d+$/.test(idText) ? Number(idText) : null;
  const storyId = /^\d+$/.test(storyIdText) ? Number(storyIdText) : null;
  const [story, chapter] = await Promise.all([storyId === null ? null : data.stories.get(ownerId, storyId), id === null ? null : data.chapters.get(id)]);
  if (!story || !chapter || chapter.story_id !== story.id) throw new UserError('Chapter not found', 404);
  return chapter.id;
}

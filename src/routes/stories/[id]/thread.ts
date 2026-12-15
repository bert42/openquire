import { UserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/**
 * Reads the thread id posted by a workbench control and checks that the thread belongs to the story of the URL and
 * that the story belongs to the requester. The thread may be archived: the engine refuses that with its own message.
 * @param ownerId the requester
 * @param storyIdText the story id from the URL
 * @param idText the posted thread id
 * @returns the thread id
 * @throws UserError 404 'Thread not found' otherwise
 */
export async function threadOfStory(ownerId: number, storyIdText: string, idText: FormDataEntryValue | null): Promise<number> {
  const { data } = runtime();
  const id = typeof idText === 'string' && /^\d+$/.test(idText) ? Number(idText) : null;
  const storyId = /^\d+$/.test(storyIdText) ? Number(storyIdText) : null;
  const [story, threadStoryId] = await Promise.all([storyId === null ? null : data.stories.get(ownerId, storyId), id === null ? null : data.workbench.threadStory(id)]);
  if (!story || threadStoryId !== story.id) throw new UserError('Thread not found', 404);
  return id!;
}

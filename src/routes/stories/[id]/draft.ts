import { UserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';
import { threadOfStory } from './thread';

/**
 * Reads the draft id posted by a workbench control and checks that its thread belongs to the story of the URL and that
 * the story belongs to the requester. The thread may be archived: the engine refuses that with its own message.
 * @param ownerId the requester
 * @param storyIdText the story id from the URL
 * @param idText the posted draft id
 * @returns the draft id
 * @throws UserError 404 'Draft not found' otherwise; any other error as it was thrown
 */
export async function draftOfStory(ownerId: number, storyIdText: string, idText: FormDataEntryValue | null): Promise<number> {
  const id = typeof idText === 'string' && /^\d+$/.test(idText) ? Number(idText) : null;
  const threadId = id === null ? null : await runtime().data.workbench.draftThread(id);
  if (threadId === null) throw new UserError('Draft not found', 404);
  try {
    await threadOfStory(ownerId, storyIdText, String(threadId));
  } catch (e) {
    // the thread is not the story's (or the story not the requester's): the draft is as good as unknown; anything else
    // is a real fault and goes on to the error page
    if (e instanceof UserError) throw new UserError('Draft not found', 404);
    throw e;
  }
  return id!;
}

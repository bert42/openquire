import { afterAll, beforeAll, expect, test } from 'bun:test';
import { UserError } from '../src/lib/server/errors';
import { draftOfStory } from '../src/routes/stories/[id]/draft';

// The helpers reach the data through runtime(); point its process-wide slot at a stand-in facade.
const SLOT = Symbol.for('openquire.runtime');
const slot = globalThis as unknown as Record<symbol, unknown>;
let saved: unknown;
beforeAll(() => {
  saved = slot[SLOT];
});
afterAll(() => {
  slot[SLOT] = saved;
});

/**
 * Puts a stand-in facade behind runtime(): draft 5 is in thread 7 of story 1, owned by owner 1.
 * @param storyGet what reading the story does
 */
function facade(storyGet: (ownerId: number, id: number) => Promise<unknown>): void {
  slot[SLOT] = {
    data: {
      stories: { get: storyGet },
      workbench: { draftThread: async (id: number) => (id === 5 ? 7 : null), threadStory: async (id: number) => (id === 7 ? 1 : null) },
    },
  };
}

test("a draft of another story, or of another owner's story, is 'Draft not found'", async () => {
  facade(async (ownerId, id) => (ownerId === 1 && id === 1 ? { id: 1 } : null));
  expect(await draftOfStory(1, '1', '5')).toBe(5);
  for (const [owner, story, draft] of [[1, '2', '5'], [2, '1', '5'], [1, '1', '6'], [1, '1', 'x']] as const) {
    const e = await draftOfStory(owner, story, draft).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(UserError);
    expect(e).toMatchObject({ message: 'Draft not found', status: 404 });
  }
});

test('an unexpected fault while checking the draft is not passed off as a 404', async () => {
  const fault = new Error('disk unreadable');
  facade(async () => {
    throw fault;
  });
  expect(await draftOfStory(1, '1', '5').catch((err: unknown) => err)).toBe(fault);
});

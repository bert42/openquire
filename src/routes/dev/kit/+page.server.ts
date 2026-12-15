import { error } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { BUSY_TEXT } from '#lib/server/errors';
import { failure } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/** The e2e build's port: the kit demo exists only there. */
const E2E_PORT = 4399;

/** 404 unless this is the e2e build. */
function onlyInE2e(): void {
  if (runtime().config.port !== E2E_PORT) error(404, 'Not Found');
}

/** The ids e2e/seed.ts wrote next to the scratch database (its SEED_FILE), or a 404 when there are none. */
function seededIds(): { storyId: number; archivedThreadId: number } {
  try {
    return JSON.parse(readFileSync(join(dirname(runtime().config.dbPath), 'seed.json'), 'utf8'));
  } catch {
    error(404, 'Not Found');
  }
}

/** Waits a moment, so the busy state of a button can be seen. */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The feedback kit demo (e2e only): the seeded story's notes and an archived thread to point a failing field at. */
export const load: PageServerLoad = async ({ locals, url }) => {
  onlyInE2e();
  const ids = seededIds();
  const story = await runtime().data.stories.get(locals.ownerId, ids.storyId);
  if (!story) error(404, 'Not Found');
  return { storyId: story.id, notes: story.notes, archivedThreadId: ids.archivedThreadId, origin: url.origin };
};

export const actions: Actions = {
  /** Succeeds after a short wait, with a toast. */
  slow: async () => {
    onlyInE2e();
    await pause(700);
    return { ok: true, toast: { message: 'Done after a while', category: 'success' as const } };
  },
  /** Refuses after a short wait, the way a busy thread does. */
  refuse: async () => {
    onlyInE2e();
    await pause(300);
    return failure(new UserError(BUSY_TEXT, 409));
  },
};

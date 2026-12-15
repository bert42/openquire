import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { generationEvents } from '#lib/server/sse-out';
import { isRunning, runtime, subscribe } from '#lib/server/runtime';

/**
 * The live text of a generation as server-sent events (see generationEvents): replay, live deltas, one end. 404 for
 * an unknown generation.
 */
export const GET: RequestHandler = async ({ params }) => {
  if (!/^\d+$/.test(params.id)) error(404, 'Generation not found');
  const id = Number(params.id);
  const { data } = runtime();
  let gen = await data.generations.get(id);
  if (!gen) error(404, 'Generation not found');
  // A run that ended after that read has already stored how it ended (before it stopped running): read that.
  if (!isRunning(id) && (gen.status === 'pending' || gen.status === 'streaming')) gen = (await data.generations.get(id)) ?? gen;
  return new Response(generationEvents(gen, { isRunning, subscribe }), {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
  });
};

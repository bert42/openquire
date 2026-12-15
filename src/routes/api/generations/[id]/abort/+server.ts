import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { abortGeneration, runtime } from '#lib/server/runtime';

/** Stop: aborts a running generation (its partial text is kept); 204, also when it has already ended. */
export const POST: RequestHandler = async ({ params }) => {
  if (!/^\d+$/.test(params.id)) error(404, 'Generation not found');
  const id = Number(params.id);
  if (!(await runtime().data.generations.get(id))) error(404, 'Generation not found');
  abortGeneration(id);
  return new Response(null, { status: 204 });
};

import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';
import { toRequestView } from '#lib/server/request-view';

/** "What was sent": the stored request of one generation (parameters and every message, verbatim), its size and usage. */
export const load: PageServerLoad = async ({ params }) => {
  const view = /^\d+$/.test(params.id) ? await runtime().data.generations.requestView(Number(params.id)) : null;
  if (!view) error(404, 'Generation not found');
  return toRequestView(view);
};

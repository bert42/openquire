import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { toRequestView } from '#lib/server/request-view';

/**
 * "What was sent" as JSON, for the panel that opens inside a brainstorm answer or a draft card; 404 with the legacy
 * text (plain, shown as a toast) for an unknown generation.
 */
export const GET: RequestHandler = async ({ params }) => {
  const view = /^\d+$/.test(params.id) ? await runtime().data.generations.requestView(Number(params.id)) : null;
  if (!view) return new Response('Generation not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return json(toRequestView(view));
};

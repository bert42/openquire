import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';

/** The ready candidate's bytes, owner-checked; never cached, since the candidate can be replaced. */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  const candidate = Number.isInteger(id) ? await runtime().data.pictures.candidate(locals.ownerId, id) : null;
  if (!candidate) error(404, 'No picture candidate');
  return new Response(new Blob([Uint8Array.from(candidate.bytes)], { type: candidate.mime }), {
    headers: { 'content-type': candidate.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
};

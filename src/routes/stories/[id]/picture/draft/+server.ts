import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** The story picture candidate's bytes, owner-checked; never cached, since the candidate can be replaced. 404 when there is none, or for another owner's story. */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id)) error(404, 'No picture candidate');
  let candidate: { mime: string; bytes: Uint8Array } | null;
  try {
    candidate = await runtime().data.storyPictures.candidate(locals.ownerId, id);
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
  if (!candidate) error(404, 'No picture candidate');
  return new Response(new Blob([Uint8Array.from(candidate.bytes)], { type: candidate.mime }), {
    headers: { 'content-type': candidate.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
};

import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/**
 * Refuses a request from another site.
 * @param request the request
 */
function sameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
}

/** The kept story picture with its stored type; URLs carry ?v=version, so it is cached privately and forever. 404 for none, or another owner's story. */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  const picture = Number.isInteger(id) ? await runtime().data.stories.picture(locals.ownerId, id) : null;
  if (!picture) error(404, 'Picture not found');
  return new Response(new Blob([Uint8Array.from(picture.bytes)], { type: picture.mime }), {
    headers: { 'content-type': picture.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
};

/** Keeps a picture (form field `picture`, optional `position` 0..100; the type is decided by its bytes) and answers the new version. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  sameOrigin(request);
  const form = await request.formData();
  const file = form.get('picture');
  if (!(file instanceof File) || file.size === 0) error(400, 'Choose a picture first.');
  const given = form.get('position');
  const position = typeof given === 'string' && given.trim() !== '' ? Number(given) : undefined;
  try {
    const version = await runtime().data.stories.setPicture(locals.ownerId, Number(params.id), { mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()), position });
    return json({ version });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};

/** Removes the kept picture. */
export const DELETE: RequestHandler = async ({ request, params, locals }) => {
  sameOrigin(request);
  try {
    await runtime().data.stories.removePicture(locals.ownerId, Number(params.id));
    return new Response(null, { status: 204 });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};

import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** Moves the kept picture behind the card: JSON `{ position }`, an integer from 0 (top) to 100 (bottom). Answers 204. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
  const body = (await request.json().catch(() => null)) as { position?: unknown } | null;
  const position = typeof body?.position === 'number' ? body.position : Number.NaN;
  try {
    await runtime().data.stories.setPicturePosition(locals.ownerId, Number(params.id), position);
    return new Response(null, { status: 204 });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};

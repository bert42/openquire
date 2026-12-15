import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';

/** The model runs at work for this owner (pending or streaming), newest first, each with where it shows; never cached. */
export const GET: RequestHandler = async ({ locals }) =>
  json(await runtime().data.activity.live(locals.ownerId), { headers: { 'cache-control': 'no-store' } });

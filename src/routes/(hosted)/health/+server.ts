import type { RequestHandler } from './$types';
import { hostedOr404 } from '#lib/server/hosted/index';

const TEXT = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };

/**
 * The health check (hosted mode only; 404 in local mode): public, no session, no runtime. 200 `ok` when `SELECT 1`
 * works on the accounts database, 503 `not ok` when it does not.
 */
export const GET: RequestHandler = () => {
  const h = hostedOr404();
  try {
    h.accounts.query('SELECT 1').get();
  } catch (e) {
    console.error('Health check failed:', e);
    return new Response('not ok', { status: 503, headers: TEXT });
  }
  return new Response('ok', { status: 200, headers: TEXT });
};

import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { zip } from '#lib/server/export/zip';
import { accountById, hostedOr404 } from '#lib/server/hosted/index';
import { runtime } from '#lib/server/runtime';

/**
 * Download everything (hosted mode only; 404 in local mode): one zip of the account's stories (HTML and JSON), its
 * characters and pictures, and account.json (the address and when the account was made), named
 * openquire-<YYYY-MM-DD>.zip. The request path allows it to a suspended account, keeps it out of the request rate and
 * answers the sixth one within an hour with a 429.
 */
export const GET: RequestHandler = async ({ locals }) => {
  const h = hostedOr404();
  if (!locals.account) redirect(303, '/signin');
  const account = accountById(h.accounts, locals.account.id);
  if (!account) redirect(303, '/signin');
  const files = await runtime().data.account.exportAll(locals.ownerId);
  const about = new TextEncoder().encode(JSON.stringify({ email: account.email, createdAt: account.createdAt }, null, 2));
  const archive = zip([...files, { name: 'account.json', data: about }]);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(archive, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="openquire-${day}.zip"`,
      'cache-control': 'no-store',
    },
  });
};

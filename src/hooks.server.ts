import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { checkLocalOnly } from '#lib/server/guard';
import { hosted, hostedHandle } from '#lib/server/hosted/index';
import { LOCAL_OWNER_ID, runtime } from '#lib/server/runtime';

/**
 * At start, in hosted mode: load the config and open the accounts database, so a missing or bad setting stops the start.
 * In local mode it does nothing.
 */
export const init: ServerInit = () => {
  hosted();
};

/** The hosted request path per hosted state, so a replaced state gets its own. */
const hostedRequests = new WeakMap<object, Handle>();

/**
 * Every request. Hosted mode: the hosted guard, the session and the user's own runtime (see hostedHandle). Local mode:
 * the local-only guard (403 plain text on refusal), then the single local owner.
 */
export const handle: Handle = async ({ event, resolve }) => {
  const h = hosted();
  if (h) {
    let handleHosted = hostedRequests.get(h);
    if (!handleHosted) hostedRequests.set(h, (handleHosted = hostedHandle(h)));
    return handleHosted({ event, resolve });
  }
  const refusal = checkLocalOnly(
    {
      method: event.request.method,
      host: event.request.headers.get('host'),
      secFetchSite: event.request.headers.get('sec-fetch-site'),
      origin: event.request.headers.get('origin'),
    },
    runtime().config.port,
  );
  if (refusal) return new Response(refusal, { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  event.locals.ownerId = LOCAL_OWNER_ID;
  event.locals.account = null;
  event.locals.blog = false;
  return resolve(event);
};

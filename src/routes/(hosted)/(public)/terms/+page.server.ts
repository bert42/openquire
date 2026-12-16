import type { PageServerLoad } from './$types';
import { hostedOr404, legalHtml } from '#lib/server/hosted/index';

/**
 * The Terms of use (hosted mode only; 404 in local mode): public, so a signed-out visitor, a signed-in one and a suspended
 * account all read it. Its text has the operator's name, country and contact and the site's address filled in.
 */
export const load: PageServerLoad = () => ({ html: legalHtml('terms', hostedOr404().config) });

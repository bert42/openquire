import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { hostedOr404, legalHtml, REPOSITORY_URL } from '#lib/server/hosted/index';

/**
 * The Privacy notice (hosted mode only; 404 in local mode): public, so a signed-out visitor, a signed-in one and a suspended
 * account all read it. Its text has the operator's name, country and contact and the site's address filled in.
 */
export const load: PageServerLoad = ({ locals }) => {
  const h = hostedOr404();
  return { html: legalHtml('privacy', h.config), signedIn: locals.account !== null, blog: h.config.hosted!.blogDir !== null, origin: h.config.hosted!.origin, contact: h.config.hosted!.contact, repository: REPOSITORY_URL };
};

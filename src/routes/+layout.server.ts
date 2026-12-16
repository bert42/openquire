import type { LayoutServerLoad } from './$types';

/**
 * What the app's top bar shows in hosted mode: the signed-in address for the account link, and whether to link the blog
 * (only for a signed-in user, when the blog has a visible post). Reads only locals, which the hooks fill: no cookie and no accounts database here; null and false in local mode.
 */
export const load: LayoutServerLoad = ({ locals }) => ({ account: locals.account ? { email: locals.account.email } : null, blog: locals.account !== null && locals.blog === true });

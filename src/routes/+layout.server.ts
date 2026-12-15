import type { LayoutServerLoad } from './$types';

/**
 * The signed-in address for the top bar's account link (hosted mode). Reads only locals, which the hooks fill: no cookie
 * and no accounts database here, and always null in local mode.
 */
export const load: LayoutServerLoad = ({ locals }) => ({ account: locals.account ? { email: locals.account.email } : null });

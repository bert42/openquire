import type { LayoutServerLoad } from './$types';
import { hostedOr404, publicFrame } from '#lib/server/hosted/index';

/**
 * The public pages' frame (hosted mode only; 404 in local mode): what their nav and footer show, read by the chrome
 * from the page data, so no page of this group passes it on by hand.
 */
export const load: LayoutServerLoad = (event) => ({ frame: publicFrame(event, hostedOr404().config) });

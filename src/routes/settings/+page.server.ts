import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** `/settings` has no page of its own: it lands on the first tab. */
export const load: PageServerLoad = async () => {
  throw redirect(307, '/settings/connections');
};

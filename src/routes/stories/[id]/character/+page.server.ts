import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The old character page's address: the story's characters live on its cast page now (permanent redirect). */
export const load: PageServerLoad = ({ params }) => redirect(308, `/stories/${params.id}/cast`);

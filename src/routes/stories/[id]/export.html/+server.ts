import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { renderStoryHtml, slugOf } from '#lib/server/export/html';
import { runtime } from '#lib/server/runtime';

/**
 * The story as one self-contained HTML file. As a download (attachment named after the title) by default; with
 * ?preview=1 (or the older ?inline=1) shown in the browser, with a bar linking back to the story.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const { data } = runtime();
  const story = /^\d+$/.test(params.id) ? await data.stories.get(locals.ownerId, Number(params.id)) : null;
  if (!story) error(404, 'Story not found');
  const preview = url.searchParams.get('preview') === '1' || url.searchParams.get('inline') === '1';
  const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
  if (!preview) headers['content-disposition'] = `attachment; filename="${slugOf(story.title)}.html"`;
  return new Response(renderStoryHtml(story, await data.chapters.list(story.id), preview ? { previewOf: story.id } : {}), { headers });
};

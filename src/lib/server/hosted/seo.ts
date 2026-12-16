import type { Post } from './blog';

/** The picture a page without one of its own shows in link previews. */
export const DEFAULT_SOCIAL_IMAGE = '/landing/workspace.png';

/**
 * Escapes text for an XML element or attribute.
 * @param s plain text
 */
export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * The robots.txt: an allow-list of the public pages and the files they need (the sitemap among them: a crawler does
 * not fetch a sitemap its rules disallow), everything else disallowed, and where the sitemap is.
 * @param origin the site's address, no trailing slash
 * @param blog whether the blog is on (adds `Allow: /blog`)
 */
export function robotsTxt(origin: string, blog: boolean): string {
  const allow = ['/$', '/welcome', ...(blog ? ['/blog'] : []), '/terms', '/privacy', '/sitemap.xml', '/landing/', '/_app/'];
  return ['User-agent: *', ...allow.map((p) => `Allow: ${p}`), 'Disallow: /', '', `Sitemap: ${origin}/sitemap.xml`, ''].join('\n');
}

/**
 * The sitemap: the landing page and the legal texts, and with the blog on the list and each visible post with its
 * last change (updated, else the date).
 * @param origin the site's address, no trailing slash
 * @param posts the visible posts, or null when the blog is off
 */
export function sitemapXml(origin: string, posts: Post[] | null): string {
  const url = (path: string, lastmod?: string) => `  <url><loc>${xmlEscape(origin + path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`;
  const urls = ['/welcome', '/terms', '/privacy'].map((p) => url(p));
  if (posts) urls.push(url('/blog'), ...posts.map((p) => url(`/blog/${p.slug}`, p.updated ?? p.date)));
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urls, '</urlset>', ''].join('\n');
}

/**
 * A `YYYY-MM-DD` date as an RSS date (midnight UTC).
 * @param date the date
 */
function rssDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toUTCString();
}

/**
 * The blog's RSS 2.0 feed of the visible posts (title, link, guid, pubDate, description), every value XML-escaped.
 * @param origin the site's address, no trailing slash
 * @param posts the visible posts, newest first
 */
export function feedXml(origin: string, posts: Post[]): string {
  const items = posts.map((p) => {
    const link = xmlEscape(`${origin}/blog/${p.slug}`);
    return [
      '    <item>',
      `      <title>${xmlEscape(p.title)}</title>`,
      `      <link>${link}</link>`,
      `      <guid isPermaLink="true">${link}</guid>`,
      `      <pubDate>${rssDate(p.date)}</pubDate>`,
      `      <description>${xmlEscape(p.description)}</description>`,
      '    </item>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>OpenQuire blog</title>',
    `    <link>${xmlEscape(origin)}/blog</link>`,
    `    <atom:link href="${xmlEscape(origin)}/blog/feed.xml" rel="self" type="application/rss+xml" />`,
    `    <description>${xmlEscape(BLOG_DESCRIPTION)}</description>`,
    '    <language>en</language>',
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

/** The blog's description: the list page's meta description and the feed's. */
export const BLOG_DESCRIPTION = 'Articles on writing long fiction with a model: planning, characters, drafting and review.';

/**
 * The absolute address of a post's social picture: its own image, else the landing page's workspace picture.
 * @param post the post
 * @param origin the site's address, no trailing slash
 */
export function postImageUrl(post: Post, origin: string): string {
  return post.image ? `${origin}/blog/images/${post.image}` : origin + DEFAULT_SOCIAL_IMAGE;
}

/**
 * A post's schema.org BlogPosting (for its JSON-LD).
 * @param post the post
 * @param origin the site's address, no trailing slash
 * @param author the operator's name
 */
export function postJsonLd(post: Post, origin: string, author: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.description,
    datePublished: post.date,
    dateModified: post.updated ?? post.date,
    image: postImageUrl(post, origin),
    author: { '@type': 'Person', name: author },
    mainEntityOfPage: { '@type': 'WebPage', '@id': `${origin}/blog/${post.slug}` },
  };
}

/**
 * A JSON-LD script element. `<`, `>`, `&` and the two JSON-only line breaks are written as \\u escapes, so nothing in
 * the data can end the script or start markup.
 * @param data the structured data
 */
export function jsonLdScript(data: unknown): string {
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<script type="application/ld+json">${json}</script>`;
}

import { expect, test } from 'bun:test';
import type { Post } from '../src/lib/server/hosted/blog';
import { feedXml, jsonLdScript, postImageUrl, postJsonLd, robotsTxt, sitemapXml, xmlEscape } from '../src/lib/server/hosted/seo';

const ORIGIN = 'https://openquire.test';

/** A post with the given fields over a plain default. */
function post(o: Partial<Post> = {}): Post {
  return { slug: 'cast', title: 'Cast', description: 'Keep it straight.', date: '2026-12-01', updated: null, image: null, icon: null, html: '<p>x</p>', minutes: 1, ...o };
}

test('robots.txt is the allow-list, with the Blog line only when the blog is on', () => {
  expect(robotsTxt(ORIGIN, true)).toBe(
    'User-agent: *\nAllow: /$\nAllow: /welcome\nAllow: /blog\nAllow: /terms\nAllow: /privacy\nAllow: /sitemap.xml\nAllow: /landing/\nAllow: /_app/\nDisallow: /\n\nSitemap: https://openquire.test/sitemap.xml\n',
  );
  expect(robotsTxt(ORIGIN, false)).toBe(
    'User-agent: *\nAllow: /$\nAllow: /welcome\nAllow: /terms\nAllow: /privacy\nAllow: /sitemap.xml\nAllow: /landing/\nAllow: /_app/\nDisallow: /\n\nSitemap: https://openquire.test/sitemap.xml\n',
  );
});

test('the sitemap lists the public pages, and with the blog on the list and each post with its lastmod', () => {
  const off = sitemapXml(ORIGIN, null);
  expect(off.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
  expect([...off.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([`${ORIGIN}/welcome`, `${ORIGIN}/terms`, `${ORIGIN}/privacy`]);
  expect(off).not.toContain('/blog');
  const on = sitemapXml(ORIGIN, [post({ slug: 'b', date: '2026-12-02', updated: '2026-12-10' }), post({ slug: 'a' })]);
  expect([...on.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([`${ORIGIN}/welcome`, `${ORIGIN}/terms`, `${ORIGIN}/privacy`, `${ORIGIN}/blog`, `${ORIGIN}/blog/b`, `${ORIGIN}/blog/a`]);
  expect(on).toContain(`<url><loc>${ORIGIN}/blog/b</loc><lastmod>2026-12-10</lastmod></url>`);
  expect(on).toContain(`<url><loc>${ORIGIN}/blog/a</loc><lastmod>2026-12-01</lastmod></url>`);
  expect(on.trimEnd().endsWith('</urlset>')).toBe(true);
});

test('the feed is RSS 2.0 of the posts, every value XML-escaped', () => {
  const xml = feedXml(ORIGIN, [post({ slug: 'amp', title: 'Plot & <pacing>', description: 'Say "no" & \'yes\'', date: '2026-12-01' })]);
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"')).toBe(true);
  expect(xml).toContain(`<link>${ORIGIN}/blog</link>`);
  expect(xml).toContain('<title>Plot &amp; &lt;pacing&gt;</title>');
  expect(xml).toContain(`<link>${ORIGIN}/blog/amp</link>`);
  expect(xml).toContain(`<guid isPermaLink="true">${ORIGIN}/blog/amp</guid>`);
  expect(xml).toContain('<pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate>');
  expect(xml).toContain('<description>Say &quot;no&quot; &amp; &apos;yes&apos;</description>');
  expect(xml).not.toContain('<pacing>');
  expect(feedXml(ORIGIN, [])).toContain('<channel>');
  expect(xmlEscape('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;');
});

test('the article JSON-LD is a BlogPosting by the operator, and its script cannot be closed by the data', () => {
  const p = post({ title: 'Ends </script><script>alert(1)</script>', updated: '2026-12-09', image: 'cast.png' });
  expect(postImageUrl(p, ORIGIN)).toBe(`${ORIGIN}/blog/images/cast.png`);
  expect(postImageUrl(post(), ORIGIN)).toBe(`${ORIGIN}/landing/workspace.png`);
  const data = postJsonLd(p, ORIGIN, 'Test Operator');
  expect(data).toEqual({
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: p.title,
    description: p.description,
    datePublished: '2026-12-01',
    dateModified: '2026-12-09',
    image: `${ORIGIN}/blog/images/cast.png`,
    author: { '@type': 'Person', name: 'Test Operator' },
    mainEntityOfPage: { '@type': 'WebPage', '@id': `${ORIGIN}/blog/cast` },
  });
  expect(postJsonLd(post(), ORIGIN, 'X').dateModified).toBe('2026-12-01');
  const script = jsonLdScript(data);
  expect(script.startsWith('<script type="application/ld+json">')).toBe(true);
  expect(script.endsWith('</script>')).toBe(true);
  expect(script.slice('<script type="application/ld+json">'.length, -'</script>'.length)).not.toContain('<');
  expect(script).toContain('\\u003c/script\\u003e');
  expect(JSON.parse(script.slice('<script type="application/ld+json">'.length, -'</script>'.length))).toEqual(data);
});

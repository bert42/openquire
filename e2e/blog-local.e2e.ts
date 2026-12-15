import { expect, test } from '@playwright/test';

test('local mode has no blog, sitemap or robots.txt: each answers 404', async ({ request }) => {
  for (const path of ['/blog', '/blog/some-post', '/blog/feed.xml', '/blog/images/a.png', '/sitemap.xml', '/robots.txt']) {
    expect({ path, status: (await request.get(path, { maxRedirects: 0 })).status() }).toEqual({ path, status: 404 });
  }
});

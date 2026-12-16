import { expect, test, type APIRequestContext } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_MASTER_KEY } from '../test/helpers/master-key';

const PORT = 4438;
const BASE = `http://127.0.0.1:${PORT}`;
const NO_BLOG_PORT = 4439;
const NO_BLOG = `http://127.0.0.1:${NO_BLOG_PORT}`;

/**
 * Starts the built app in hosted mode on a port and waits until it answers.
 * @param port the port
 * @param dir a scratch directory for its data and mail
 * @param blogDir the blog folder, or null for a site without a blog
 */
async function startHosted(port: number, dir: string, blogDir: string | null): Promise<ChildProcess> {
  const origin = `http://127.0.0.1:${port}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    OPENQUIRE_MODE: 'hosted',
    OPENQUIRE_DATA: join(dir, 'data'),
    OPENQUIRE_ORIGIN: origin,
    OPENQUIRE_OPERATOR: 'Test Operator',
    OPENQUIRE_OPERATOR_COUNTRY: 'Testland',
    OPENQUIRE_CONTACT: 'abuse@example.org',
    OPENQUIRE_MAIL_DIR: join(dir, 'mail'),
    OPENQUIRE_TRUSTED_HOPS: '0',
    OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY,
    HOST: '127.0.0.1',
    PORT: String(port),
    OPENQUIRE_PORT: String(port),
    ORIGIN: origin,
  };
  if (blogDir) env.OPENQUIRE_BLOG_DIR = blogDir;
  const server = spawn('bun', ['./build'], { cwd: process.cwd(), stdio: 'inherit', env });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${origin}/welcome`)).status === 200) return server;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`the hosted app on port ${port} did not start`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * A post file's text.
 * @param meta the front matter
 * @param body the Markdown body
 */
function post(meta: Record<string, string>, body: string): string {
  return ['---', ...Object.entries(meta).map(([k, v]) => `${k}: ${v}`), '---', '', body, ''].join('\n');
}

/**
 * The status of a GET without following redirects.
 * @param request the request context
 * @param path the path
 */
async function status(request: APIRequestContext, path: string): Promise<number> {
  return (await request.get(path, { maxRedirects: 0 })).status();
}

test.describe('hosted blog: list, articles, pictures, feed, sitemap and robots', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let blogDir = '';

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-blog-'));
    blogDir = join(dir, 'blog');
    mkdirSync(join(blogDir, 'images'), { recursive: true });
    copyFileSync(join(process.cwd(), 'static', 'landing', 'workspace.png'), join(blogDir, 'images', 'workspace-shot.png'));
    writeFileSync(
      join(blogDir, 'first-steps.md'),
      post(
        { title: 'First steps with a long story', description: 'Where to start when the story is long.', date: '2026-01-05', updated: '2026-01-20', image: 'workspace-shot.png', icon: 'users' },
        'An opening paragraph.\n\n## A heading\n\n![The Workspace screen](images/workspace-shot.png)\n\nRead [the second post](/blog/plan-ahead) next.',
      ),
    );
    writeFileSync(join(blogDir, 'plan-ahead.md'), post({ title: 'Plan a little ahead', description: 'Beats two chapters out.', date: '2026-02-01' }, 'Plan beats.'));
    writeFileSync(join(blogDir, 'far-future.md'), post({ title: 'From the future', description: 'Not yet.', date: '2999-01-01' }, 'Hidden.'));
    writeFileSync(join(blogDir, 'broken.md'), post({ title: 'No date', description: 'Broken.' }, 'Skipped.'));
    server = await startHosted(PORT, dir, blogDir);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('the list shows the published posts newest first, with date, reading time and description, and its head tags', async ({ page }) => {
    await page.goto('/blog');
    await expect(page).toHaveTitle('Blog · OpenQuire');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Blog');
    const titles = page.locator('main article h2');
    await expect(titles).toHaveText(['Plan a little ahead', 'First steps with a long story']);
    await expect(page.getByText('From the future')).toHaveCount(0);
    await expect(page.getByText('No date')).toHaveCount(0);
    const first = page.locator('main article').first();
    await expect(first.getByText('1 February 2026 · 1 min read')).toBeVisible();
    await expect(first.getByText('Beats two chapters out.')).toBeVisible();
    // each post has its icon: the one it names, or the feather
    await expect(first.locator('[data-post-icon]')).toHaveAttribute('data-post-icon', 'feather');
    await expect(page.locator('main article').nth(1).locator('[data-post-icon]')).toHaveAttribute('data-post-icon', 'users');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${BASE}/blog`);
    await expect(page.locator('link[rel="alternate"][type="application/rss+xml"]')).toHaveAttribute('href', `${BASE}/blog/feed.xml`);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /long fiction/);
    await page.getByRole('link', { name: 'First steps with a long story' }).click();
    await expect(page).toHaveURL(`${BASE}/blog/first-steps`);
  });

  test('an article shows its title, dates, reading time, body with its picture, the way in and the other posts', async ({ page }) => {
    await page.goto('/blog/first-steps');
    await expect(page).toHaveTitle('First steps with a long story · OpenQuire');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('First steps with a long story');
    await expect(page.getByText('5 January 2026')).toBeVisible();
    await expect(page.getByText('Updated 20 January 2026')).toBeVisible();
    await expect(page.locator('article > header [data-post-icon]')).toHaveAttribute('data-post-icon', 'users');
    await expect(page.getByText('1 min read').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'A heading' })).toBeVisible();
    const img = page.getByRole('img', { name: 'The Workspace screen' });
    await expect(img).toHaveAttribute('src', '/blog/images/workspace-shot.png');
    await expect(img).toHaveAttribute('loading', 'lazy');
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByRole('link', { name: 'the second post' })).toHaveAttribute('href', '/blog/plan-ahead');
    await expect(page.getByRole('heading', { name: 'Try OpenQuire' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Try it' })).toHaveAttribute('href', '/signin');
    const more = page.getByRole('navigation', { name: 'More from the blog' });
    await expect(more.getByRole('link')).toHaveText(['Plan a little ahead']);
    // head: canonical, Open Graph, Twitter, RSS and the JSON-LD
    const meta = (sel: string) => page.locator(sel);
    await expect(meta('link[rel="canonical"]')).toHaveAttribute('href', `${BASE}/blog/first-steps`);
    await expect(meta('meta[name="description"]')).toHaveAttribute('content', 'Where to start when the story is long.');
    await expect(meta('meta[property="og:type"]')).toHaveAttribute('content', 'article');
    await expect(meta('meta[property="og:title"]')).toHaveAttribute('content', 'First steps with a long story');
    await expect(meta('meta[property="og:url"]')).toHaveAttribute('content', `${BASE}/blog/first-steps`);
    await expect(meta('meta[property="og:image"]')).toHaveAttribute('content', `${BASE}/blog/images/workspace-shot.png`);
    await expect(meta('meta[property="article:published_time"]')).toHaveAttribute('content', '2026-01-05');
    await expect(meta('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
    await expect(meta('link[rel="alternate"][type="application/rss+xml"]')).toHaveAttribute('href', `${BASE}/blog/feed.xml`);
    const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? '{}');
    expect(ld).toMatchObject({
      '@type': 'BlogPosting',
      headline: 'First steps with a long story',
      datePublished: '2026-01-05',
      dateModified: '2026-01-20',
      image: `${BASE}/blog/images/workspace-shot.png`,
      author: { '@type': 'Person', name: 'Test Operator' },
      mainEntityOfPage: { '@id': `${BASE}/blog/first-steps` },
    });
    // an article without its own picture shows the landing picture in previews
    await page.goto('/blog/plan-ahead');
    await expect(meta('meta[property="og:image"]')).toHaveAttribute('content', `${BASE}/landing/workspace.png`);
  });

  test('a future post, a broken file, an unknown slug and a bad picture name answer 404; a picture has its type and cache time', async ({ request }) => {
    expect(await status(request, '/blog/far-future')).toBe(404);
    expect(await status(request, '/blog/broken')).toBe(404);
    expect(await status(request, '/blog/nothing-here')).toBe(404);
    for (const bad of ['/blog/images/missing.png', '/blog/images/..%2fplan-ahead.md', '/blog/images/..%2f..%2fdata%2faccounts.db', '/blog/images/plan-ahead.md']) {
      expect(await status(request, bad)).toBe(404);
    }
    const pic = await request.get('/blog/images/workspace-shot.png');
    expect(pic.status()).toBe(200);
    expect(pic.headers()['content-type']).toBe('image/png');
    expect(pic.headers()['cache-control']).toBe('public, max-age=86400');
  });

  test('the feed, the sitemap and robots.txt list what is published', async ({ request }) => {
    const feed = await request.get('/blog/feed.xml');
    expect(feed.headers()['content-type']).toContain('application/rss+xml');
    const xml = await feed.text();
    expect(xml).toContain(`<link>${BASE}/blog/plan-ahead</link>`);
    expect(xml).toContain(`<guid isPermaLink="true">${BASE}/blog/first-steps</guid>`);
    expect(xml).not.toContain('far-future');
    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect([...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([
      `${BASE}/welcome`, `${BASE}/terms`, `${BASE}/privacy`, `${BASE}/blog`, `${BASE}/blog/plan-ahead`, `${BASE}/blog/first-steps`,
    ]);
    expect(sitemap).toContain('<lastmod>2026-01-20</lastmod>');
    const robots = await request.get('/robots.txt');
    expect(robots.headers()['content-type']).toContain('text/plain');
    expect(await robots.text()).toBe(
      `User-agent: *\nAllow: /$\nAllow: /welcome\nAllow: /blog\nAllow: /terms\nAllow: /privacy\nAllow: /sitemap.xml\nAllow: /landing/\nAllow: /_app/\nDisallow: /\n\nSitemap: ${BASE}/sitemap.xml\n`,
    );
  });

  test('the public pages link the blog in the header and the footer, and have their canonical address', async ({ page }) => {
    for (const path of ['/welcome', '/terms', '/privacy']) {
      await page.goto(path);
      await expect(page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/blog');
      await expect(page.locator('footer').getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/blog');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', BASE + path);
    }
    await page.goto('/signin');
    await expect(page.locator('footer').getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/blog');
    // the landing page shows the newest posts
    await page.goto('/welcome');
    const from = page.getByRole('region', { name: 'From the blog' });
    await expect(from.locator('article h3')).toHaveText(['Plan a little ahead', 'First steps with a long story']);
    await expect(from.getByRole('link', { name: 'All posts' })).toHaveAttribute('href', '/blog');
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Blog' }).click();
    await expect(page).toHaveURL(`${BASE}/blog`);
  });

  test('signed in, the app\'s top bar links the blog, and the blog leads back into the app', async ({ page }) => {
    const email = 'reader@example.org';
    await page.goto('/signin');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
    await expect(page.getByText('Check your inbox.')).toBeVisible();
    const mailDir = join(dir, 'mail');
    const names = readdirSync(mailDir).sort();
    const mail = JSON.parse(readFileSync(join(mailDir, names[names.length - 1]!), 'utf8')) as { text: string };
    const link = /http:\/\/\S+\/auth\/\S+/.exec(mail.text)?.[0];
    if (!link) throw new Error('no sign-in link in the newest mail');
    await page.goto(link);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: `Sign in as ${email}` }).click();
    await expect(page).toHaveURL(`${BASE}/`);
    const blog = page.locator('header [data-blog-link]');
    await expect(blog).toHaveText('Blog');
    await blog.click();
    await expect(page).toHaveURL(`${BASE}/blog`);
    await expect(page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Open OpenQuire' })).toHaveAttribute('href', '/');
  });

  test('a post copied into the folder shows on the next request, without a restart', async ({ page }) => {
    writeFileSync(join(blogDir, 'just-copied.md'), post({ title: 'Just copied', description: 'New.', date: '2026-03-01' }, 'Fresh.'));
    await page.goto('/blog');
    await expect(page.locator('main article h2').first()).toHaveText('Just copied');
    await page.goto('/blog/just-copied');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Just copied');
  });
});

test.describe('hosted site without a blog', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: NO_BLOG });

  let server: ChildProcess;
  let dir = '';

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-noblog-'));
    server = await startHosted(NO_BLOG_PORT, dir, null);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('the blog paths answer 404, no page links a blog, and the sitemap and robots.txt leave it out', async ({ page, request }) => {
    for (const path of ['/blog', '/blog/first-steps', '/blog/feed.xml', '/blog/images/a.png']) expect(await status(request, path)).toBe(404);
    for (const path of ['/welcome', '/terms', '/privacy', '/signin']) {
      await page.goto(path);
      await expect(page.getByRole('link', { name: 'Blog' })).toHaveCount(0);
    }
    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).not.toContain('/blog');
    expect(sitemap).toContain(`<loc>${NO_BLOG}/welcome</loc>`);
    const robots = await (await request.get('/robots.txt')).text();
    expect(robots).not.toContain('/blog');
    expect(robots).toContain(`Sitemap: ${NO_BLOG}/sitemap.xml`);
  });
});

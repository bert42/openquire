import { expect, test, type Page } from '@playwright/test';
import { CHAPTER_TITLES, openChapters } from './fixtures';

const toastOf = (page: Page, text: string) => page.locator('#toaster li', { hasText: text });

/** Opens the seeded story and returns its id. */
async function openStory(page: Page): Promise<number> {
  await page.goto('/');
  await page.locator('a.story-card', { hasText: 'The Lighthouse Ledger' }).click();
  await expect(page.getByRole('heading', { name: 'The Lighthouse Ledger', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  return Number(/\/stories\/(\d+)/.exec(page.url())![1]);
}

test('the download is an attachment named after the story, with every chapter and no script', async ({ page, request }) => {
  const id = await openStory(page);
  const res = await request.get(`/stories/${id}/export.html`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/html; charset=utf-8');
  expect(res.headers()['content-disposition']).toBe('attachment; filename="the-lighthouse-ledger.html"');
  const html = await res.text();
  expect(html).not.toContain('<script');
  expect(html).not.toContain('data-preview-bar');
  expect(html).not.toContain(`href="/stories/${id}"`);
  expect(html).toContain('<h1>The Lighthouse Ledger</h1>');
  for (const t of CHAPTER_TITLES) expect(html).toContain(t);
  // notes and idea pad never leave the app
  expect(html).not.toContain('The keeper vanished');
  expect(html).not.toContain('missing page was never cut');
});

test('the preview is inline, with a back link to the story and a download link', async ({ page, request }) => {
  const id = await openStory(page);
  const res = await request.get(`/stories/${id}/export.html?preview=1`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-disposition']).toBeUndefined();
  const html = await res.text();
  expect(html).toContain('data-preview-bar');
  expect(html).toContain(`href="/stories/${id}"`);
  expect(html).toContain(`href="/stories/${id}/export.html"`);
  expect(html).not.toContain('<script');
  // the legacy preview address still works
  const legacy = await request.get(`/stories/${id}/export.html?inline=1`);
  expect(legacy.headers()['content-disposition']).toBeUndefined();
  expect(await legacy.text()).toContain('data-preview-bar');
});

test('an unknown story has no export', async ({ request }) => {
  expect((await request.get('/stories/99999/export.html')).status()).toBe(404);
  expect((await request.get('/stories/abc/export.html')).status()).toBe(404);
});

test('preview export opens from the storyline and its back link returns to the story', async ({ page }) => {
  const id = await openStory(page);
  await openChapters(page);
  await page.locator('#storyline').getByRole('link', { name: 'preview export' }).click();
  await expect(page).toHaveURL(new RegExp(`/stories/${id}/export\\.html\\?preview=1$`));
  // the chapter's own number is set as a label over its title
  const [label, title] = CHAPTER_TITLES[0]!.split(' · ');
  await expect(page.locator('main h2 .ch-no').first()).toHaveText(label!);
  await expect(page.locator('main h2').first()).toContainText(title!);
  await expect(page.locator('main section p.first')).toHaveCount(CHAPTER_TITLES.length);
  await page.getByRole('link', { name: '← Back to story' }).click();
  await expect(page).toHaveURL(new RegExp(`/stories/${id}$`));
  await expect(page.getByRole('heading', { name: 'The Lighthouse Ledger', level: 1 })).toBeVisible();
});

test('Export HTML downloads the file and says so', async ({ page }) => {
  await openStory(page);
  await openChapters(page);
  const download = page.waitForEvent('download');
  await page.locator('#storyline').getByRole('link', { name: 'Export HTML' }).click();
  expect((await download).suggestedFilename()).toBe('the-lighthouse-ledger.html');
  await expect(toastOf(page, 'Export downloaded')).toBeVisible();
});

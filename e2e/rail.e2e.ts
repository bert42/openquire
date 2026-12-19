import { expect, test } from '@playwright/test';
import { seedIds } from './fixtures';

// Read-only against the shared seeded server: these tests only navigate.

const PAGES: { path: string; current: string | null }[] = [
  { path: '', current: 'Write' },
  { path: '/plan', current: 'Plan' },
  { path: '/notes', current: 'Notes' },
  { path: '/cast', current: 'Cast' },
  { path: '/writer', current: 'Cast' },
  { path: '/editor', current: 'Cast' },
  { path: '/settings', current: 'Settings' },
  { path: '/import', current: 'Import' },
  { path: '/trash', current: null }
];

for (const { path, current } of PAGES) {
  test(`the rail is on ${path || 'the story page'} and marks ${current ?? 'nothing'}`, async ({ page }) => {
    await page.goto(`/stories/${seedIds().storyId}${path}`);
    const rail = page.locator('[data-rail]');
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute('aria-label', 'Story');
    const marked = rail.locator('[aria-current="page"]');
    if (current === null) await expect(marked).toHaveCount(0);
    else await expect(marked).toHaveText(current);
  });
}

test('each rail link opens its page', async ({ page }) => {
  const { storyId } = seedIds();
  const links: [string, string][] = [
    ['Plan', '/plan'],
    ['Notes', '/notes'],
    ['Cast', '/cast'],
    ['Import', '/import'],
    ['Settings', '/settings'],
    ['Write', '']
  ];
  await page.goto(`/stories/${storyId}`);
  await expect(page.locator('[data-rail] a')).toHaveText(['Write', 'Plan', 'Notes', 'Cast', 'Import', 'Settings']);
  for (const [name, path] of links) {
    await page.locator('[data-rail]').getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${storyId}${path}$`));
    await expect(page.locator('[data-rail] [aria-current="page"]')).toHaveText(name);
  }
});

test('cast, writer and editor share a tab row', async ({ page }) => {
  const { storyId } = seedIds();
  await page.goto(`/stories/${storyId}/cast`);
  const steps: [string, string][] = [
    ['Cast', 'cast'],
    ['Writer', 'writer'],
    ['Editor', 'editor'],
    ['Cast', 'cast']
  ];
  for (const [name, path] of steps) {
    const tabs = page.locator('[data-cast-tabs]');
    await expect(tabs).toHaveAttribute('aria-label', 'Cast pages');
    await expect(tabs.locator('a')).toHaveText(['Cast', 'Writer', 'Editor']);
    await tabs.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/${path}$`));
    await expect(tabs.locator('[aria-current="page"]')).toHaveText(name);
    await expect(page.locator('[data-rail] [aria-current="page"]')).toHaveText('Cast');
  }
});

test('no sideways scroll at 1280, and the rail is a row under 1000', async ({ page }) => {
  const { storyId } = seedIds();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const path of ['', '/plan']) {
    await page.goto(`/stories/${storyId}${path}`);
    await expect(page.locator('[data-rail]')).toBeVisible();
    expect(await fits()).toBe(true);
    const box = (await page.locator('[data-rail]').boundingBox())!;
    expect(box.width).toBeLessThan(box.height);
  }
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto(`/stories/${storyId}`);
  const box = (await page.locator('[data-rail]').boundingBox())!;
  expect(box.width).toBeGreaterThan(box.height);
  expect(await fits()).toBe(true);
});

test('the chapter page keeps its layout', async ({ page }) => {
  await page.goto(`/stories/${seedIds().storyId}`);
  const href = await page.locator('#storyline a[href^="/chapters/"]').first().getAttribute('href');
  await page.goto(href!);
  await expect(page.locator('#left')).toBeVisible();
  await expect(page.locator('[data-rail]')).toHaveCount(0);
});

import { expect, test, type Page } from '@playwright/test';
import { seedIds } from './fixtures';

const LIGHT_BG = 'rgb(245, 241, 232)';
const DARK_BG = 'rgb(28, 25, 21)';

/** The computed background colour of the page body. */
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const toggle = (page: Page) => page.locator('#theme-toggle');

test.use({ colorScheme: 'light' });

test('light by default, dark after toggling, and the mode survives a reload', async ({ page }) => {
  await page.goto('/');
  await expect(toggle(page)).toHaveAttribute('aria-label', 'Theme: System (click for Light)');
  expect(await bodyBg(page)).toBe(LIGHT_BG);

  await toggle(page).click(); // light
  await toggle(page).click(); // dark
  await expect(toggle(page)).toHaveAttribute('aria-label', 'Theme: Dark (click for System)');
  await expect.poll(() => bodyBg(page)).toBe(DARK_BG);

  await page.reload();
  await expect(toggle(page)).toHaveAttribute('aria-label', 'Theme: Dark (click for System)');
  expect(await bodyBg(page)).toBe(DARK_BG);
});

test('the toggle label cycles light, dark, system', async ({ page }) => {
  await page.goto('/');
  const labels: string[] = [];
  for (let i = 0; i < 3; i++) {
    await toggle(page).click();
    labels.push((await toggle(page).getAttribute('aria-label')) ?? '');
  }
  expect(labels).toEqual(['Theme: Light (click for Dark)', 'Theme: Dark (click for System)', 'Theme: System (click for Light)']);
  expect(await page.evaluate(() => localStorage.getItem('themeMode'))).toBeNull();
});

test('a stored dark mode is on <html> before DOMContentLoaded, so nothing flashes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('themeMode', 'dark'));
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as any).__darkAtDcl = document.documentElement.classList.contains('dark');
    });
  });
  await page.goto('/');
  expect(await page.evaluate(() => (window as any).__darkAtDcl)).toBe(true);
  expect(await bodyBg(page)).toBe(DARK_BG);
});

test('with no stored mode the page follows the OS setting', async ({ browser }) => {
  const ctx = await browser.newContext({ colorScheme: 'dark', baseURL: 'http://127.0.0.1:4399' });
  const page = await ctx.newPage();
  await page.goto('/');
  expect(await bodyBg(page)).toBe(DARK_BG);
  await ctx.close();
});

test('the top bar has the brand, Stories and Settings, with the current section marked', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'OpenQuire', exact: true })).toHaveAttribute('href', '/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Stories', exact: true })).toHaveAttribute('href', '/');
  await expect(nav.getByRole('link', { name: 'Stories', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'Characters', exact: true })).toHaveAttribute('href', '/characters');
  await expect(nav.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('href', '/settings');
  await expect(nav.getByRole('link', { name: 'Settings', exact: true })).not.toHaveAttribute('aria-current', 'page');
  await page.goto('/settings');
  await expect(nav.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'Stories', exact: true })).not.toHaveAttribute('aria-current', 'page');
});

test('inside a story the title links to the Workspace and the page name follows', async ({ page }) => {
  const { storyId } = seedIds();
  await page.goto(`/stories/${storyId}/cast`);
  const crumb = page.locator('[data-crumb]');
  await expect(crumb.getByRole('link', { name: 'The Lighthouse Ledger' })).toHaveAttribute('href', `/stories/${storyId}`);
  await expect(crumb).toHaveText('The Lighthouse Ledger › Cast');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Stories', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('keyboard: Tab reaches Stories and Settings', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab'); // the brand
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Stories');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Characters');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Settings');
});

test('a fresh page shows the model idle, and an idle page asks for the activity only once', async ({ page }) => {
  let asks = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/activity') asks++;
  });
  await page.goto('/');
  const activity = page.locator('header [data-model-activity]');
  await expect(activity).toHaveText('model idle');
  await expect(activity).toHaveAttribute('role', 'status');
  await expect(activity).toHaveAttribute('aria-live', 'polite');
  await expect.poll(() => asks).toBe(1);
  await page.waitForTimeout(5000);
  expect(asks).toBe(1);
});

test('an unknown URL shows the styled error page', async ({ page }) => {
  const res = await page.goto('/no/such/page');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.locator('[data-not-found]')).toHaveText('Nothing lives at this address. It may be mistyped, or what it pointed to was deleted.');
  await expect(page.getByRole('link', { name: '← Stories' })).toHaveAttribute('href', '/');
  expect(await bodyBg(page)).toBe(LIGHT_BG);
});

test('a toast queued with toastAfterReload appears on the next page load and only once', async ({ page }) => {
  // Queue it on a same-origin page where the app does not run: on an app page, hydration can finish after goto()
  // returns, and that page's Toaster would take the toast before the next load.
  await page.goto('/_app/version.json');
  await page.evaluate(() => sessionStorage.setItem('openquire:toasts', JSON.stringify([{ message: 'Carried over', category: 'success' }])));
  await page.goto('/');
  const toast = page.locator('#toaster li', { hasText: 'Carried over' });
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 5000 }); // gone after about 3 s
  await page.reload();
  await expect(page.locator('#toaster li')).toHaveCount(0);
});

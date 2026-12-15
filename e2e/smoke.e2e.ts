import { expect, test } from '@playwright/test';

test('the home page answers 200 and is titled OpenQuire', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle(/OpenQuire/);
});

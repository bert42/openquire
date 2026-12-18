import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_EDITOR_PROMPT, SEEDED_EDITOR, seedIds } from './fixtures';

const ORIGIN = 'http://127.0.0.1:4399';

// These tests run against the shared seeded server in order; afterAll puts the editor settings back.
test.describe.configure({ mode: 'serial' });

const globalCard = (page: Page) => page.locator('#editor');
const storyForm = (page: Page) => page.locator('#story-editor');

/** Opens the settings page and waits until it is interactive. */
async function openSettings(page: Page): Promise<void> {
  await page.goto('/settings/editor');
  await page.waitForLoadState('networkidle');
}

/** Opens the seeded story's editor page and waits until it is interactive. */
async function openStoryEditor(page: Page): Promise<void> {
  await page.goto(`/stories/${seedIds().storyId}/editor`);
  await page.waitForLoadState('networkidle');
}

test.afterAll(async ({ request }) => {
  // Back to the seeded state: no override on the seeded story, the global editor on the mock connection with the seeded model.
  const { storyId: id, connectionId } = seedIds();
  await request.post(`/stories/${id}/editor?/override`, { form: {}, headers: { origin: ORIGIN } });
  await request.post('/settings/editor?/saveEditor', {
    form: {
      connection_id: String(connectionId),
      model: SEEDED_EDITOR.model,
      temperature: '0.2',
      max_tokens: '8000',
      reasoning_effort: 'medium',
      context_length: String(SEEDED_EDITOR.contextLength),
      prompt: DEFAULT_EDITOR_PROMPT,
    },
    headers: { origin: ORIGIN },
  });
});

test('the global editor settings save and persist, with the context length from the model list', async ({ page }) => {
  await openSettings(page);
  const card = globalCard(page);
  await expect(card.getByLabel('Connection').locator('option:checked')).toHaveText('Mock');
  await expect(card.getByLabel('Model', { exact: true })).toHaveValue(SEEDED_EDITOR.model);
  await expect(card.getByLabel('Context length (optional)')).toHaveValue(String(SEEDED_EDITOR.contextLength));
  await expect(card.getByLabel('Temperature')).toHaveValue('0.2');
  await expect(card.getByLabel('Max output tokens')).toHaveValue('8000');
  await expect(card.getByLabel('Editor prompt')).toHaveValue(DEFAULT_EDITOR_PROMPT);
  await expect(card.getByLabel('Model', { exact: true }).locator('option[value="mock-large"]')).toBeAttached();
  await card.getByLabel('Model', { exact: true }).selectOption('mock-large');
  await card.getByRole('button', { name: 'Save editor' }).click();
  await expect(page.locator('#toaster li', { hasText: 'Editor settings saved' })).toBeVisible();
  await page.reload();
  await expect(card.getByLabel('Connection').locator('option:checked')).toHaveText('Mock');
  await expect(card.getByLabel('Model', { exact: true })).toHaveValue('mock-large');
  await expect(card.getByLabel('Context length (optional)')).toHaveValue('32000');
});

test('a refused save shows the reason under the field and keeps what was typed', async ({ page }) => {
  await openSettings(page);
  const card = globalCard(page);
  await card.getByLabel('Max output tokens').fill('lots');
  await card.getByLabel('Temperature').fill('0.9');
  await card.getByRole('button', { name: 'Save editor' }).click();
  await expect(card.getByRole('alert').filter({ hasText: 'Max output tokens must be a positive whole number.' })).toBeVisible();
  await expect(card.getByLabel('Max output tokens')).toHaveValue('lots');
  await expect(card.getByLabel('Temperature')).toHaveValue('0.9');
  await page.reload();
  await expect(card.getByLabel('Max output tokens')).toHaveValue('8000');
});

test('a story shows the global values read-only, can override them, and can go back', async ({ page }) => {
  await openStoryEditor(page);
  const toggle = page.getByRole('switch', { name: 'Use different editor settings for this story' });
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('#global-editor')).toContainText('mock-large');
  await expect(page.locator('#global-editor')).toContainText('Mock');
  await expect(page.locator('#global-editor').getByRole('link', { name: 'Change the global editor settings' })).toHaveAttribute('href', '/settings/editor');
  await expect(storyForm(page)).toHaveCount(0);

  await toggle.check();
  await expect(storyForm(page)).toBeVisible();
  await expect(storyForm(page).getByLabel('Connection').locator('option:checked')).toHaveText('Mock');
  await expect(storyForm(page).getByLabel('Model', { exact: true })).toHaveValue('mock-large');
  await storyForm(page).getByLabel('Model', { exact: true }).selectOption('mock-small');
  await storyForm(page).getByRole('button', { name: 'Save editor' }).click();
  await expect(page.locator('#toaster li', { hasText: 'Editor settings saved' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Use different editor settings for this story' })).toBeChecked();
  await expect(storyForm(page).getByLabel('Model', { exact: true })).toHaveValue('mock-small');

  // The global page is unchanged.
  await openSettings(page);
  await expect(globalCard(page).getByLabel('Model', { exact: true })).toHaveValue('mock-large');

  await openStoryEditor(page);
  await page.getByRole('switch', { name: 'Use different editor settings for this story' }).uncheck();
  await expect(page.locator('#global-editor')).toContainText('mock-large');
  await expect(storyForm(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#global-editor')).toContainText('mock-large');
});

test('the cast tabs link to the editor page', async ({ page }) => {
  await page.goto(`/stories/${seedIds().storyId}/cast`);
  await page.locator('[data-cast-tabs]').getByRole('link', { name: 'Editor', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/stories/${seedIds().storyId}/editor$`));
});

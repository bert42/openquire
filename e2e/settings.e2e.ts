import { expect, test, type Page } from '@playwright/test';
import { MOCK_MODEL_IDS } from './fixtures';

const ORIGIN = 'http://127.0.0.1:4399';
const MOCK_URL = 'http://127.0.0.1:4398/v1';
const EXTRA_HEADERS_HINT = 'Extra headers must be a JSON object, e.g. {"HTTP-Referer": "http://localhost"}';
const LITERAL_KEY = 'sk-test-abcdef0123456789';

const card = (page: Page, name: string) => page.locator('[data-conn-id]', { has: page.locator('[data-slot="card-title"]', { hasText: name }) });
const addForm = (page: Page) => page.locator('#add-connection');
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Settings' });

/** Opens the Connections tab and waits until it is interactive. */
async function open(page: Page): Promise<void> {
  await page.goto('/settings/connections');
  await page.waitForLoadState('networkidle');
}

/**
 * Chooses the "Other" provider and fills the add form, then submits it.
 * @param fields the values to type
 */
async function add(page: Page, fields: { name: string; baseUrl?: string; apiKey?: string; apiKeyEnv?: string; extraHeaders?: string }): Promise<void> {
  const f = addForm(page);
  await f.getByRole('radio', { name: 'Other' }).click();
  await f.getByLabel('Name', { exact: true }).fill(fields.name);
  await f.getByLabel('Base URL').fill(fields.baseUrl ?? MOCK_URL);
  if (fields.apiKey) await f.getByLabel('API key').fill(fields.apiKey);
  if (fields.apiKeyEnv) {
    await f.getByRole('button', { name: 'Or read it from an environment variable' }).click();
    await f.getByLabel('Environment variable name').fill(fields.apiKeyEnv);
  }
  if (fields.extraHeaders) {
    await f.locator('summary', { hasText: 'Advanced' }).click();
    await f.getByLabel('Extra headers (JSON)').fill(fields.extraHeaders);
  }
  await f.getByRole('button', { name: 'Save and test' }).click();
}

test.afterEach(async ({ page, request }) => {
  // Remove every connection the tests added (the seeded "Mock" one stays).
  await page.goto('/settings/connections');
  const ids = await page
    .locator('[data-conn-id]')
    .evaluateAll((els) => els.filter((e) => !e.querySelector('[data-slot="card-title"]')?.textContent?.trim().startsWith('Mock')).map((e) => e.getAttribute('data-conn-id')));
  for (const id of ids) {
    const res = await request.post('/settings/connections?/delete', { form: { id: id! }, headers: { origin: ORIGIN } });
    expect(res.status()).toBeLessThan(400);
  }
});

test('/settings lands on Connections; each tab has its own address and a reload keeps it', async ({ page }) => {
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(tabs(page).getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-current', 'page');
  expect(await tabs(page).getByRole('tab').allTextContents()).toEqual(['Connections', 'Writer', 'Editor', 'Pictures']);
  await page.reload();
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(tabs(page).getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-current', 'page');
  await tabs(page).getByRole('tab', { name: 'Editor' }).click();
  await expect(page).toHaveURL(/\/settings\/editor$/);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(tabs(page).getByRole('tab', { name: 'Editor' })).toHaveAttribute('aria-current', 'page');
  await expect(tabs(page).getByRole('tab', { name: 'Connections' })).not.toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(page).toHaveURL(/\/settings\/editor$/);
  await expect(page.locator('#editor')).toBeVisible();
  await tabs(page).getByRole('tab', { name: 'Pictures' }).click();
  await expect(page).toHaveURL(/\/settings\/pictures$/);
  await expect(page.locator('#pictures')).toBeVisible();
  await expect(tabs(page).getByRole('tab', { name: 'Pictures' })).toHaveAttribute('aria-current', 'page');
  await page.goto('/settings/connections');
  await expect(page.locator('#add-connection')).toBeVisible();
});

test('the Pictures tab saves connection, typed model, size and style; Reset fills the default; a blank style is refused', async ({ page }) => {
  await page.goto('/settings/pictures');
  const form = page.locator('#pictures');
  await expect(form).toBeVisible();
  await form.getByLabel('Connection', { exact: true }).selectOption({ label: 'Mock' });
  await form.getByLabel('Or type a model id').fill('picture-model');
  await form.getByLabel('Size', { exact: true }).selectOption('1024x1536');
  await form.getByLabel('Style', { exact: true }).fill('An edited style for the test.');
  await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);
  await page.reload();
  await expect(form.getByLabel('Connection', { exact: true })).toHaveValue(/^\d+$/);
  await expect(form.getByLabel('Model', { exact: true })).toHaveValue('picture-model');
  await expect(form.getByLabel('Size', { exact: true })).toHaveValue('1024x1536');
  await expect(form.getByLabel('Style', { exact: true })).toHaveValue('An edited style for the test.');
  await form.getByLabel('Style', { exact: true }).fill('Something typed only.');
  await form.getByRole('button', { name: 'Reset to the default' }).click();
  await expect(form.getByLabel('Style', { exact: true })).toHaveValue(/^Painted character portrait in the style of a literary book-cover illustration/);
  await page.reload();
  await expect(form.getByLabel('Style', { exact: true })).toHaveValue('An edited style for the test.');
  await form.getByLabel('Style', { exact: true }).fill('');
  await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);
  await expect(form.locator('#pictures-style-error')).toHaveText('The style cannot be blank.');
  await expect(form.getByLabel('Model', { exact: true })).toHaveValue('picture-model');
  await expect(form.getByLabel('Size', { exact: true })).toHaveValue('1024x1536');
  await form.getByLabel('Style', { exact: true }).fill('An edited style for the test.');
  await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);
});

test('an old /settings#editor link lands on the Editor tab', async ({ page }) => {
  await page.goto('/settings#editor');
  await expect(page).toHaveURL(/\/settings\/editor$/);
  await expect(page.locator('#editor')).toBeVisible();
});

test('keyboard: Tab and the arrow keys move between the tabs', async ({ page }) => {
  await page.goto('/settings/connections');
  const active = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  await tabs(page).getByRole('tab', { name: 'Connections' }).focus();
  await page.keyboard.press('Tab');
  expect(await active()).toBe('Writer');
  await page.keyboard.press('Shift+Tab');
  expect(await active()).toBe('Connections');
  await page.keyboard.press('ArrowRight');
  expect(await active()).toBe('Writer');
  await page.keyboard.press('ArrowRight');
  expect(await active()).toBe('Editor');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/editor$/);
});

test('each provider choice fills the name and address and shows its one help line', async ({ page }) => {
  await open(page);
  const f = addForm(page);
  await f.getByRole('radio', { name: 'OpenRouter' }).click();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('OpenRouter');
  await expect(f.getByLabel('Base URL')).toHaveValue('https://openrouter.ai/api/v1');
  await expect(f.locator('.provider-help')).toContainText('Create a key at openrouter.ai/keys.');
  await f.getByRole('radio', { name: 'OpenAI' }).click();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('OpenAI');
  await expect(f.getByLabel('Base URL')).toHaveValue('https://api.openai.com/v1');
  await expect(f.locator('.provider-help')).toContainText('Create a key at platform.openai.com/api-keys.');
  await f.getByRole('radio', { name: 'Other' }).click();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('Other');
  await expect(f.getByLabel('Base URL')).toHaveValue('');
  await expect(f.locator('.provider-help')).toHaveText('Any OpenAI-compatible address, usually ending in /v1.');
});

test('Local server hides the key and offers Ollama or LM Studio; its reveal link and the env link swap the field', async ({ page }) => {
  await open(page);
  const f = addForm(page);
  await f.getByRole('radio', { name: 'Local server' }).click();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('Ollama');
  await expect(f.getByLabel('Base URL')).toHaveValue('http://localhost:11434/v1');
  await expect(f.locator('.provider-help')).toHaveText('No key needed. The server must be running.');
  await expect(f.getByLabel('API key')).toHaveCount(0);
  await f.getByRole('radio', { name: 'LM Studio' }).click();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('LM Studio');
  await expect(f.getByLabel('Base URL')).toHaveValue('http://localhost:1234/v1');
  await expect(f.getByLabel('API key')).toHaveCount(0);
  await f.getByRole('button', { name: 'This server needs a key' }).click();
  await expect(f.getByLabel('API key')).toBeVisible();
  // the key swaps for an environment variable's name and back
  await f.getByRole('button', { name: 'Or read it from an environment variable' }).click();
  await expect(f.getByLabel('API key')).toHaveCount(0);
  await expect(f.getByLabel('Environment variable name')).toBeVisible();
  await f.getByRole('button', { name: 'Use a key instead' }).click();
  await expect(f.getByLabel('API key')).toBeVisible();
});

test('keyboard: the provider group works with arrow keys', async ({ page }) => {
  await open(page);
  const group = addForm(page).getByRole('radiogroup', { name: 'Provider' });
  await group.getByRole('radio', { name: 'OpenRouter' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group.getByRole('radio', { name: 'OpenAI' })).toHaveAttribute('aria-checked', 'true');
  await expect(addForm(page).getByLabel('Name', { exact: true })).toHaveValue('OpenAI');
  await page.keyboard.press('ArrowLeft');
  await expect(group.getByRole('radio', { name: 'OpenRouter' })).toHaveAttribute('aria-checked', 'true');
});

test('a good key saves and tests the connection; the card shows Works and survives a reload', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch good', apiKey: 'good-key' });
  const c = card(page, 'Scratch good');
  await expect(c.locator('.status-pill')).toContainText(`Works · ${MOCK_MODEL_IDS.length} models`);
  await expect(c.locator('.status-pill')).toContainText('checked just now');
  await page.reload();
  await expect(card(page, 'Scratch good').locator('.status-pill')).toContainText(`Works · ${MOCK_MODEL_IDS.length} models`);
});

test('a refused key stays saved and shows the provider message and the key hint', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch bad key', apiKey: 'bad-key' });
  const c = card(page, 'Scratch bad key');
  await expect(c.locator('.status-pill')).toContainText('Not working');
  await expect(c.locator('.conn-status-error')).toContainText('No auth credentials found');
  await expect(c.locator('.conn-status-error')).toContainText('The key was refused. Check that it is complete and still valid.');
  // still saved and editable
  await expect(c.locator('summary', { hasText: 'Edit' })).toBeVisible();
});

test('a closed port says the server could not be reached, and that it is running for a local address', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch dead', baseUrl: 'http://127.0.0.1:1/v1' });
  const c = card(page, 'Scratch dead');
  await expect(c.locator('.status-pill')).toContainText('Not working');
  await expect(c.locator('.conn-status-error')).toContainText('Could not reach the server. Check the address and that it is running.');
});

test('an answer that is not a model list fails with its own sentence', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch odd', apiKey: 'odd-key' });
  await expect(card(page, 'Scratch odd').locator('.conn-status-error')).toContainText('The server answered, but not with a model list.');
});

test('editing a working connection to a bad key turns its pill; fixing the key and Test again turns it back', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch edit key', apiKey: 'good-key' });
  const c = card(page, 'Scratch edit key');
  await expect(c.locator('.status-pill')).toContainText('Works');
  await c.locator('summary', { hasText: 'Edit' }).click();
  await c.getByLabel('API key').fill('bad-key');
  await c.getByRole('button', { name: 'Save and test' }).click();
  await expect(c.locator('.status-pill')).toContainText('Not working');
  await expect(c.locator('.conn-status-error')).toContainText('The key was refused.');
  // fix the key through Edit, then Test again confirms it
  await c.locator('summary', { hasText: 'Edit' }).click();
  await c.getByLabel('API key').fill('good-key');
  await c.getByRole('button', { name: 'Save and test' }).click();
  await expect(c.locator('.status-pill')).toContainText('Works', { timeout: 10000 });
  await c.getByRole('button', { name: /^Test( again)?$/ }).click();
  await expect(c.locator('.test-result')).toContainText(`✓ ${MOCK_MODEL_IDS.length} models`);
  await expect(c.locator('.status-pill')).toContainText('Works');
});

test('a duplicate name is refused and nothing typed is lost', async ({ page }) => {
  await open(page);
  const f = addForm(page);
  await f.getByRole('radio', { name: 'Other' }).click();
  await f.getByLabel('Name', { exact: true }).fill('Mock');
  await f.getByLabel('Base URL').fill(MOCK_URL);
  await f.getByLabel('API key').fill('good-key');
  await f.getByRole('button', { name: 'Save and test' }).click();
  await expect(f.getByText('A connection named "Mock" already exists.')).toBeVisible();
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('Mock');
  await expect(f.getByLabel('Base URL')).toHaveValue(MOCK_URL);
  await expect(f.getByLabel('API key')).toHaveValue('good-key');
});

test('a literal key shows only its masked form, and the full key is nowhere in the HTML', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch literal', apiKey: LITERAL_KEY });
  const c = card(page, 'Scratch literal');
  await expect(c).toContainText('key: sk-tes…6789');
  expect(await page.content()).not.toContain(LITERAL_KEY);
  await page.reload();
  expect(await page.content()).not.toContain(LITERAL_KEY);
  // the add form is back to its first step
  await expect(addForm(page).getByLabel('Name', { exact: true })).toHaveCount(0);
  // the edit form tells how to keep the key
  await expect(c.getByLabel('API key')).toHaveAttribute('placeholder', 'sk-tes…6789 (leave blank to keep)');
});

test('a key from an environment variable shows the variable name', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch env', apiKeyEnv: 'SCRATCH_KEY' });
  await expect(card(page, 'Scratch env')).toContainText('env SCRATCH_KEY');
});

test('invalid extra headers show the hint by the form and keep what was typed', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch bad headers', extraHeaders: '[1, 2]' });
  const f = addForm(page);
  await expect(f.locator('[role="alert"]')).toHaveText(EXTRA_HEADERS_HINT);
  await expect(f.getByLabel('Name', { exact: true })).toHaveValue('Scratch bad headers');
  await f.locator('summary', { hasText: 'Advanced' }).click();
  await expect(f.getByLabel('Extra headers (JSON)')).toHaveValue('[1, 2]');
  await expect(page.locator('[data-conn-id]')).toHaveCount(1);
});

test('editing a connection saves it and closes the edit form', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch edit' });
  const c = card(page, 'Scratch edit');
  await c.locator('summary', { hasText: 'Edit' }).click();
  await c.getByLabel('Name', { exact: true }).fill('Scratch renamed');
  await c.getByRole('button', { name: 'Save and test' }).click();
  await expect(card(page, 'Scratch renamed')).toBeVisible();
  await expect(card(page, 'Scratch renamed').locator('details.conn-edit')).not.toHaveAttribute('open', '');
});

test('Test again lists the models in order with their context length, and the filter narrows them', async ({ page }) => {
  await open(page);
  const c = card(page, 'Mock');
  await c.getByRole('button', { name: /^Test( again)?$/ }).click();
  await expect(c.locator('.test-result')).toContainText(`✓ ${MOCK_MODEL_IDS.length} models`);
  const items = c.locator('.models-list li');
  await expect(items).toHaveCount(MOCK_MODEL_IDS.length);
  await expect(items.locator('code')).toHaveText(MOCK_MODEL_IDS);
  await expect(items.nth(MOCK_MODEL_IDS.indexOf('mock-large'))).toContainText('32000');
  await c.getByLabel('Filter models').fill('LARGE');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('mock-large');
});

test('Try a model shows latency, usage and the reply', async ({ page }) => {
  await open(page);
  const c = card(page, 'Mock');
  await c.locator('summary', { hasText: 'Try a model' }).click();
  await c.getByLabel('Model id to test').fill('mock-small');
  await c.getByRole('button', { name: 'Test model' }).click();
  await expect(c.locator('.test-result')).toContainText(/✓ \d+ ms · 120\+30 tokens · reply: ok/);
});

test('Try a model against FAIL shows the status and the provider message', async ({ page }) => {
  await open(page);
  const c = card(page, 'Mock');
  await c.locator('summary', { hasText: 'Try a model' }).click();
  await c.getByLabel('Model id to test').fill('FAIL');
  await c.getByRole('button', { name: 'Test model' }).click();
  await expect(c.locator('.test-result')).toContainText('500');
  await expect(c.locator('.test-result')).toContainText('mock exploded');
  await expect(c.locator('.test-result [data-tone="error"]')).toBeVisible();
});

test('Delete asks first, then removes the card and toasts', async ({ page }) => {
  await open(page);
  await add(page, { name: 'Scratch doomed' });
  const c = card(page, 'Scratch doomed');
  const dialog = page.locator('#confirm-dialog');
  await c.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toContainText('Delete the connection "Scratch doomed"? Characters using it will need another one.');
  await dialog.locator('[data-confirm-cancel]').click();
  await expect(c).toBeVisible();
  await c.getByRole('button', { name: 'Delete' }).click();
  await dialog.locator('[data-confirm-ok]').click();
  await expect(c).toHaveCount(0);
  await expect(page.locator('#toaster li', { hasText: 'Connection deleted' })).toBeVisible();
});

test('a cross-site post to a form action is refused by SvelteKit\'s own origin check, before the guard', async ({ request }) => {
  const res = await request.post('/settings/connections?/delete', {
    form: { id: '999999' },
    headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  expect([res.status(), await res.text()]).toEqual([403, 'Cross-site POST form submissions are forbidden']);
});

test('the Editor tab warns while its connection is failing, and not after it works again', async ({ page }) => {
  await open(page);
  const c = card(page, 'Mock');
  await c.locator('summary', { hasText: 'Edit' }).click();
  await c.getByLabel('API key').fill('bad-key');
  await c.getByRole('button', { name: 'Save and test' }).click();
  await expect(c.locator('.status-pill')).toContainText('Not working');
  await tabs(page).getByRole('tab', { name: 'Editor' }).click();
  await expect(page.locator('.connection-warning')).toContainText('This connection was not working when last checked');
  await page.locator('.connection-warning').getByRole('link', { name: 'Open Connections.' }).click();
  await expect(page).toHaveURL(/\/settings\/connections$/);
  // fix the key: the warning goes away
  const fixed = card(page, 'Mock');
  await fixed.locator('summary', { hasText: 'Edit' }).click();
  await fixed.getByLabel('API key').fill('good-key');
  await fixed.getByRole('button', { name: 'Save and test' }).click();
  await expect(fixed.locator('.status-pill')).toContainText('Works');
  await tabs(page).getByRole('tab', { name: 'Editor' }).click();
  await expect(page.locator('.connection-warning')).toHaveCount(0);
});

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_WRITER_PROMPT } from './fixtures';

// Settings › Writer and a story's Writer page. Every check asks the writer (a brainstorm answer) and reads the model
// of the stored request, and the tests change the global writer and the Mock connection, so this file runs its own
// server on a scratch database seeded like the shared one.
const PORT = 4431;
const BASE = `http://127.0.0.1:${PORT}`;
const SWITCH = 'This story uses its own writer settings';

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Settings' });
const globalForm = (page: Page) => page.locator('#writer');
const storyForm = (page: Page) => page.locator('#story-writer');
const globalValues = (page: Page) => page.locator('#global-writer');
const toggle = (page: Page) => page.getByRole('switch', { name: SWITCH });

test.describe('the writer settings', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; notesStoryId: number };

  /**
   * Opens a page and waits until it is live.
   * @param page the page
   * @param path where
   */
  async function open(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  /**
   * Asks the story's writer a brainstorm question.
   * @param page the page
   * @param storyId the story
   */
  async function ask(page: Page, storyId: number): Promise<void> {
    await open(page, `/stories/${storyId}`);
    await page.locator('#brainstorm-question').fill('What happens next?');
    await page.locator('#ask-btn').click();
  }

  /**
   * Asks the story's writer a question and returns the model of the request that was sent.
   * @param page the page
   * @param request the API context, to read the stored request
   * @param storyId the story
   */
  async function sentModel(page: Page, request: APIRequestContext, storyId: number): Promise<string> {
    await ask(page, storyId);
    await expect(page.locator('#ask-btn')).toHaveText('Ask', { timeout: 20_000 });
    const answer = page.locator('#brainstorm-answer[data-answer]');
    await expect(answer).toBeVisible();
    const href = await answer.getByRole('link', { name: 'what was sent' }).getAttribute('href');
    const res = await request.get(`${href}.json`);
    expect(res.status()).toBe(200);
    return (await res.json()).model;
  }

  /**
   * Edits the Mock connection's API key and saves and tests it.
   * @param page the page
   * @param key the key to type
   * @param pill what the status pill shows afterwards
   */
  async function setMockKey(page: Page, key: string, pill: string): Promise<void> {
    await open(page, '/settings/connections');
    const card = page.locator('[data-conn-id]', { has: page.locator('[data-slot="card-title"]', { hasText: 'Mock' }) });
    await card.locator('summary', { hasText: 'Edit' }).click();
    await card.getByLabel('API key').fill(key);
    await card.getByRole('button', { name: 'Save and test' }).click();
    await expect(card.locator('.status-pill')).toContainText(pill);
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-writer-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed } from './e2e/seed.ts'; console.log(JSON.stringify(seed(process.argv.at(-1))))", db], { cwd: process.cwd(), encoding: 'utf8' });
    if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
    ids = JSON.parse(seeded.stdout.trim().split('\n').at(-1)!);
    server = spawn('bun', ['./build'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: { ...process.env, OPENQUIRE_DB: db, HOST: '127.0.0.1', PORT: String(PORT), OPENQUIRE_PORT: String(PORT), ORIGIN: BASE },
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(BASE)).status === 200) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('the writer app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('Settings has the tabs Connections, Writer, Editor and Pictures; the Writer tab saves and a reload keeps it', async ({ page }) => {
    await open(page, '/settings/connections');
    await expect(tabs(page).getByRole('tab')).toHaveText(['Connections', 'Writer', 'Editor', 'Pictures']);
    await tabs(page).getByRole('tab', { name: 'Writer' }).click();
    await expect(page).toHaveURL(/\/settings\/writer$/);
    await expect(tabs(page).getByRole('tab', { name: 'Writer' })).toHaveAttribute('aria-current', 'page');
    const form = globalForm(page);
    await expect(form.getByLabel('Connection').locator('option:checked')).toHaveText('Mock');
    await expect(form.getByLabel('Model', { exact: true })).toHaveValue('mock-large');
    await expect(form.getByLabel('Temperature')).toHaveValue('0.8');
    await expect(form.getByLabel('Max output tokens')).toHaveValue('24000');
    await expect(form.getByLabel('Context length (optional)')).toHaveValue('32000');
    await expect(form.getByLabel('Writer prompt')).toHaveValue(DEFAULT_WRITER_PROMPT);
    await expect(form.getByLabel('Editor prompt')).toHaveCount(0);
    await form.getByLabel('Temperature').fill('0.6');
    await form.getByLabel('Writer prompt').fill('You are the narrator of a quiet sea story.');
    await form.getByRole('button', { name: 'Save writer' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Writer settings saved' })).toBeVisible();
    await page.reload();
    await expect(globalForm(page).getByLabel('Temperature')).toHaveValue('0.6');
    await expect(globalForm(page).getByLabel('Writer prompt')).toHaveValue('You are the narrator of a quiet sea story.');
    await expect(globalForm(page).getByLabel('Model', { exact: true })).toHaveValue('mock-large');
  });

  test('a refused save shows the reason under the field and keeps what was typed', async ({ page }) => {
    await open(page, '/settings/writer');
    const form = globalForm(page);
    await form.getByLabel('Max output tokens').fill('lots');
    await form.getByRole('button', { name: 'Save writer' }).click();
    await expect(form.getByRole('alert').filter({ hasText: 'Max output tokens must be a positive whole number.' })).toBeVisible();
    await expect(form.getByLabel('Max output tokens')).toHaveValue('lots');
    await page.reload();
    await expect(globalForm(page).getByLabel('Max output tokens')).toHaveValue('24000');
  });

  test('a story follows the global writer: its page shows them read-only and its request uses them', async ({ page, request }) => {
    await open(page, `/stories/${ids.storyId}/writer`);
    await expect(page.getByRole('heading', { name: 'Writer', level: 1 })).toBeVisible();
    await expect(page.locator('[data-crumb]')).toHaveText('The Lighthouse Ledger › Writer');
    await expect(toggle(page)).not.toBeChecked();
    await expect(globalValues(page)).toContainText('mock-large');
    await expect(globalValues(page)).toContainText('Mock');
    await expect(globalValues(page)).toContainText('0.6');
    await expect(globalValues(page)).toContainText('You are the narrator of a quiet sea story.');
    await expect(storyForm(page)).toHaveCount(0);
    await globalValues(page).getByRole('link', { name: 'Change the global writer settings' }).click();
    await expect(page).toHaveURL(/\/settings\/writer$/);
    expect(await sentModel(page, request, ids.storyId)).toBe('mock-large');
  });

  test('turning the override on copies the global values; a change there reaches only that story', async ({ page, request }) => {
    await open(page, `/stories/${ids.storyId}/writer`);
    await toggle(page).check();
    const form = storyForm(page);
    await expect(form).toBeVisible();
    await expect(form.getByLabel('Connection').locator('option:checked')).toHaveText('Mock');
    await expect(form.getByLabel('Model', { exact: true })).toHaveValue('mock-large');
    await expect(form.getByLabel('Temperature')).toHaveValue('0.6');
    await expect(form.getByLabel('Writer prompt')).toHaveValue('You are the narrator of a quiet sea story.');
    await form.getByLabel('Model', { exact: true }).selectOption('mock-small');
    await form.getByRole('button', { name: 'Save writer' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Writer settings saved' })).toBeVisible();
    await page.reload();
    await expect(toggle(page)).toBeChecked();
    await expect(storyForm(page).getByLabel('Model', { exact: true })).toHaveValue('mock-small');

    expect(await sentModel(page, request, ids.storyId)).toBe('mock-small');
    expect(await sentModel(page, request, ids.notesStoryId)).toBe('mock-large');
    await open(page, '/settings/writer');
    await expect(globalForm(page).getByLabel('Model', { exact: true })).toHaveValue('mock-large');
  });

  test('turning the override off returns the story to the global writer', async ({ page, request }) => {
    await open(page, `/stories/${ids.storyId}/writer`);
    await toggle(page).uncheck();
    await expect(globalValues(page)).toContainText('mock-large');
    await expect(storyForm(page)).toHaveCount(0);
    await page.reload();
    await expect(toggle(page)).not.toBeChecked();
    expect(await sentModel(page, request, ids.storyId)).toBe('mock-large');
  });

  test('with no global model the refusal links to Settings › Writer', async ({ page }) => {
    await open(page, '/settings/writer');
    await globalForm(page).getByLabel('Model', { exact: true }).selectOption('');
    await globalForm(page).getByRole('button', { name: 'Save writer' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Writer settings saved' })).toBeVisible();
    await ask(page, ids.storyId);
    const slot = page.locator('#brainstorm .error-slot');
    await expect(slot).toContainText('Set a connection and model for the writer first');
    await slot.getByRole('link', { name: 'open the writer settings' }).click();
    await expect(page).toHaveURL(/\/settings\/writer$/);
    await expect(globalForm(page).getByLabel('Model', { exact: true })).toHaveValue('');
    await globalForm(page).getByLabel('Model', { exact: true }).selectOption('mock-large');
    await globalForm(page).getByRole('button', { name: 'Save writer' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Writer settings saved' })).toBeVisible();
  });

  test('the Writer tab and a story\'s Writer page warn while the connection is failing', async ({ page }) => {
    await setMockKey(page, 'bad-key', 'Not working');
    await open(page, '/settings/writer');
    await expect(page.locator('.connection-warning')).toContainText('This connection was not working when last checked');
    await open(page, `/stories/${ids.storyId}/writer`);
    await expect(page.locator('.connection-warning')).toContainText('This connection was not working when last checked');
    await page.locator('.connection-warning').getByRole('link', { name: 'Open Connections.' }).click();
    await expect(page).toHaveURL(/\/settings\/connections$/);
    await setMockKey(page, 'good-key', 'Works');
    await open(page, '/settings/writer');
    await expect(page.locator('.connection-warning')).toHaveCount(0);
    await open(page, `/stories/${ids.storyId}/writer`);
    await expect(page.locator('.connection-warning')).toHaveCount(0);
  });

  test('the cast tabs link to the writer page', async ({ page }) => {
    await open(page, `/stories/${ids.storyId}/cast`);
    await page.locator('[data-cast-tabs]').getByRole('link', { name: 'Writer', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}/writer$`));
  });
});

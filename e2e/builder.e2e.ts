import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILDER_SHEET } from './mock';
import { DEFAULT_WRITER_PROMPT } from './fixtures';

const PORT = 4433;
const BASE = `http://127.0.0.1:${PORT}`;

/** The page block and its status. */
const builder = (page: Page) => page.locator('[data-block="builder"]');
/** The drafted sheet's fields. */
const nameField = (page: Page) => page.getByLabel('Name', { exact: true });
const personalityField = (page: Page) => page.getByLabel('Personality', { exact: true });
const looksField = (page: Page) => page.getByLabel('Looks', { exact: true });
const voiceField = (page: Page) => page.getByLabel('Voice', { exact: true });
const tagsField = (page: Page) => page.getByLabel('Tags', { exact: true });
const confirmDialog = (page: Page) => page.locator('#confirm-dialog');

test.describe('the character builder', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';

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
   * Starts a draft from the builder's description box and waits for the draft page.
   * @param page the page
   * @param description what to describe
   */
  async function startDraft(page: Page, description: string): Promise<void> {
    await open(page, '/characters/new');
    await page.getByLabel('Describe them in a couple of sentences').fill(description);
    await page.getByRole('button', { name: 'Draft the sheet' }).click();
    await expect(page).toHaveURL(/\/characters\/new\?draft=\d+$/);
  }

  /**
   * Clears the global writer's connection and model through the settings form.
   * @param request the API context
   */
  async function clearWriter(request: APIRequestContext): Promise<void> {
    const res = await request.post('/settings/writer?/saveWriter', {
      form: {
        connection_id: '',
        model: '',
        model_custom: '',
        temperature: '0.8',
        max_tokens: '24000',
        reasoning_effort: 'medium',
        context_length: '',
        prompt: DEFAULT_WRITER_PROMPT,
      },
      headers: { origin: BASE },
    });
    expect(res.ok()).toBe(true);
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-builder-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed } from './e2e/seed.ts'; console.log(JSON.stringify(seed(process.argv.at(-1))))", db], { cwd: process.cwd(), encoding: 'utf8' });
    if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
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
      if (Date.now() > deadline) throw new Error('the builder app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('the New character card opens the builder with its description box, spark button and blank-sheet link', async ({ page }) => {
    await open(page, '/characters');
    await page.locator('[data-block="new-character"] a.new-character-open').click();
    await expect(page).toHaveURL(/\/characters\/new$/);
    await expect(page.getByRole('heading', { name: 'New character', level: 1 })).toBeVisible();
    await expect(page.getByLabel('Describe them in a couple of sentences')).toBeVisible();
    const draftButton = page.getByRole('button', { name: 'Draft the sheet' });
    await expect(draftButton).toBeEnabled();
    await expect(draftButton.locator('svg.lucide-sparkles')).toHaveCount(1);
    const blank = page.getByRole('link', { name: 'or start with a blank sheet' });
    await expect(blank).toHaveAttribute('href', '/characters/new?blank=1');
    await blank.click();
    await expect(page).toHaveURL(/\/characters\/new\?blank=1$/);
    await expect(page.getByLabel('New character name')).toBeVisible();
  });

  test('a description is drafted into five editable fields; Create opens the sheet and removes the draft', async ({ page }) => {
    await startDraft(page, '[slow] A retired lighthouse keeper called Maren Voss.');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'running');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'ready', { timeout: 25_000 });
    await expect(nameField(page)).toHaveValue(BUILDER_SHEET.name);
    await expect(tagsField(page)).toHaveValue(BUILDER_SHEET.tags.join(', '));
    await expect(personalityField(page)).toHaveValue(BUILDER_SHEET.personality);
    await expect(looksField(page)).toHaveValue(BUILDER_SHEET.looks);
    await expect(voiceField(page)).toHaveValue(BUILDER_SHEET.voice);
    await page.getByRole('button', { name: 'Create character' }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    await expect(page.getByRole('heading', { name: BUILDER_SHEET.name, level: 1 })).toBeVisible();
    await expect(nameField(page)).toHaveValue(BUILDER_SHEET.name);
    await expect(personalityField(page)).toHaveValue(BUILDER_SHEET.personality);
    await expect(looksField(page)).toHaveValue(BUILDER_SHEET.looks);
    await expect(voiceField(page)).toHaveValue(BUILDER_SHEET.voice);
    for (const tag of BUILDER_SHEET.tags) await expect(page.locator('.tag-chip', { hasText: tag })).toBeVisible();
    await open(page, '/characters');
    await expect(page.locator('.draft-card')).toHaveCount(0);
    await expect(page.locator('.character-card', { hasText: BUILDER_SHEET.name })).toBeVisible();
  });

  test('a proposed name already taken is refused inline, the edited fields stay, and another name creates', async ({ page }) => {
    await startDraft(page, 'A second keeper of the north light.');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'ready', { timeout: 25_000 });
    await nameField(page).fill('Mara Quill');
    await personalityField(page).fill('Edited by the author.');
    await page.getByRole('button', { name: 'Create character' }).click();
    await expect(page.locator('.builder-error')).toHaveText('A character named "Mara Quill" already exists.');
    await expect(nameField(page)).toHaveValue('Mara Quill');
    await expect(personalityField(page)).toHaveValue('Edited by the author.');
    await nameField(page).fill('Iris Voss');
    await page.getByRole('button', { name: 'Create character' }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    await expect(page.getByRole('heading', { name: 'Iris Voss', level: 1 })).toBeVisible();
    await expect(personalityField(page)).toHaveValue('Edited by the author.');
  });

  test('a slow draft carries on when the author leaves, is listed on Characters, and the activity link follows it back', async ({ page }) => {
    await startDraft(page, '[slow] A keeper of the north light.');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'running');
    await open(page, '/characters');
    const card = page.locator('.draft-card', { hasText: 'Draft: [slow] A keeper of the north light.' });
    await expect(card).toBeVisible();
    await expect(page.locator('header [data-model-activity]').getByRole('link', { name: 'drafting the character…' })).toHaveAttribute('href', /\/characters\/new\?draft=\d+$/, { timeout: 10_000 });
    await card.click();
    await expect(page).toHaveURL(/\/characters\/new\?draft=\d+$/);
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'ready', { timeout: 25_000 });
    await expect(nameField(page)).toHaveValue(BUILDER_SHEET.name);
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page).toHaveURL(/\/characters$/);
  });

  test('an unreadable reply shows the raw text and Draft again, with no fields', async ({ page }) => {
    await startDraft(page, '[unreadable] A keeper of the north light.');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'unreadable', { timeout: 25_000 });
    await expect(page.locator('#builder-raw')).toHaveText('I could not turn that into a sheet.');
    await expect(page.getByRole('button', { name: 'Draft again' })).toBeVisible();
    await expect(nameField(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page).toHaveURL(/\/characters$/);
  });

  test('Draft again after editing a field asks first, and Discard returns to Characters', async ({ page }) => {
    await startDraft(page, 'A keeper of the north light.');
    await expect(builder(page)).toHaveAttribute('data-draft-status', 'ready', { timeout: 25_000 });
    await personalityField(page).fill('Something I typed myself.');
    await page.getByRole('button', { name: 'Draft again' }).click();
    await expect(confirmDialog(page)).toContainText('Draft again?');
    await confirmDialog(page).locator('[data-confirm-cancel]').click();
    await expect(personalityField(page)).toHaveValue('Something I typed myself.');
    await page.getByRole('button', { name: 'Draft again' }).click();
    await confirmDialog(page).locator('[data-confirm-ok]').click();
    await expect(personalityField(page)).toHaveValue(BUILDER_SHEET.personality, { timeout: 25_000 });
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page).toHaveURL(/\/characters$/);
    await expect(page.locator('.draft-card')).toHaveCount(0);
  });

  /**
   * Creates a character with a blank sheet through the library's blank form.
   * @param page the page
   * @param name the character's name
   * @returns its id
   */
  async function createBlank(page: Page, name: string): Promise<number> {
    await open(page, '/characters/new?blank=1');
    await page.getByLabel('New character name').fill(name);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    return Number(new URL(page.url()).pathname.split('/').pop());
  }

  /**
   * Saves one sheet field through its autosave endpoint.
   * @param page the page
   * @param id the character
   * @param field the field
   * @param value its new text
   */
  async function setField(page: Page, id: number, field: string, value: string): Promise<void> {
    const res = await page.request.post(`/api/characters/${id}/autosave`, { form: { field, value }, headers: { origin: BASE } });
    expect(res.status()).toBe(204);
  }

  /**
   * Opens the expansion's note box, sends a note and waits for the proposal.
   * @param page the page
   * @param note what to ask for
   * @param waitForReady whether to wait for the proposal before returning
   */
  async function startExpansion(page: Page, note: string, waitForReady = true): Promise<void> {
    const panel = page.locator('[data-block="expansion"]');
    if ((await panel.getByLabel('What should change or be added? (optional)').count()) === 0) {
      await panel.getByRole('button', { name: 'Expand with the writer' }).click();
    }
    await panel.getByLabel('What should change or be added? (optional)').fill(note);
    await panel.getByRole('button', { name: 'Expand with the writer' }).click();
    if (waitForReady) await expect(panel).toHaveAttribute('data-expansion-status', 'ready', { timeout: 25_000 });
  }

  let expansionId = 0;

  test('expanding a sheet proposes the empty fields and the different one, and never the name', async ({ page }) => {
    expansionId = await createBlank(page, 'Expansion Test');
    await setField(page, expansionId, 'personality', 'She keeps the north light and writes poems in secret.');
    await open(page, `/characters/${expansionId}`);
    await startExpansion(page, '[slow] Give her poems and a lighthouse.', false);
    const panel = page.locator('[data-block="expansion"]');
    await expect(panel).toHaveAttribute('data-expansion-status', 'running');
    await expect(panel).toHaveAttribute('data-expansion-status', 'ready', { timeout: 25_000 });
    for (const field of ['tags', 'looks', 'voice'] as const) {
      const row = panel.locator(`[data-proposal="${field}"]`);
      await expect(row).toContainText('Fills an empty field.');
      await expect(row.locator('input[value="use"]')).toBeChecked();
    }
    const personality = panel.locator('[data-proposal="personality"]');
    await expect(personality).toContainText('She keeps the north light and writes poems in secret.');
    await expect(personality).toContainText(BUILDER_SHEET.personality);
    await expect(personality).not.toContainText('Fills an empty field.');
    await expect(personality.locator('input[value="keep"]')).toBeChecked();
    await expect(panel.locator('[data-proposal="name"]')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Apply' }).click();
    await expect(page.locator('[data-block="expansion"] [data-proposal]')).toHaveCount(0);
    await expect(page.getByLabel('Looks')).toHaveValue(BUILDER_SHEET.looks);
    await expect(page.getByLabel('Voice')).toHaveValue(BUILDER_SHEET.voice);
    await expect(page.getByLabel('Personality')).toHaveValue('She keeps the north light and writes poems in secret.');
    for (const tag of BUILDER_SHEET.tags) await expect(page.locator('.tag-chip', { hasText: tag })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Looks')).toHaveValue(BUILDER_SHEET.looks);
    await expect(page.getByLabel('Voice')).toHaveValue(BUILDER_SHEET.voice);
    for (const tag of BUILDER_SHEET.tags) await expect(page.locator('.tag-chip', { hasText: tag })).toBeVisible();
  });

  test('choosing Use for a differing field and applying replaces it', async ({ page }) => {
    await open(page, `/characters/${expansionId}`);
    await startExpansion(page, 'Make the personality match.');
    const panel = page.locator('[data-block="expansion"]');
    await expect(panel.locator('[data-proposal]')).toHaveCount(1);
    const personality = panel.locator('[data-proposal="personality"]');
    await personality.locator('input[value="use"]').check();
    await panel.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByLabel('Personality')).toHaveValue(BUILDER_SHEET.personality);
  });

  test('Discard leaves the sheet untouched', async ({ page }) => {
    await setField(page, expansionId, 'personality', 'Untouched by the writer.');
    await open(page, `/characters/${expansionId}`);
    await startExpansion(page, 'Try to change her.');
    const panel = page.locator('[data-block="expansion"]');
    await expect(panel.locator('[data-proposal="personality"]')).toBeVisible();
    await panel.getByRole('button', { name: 'Discard' }).click();
    await expect(page.locator('[data-block="expansion"] [data-proposal]')).toHaveCount(0);
    await expect(page.getByLabel('Personality')).toHaveValue('Untouched by the writer.');
  });

  test('a reply equal to the sheet says there is nothing to add, and another expansion asks first', async ({ page }) => {
    await setField(page, expansionId, 'personality', BUILDER_SHEET.personality);
    await open(page, `/characters/${expansionId}`);
    await startExpansion(page, 'Fill whatever is empty.');
    const panel = page.locator('[data-block="expansion"]');
    await expect(panel.getByText('The writer had nothing to add.')).toBeVisible();
    await expect(panel.locator('[data-proposal]')).toHaveCount(0);
    await page.reload();
    await expect(panel.getByText('The writer had nothing to add.')).toBeVisible();
    await expect(panel.locator('[data-proposal]')).toHaveCount(0);
    await panel.getByLabel('What should change or be added? (optional)').fill('Change her again.');
    await panel.getByRole('button', { name: 'Expand with the writer' }).click();
    await expect(confirmDialog(page)).toContainText('Start another expansion?');
    await confirmDialog(page).locator('[data-confirm-cancel]').click();
    await expect(panel.getByText('The writer had nothing to add.')).toBeVisible();
    await panel.getByRole('button', { name: 'Discard' }).click();
    await expect(page.locator('[data-block="expansion"] [data-proposal]')).toHaveCount(0);
  });

  test('with no writer connection the button is disabled and a Settings link is shown', async ({ page, request }) => {
    await clearWriter(request);
    await open(page, '/characters/new');
    await expect(page.getByRole('button', { name: 'Draft the sheet' })).toBeDisabled();
    await expect(page.locator('a[href="/settings/writer"]').first()).toBeVisible();
  });
});

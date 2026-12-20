import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4436;
const BASE = `http://127.0.0.1:${PORT}`;

test.describe('the getting-started guide', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';

  /** Opens a page and waits until it is live. */
  async function open(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  const card = (page: Page) => page.locator('#getting-started');
  const step = (page: Page, key: string) => page.locator(`#getting-started [data-step="${key}"]`);

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-guide-'));
    // a database path that does not exist yet: the app creates an empty one
    const db = join(dir, 'openquire.db');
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
      if (Date.now() > deadline) throw new Error('the guide app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a fresh install shows the card with 0 of 7 and the arrow on the first step', async ({ page }) => {
    await open(page, '/');
    await expect(card(page).getByRole('heading', { name: 'Getting started' })).toBeVisible();
    await expect(card(page)).toContainText('0 of 7');
    await expect(step(page, 'connection')).toContainText('Add a connection');
    await expect(step(page, 'connection')).toHaveAttribute('data-next', '');
    await expect(card(page).locator('[data-step]')).toHaveCount(7);
    await expect(card(page).locator('[data-done]')).toHaveCount(0);
    await expect(card(page).getByRole('link', { name: 'Show me' })).toHaveCount(1);
    await expect(step(page, 'connection').getByRole('link', { name: 'Show me' })).toBeVisible();
    await expect(page.locator('#getting-started-toggle')).toHaveCount(0);
  });

  test('Show me lands on Connections with the add card ringed, and a click inside it ends the ring', async ({ page }) => {
    await open(page, '/');
    await card(page).getByRole('link', { name: 'Show me' }).click();
    await expect(page).toHaveURL(/\/settings\/connections\?guide=connection$/);
    const target = page.locator('[data-guide="connection"]');
    await expect(target).toHaveAttribute('data-guide-active', '');
    await expect(target).toHaveAttribute('id', 'add-connection');
    await expect(page.locator('#guide-hint')).toBeVisible();
    await expect(page.locator('#guide-hint')).toHaveAttribute('role', 'status');
    await expect(page.locator('#guide-hint')).toContainText('Add where your model lives');
    await target.locator('[data-slot="card-title"]').click();
    await expect(page.locator('#guide-hint')).toHaveCount(0);
    await expect(target).not.toHaveAttribute('data-guide-active', /.*/);
    await expect(page).toHaveURL(/\/settings\/connections$/);
  });

  test('Escape ends the ring too', async ({ page }) => {
    await open(page, '/settings/connections?guide=connection');
    await expect(page.locator('#guide-hint')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#guide-hint')).toHaveCount(0);
    await expect(page.locator('[data-guide="connection"]')).not.toHaveAttribute('data-guide-active', /.*/);
    await expect(page).toHaveURL(/\/settings\/connections$/);
  });

  test('a key press inside the ringed element ends the ring', async ({ page }) => {
    await open(page, '/settings/connections?guide=connection');
    await expect(page.locator('#guide-hint')).toBeVisible();
    await page.locator('#add-connection').evaluate((el) => {
      el.tabIndex = -1;
      el.focus();
    });
    await page.keyboard.press('Shift');
    await expect(page.locator('#guide-hint')).toHaveCount(0);
    await expect(page.locator('[data-guide="connection"]')).not.toHaveAttribute('data-guide-active', /.*/);
    await expect(page).toHaveURL(/\/settings\/connections$/);
  });

  test('adding a connection there ticks step 1', async ({ page }) => {
    await open(page, '/settings/connections');
    const f = page.locator('#add-connection');
    await f.getByRole('radio', { name: 'Other' }).click();
    await f.getByLabel('Name', { exact: true }).fill('Mock');
    await f.getByLabel('Base URL').fill('http://127.0.0.1:4398/v1');
    await f.getByLabel('API key').fill('sk-test-guide');
    await f.getByRole('button', { name: 'Save and test' }).click();
    await expect(page.locator('[data-conn-id]')).toHaveCount(1);
    await open(page, '/');
    await expect(card(page)).toContainText('1 of 7');
    await expect(step(page, 'connection')).toHaveAttribute('data-done', '');
    await expect(step(page, 'models')).toHaveAttribute('data-next', '');
  });

  test('adding a starter character ticks "Pick a character" although the models are not set', async ({ page }) => {
    await open(page, '/characters?guide=character');
    const starters = page.locator('#starters');
    await expect(starters).toHaveAttribute('data-guide-active', '');
    await expect(starters).toHaveJSProperty('open', true);
    // the tall block is shown from its top with the hint over it, not opened in its middle with the hint on a card
    await expect.poll(async () => (await starters.boundingBox())!.y).toBeGreaterThan(100);
    await expect.poll(async () => (await starters.boundingBox())!.y).toBeLessThan(200);
    const hintBox = (await page.locator('#guide-hint').boundingBox())!;
    expect(hintBox.y + hintBox.height).toBeLessThanOrEqual((await starters.boundingBox())!.y);
    await starters.locator('[data-starter]').first().getByRole('button', { name: 'Add to my characters' }).click();
    await expect(page.locator('.character-card')).toHaveCount(1);
    // the confirmation names her where the Add was pressed, and leads on to a story; it stays until dismissed
    const added = page.locator('#added-callout');
    await expect(added).toBeVisible();
    await expect(added.getByRole('link', { name: /^Start a story with / })).toBeVisible();
    await page.waitForTimeout(6000);
    await expect(added).toBeVisible();
    await added.getByRole('button', { name: 'Dismiss' }).click();
    await expect(added).toHaveCount(0);
    // the next step of the guide shows on the page
    await expect(page.locator('#guide-next')).toContainText('Next: Create a story');
    await expect(page.locator('#guide-next').getByRole('link', { name: 'Create a story' })).toHaveAttribute('href', '/stories/new?guide=story');
    await open(page, '/');
    await expect(card(page)).toContainText('2 of 7');
    await expect(step(page, 'character')).toHaveAttribute('data-done', '');
    await expect(step(page, 'models')).not.toHaveAttribute('data-done', /.*/);
  });

  test('a guide parameter with nothing to ring shows no hint and no error', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await open(page, '/stories/new?guide=nothing-here');
    await expect(page.locator('#guide-hint')).toHaveCount(0);
    await expect(page.locator('[data-guide-active]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create story' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('with no story, Show me never points at a story page', async ({ page }) => {
    await open(page, '/');
    const href = await card(page).getByRole('link', { name: 'Show me' }).getAttribute('href');
    expect(href).toBe('/settings/writer?guide=models');
    expect(href).not.toMatch(/\/stories\/\d+/);
    await page.goto(href!);
    await expect(page.locator('#writer')).toHaveAttribute('data-guide-active', '');
  });

  test('Hide hides the card for good, and the Getting started button brings it back', async ({ page }) => {
    await open(page, '/');
    await card(page).getByRole('button', { name: 'Hide' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator('#getting-started-toggle')).toHaveText('Getting started');
    await page.reload();
    await expect(page.locator('#getting-started-toggle')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.locator('#getting-started-toggle').click();
    await expect(card(page)).toBeVisible();
    await expect(page.locator('#getting-started-toggle')).toHaveCount(0);
    await page.reload();
    await expect(card(page)).toBeVisible();
  });

  test('the rest of the first run: models, a story, a generated draft, Accept, and the finished card', async ({ page }) => {
    // the writer and the editor model
    for (const [role, model, save] of [['writer', 'mock-large', 'Save writer'], ['editor', 'mock-editor', 'Save editor']] as const) {
      await open(page, `/settings/${role}`);
      const form = page.locator(`#${role}`);
      await form.getByLabel('Connection').selectOption({ label: 'Mock' });
      await expect(form.getByLabel('Model', { exact: true }).locator(`option[value="${model}"]`)).toHaveCount(1);
      await form.getByLabel('Model', { exact: true }).selectOption(model);
      await form.getByRole('button', { name: save }).click();
      await expect(page.locator('#toaster li', { hasText: /saved/ })).toBeVisible();
    }
    await open(page, '/');
    await expect(card(page)).toContainText('3 of 7');
    await expect(step(page, 'models')).toHaveAttribute('data-done', '');
    await expect(step(page, 'story')).toHaveAttribute('data-next', '');

    // Show me rings the New story form
    await card(page).getByRole('link', { name: 'Show me' }).click();
    await expect(page).toHaveURL(/\/stories\/new\?guide=story$/);
    await expect(page.locator('[data-guide="story"]')).toHaveAttribute('data-guide-active', '');

    // the way a new user goes: add a starter, the confirmation, Start a story with her
    await open(page, '/characters');
    const starter = page.locator('#starters [data-starter]:not([data-added])').first();
    const name = (await starter.locator('.starter-name').textContent())!.trim();
    await starter.getByRole('button', { name: 'Add to my characters' }).click();
    const added = page.locator('#added-callout');
    await expect(added).toContainText(`${name} is in your characters now.`);
    await added.getByRole('link', { name: `Start a story with ${name}` }).click();
    await expect(page).toHaveURL(/\/stories\/new\?cast=\d+$/);
    await expect(page.locator('.who-chip', { hasText: name }).locator('input')).toBeChecked();
    await expect(page.locator('.who-chip input:checked')).toHaveCount(1);
    await page.getByLabel('Title', { exact: true }).fill('The Guide Walk');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#context-strip [data-row="cast"]')).toContainText(name);
    await expect(page.locator('[data-no-cast]')).toHaveCount(0);
    // the strip points at the next step on this page
    await expect(page.locator('#guide-next')).toContainText('Next: Generate a chapter');
    await page.locator('#guide-next').getByRole('link', { name: 'Show me' }).click();
    await expect(page.locator('[data-guide="generate"]')).toHaveAttribute('data-guide-active', '');

    // a brainstorm question: the writer is sent the title and the character
    await page.locator('#brainstorm-question').fill('Get ideas based on the title and character.');
    await page.locator('#ask-btn').click();
    await expect(page.locator('#brainstorm-answer[data-answer] .answer-text')).toBeVisible({ timeout: 30_000 });
    await page.locator('#brainstorm-answer').getByRole('link', { name: 'what was sent' }).click();
    const system = page.locator('#brainstorm-answer .sent-view [data-role="system"]').first();
    await expect(system).toContainText('Story title: The Guide Walk');
    await expect(system).toContainText(`### ${name}`);

    // a generated draft
    await page.locator('#guide').fill('Write the first chapter.');
    await page.locator('#generate-btn').click();
    await expect(page.locator('#draft-card[data-draft] .draft-prose')).toBeVisible({ timeout: 30_000 });
    await open(page, '/');
    await expect(card(page)).toContainText('5 of 7');
    await expect(step(page, 'generate')).toHaveAttribute('data-done', '');
    await expect(step(page, 'edit')).toHaveAttribute('data-next', '');

    // Show me for the next step leads to the story, with the draft block ringed
    await card(page).getByRole('link', { name: 'Show me' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+\?guide=edit$/);
    await expect(page.locator('#draft-block')).toHaveAttribute('data-guide-active', '');
    await expect(page.locator('#guide-hint')).toBeVisible();
    await expect(page.locator('#guide-next')).toContainText('Next: Edit it');

    // Accept without editing
    await page.locator('#draft-block').getByRole('button', { name: /Accept as chapter/ }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator('#toaster li', { hasText: /accepted/ })).toBeVisible();

    // finished: the card starts hidden, the button shows it with the closing line and Edit it skipped
    await open(page, '/');
    await expect(card(page)).toHaveCount(0);
    await page.locator('#getting-started-toggle').click();
    await expect(card(page)).toContainText('You have done the whole loop.');
    await expect(card(page)).toContainText('6 of 7');
    await expect(step(page, 'save')).toHaveAttribute('data-done', '');
    await expect(step(page, 'edit')).toContainText('skipped');
    await expect(card(page).getByRole('link', { name: 'Show me' })).toHaveCount(0);
  });
});

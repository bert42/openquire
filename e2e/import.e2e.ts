import { expect, test, type Page } from '@playwright/test';
import { openChapters } from './fixtures';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FRESH_PORT = 4413;
const FRESH = `http://127.0.0.1:${FRESH_PORT}`;

const toastOf = (page: Page, text: string) => page.locator('#toaster li', { hasText: text });
const titles = (page: Page) => page.locator('#storyline .chapter-list > li > a');

/** A synthetic SillyTavern chat export: a header line, then messages; only assistant messages led by a heading count. */
const CHAT = [
  { user_name: 'You', character_name: 'Mara' },
  { name: 'You', is_user: true, mes: '# Not a chapter\n\nUser turns never import.' },
  { name: 'Mara', is_user: false, mes: 'Some chatter without a heading.' },
  { name: 'Mara', is_user: false, mes: '## The Fog Bell\n\nThe bell rang twice in the fog.' },
  { name: 'Mara', is_user: false, mes: '# The Second Lamp\n\nA second lamp burned on the far shore.' },
]
  .map((l) => JSON.stringify(l))
  .join('\n');

const PASTED = '# The Ferry\n\nThe ferry left at dawn.\n\n# The Harbour\n\nThe harbour was empty.';

// Import adds chapters, so it runs against a second server on its own database; the seeded one stays untouched.
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: FRESH });

let server: ChildProcess;
let dir = '';

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-import-'));
  server = spawn('bun', ['./build'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: { ...process.env, OPENQUIRE_DB: join(dir, 'openquire.db'), HOST: '127.0.0.1', PORT: String(FRESH_PORT), OPENQUIRE_PORT: String(FRESH_PORT), ORIGIN: FRESH },
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(FRESH)).status === 200) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error('the import-test app did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
});

test.afterAll(() => {
  server?.kill();
  rmSync(dir, { recursive: true, force: true });
});

/** Goes to the import page of the (only) story. */
async function openImport(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('a.story-card', { hasText: 'Harbour Lights' }).click();
  await page.locator('[data-rail]').getByRole('link', { name: 'Import', exact: true }).click();
  await expect(page).toHaveURL(/\/import$/);
  await page.waitForLoadState('networkidle');
}

test('a story to import into', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /New story/ }).click();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Title').fill('Harbour Lights');
  await page.getByRole('button', { name: 'Create story' }).click();
  await expect(page.getByRole('heading', { name: 'Harbour Lights', level: 1 })).toBeVisible();
});

test('previewing nothing is refused in the text card', async ({ page }) => {
  await openImport(page);
  const card = page.locator('[data-block="text"]');
  await card.getByRole('button', { name: 'Preview' }).click();
  await expect(card.locator('.error-slot')).toHaveText('Paste some text or choose a file first.');
});

test('pasted text split at headings previews two chapters; the one left unchecked is not imported', async ({ page }) => {
  await openImport(page);
  await page.getByLabel('Paste text').fill(PASTED);
  await page.getByLabel('Chapters').selectOption('split');
  await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { name: 'Review import', level: 1 })).toBeVisible();
  await expect(page.locator('[data-crumb]')).toHaveText('Harbour Lights › Review import');
  const table = page.locator('.import-table tbody tr');
  await expect(table).toHaveCount(2);
  await expect(table.nth(0)).toContainText('The Ferry');
  await expect(table.nth(1)).toContainText('The Harbour');
  const submit = page.getByRole('button', { name: /checked chapters$/ });
  await expect(submit).toHaveText('Import 2 checked chapters');
  // no editor is set up here, so building the cast is not offered
  await expect(page.getByLabel(/Then build the cast/)).toHaveCount(0);
  await page.getByLabel('Import The Harbour').uncheck();
  await expect(submit).toHaveText('Import 1 checked chapters');
  await page.getByLabel('Import The Ferry').uncheck();
  await expect(submit).toBeDisabled();
  await page.getByLabel('Import The Ferry').check();
  await submit.click();
  await expect(page).toHaveURL(/\/stories\/\d+$/);
  await expect(toastOf(page, 'Imported 1 chapter')).toBeVisible();
  await expect(titles(page)).toHaveText(['The Ferry']);
});

test('kept as one chapter, pasted text previews a single candidate', async ({ page }) => {
  await openImport(page);
  await page.getByLabel('Paste text').fill(PASTED);
  await page.getByLabel('Chapters').selectOption('whole');
  await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('.import-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.import-table tbody tr')).toContainText('The Ferry');
});

test('uploaded .md files become chapters', async ({ page }) => {
  await openImport(page);
  await page.getByLabel('or upload .txt / .md files').setInputFiles([
    { name: 'a.md', mimeType: 'text/markdown', buffer: Buffer.from('# The Pier\n\nWaves on the pier.') },
    { name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('No heading here.') },
  ]);
  await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('.import-table tbody tr')).toHaveCount(2);
  await expect(page.locator('.import-table tbody tr').nth(0)).toContainText('The Pier');
});

test('a SillyTavern chat imports the assistant messages that start with a heading', async ({ page }) => {
  await openImport(page);
  const card = page.locator('[data-block="chat"]');
  await card.getByLabel('Chat file (.jsonl)').setInputFiles({ name: 'chat.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from(CHAT) });
  await card.getByRole('button', { name: 'Preview' }).click();
  const rows = page.locator('.import-table tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('The Fog Bell');
  await expect(rows.nth(1)).toContainText('The Second Lamp');
  await page.getByRole('button', { name: 'Import 2 checked chapters' }).click();
  await expect(toastOf(page, 'Imported 2 chapters')).toBeVisible();
  await expect(titles(page)).toHaveText(['The Ferry', 'The Fog Bell', 'The Second Lamp']);
});

test('a chat file that is not JSON lines is refused with the reason', async ({ page }) => {
  await openImport(page);
  const card = page.locator('[data-block="chat"]');
  await card.getByLabel('Chat file (.jsonl)').setInputFiles({ name: 'chat.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from('{}\nnot json') });
  await card.getByRole('button', { name: 'Preview' }).click();
  await expect(card.locator('.error-slot')).toHaveText('Could not read the import: Line 2 is not valid JSON');
});

test('a chat with nothing to import says so, with a way back', async ({ page }) => {
  await openImport(page);
  const card = page.locator('[data-block="chat"]');
  await card.getByLabel('Chat file (.jsonl)').setInputFiles({ name: 'chat.jsonl', mimeType: 'application/jsonl', buffer: Buffer.from('{}\n{"is_user":true,"mes":"# hi"}') });
  await card.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('Nothing to import was found')).toBeVisible();
  await page.getByRole('link', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { name: 'Import', level: 1 })).toBeVisible();
});

test('an uploaded text far over 512 KB previews and imports', async ({ page }) => {
  await openImport(page);
  const big = `# The Long Tide\n\n${Array.from({ length: 9000 }, (_, i) => `Line ${i}: the tide came in over the harbour wall and went out again.`).join('\n\n')}`;
  expect(big.length).toBeGreaterThan(600_000);
  await page.getByLabel('or upload .txt / .md files').setInputFiles({ name: 'long-tide.md', mimeType: 'text/markdown', buffer: Buffer.from(big) });
  await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
  const rows = page.locator('.import-table tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('The Long Tide');
  await page.getByRole('button', { name: 'Import 1 checked chapters' }).click();
  await expect(toastOf(page, 'Imported 1 chapter')).toBeVisible();
  await openChapters(page);
  await expect(titles(page).last()).toHaveText('The Long Tide');
  await titles(page).last().click();
  await expect(page.locator('.chapter-text p').last()).toHaveText(/Line 8999:/);
});

test('Delete on a chapter page moves the chapter to the trash after a confirmation, and Restore brings it back', async ({ page }) => {
  await page.goto('/');
  await page.locator('a.story-card', { hasText: 'Harbour Lights' }).click();
  await openChapters(page);
  const before = await titles(page).allTextContents();
  await titles(page).last().click();
  await expect(page.getByRole('heading', { name: 'The Long Tide', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.locator('.page-head').getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('#confirm-dialog')).toContainText('Delete "The Long Tide"? It moves to the trash and can be restored.');
  await page.locator('#confirm-dialog [data-confirm-ok]').click();
  await expect(page).toHaveURL(/\/stories\/\d+\/trash$/);
  await expect(page.locator('main')).toContainText('The Long Tide');
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.locator('a', { hasText: 'Harbour Lights' }).first().click();
  await openChapters(page);
  await expect(titles(page)).toHaveText(before);
});

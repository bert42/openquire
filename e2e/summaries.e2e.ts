import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4443;
const BASE = `http://127.0.0.1:${PORT}`;

/** The Older chapters card on a story's Writer page. */
const card = (page: Page) => page.locator('[data-block="older-chapters"]');
/** The card's standing line. */
const standing = (page: Page) => card(page).locator('[data-summary-standing]');
/** The Summary box on a chapter page. */
const box = (page: Page) => page.locator('[data-block="chapter-summary"]');

// Summaries are written into the story, so this file runs its own server and database.
test.describe('chapter summaries', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { summaryStoryId: number; chapterIds: number[] };

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-summaries-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed, addSummaryStory } from './e2e/seed.ts'; seed(process.argv.at(-1)); console.log(JSON.stringify(addSummaryStory(process.argv.at(-1))))", db], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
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
      if (Date.now() > deadline) throw new Error('the summaries app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a page and waits until it is live. */
  async function open(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  test('the Older chapters card: switch on, catch up, and the count follows the number kept in full', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, `/stories/${ids.summaryStoryId}/writer`);
    await expect(card(page).getByRole('switch', { name: 'Send older chapters as summaries' })).not.toBeChecked();
    await expect(standing(page)).toHaveText('2 older chapters: 0 summarised, 2 not yet');
    await expect(card(page)).toContainText('7 chapters have no summary yet.');

    await card(page).getByRole('switch', { name: 'Send older chapters as summaries' }).check();
    await expect(card(page).getByRole('switch', { name: 'Send older chapters as summaries' })).toBeChecked();
    // switching on starts nothing
    await expect(standing(page)).toHaveText('2 older chapters: 0 summarised, 2 not yet');

    await card(page).getByRole('button', { name: 'Summarise the rest' }).click();
    await expect(standing(page)).toHaveText('2 older chapters, all summarised', { timeout: 30_000 });
    await expect(card(page).getByRole('button', { name: 'Summarise the rest' })).toHaveCount(0, { timeout: 30_000 });
    await expect(card(page).locator('[data-summary-run]')).toHaveCount(0);

    const full = card(page).getByRole('spinbutton', { name: 'How many of the newest chapters stay in full' });
    await full.fill('3');
    await full.blur();
    await expect(standing(page)).toHaveText('4 older chapters, all summarised');
    await page.reload();
    await expect(full).toHaveValue('3');
    await expect(card(page).getByRole('switch', { name: 'Send older chapters as summaries' })).toBeChecked();

    await full.fill('0');
    await full.blur();
    await expect(card(page)).toContainText('Keep between 1 and 50 chapters in full.');
    await expect(full).toHaveValue('0');
    await full.fill('5');
    await full.blur();
    await expect(standing(page)).toHaveText('2 older chapters, all summarised');
    await expect(card(page)).not.toContainText('Keep between 1 and 50');
  });

  test('the Summary box on a chapter: read it, correct it, see it go out of date, write it again', async ({ page, request }) => {
    test.setTimeout(60_000);
    const chapterId = ids.chapterIds[2]!;
    await open(page, `/chapters/${chapterId}`);
    await expect(box(page).locator('[data-summary-line]')).toHaveText('written');
    await expect(box(page)).not.toHaveAttribute('open', '');
    await box(page).locator('summary').click();
    const field = box(page).getByLabel('Summary of this chapter');
    await expect(field).toHaveValue('Summary of chapter 3.');
    await expect(box(page).getByRole('button', { name: 'Write again' })).toBeVisible();

    await field.fill('Mara counted the third tide and wrote it down.');
    await field.blur();
    await expect(box(page)).toContainText('✓ saved');
    await page.reload();
    await box(page).locator('summary').click();
    await expect(box(page).getByLabel('Summary of this chapter')).toHaveValue('Mara counted the third tide and wrote it down.');
    await expect(box(page).locator('[data-summary-stale]')).toHaveCount(0);

    // the chapter text changes: the summary stays and is marked out of date
    const res = await request.post(`/api/chapters/${chapterId}/autosave`, { form: { field: 'body', value: '# Tide 3\n\nMara counted tide 3 twice, to be sure.' }, headers: { origin: BASE } });
    expect(res.ok()).toBe(true);
    await page.reload();
    await expect(box(page)).toHaveAttribute('open', '');
    await expect(box(page).locator('[data-summary-line]')).toHaveText('out of date');
    await expect(box(page).locator('[data-summary-stale]')).toHaveText('The chapter changed since this summary was written.');
    await expect(box(page).getByLabel('Summary of this chapter')).toHaveValue('Mara counted the third tide and wrote it down.');

    await box(page).getByRole('button', { name: 'Write again' }).click();
    await expect(box(page).getByLabel('Summary of this chapter')).toHaveValue('Summary of chapter 3.', { timeout: 20_000 });
    await expect(box(page).locator('[data-summary-stale]')).toHaveCount(0);
    await expect(box(page).locator('[data-summary-line]')).toHaveText('written');
  });

  test('a summary that is too long is refused under the box; a slow one can be stopped and a failed one says why', async ({ page, request }) => {
    test.setTimeout(60_000);
    const chapterId = ids.chapterIds[3]!;
    await open(page, `/chapters/${chapterId}`);
    await box(page).locator('summary').click();
    const field = box(page).getByLabel('Summary of this chapter');
    await field.fill('x'.repeat(4001));
    await field.blur();
    await expect(box(page)).toContainText('A summary can be 4000 characters at most.');
    await field.fill('Short again.');
    await field.blur();
    await expect(box(page)).toContainText('✓ saved');

    let res = await request.post(`/api/chapters/${chapterId}/autosave`, { form: { field: 'body', value: '# Tide 4\n\n[slowsum] Mara waited for tide 4.' }, headers: { origin: BASE } });
    expect(res.ok()).toBe(true);
    await page.reload();
    await box(page).getByRole('button', { name: 'Write again' }).click();
    await expect(box(page)).toContainText('Writing the summary…');
    await box(page).getByRole('button', { name: 'Stop' }).click();
    await expect(box(page).getByLabel('Summary of this chapter')).toHaveValue('Short again.', { timeout: 15_000 });
    await expect(box(page).locator('[data-summary-stale]')).toBeVisible();

    res = await request.post(`/api/chapters/${chapterId}/autosave`, { form: { field: 'body', value: '# Tide 4\n\n[failsum] Mara waited for tide 4.' }, headers: { origin: BASE } });
    expect(res.ok()).toBe(true);
    await page.reload();
    await box(page).getByRole('button', { name: 'Write again' }).click();
    await expect(box(page).getByRole('alert').filter({ hasText: 'mock exploded' })).toBeVisible({ timeout: 15_000 });
    await expect(box(page).getByLabel('Summary of this chapter')).toHaveValue('Short again.');
    await expect(box(page).getByRole('button', { name: 'Write again' })).toBeEnabled();
  });
});

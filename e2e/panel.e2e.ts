import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAPTER_TITLES, IDEA_PAD } from './fixtures';

const PORT = 4439;
const BASE = `http://127.0.0.1:${PORT}`;

// The idea pad is typed into and a card is planned, so this file runs its own server on a scratch database.
test.describe('the right panel of the story page', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let db = '';
  let storyId = 0;

  /** Opens the story page and waits until it is live. */
  async function open(page: Page): Promise<void> {
    await page.goto(`/stories/${storyId}`);
    await page.waitForLoadState('networkidle');
  }

  const tab = (page: Page, name: 'ideas' | 'chapters') => page.locator(`[data-panel] [data-tab="${name}"]`);

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-panel-'));
    db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed } from './e2e/seed.ts'; console.log(JSON.stringify(seed(process.argv.at(-1))))", db], { cwd: process.cwd(), encoding: 'utf8' });
    if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
    storyId = JSON.parse(seeded.stdout.trim().split('\n').at(-1)!).storyId;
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
      if (Date.now() > deadline) throw new Error('the panel app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('Ideas is open first; Chapters shows the storyline and Export', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(tab(page, 'ideas')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'chapters')).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('[data-ideas-empty]')).toHaveText('Ask where the story could go next, then add the beats you like to the guide.');
    await expect(page.getByText('Loose ideas')).toBeVisible();
    await expect(page.locator('#idea-pad')).toHaveValue(IDEA_PAD);
    await expect(page.locator('#storyline')).toBeHidden();
    await tab(page, 'chapters').click();
    await expect(tab(page, 'chapters')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#storyline')).toBeVisible();
    await expect(page.locator('#storyline .chapter-list > li')).toHaveCount(CHAPTER_TITLES.length);
    await expect(page.locator('#storyline').getByRole('link', { name: 'Export HTML' })).toBeVisible();
    await expect(page.locator('#idea-pad-box')).toBeHidden();
  });

  test('the open tab survives a reload', async ({ page }) => {
    await open(page);
    await tab(page, 'chapters').click();
    await page.reload();
    await expect(tab(page, 'chapters')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#storyline')).toBeVisible();
    await tab(page, 'ideas').click();
    await page.reload();
    await expect(tab(page, 'ideas')).toHaveAttribute('aria-selected', 'true');
  });

  test('the idea pad keeps typing across a tab switch and saves it', async ({ page }) => {
    await open(page);
    const pad = page.locator('#idea-pad');
    const typed = `${IDEA_PAD}\n\nThe tide table was a forgery.`;
    await pad.fill(typed);
    await tab(page, 'chapters').click();
    await tab(page, 'ideas').click();
    await expect(pad).toHaveValue(typed);
    await expect(page.locator('[data-autosave]', { has: pad })).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.reload();
    await expect(page.locator('#idea-pad')).toHaveValue(typed);
  });

  test('the idea pad has its full height when Ideas is opened after a reload on Chapters', async ({ page }) => {
    await open(page);
    const expected = (await page.locator('#idea-pad').boundingBox())!.height;
    expect(expected).toBeGreaterThan(100);
    await tab(page, 'chapters').click();
    await page.reload();
    await page.waitForLoadState('networkidle');
    await tab(page, 'ideas').click();
    const box = await page.locator('#idea-pad').boundingBox();
    expect(Math.abs(box!.height - expected)).toBeLessThanOrEqual(1);
  });

  test('the idea pad is at least 340px wide at 1440', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page);
    const box = await page.locator('#idea-pad').boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(340);
  });

  test('no planned chapter: no planned line', async ({ page }) => {
    await open(page);
    await expect(page.locator('#planned-line')).toHaveCount(0);
  });

  test('with one, the line shows', async ({ page }) => {
    const added = spawnSync(
      'bun',
      ['-e', "import { openDb } from './src/lib/server/db.ts'; import { outline } from './src/lib/server/plan/outline.ts'; const db = openDb(process.argv.at(-2)); outline.add(db, Number(process.argv.at(-1)), { title: 'The second ledger', beats: 'A page is found' }); db.close();", db, String(storyId)],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    if (added.status !== 0) throw new Error(`planning failed: ${added.stderr}`);
    await open(page);
    await expect(page.locator('#planned-line')).toContainText('Planned: The second ledger');
  });

  test('saving a selection to the pad opens Ideas', async ({ page }) => {
    await page.goto(`/stories/${storyId}`);
    await page.waitForLoadState('networkidle');
    await tab(page, 'chapters').click();
    await page.locator('#brainstorm-question').fill('Where could it go?');
    await page.locator('#ask-btn').click();
    await expect(page.locator('#brainstorm-answer[data-answer]')).toBeVisible({ timeout: 25_000 });
    await page.locator('#brainstorm-answer[data-answer] .answer-text p').evaluate((p) => {
      const r = document.createRange();
      r.selectNodeContents(p);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await page.getByRole('button', { name: 'save selection to pad' }).click();
    await expect(tab(page, 'ideas')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#idea-pad')).toBeVisible();
  });
});

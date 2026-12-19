import { expect, test, type Locator, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAPTER_TITLES, openChapters } from './fixtures';

const PORT = 4418;
const BASE = `http://127.0.0.1:${PORT}`;
const [ONE, TWO, THREE] = CHAPTER_TITLES as [string, string, string];
const DELETED_TEXT = 'This chapter was deleted; reload the page';

const rows = (page: Page) => page.locator('#storyline .chapter-list > li');
const titles = (page: Page) => rows(page).locator('a');
const row = (page: Page, title: string) => rows(page).filter({ hasText: title });
const toastOf = (page: Page, text: string) => page.locator('#toaster li', { hasText: text });

/**
 * Counts the storyline moves the page saves from now on (answered posts to ?/moveTo).
 * @param page the page
 * @returns a function reading the count
 */
function countSaves(page: Page): () => number {
  let n = 0;
  page.on('requestfinished', (r) => {
    if (r.url().includes('?/moveTo')) n++;
  });
  return () => n;
}

/**
 * Drags one storyline row with the mouse and drops it over the top half of another, as a person would.
 * @param page the page
 * @param from the row to pick up
 * @param to the row to drop it on
 */
async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  // grab the row by its number, away from the link and the buttons
  await page.mouse.move(a.x + 4, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 4, a.y + a.height / 2 - 6, { steps: 3 });
  await page.mouse.move(b.x + 4, b.y + 2, { steps: 12 });
  await page.mouse.move(b.x + 4, b.y + 1, { steps: 2 });
  await page.mouse.up();
}

// Every drag writes the chapter order, so this file runs its own server on a scratch database seeded like the shared one.
test.describe('drag and drop in the storyline', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number };

  /**
   * Opens the seeded story and waits until the page is live.
   * @param page the page
   */
  async function open(page: Page): Promise<void> {
    await page.goto(`/stories/${ids.storyId}`);
    await page.waitForLoadState('networkidle');
    await openChapters(page);
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-reorder-'));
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
      if (Date.now() > deadline) throw new Error('the reorder app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('dragging chapter 3 above chapter 1 reorders the storyline, and the order persists', async ({ page }) => {
    await open(page);
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
    const saves = countSaves(page);
    await drag(page, row(page, THREE), row(page, ONE));
    await expect(titles(page)).toHaveText([THREE, ONE, TWO]);
    await expect.poll(saves).toBe(1);
    await page.reload();
    await expect(titles(page)).toHaveText([THREE, ONE, TWO]);
    // the latest accepted chapter stays highlighted wherever it is
    await expect(page.locator('#storyline li[aria-current="true"]')).toHaveText(new RegExp(THREE));
  });

  test('the move buttons still work after a drag', async ({ page }) => {
    await open(page);
    await expect(titles(page)).toHaveText([THREE, ONE, TWO]);
    await rows(page).first().hover();
    await page.getByRole('button', { name: `Move "${THREE}" down` }).click();
    await expect(titles(page)).toHaveText([ONE, THREE, TWO]);
    await rows(page).nth(1).hover();
    await page.getByRole('button', { name: `Move "${THREE}" down` }).click();
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
    await page.reload();
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
  });

  test('a chapter can be reordered from the keyboard', async ({ page }) => {
    await open(page);
    const saves = countSaves(page);
    await row(page, ONE).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect(titles(page)).toHaveText([TWO, THREE, ONE]);
    // each step is saved as it is made
    await expect.poll(saves).toBe(2);
    await page.reload();
    await expect(titles(page)).toHaveText([TWO, THREE, ONE]);
    // and back with the keyboard, ending with Escape
    const back = countSaves(page);
    await row(page, ONE).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
    await expect.poll(back).toBe(2);
    await page.reload();
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
  });

  test('a chapter link still opens the chapter, and dragging works on the chapter page too', async ({ page }) => {
    await open(page);
    await row(page, TWO).locator('a').click();
    await expect(page).toHaveURL(/\/chapters\/\d+$/);
    await expect(page.getByRole('heading', { name: TWO, level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const saves = countSaves(page);
    await drag(page, row(page, TWO), row(page, ONE));
    await expect(titles(page)).toHaveText([TWO, ONE, THREE]);
    await expect.poll(saves).toBe(1);
    // the page stays where it is, and the viewed chapter stays highlighted
    await expect(page.getByRole('heading', { name: TWO, level: 1 })).toBeVisible();
    await expect(page.locator('#storyline li[aria-current="true"]')).toHaveText(new RegExp(TWO));
    await drag(page, row(page, ONE), row(page, TWO));
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
    await expect.poll(saves).toBe(2);
    await page.reload();
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
  });

  test('a refused move snaps back and says why in a toast', async ({ page, browser }) => {
    await open(page);
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
    // a second tab deletes chapter 3 while this one still shows it
    const other = await browser.newPage({ baseURL: BASE });
    await other.goto(`/stories/${ids.storyId}`);
    await other.waitForLoadState('networkidle');
    await openChapters(other);
    await row(other, THREE).hover();
    await other.getByRole('button', { name: `Delete "${THREE}"` }).click();
    await other.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(titles(other)).toHaveText([ONE, TWO]);
    await other.close();

    const refused = page.waitForResponse((r) => r.url().includes('?/moveTo'));
    await drag(page, row(page, THREE), row(page, ONE));
    const body = await (await refused).json();
    expect(body).toMatchObject({ type: 'failure', status: 409 });
    await expect(toastOf(page, DELETED_TEXT)).toBeVisible();
    await expect(titles(page)).toHaveText([ONE, TWO, THREE]);
  });
});

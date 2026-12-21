import { expect, test, type Page } from '@playwright/test';
import { openChapters } from './fixtures';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The parity sweep (spec §8): what the other e2e files do not already assert. It writes (a draft, the writer's
// context length, a deleted connection, a story removed behind the app's back), so it runs its own server on a
// scratch database seeded like the shared one, plus a story with one chapter of more than 20 000 characters.
const PORT = 4417;
const BASE = `http://127.0.0.1:${PORT}`;

type Ids = { storyId: number; emptyStoryId: number; generationId: number; longStoryId: number; longChapterId: number };

/**
 * Runs SQL on the scratch database from outside the app (as another process would).
 * @param db the database file
 * @param sql the statements
 */
function sqlite(db: string, sql: string): void {
  const r = spawnSync('bun', ['-e', "import { Database } from 'bun:sqlite'; const db = new Database(process.argv.at(-2)); db.exec('PRAGMA busy_timeout = 5000'); db.exec(process.argv.at(-1)); db.close();", db, sql], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stderr}`);
}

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
 * How wide 70ch is inside an element (its own font), and the element's own width.
 * @param page the page
 * @param selector the element
 */
async function measure(page: Page, selector: string): Promise<{ width: number; limit: number }> {
  return page.locator(selector).first().evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:70ch;height:0;position:absolute;visibility:hidden';
    // a text box shows no children: measure beside it, in its font
    const box = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
    if (box) probe.style.font = getComputedStyle(el).font;
    (box ? el.parentElement! : el).appendChild(probe);
    const limit = probe.getBoundingClientRect().width;
    probe.remove();
    return { width: el.getBoundingClientRect().width, limit };
  });
}

/**
 * The visible boxes of the page painted white (#fff, or nearly), with their size: none may show in dark mode.
 * @param page the page
 */
async function whitePanels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 400 || r.bottom < 0 || r.right < 0) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) continue;
      const m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(s.backgroundColor);
      if (!m) continue;
      const [r0, g0, b0, a] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      if (a > 0.5 && r0 >= 245 && g0 >= 245 && b0 >= 245) found.push(`${el.tagName.toLowerCase()}.${el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return found;
  });
}

/**
 * The share of near-white pixels in a screenshot of the viewport, counted in the browser from the PNG.
 * @param page the page
 */
async function whiteShare(page: Page): Promise<number> {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    let white = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i]! >= 250 && px[i + 1]! >= 250 && px[i + 2]! >= 250) white++;
    return white / (px.length / 4);
  }, png);
}

test.describe('parity with the legacy app', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE, viewport: { width: 1440, height: 900 } });

  let server: ChildProcess;
  let dir = '';
  let db = '';
  let ids: Ids;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-parity-'));
    db = join(dir, 'openquire.db');
    const seeded = spawnSync(
      'bun',
      ['-e', "import { addLongStory, seed } from './e2e/seed.ts'; const p = process.argv.at(-1); console.log(JSON.stringify({ ...seed(p), ...addLongStory(p) }))", db],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
    ids = JSON.parse(seeded.stdout.trim().split('\n').at(-1)!);
    server = spawn('bun', ['./build'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'inherit', 'pipe'],
      env: { ...process.env, OPENQUIRE_DB: db, HOST: '127.0.0.1', PORT: String(PORT), OPENQUIRE_PORT: String(PORT), ORIGIN: BASE },
    });
    // the server's log, less the error this file causes on purpose (the chapters table taken away)
    server.stderr!.on('data', (chunk: Buffer) => {
      if (!chunk.toString().includes('no such table: chapters')) process.stderr.write(chunk);
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(BASE)).status === 200) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('the parity app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('empty states: a story with nothing yet says what to do in every block', async ({ page }) => {
    await open(page, `/stories/${ids.emptyStoryId}`);
    await openChapters(page);
    const storyline = page.locator('#storyline');
    await expect(storyline).toContainText('No chapters yet');
    await expect(storyline).toContainText('Import chapters or generate the first one');
    await expect(storyline.getByRole('link', { name: 'Import chapters' })).toHaveAttribute('href', `/stories/${ids.emptyStoryId}/import`);
    await expect(page.locator('#brainstorm-answer')).toContainText('Ask your co-author anything about the next chapter');
    await expect(page.locator('#draft-block')).toContainText('Write a guide, then Generate');
    await open(page, `/stories/${ids.emptyStoryId}/trash`);
    await expect(page.locator('main')).toContainText('The trash is empty');
    await expect(page.locator('main')).toContainText('Deleted chapters wait here until you restore them.');
  });

  test('the side columns stay in view while the centre scrolls 2000 px', async ({ page }) => {
    await open(page, `/chapters/${ids.longChapterId}`);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(3000);
    await page.evaluate(() => window.scrollTo(0, 2000));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(2000);
    for (const side of ['#left', '#right']) {
      const top = await page.locator(side).evaluate((el) => el.getBoundingClientRect().top);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(120);
    }
    // the top bar stays too
    expect(await page.locator('header.topbar').evaluate((el) => el.getBoundingClientRect().top)).toBe(0);
  });

  test('a 20 000-character chapter renders whole, in the reading measure', async ({ page }) => {
    await open(page, `/chapters/${ids.longChapterId}`);
    const text = page.locator('.chapter-text');
    expect((await text.textContent())!.length).toBeGreaterThan(20_000);
    await expect(text.locator('p').last()).toContainText('the lamp turned above her.');
    const { width, limit } = await measure(page, '.chapter-text');
    expect(width).toBeLessThanOrEqual(limit + 1);
  });

  test('copying from a rendered chapter puts Markdown on the clipboard', async ({ page }) => {
    await open(page, `/chapters/${ids.longChapterId}`);
    const copied = await page.locator('.chapter-text').evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.querySelector('p')!, 0);
      range.setEndAfter(el.querySelector('ul')!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      const data = new DataTransfer();
      el.querySelector('p')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData('text/plain');
    });
    expect(copied).toBe('She wrote **every tide** down, and *every lamp*:\n\n- the hour\n- the height');
  });

  test('editing the middle of a 20 000-character chapter keeps the caret and both scroll positions', async ({ page }) => {
    await open(page, `/chapters/${ids.longChapterId}?edit=1`);
    const box = page.locator('#chapter-body');
    await expect(box).toBeVisible();
    const before = await box.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(10_000, 10_000);
      el.scrollTop = el.scrollHeight / 2 - el.clientHeight / 2;
      return { inner: el.scrollTop, page: window.scrollY, length: el.value.length };
    });
    expect(before.length).toBeGreaterThan(20_000);
    await page.keyboard.type('Tide. ');
    const after = await box.evaluate((el: HTMLTextAreaElement) => ({ caret: el.selectionStart, inner: el.scrollTop, page: window.scrollY, typed: el.value.slice(10_000, 10_006) }));
    expect(after.caret).toBe(10_006);
    expect(after.typed).toBe('Tide. ');
    expect(Math.abs(after.inner - before.inner)).toBeLessThanOrEqual(2);
    expect(after.page).toBe(before.page);
    // the typing is saved like any edit
    await expect(page.locator('.chapter-page [data-autosave]:has(#chapter-body)')).toHaveAttribute('data-state', /saved|idle/, { timeout: 5000 });
  });

  test('the draft, its edit box and the brainstorm answer keep the reading measure; an emptied draft says so', async ({ page }) => {
    await open(page, `/stories/${ids.storyId}`);
    await page.locator('#guide').fill('Parity: Mara climbs the stair.');
    await page.locator('#generate-btn').click();
    await expect(page.locator('#draft-card[data-draft] .draft-prose h1')).toHaveText('Chapter Four · Mock', { timeout: 20_000 });
    let m = await measure(page, '#draft-card .draft-prose');
    expect(m.width).toBeLessThanOrEqual(m.limit + 1);
    await page.locator('#brainstorm-question').fill('Parity: where is the keeper?');
    await page.locator('#ask-btn').click();
    await expect(page.locator('#brainstorm-answer[data-answer] .answer-text')).toBeVisible({ timeout: 20_000 });
    m = await measure(page, '#brainstorm-answer .answer-text');
    expect(m.width).toBeLessThanOrEqual(m.limit + 1);

    const card = page.locator('#draft-card');
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    m = await measure(page, '#draft-card textarea');
    expect(m.width).toBeLessThanOrEqual(m.limit + 1);
    await card.locator('textarea').fill('');
    await card.getByRole('button', { name: 'Done' }).click();
    await expect(card.locator('.draft-prose')).toHaveText('No text yet.');
    await card.getByRole('button', { name: 'Revert to generated' }).click();
    await expect(card.locator('.draft-prose h1')).toHaveText('Chapter Four · Mock');
  });

  test('what was sent opens inside the draft card; an unknown generation is a plain-text 404', async ({ page, request }) => {
    await open(page, `/stories/${ids.storyId}`);
    const card = page.locator('#draft-card');
    await card.getByRole('link', { name: 'what was sent' }).click();
    await expect(card.locator('.sent-view h1')).toHaveText('What was sent');
    await expect(card.locator('.sent-view [data-role="user"] pre')).toContainText('GUIDE:\nParity: Mara climbs the stair.');
    await expect(card.locator('.sent-view')).toContainText('Usage: 120 prompt tokens, 30 completion tokens');
    const missing = await request.get('/generations/999999/request.json');
    expect(missing.status()).toBe(404);
    expect(await missing.text()).toBe('Generation not found');
  });

  test('the context meter turns amber from 70 % and red from 85 % of the model limit', async ({ page }) => {
    await open(page, `/stories/${ids.storyId}`);
    const meter = page.locator('[data-meter]');
    await expect(meter).toHaveAttribute('data-level', 'ok');
    const estimate = Number(/≈(\d+)/.exec((await meter.textContent()) ?? '')![1]);
    /** Sets the global writer's context length on Settings › Writer (the story follows it), then reopens the story. */
    const limit = async (n: number) => {
      await open(page, '/settings/writer');
      const form = page.locator('#writer');
      await form.getByLabel('Context length (optional)').fill(String(n));
      await form.getByRole('button', { name: 'Save writer' }).click();
      await expect(page.locator('#toaster li', { hasText: 'Writer settings saved' }).last()).toBeVisible();
      await expect(form.getByLabel('Context length (optional)')).toHaveValue(String(n));
      await open(page, `/stories/${ids.storyId}`);
    };
    const fill = () => page.locator('[data-meter] .meter-fill').evaluate((el) => getComputedStyle(el).backgroundColor);
    const okColour = await fill();
    await limit(Math.floor(estimate / 0.75));
    await expect(meter).toHaveAttribute('data-level', 'warn');
    expect(await fill()).toBe('rgb(245, 158, 11)');
    await limit(Math.floor(estimate / 0.9));
    await expect(meter).toHaveAttribute('data-level', 'over');
    expect(await fill()).toBe('rgb(220, 38, 38)');
    expect(await page.locator('[data-meter] .meter-text').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(220, 38, 38)');
    expect(okColour).not.toBe('rgb(245, 158, 11)');
    await limit(32000);
    await expect(meter).toHaveAttribute('data-level', 'ok');
  });

  test('in dark mode no screen shows a white panel', async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: 'dark' });
    const screens = [
      `/stories/${ids.storyId}`,
      `/stories/${ids.emptyStoryId}`,
      '/settings',
      '/stories/new',
      `/stories/${ids.storyId}/settings`,
      `/stories/${ids.storyId}/cast`,
      `/stories/${ids.storyId}/import`,
      `/stories/${ids.storyId}/trash`,
      `/chapters/${ids.longChapterId}`,
      `/chapters/${ids.longChapterId}?edit=1`,
      `/chapters/${ids.longChapterId}/revisions`,
      `/generations/${ids.generationId}/request`,
      '/no/such/page',
    ];
    for (const path of screens) {
      await open(page, path);
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark')), path).toBe(true);
      expect(await whitePanels(page), path).toEqual([]);
      expect(await whiteShare(page), path).toBeLessThan(0.005);
    }
    // the confirm dialog and the inline what-was-sent panel too
    await open(page, `/stories/${ids.storyId}`);
    await page.locator('#draft-card').getByRole('link', { name: 'what was sent' }).click();
    await expect(page.locator('#draft-card .sent-view')).toBeVisible();
    expect(await whitePanels(page)).toEqual([]);
    await page.locator('#draft-card').getByRole('button', { name: /Accept as chapter/ }).click();
    await expect(page.locator('#confirm-dialog')).toBeVisible();
    expect(await whitePanels(page)).toEqual([]);
    expect(await whiteShare(page)).toBeLessThan(0.005);
    await page.keyboard.press('Escape');
  });

  test('a story removed behind the page, and a failing database, show the styled error page', async ({ page }) => {
    await open(page, `/stories/${ids.longStoryId}/settings`);
    sqlite(db, `PRAGMA foreign_keys = OFF; DELETE FROM stories WHERE id = ${ids.longStoryId};`);
    // in-app navigation to the story that is gone
    await page.locator('[data-crumb]').getByRole('link', { name: 'The Long Watch' }).click();
    await expect(page.locator('[data-crumb]')).toHaveText('Error');
    await expect(page.locator('main')).toContainText('Something went wrong: Story not found');
    await expect(page.locator('#left').getByRole('link', { name: '← Stories' })).toBeVisible();

    // an unexpected server error (the chapters table is gone): a styled page, on a full load and in-app
    sqlite(db, 'ALTER TABLE chapters RENAME TO chapters_away;');
    try {
      const res = await page.goto(`/stories/${ids.storyId}`);
      expect(res!.status()).toBe(500);
      await expect(page.locator('[data-crumb]')).toHaveText('Error');
      await expect(page.locator('main')).toContainText('Something went wrong: Internal Error');
      await expect(page.locator('header.topbar')).toBeVisible();
      await open(page, '/settings');
      await page.locator('#left').getByRole('link', { name: '← Stories' }).click();
      await expect(page.locator('main')).toContainText('Something went wrong: Internal Error');
    } finally {
      sqlite(db, 'ALTER TABLE chapters_away RENAME TO chapters;');
    }
    await open(page, `/stories/${ids.storyId}`);
    await expect(page.locator('#storyline .chapter-list > li')).toHaveCount(3);
  });

  test('settings with no connection says how to start', async ({ page }) => {
    await open(page, '/settings');
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator('main')).toContainText('No connections yet');
    await expect(page.locator('main')).toContainText('Add one below to pick a model for your co-author.');
  });
});

import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4448;
const BASE = `http://127.0.0.1:${PORT}`;

/** The Map page's status block. */
const status = (page: Page) => page.locator('[data-block="map-status"]');
/** The Journey drawing. */
const journey = (page: Page) => page.locator('svg[aria-label="Story map: the journey"]');
/** The Constellation drawing. */
const sky = (page: Page) => page.locator('svg[aria-label="Story map: the constellation"]');

// The map writes facts into chapters and can modify stories, so this file runs its own server and database.
test.describe('the story map', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { mapStoryId: number; mapChapterIds: number[]; mapFailStoryId: number; mapFailChapterIds: number[]; mapSlowStoryId: number; mapSlowChapterIds: number[] };

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-map-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed, addMapStory } from './e2e/seed.ts'; seed(process.argv.at(-1)); console.log(JSON.stringify(addMapStory(process.argv.at(-1))))", db], {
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
      if (Date.now() > deadline) throw new Error('the map app did not start');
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

  test('the empty state, Draw the map, and the finished Journey with themes and people', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, `/stories/${ids.mapStoryId}/map`);
    await expect(page.locator('[data-rail] [aria-current="page"]')).toHaveText('Map');
    await expect(status(page).locator('[data-map-standing]')).toHaveText('The map has not been drawn yet.');
    await expect(page.locator('[data-map-empty]')).toHaveText(
      'The editor reads each chapter once and notes its tension, mood, place, key event and who was there. Nothing is sent until you press the button.',
    );
    await status(page).getByRole('button', { name: 'Draw the map' }).click();
    await expect(status(page).locator('[data-map-standing]')).toHaveText('The map is up to date.', { timeout: 30_000 });
    await expect(page.locator('[data-map-empty]')).toHaveCount(0);
    await expect(status(page).getByRole('button', { name: /Draw the map|Update the map/ })).toHaveCount(0);

    const links = journey(page).locator('a.chapter-link');
    await expect(links).toHaveCount(4);
    await expect(links.nth(0)).toHaveAttribute('aria-label', 'Chapter 1: Chapter 1');
    await expect(journey(page).locator('text.theme-name')).toHaveText('First stretch');
    const jorren = journey(page).locator('[data-around-row="Jorren"]');
    await expect(jorren).toBeVisible();
    await expect(jorren).toContainText('Jorren');

    await links.nth(0).hover();
    const card = page.locator('[data-map-card]');
    await expect(card).toContainText('Chapter 1 · Place 1 · tension 2/10');
    await expect(card).toContainText('Chapter 1');
    await expect(card).toContainText('Event of chapter 1.');
    await expect(card).toContainText('With: Jorren, Guest 1');
  });

  test('both views show the map, the switch survives a reload, and a chapter link opens the chapter', async ({ page }) => {
    test.setTimeout(30_000);
    await open(page, `/stories/${ids.mapStoryId}/map`);
    await expect(journey(page).locator('a.chapter-link')).toHaveCount(4);
    // the Circle: nobody of the cast is named, so the person in every chapter is the centre and the guests stand around
    await page.getByRole('button', { name: 'Circle' }).click();
    const circle = page.locator('[data-block="story-map"] .circle-wrap');
    await expect(circle.locator('[data-circle-center]')).toHaveAttribute('data-circle-center', 'Jorren');
    await expect(circle.locator('a.person-link')).toHaveCount(4);
    const guest = circle.locator('a[data-circle-person="Guest 1"]');
    await expect(guest).toHaveAttribute('href', /\/chapters\/\d+$/);
    await expect(guest).toContainText('met on the road 1');
    await guest.hover();
    await expect(circle.locator('[data-circle-card]')).toContainText('on their side · bond 5/5');
    await expect(circle.locator('[data-circle-card]')).toContainText('Chapter 1');
    await page.getByRole('button', { name: 'Journey' }).click();
    // the people's pills and names are links to the chapters they are in
    const jorren = journey(page).locator('[data-around-row="Jorren"] a.person-link');
    await expect(jorren).toHaveCount(5);
    await expect(jorren.nth(0)).toHaveAttribute('aria-label', 'Jorren: first seen in chapter 1');
    await expect(jorren.nth(2)).toHaveAttribute('aria-label', /^Jorren in chapter 2: /);
    await page.getByRole('button', { name: 'Constellation' }).click();
    await expect(page.getByRole('button', { name: 'Constellation' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Journey' })).toHaveAttribute('aria-pressed', 'false');
    await expect(sky(page).locator('a.chapter-link')).toHaveCount(4);
    await expect(sky(page).locator('text.theme-name')).toHaveText('First stretch');
    await expect(sky(page).locator('[data-person="Jorren"]')).toContainText('Jorren');

    await page.reload();
    await expect(page.getByRole('button', { name: 'Constellation' })).toHaveAttribute('aria-pressed', 'true');
    await expect(sky(page)).toBeVisible();
    await sky(page).locator('a.chapter-link').nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${ids.mapChapterIds[1]}$`));
    await expect(page.locator('.chapter-text')).toBeVisible();
  });

  test('editing a chapter gives "1 chapter is new or changed." and Update the map reads it again', async ({ page, request }) => {
    test.setTimeout(60_000);
    const chapterId = ids.mapChapterIds[1]!;
    const res = await request.post(`/api/chapters/${chapterId}/autosave`, {
      form: { field: 'body', value: '# Chapter 2\n\nChapter 2 of the salt road, edited.' },
      headers: { origin: BASE },
    });
    expect(res.ok()).toBe(true);
    await open(page, `/stories/${ids.mapStoryId}/map`);
    await expect(status(page).locator('[data-map-standing]')).toHaveText('1 chapter is new or changed.');
    await expect(status(page).getByRole('button', { name: 'Update the map' })).toBeVisible();
    const link = journey(page).locator('a.chapter-link').nth(1);
    await link.hover();
    await expect(page.locator('[data-map-card]')).toContainText('Chapter 2 · Place 2 · tension 3/10');

    await status(page).getByRole('button', { name: 'Update the map' }).click();
    await expect(status(page).locator('[data-map-standing]')).toHaveText('The map is up to date.', { timeout: 30_000 });
    await expect(status(page).getByRole('button', { name: 'Update the map' })).toHaveCount(0);
  });

  test('[garblemap] shows the could-not-be-read sentence and leaves that chapter unread', async ({ page }) => {
    test.setTimeout(30_000);
    await open(page, `/stories/${ids.mapFailStoryId}/map`);
    await status(page).getByRole('button', { name: 'Draw the map' }).click();
    const failed = status(page).locator('[data-map-failed]');
    await expect(failed).toHaveText("The model's answer for chapter 2 could not be read. Try again.", { timeout: 20_000 });
    await expect(failed).toHaveAttribute('role', 'alert');
    await expect(status(page).locator('[data-map-standing]')).toHaveText('1 chapter is new or changed.');
    await expect(status(page).getByRole('button', { name: 'Update the map' })).toBeVisible();
    const second = journey(page).locator('a.chapter-link').nth(1);
    await second.hover();
    await expect(page.locator('[data-map-card]')).toContainText('Not read yet');
  });

  test('a failed map call shows the model error', async ({ page, request }) => {
    test.setTimeout(30_000);
    const chapterId = ids.mapFailChapterIds[1]!;
    const res = await request.post(`/api/chapters/${chapterId}/autosave`, {
      form: { field: 'body', value: '# Chapter 2\n\n[failmap] The second chapter explodes.' },
      headers: { origin: BASE },
    });
    expect(res.ok()).toBe(true);
    await open(page, `/stories/${ids.mapFailStoryId}/map`);
    await expect(status(page).locator('[data-map-standing]')).toHaveText('1 chapter is new or changed.');
    await status(page).getByRole('button', { name: 'Update the map' }).click();
    await expect(status(page).locator('[data-map-failed]')).toContainText('mock exploded', { timeout: 20_000 });
  });

  test('Stop during [slowmap] keeps the chapters already read', async ({ page }) => {
    test.setTimeout(30_000);
    await open(page, `/stories/${ids.mapSlowStoryId}/map`);
    await status(page).getByRole('button', { name: 'Draw the map' }).click();
    const runLine = status(page).locator('[data-map-run]');
    await expect(runLine).toContainText('Reading chapter 2…', { timeout: 20_000 });
    await runLine.getByRole('button', { name: 'Stop' }).click();
    await expect(status(page).locator('[data-map-run]')).toHaveCount(0);
    await expect(status(page).locator('[data-map-standing]')).toHaveText('2 chapters are new or changed.');
    await expect(status(page).locator('[data-map-failed]')).toHaveCount(0);
    await expect(status(page).getByRole('button', { name: 'Update the map' })).toBeVisible();
    const first = journey(page).locator('a.chapter-link').nth(0);
    await first.hover();
    await expect(page.locator('[data-map-card]')).toContainText('With: Jorren, Guest 1');
    const second = journey(page).locator('a.chapter-link').nth(1);
    await second.hover();
    await expect(page.locator('[data-map-card]')).toContainText('Not read yet');
  });
});

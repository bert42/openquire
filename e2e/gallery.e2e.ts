import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { stripedPng } from './fixtures';

const PORT = 4442;
const BASE = `http://127.0.0.1:${PORT}`;

/** The gallery card on a character's sheet. */
const gallery = (page: Page) => page.locator('[data-block="gallery"]');
/** The gallery's pictures, in order. */
const items = (page: Page) => gallery(page).locator('[data-gallery-item]');
/** The gallery viewer window. */
const viewer = (page: Page) => page.locator('[data-gallery-viewer]');
/** The shared confirm dialog. */
const confirmDialog = (page: Page) => page.locator('#confirm-dialog');

/** CRC-32 of a PNG chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG chunk with its correct CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * A very large PNG (6000 px wide on its long side and over 5 MB) that the browser must shrink before uploading.
 * @returns the PNG file's bytes
 */
function hugePng(): Uint8Array {
  const width = 6000;
  const height = 1000;
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) raw[row + 1 + x] = (x + y) % 256;
  }
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 0, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 0 }))), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test.describe('character gallery', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let characterId = 0;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-gallery-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed } from './e2e/seed.ts'; seed(process.argv.at(-1))", db], { cwd: process.cwd(), encoding: 'utf8' });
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
      if (Date.now() > deadline) throw new Error('the gallery app did not start');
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

  test('add three pictures, step through them, use one as the portrait, delete one or the last', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '/characters/new?blank=1');
    await page.getByLabel('New character name').fill('Gallery Gal');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    characterId = Number(new URL(page.url()).pathname.split('/').pop());
    await page.locator('#added-callout').getByRole('button', { name: 'Dismiss' }).click();

    await expect(gallery(page).getByRole('heading', { name: 'Gallery', exact: true })).toBeVisible();
    await expect(gallery(page)).toContainText('No pictures yet. Add some to pick her portrait from.');

    await gallery(page).locator('input[type="file"]').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(200, 200, 5)) },
      { name: 'two.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(300, 200, 9)) },
      { name: 'three.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(240, 240, 7)) },
    ]);
    await expect(items(page)).toHaveCount(3, { timeout: 30_000 });
    await expect(gallery(page).getByRole('heading', { name: 'Gallery · 3 pictures' })).toBeVisible();
    await expect(items(page).nth(0)).toHaveAttribute('aria-label', 'Picture 1 of 3');
    await expect(items(page).nth(2)).toHaveAttribute('aria-label', 'Picture 3 of 3');
    await expect(items(page).locator('img')).toHaveCount(3);

    // the first picture becomes the portrait
    await items(page).nth(0).click();
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('1 of 3');
    await viewer(page).getByRole('button', { name: 'Use as portrait' }).click();
    await expect(viewer(page).locator('[data-is-portrait]')).toHaveText('This is the portrait');
    await expect(page.locator('#toaster')).toContainText('Portrait changed');
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(items(page).nth(0)).toHaveAttribute('data-portrait', 'true');
    const portrait = page.locator('[data-block="picture"] .portrait img');
    await expect(portrait).toBeVisible();
    const firstPortrait = await portrait.getAttribute('src');
    expect(firstPortrait).toMatch(new RegExp(`/characters/${characterId}/picture\\?v=\\d+`));

    // open the second, step with the arrow keys, and make it the portrait: the badge moves and the portrait changes
    await items(page).nth(1).click();
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('2 of 3');
    await page.keyboard.press('ArrowRight');
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('3 of 3');
    await page.keyboard.press('ArrowLeft');
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('2 of 3');
    await viewer(page).getByRole('button', { name: 'Use as portrait' }).click();
    await expect(viewer(page).locator('[data-is-portrait]')).toHaveText('This is the portrait');
    await page.keyboard.press('Escape');
    await expect(items(page).nth(1)).toHaveAttribute('data-portrait', 'true');
    await expect(items(page).nth(0)).not.toHaveAttribute('data-portrait', 'true');
    await expect(items(page).locator('.gallery-badge')).toHaveCount(1);
    await expect.poll(async () => portrait.getAttribute('src')).not.toBe(firstPortrait);

    // delete the open picture: the viewer steps to the next and two remain
    await items(page).nth(0).click();
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('1 of 3');
    await viewer(page).getByRole('button', { name: 'Delete' }).click();
    await expect(confirmDialog(page)).toContainText('Delete this picture from the gallery? This cannot be undone.');
    await confirmDialog(page).locator('[data-confirm-ok]').click();
    await expect(items(page)).toHaveCount(2);
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('1 of 2');
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);

    // delete the last picture: the viewer closes and one remains, still marked as the portrait
    await items(page).nth(1).click();
    await expect(viewer(page).locator('[data-gallery-count]')).toHaveText('2 of 2');
    await viewer(page).getByRole('button', { name: 'Delete' }).click();
    await confirmDialog(page).locator('[data-confirm-ok]').click();
    await expect(viewer(page)).toHaveCount(0);
    await expect(items(page)).toHaveCount(1);
    await expect(gallery(page).getByRole('heading', { name: 'Gallery · 1 picture' })).toBeVisible();
    await expect(items(page).nth(0)).toHaveAttribute('data-portrait', 'true');
  });

  test('a text file among the chosen files is named in the alert and the others are added', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, `/characters/${characterId}`);
    const before = await items(page).count();
    await gallery(page).locator('input[type="file"]').setInputFiles([
      { name: 'pic-a.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(160, 160, 4)) },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image at all') },
      { name: 'pic-b.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(180, 180, 6)) },
    ]);
    const alert = gallery(page).locator('[role="alert"]');
    await expect(alert).toContainText('notes.txt: The picture could not be read.');
    await expect(items(page)).toHaveCount(before + 2, { timeout: 30_000 });
    await expect(alert).not.toContainText('pic-a.png');
    await expect(alert).not.toContainText('pic-b.png');
  });

  test('a very large photo is shrunk in the browser before the request, so the server accepts it', async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, `/characters/${characterId}`);
    const before = await items(page).count();
    const big = hugePng();
    expect(big.byteLength).toBeGreaterThan(5 * 1024 * 1024);
    await gallery(page).locator('input[type="file"]').setInputFiles([{ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.from(big) }]);
    await expect(items(page)).toHaveCount(before + 1, { timeout: 110_000 });
    await expect(gallery(page).locator('[role="alert"]')).toHaveCount(0);
  });

  test('Change picture on a character with an empty gallery leaves one marked gallery picture', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '/characters/new?blank=1');
    await page.getByLabel('New character name').fill('Fresh Face');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    await page.locator('#added-callout').getByRole('button', { name: 'Dismiss' }).click();
    await expect(items(page)).toHaveCount(0);

    await page.locator('[data-block="picture"] input[type="file"]').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(220, 220, 5)) });
    await expect(page.locator('[data-block="picture"] .portrait img')).toBeVisible();
    await expect(items(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(items(page).nth(0)).toHaveAttribute('data-portrait', 'true');
    await expect(items(page).locator('.gallery-badge')).toHaveText('Portrait');
    await expect(gallery(page).getByRole('heading', { name: 'Gallery · 1 picture' })).toBeVisible();
  });

  test('a gallery add refused on Change picture still saves the portrait and shows the refusal beside it', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '/characters/new?blank=1');
    await page.getByLabel('New character name').fill('Refused Gallery');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    const id = Number(new URL(page.url()).pathname.split('/').pop());
    await page.locator('#added-callout').getByRole('button', { name: 'Dismiss' }).click();

    const sentence = 'You have reached the limit of 0 pictures for this character. Delete one to make room.';
    await page.route(`**/characters/${id}/gallery`, (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: sentence }) }) : route.continue(),
    );
    await page.locator('[data-block="picture"] input[type="file"]').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(220, 220, 5)) });
    await expect(page.locator('[data-block="picture"] .portrait img')).toBeVisible();
    await expect(page.locator('[data-gallery-warning]')).toHaveText(sentence);
    await expect(items(page)).toHaveCount(0);
    await page.unroute(`**/characters/${id}/gallery`);
  });
});

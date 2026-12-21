import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4434;
const BASE = `http://127.0.0.1:${PORT}`;

/** The picture maker on a character's sheet. */
const maker = (page: Page) => page.locator('[data-block="picture-maker"]');

test.describe('character pictures', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let maraId = 0;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-pictures-'));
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
      if (Date.now() > deadline) throw new Error('the pictures app did not start');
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

  /** Sets Mara's Looks through her autosave endpoint. */
  async function setLooks(page: Page, looks: string): Promise<void> {
    const res = await page.request.post(`/api/characters/${maraId}/autosave`, { form: { field: 'looks', value: looks }, headers: { origin: BASE } });
    expect(res.status()).toBe(204);
  }

  /** Opens Mara's sheet. */
  async function openSheet(page: Page): Promise<void> {
    await open(page, `/characters/${maraId}`);
  }

  /** The prompt window. */
  const promptDialog = (page: Page) => page.locator('#picture-prompt-dialog');

  /**
   * Opens the prompt window from the sheet and presses Generate, optionally with an edited prompt.
   * @param page the page
   * @param button the button that opens the window
   * @param prompt the text to send instead of the offered one
   */
  async function generate(page: Page, button: 'Generate picture' | 'Try again', prompt?: string): Promise<void> {
    await maker(page).getByRole('button', { name: button }).click();
    await expect(promptDialog(page).getByRole('heading', { name: 'Prompt for this picture' })).toBeVisible();
    if (prompt !== undefined) await promptDialog(page).getByLabel('Prompt for this picture').fill(prompt);
    await promptDialog(page).getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(promptDialog(page)).toHaveCount(0);
  }

  test('Generate picture is disabled until Settings → Pictures has a model, and until Looks is filled', async ({ page }) => {
    await open(page, '/characters');
    await page.locator('a.character-open', { hasText: 'Mara Quill' }).first().click();
    await expect(page).toHaveURL(/\/characters\/\d+$/);
    maraId = Number(new URL(page.url()).pathname.split('/').pop());
    const button = maker(page).getByRole('button', { name: 'Generate picture' });
    await expect(button).toBeDisabled();
    await expect(button.locator('svg.lucide-sparkles')).toHaveCount(1);
    await expect(maker(page).locator('[data-picture-hint="settings"]')).toHaveText('Set one up in Settings → Pictures');
    await expect(maker(page).locator('a[href="/settings/pictures"]')).toBeVisible();

    await open(page, '/settings/pictures');
    const form = page.locator('#pictures');
    await form.getByLabel('Connection', { exact: true }).selectOption({ label: 'Mock' });
    await form.getByLabel('Or type a model id').fill('mock-image');
    await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);

    await setLooks(page, '');
    await openSheet(page);
    await expect(maker(page).getByRole('button', { name: 'Generate picture' })).toBeDisabled();
    await expect(maker(page).locator('[data-picture-hint="looks"]')).toHaveText('Fill in Looks first, or expand the character');

    await setLooks(page, 'A tall woman with grey eyes and a heavy coat.');
    await openSheet(page);
    await expect(maker(page).getByRole('button', { name: 'Generate picture' })).toBeEnabled();

    // typed on the sheet itself, the button follows the saved Looks without a reload
    const looks = page.locator('#character-looks');
    await looks.fill('');
    await looks.blur();
    await expect(maker(page).getByRole('button', { name: 'Generate picture' })).toBeDisabled();
    await expect(maker(page).locator('[data-picture-hint="looks"]')).toBeVisible();
    await looks.fill('A tall woman with grey eyes and a heavy coat.');
    await looks.blur();
    await expect(maker(page).getByRole('button', { name: 'Generate picture' })).toBeEnabled();
    await expect(maker(page).locator('[data-picture-hint="looks"]')).toHaveCount(0);
  });

  test('the window shows Looks and the style; a slow run becomes a candidate; Keep stores it shrunk like an upload', async ({ page }) => {
    await setLooks(page, '[slow] A tall woman with grey eyes and a heavy coat.');
    await openSheet(page);
    await expect(page.locator('[data-block="picture"] .portrait img')).toHaveCount(0);
    await maker(page).getByRole('button', { name: 'Generate picture' }).click();
    const box = promptDialog(page).getByLabel('Prompt for this picture');
    await expect(box).toHaveValue(/^\[slow\] A tall woman with grey eyes and a heavy coat\.\n\nPainted character portrait/);
    await promptDialog(page).getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'running');
    await expect(maker(page)).toContainText('A picture is being made…');
    await expect(page.locator('[data-block="picture"] .portrait img')).toHaveCount(0);
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    await expect(maker(page).locator('[data-candidate] img')).toBeVisible();
    // a click on the candidate shows it large; Esc closes it
    await maker(page).getByRole('button', { name: 'Show the candidate larger' }).click();
    await expect(page.locator('[data-picture-zoom] img')).toHaveAttribute('src', /\/picture\/draft\?v=/);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-picture-zoom]')).toHaveCount(0);
    expect((await page.request.get(`/characters/${maraId}/picture`)).status()).toBe(404);
    await maker(page).getByRole('button', { name: 'Keep' }).click();
    await expect(page.locator('[data-block="picture"] .portrait img')).toBeVisible();
    await expect(maker(page).locator('[data-candidate]')).toHaveCount(0);
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'closed');
    await expect(page.locator('[data-block="gallery"] [data-gallery-item]')).toHaveCount(1);
    await expect(page.locator('[data-block="gallery"] [data-gallery-item]')).toHaveAttribute('data-portrait', 'true');
    const picture = await page.request.get(`/characters/${maraId}/picture`);
    expect(picture.status()).toBe(200);
    expect(picture.headers()['content-type']).toContain('image/webp');
    expect(picture.headers()['cache-control']).toContain('immutable');
    await page.reload();
    await expect(page.locator('[data-block="picture"] .portrait img')).toBeVisible();
    // the saved picture opens large from the sheet too
    await page.getByRole('button', { name: "Show Mara Quill's picture larger" }).click();
    await expect(page.locator('[data-picture-zoom] img')).toHaveAttribute('src', new RegExp(`/characters/${maraId}/picture\\?v=\\d+`));
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-picture-zoom]')).toHaveCount(0);
  });

  test('an edited prompt is what is sent, and Looks and the style stay as they were; Try again offers the last prompt', async ({ page }) => {
    await setLooks(page, 'A keeper with a lantern.');
    await openSheet(page);
    await generate(page, 'Generate picture', 'A keeper with a lantern, in ink wash, no colour.');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    await expect(page.getByLabel('Looks')).toHaveValue('A keeper with a lantern.');
    const first = await maker(page).locator('[data-candidate] img').getAttribute('src');
    await maker(page).getByRole('button', { name: 'Try again' }).click();
    await expect(promptDialog(page).getByLabel('Prompt for this picture')).toHaveValue('A keeper with a lantern, in ink wash, no colour.');
    // a second picture on the same page, with no reload in between, is followed to its end like the first
    await promptDialog(page).getByLabel('Prompt for this picture').fill('[slow] A keeper with a lantern, in ink wash.');
    await promptDialog(page).getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'running');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    // the second candidate has its own address, so the browser cannot show the first one again from memory
    expect(await maker(page).locator('[data-candidate] img').getAttribute('src'), `first was ${first}`).not.toBe(first);
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'closed');
    await open(page, '/settings/pictures');
    await expect(page.locator('#pictures').getByLabel('Style', { exact: true })).toHaveValue(/^Painted character portrait/);
  });

  test('a refused Keep shows the reason and leaves the candidate and the picture', async ({ page }) => {
    await setLooks(page, 'A keeper with a lantern.');
    await openSheet(page);
    const before = await page.locator('[data-block="picture"] .portrait img').getAttribute('src');
    await generate(page, 'Generate picture');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    await page.route(`**/characters/${maraId}/picture`, (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'A picture can be 5 MB at most.' }) }) : route.continue(),
    );
    await maker(page).getByRole('button', { name: 'Keep' }).click();
    await expect(maker(page).locator('[data-keep-error]')).toHaveText('A picture can be 5 MB at most.');
    await expect(maker(page).locator('[data-candidate] img')).toBeVisible();
    await expect(page.locator('[data-block="picture"] .portrait img')).toHaveAttribute('src', before!);
    await page.unroute(`**/characters/${maraId}/picture`);
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'closed');
  });

  test('a slow run carries on when the author leaves, and the activity link follows it back', async ({ page }) => {
    await setLooks(page, '[slow] A keeper with a lantern.');
    await openSheet(page);
    await generate(page, 'Generate picture');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'running');
    await open(page, '/characters');
    const activity = page.locator('header [data-model-activity]').getByRole('link', { name: 'making a picture…' });
    await expect(activity).toHaveAttribute('href', `/characters/${maraId}`, { timeout: 10_000 });
    await activity.click();
    await expect(page).toHaveURL(new RegExp(`/characters/${maraId}$`));
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    await expect(maker(page).locator('[data-candidate] img')).toBeVisible();
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'closed');
  });

  test('a connection without an images endpoint says so and changes nothing', async ({ page }) => {
    await setLooks(page, '[fail] A keeper with a lantern.');
    await openSheet(page);
    const before = await page.locator('[data-block="picture"] .portrait img').getAttribute('src');
    await generate(page, 'Generate picture');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'failed', { timeout: 25_000 });
    await expect(maker(page)).toContainText('This connection answers, but it does not offer picture generation.');
    await expect(maker(page).locator('[data-candidate]')).toHaveCount(0);
    await expect(page.locator('[data-block="picture"] .portrait img')).toHaveAttribute('src', before!);
    await expect(maker(page).getByRole('button', { name: 'Try again' })).toBeEnabled();
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'closed');
  });

  test('Stop leaves the run stopped; Try again makes a new candidate', async ({ page }) => {
    await setLooks(page, '[slow] A keeper with a lantern and a grey coat.');
    await openSheet(page);
    await generate(page, 'Generate picture');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'running');
    await maker(page).getByRole('button', { name: 'Stop' }).click();
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'stopped', { timeout: 25_000 });
    await expect(maker(page)).toContainText('Stopped.');
    await expect(maker(page).locator('[data-candidate]')).toHaveCount(0);
    await generate(page, 'Try again', 'A keeper with a lantern and a grey coat.');
    await expect(maker(page)).toHaveAttribute('data-picture-status', 'ready', { timeout: 25_000 });
    await expect(maker(page).locator('[data-candidate] img')).toBeVisible();
    await maker(page).getByRole('button', { name: 'Discard' }).click();
  });
});

import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedIds } from './fixtures';

const PORT = 4446;
const BASE = `http://127.0.0.1:${PORT}`;

/** The Story picture card on a story's Settings page. */
const maker = (page: Page) => page.locator('[data-block="story-picture"]');
const status = (page: Page) => maker(page).getAttribute('data-story-picture-status');
const kept = (page: Page) => maker(page).locator('[data-kept-picture]');
const candidate = (page: Page) => maker(page).locator('[data-candidate]');

test.describe('story pictures', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let storyId = 0;
  let emptyId = 0;

  test.beforeAll(async () => {
    const ids = seedIds();
    storyId = ids.storyId;
    emptyId = ids.emptyStoryId;
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-story-picture-'));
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
      if (Date.now() > deadline) throw new Error('the story picture app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a story's settings page and waits until it is live. */
  async function open(page: Page, id = storyId): Promise<void> {
    await page.goto(`/stories/${id}/settings`);
    await page.waitForLoadState('networkidle');
  }

  /** Sets the story's notes through its autosave endpoint (a marker in them steers the mock). */
  async function setNotes(page: Page, notes: string): Promise<void> {
    const res = await page.request.post(`/api/stories/${storyId}/autosave`, { form: { field: 'notes', value: notes }, headers: { origin: BASE } });
    expect(res.status()).toBe(204);
  }

  /** The story's card on the Stories page. */
  const card = (page: Page) => page.locator('a.story-card[data-story-card]', { hasText: 'The Lighthouse Ledger' });

  /** Presses Make a picture and waits for the candidate. */
  async function makeOne(page: Page): Promise<void> {
    await maker(page).getByRole('button', { name: /^(Make a picture|Make another|Try again)$/ }).click();
    await expect.poll(() => status(page), { timeout: 25_000 }).toBe('ready');
  }

  test('the card is the first on the page and says there is no picture; without Settings → Pictures the button is disabled with the link', async ({ page }) => {
    await open(page);
    await expect(page.locator('section#story-settings > *:nth-child(2)')).toHaveAttribute('data-block', 'story-picture');
    await expect(maker(page).getByText('Story picture', { exact: true })).toBeVisible();
    await expect(maker(page)).toContainText('No picture yet');
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
    const button = maker(page).getByRole('button', { name: 'Make a picture' });
    await expect(button).toBeDisabled();
    await expect(button.locator('svg.lucide-sparkles')).toHaveCount(1);
    await expect(maker(page).locator('[data-picture-hint="settings"]')).toHaveText('Set one up in Settings → Pictures');
    await expect(maker(page).locator('a[href="/settings/pictures"]')).toBeVisible();
  });

  test('Settings → Pictures has a second style for story pictures: default, Reset to default, a blank one refused', async ({ page }) => {
    await page.goto('/settings/pictures');
    await page.waitForLoadState('networkidle');
    const form = page.locator('#pictures');
    const scene = form.getByLabel('Style for story pictures');
    await expect(scene).toHaveValue(/^Painted scene in the style of a literary book-cover illustration/);
    await expect(form.getByLabel('Style', { exact: true })).toHaveValue(/^Painted character portrait/);
    await scene.fill('An edited scene style.');
    await form.getByRole('button', { name: 'Reset to default' }).click();
    await expect(scene).toHaveValue(/^Painted scene in the style of a literary book-cover illustration/);
    await scene.fill('');
    await form.getByLabel('Connection', { exact: true }).selectOption({ label: 'Mock' });
    await form.getByLabel('Or type a model id').fill('mock-image');
    await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);
    await expect(form.locator('#pictures-scene-style-error')).toBeVisible();
    await form.getByRole('button', { name: 'Reset to default' }).click();
    await Promise.all([page.waitForResponse((r) => r.url().includes('savePictures')), form.getByRole('button', { name: 'Save pictures' }).click()]);
    await page.reload();
    await expect(form.getByLabel('Style for story pictures')).toHaveValue(/^Painted scene in the style of a literary book-cover illustration/);
  });

  test('with nothing to read, pressing the button shows the sentence', async ({ page }) => {
    await open(page, emptyId);
    await expect(maker(page).getByRole('button', { name: 'Make a picture' })).toBeDisabled();
    await expect(maker(page).locator('[data-picture-hint="source"]')).toHaveText('Write some notes or a chapter first, so there is a story to picture.');
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
  });

  test('the two steps show their lines, with Stop offered; then the candidate, its scene, a card preview and a Position slider', async ({ page }) => {
    await setNotes(page, '[slow] [slowpic] The lamp room, the ledger and the tide.');
    await open(page);
    await maker(page).getByRole('button', { name: 'Make a picture' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'writing');
    await expect(maker(page)).toContainText('The co-author is picturing the story…');
    await expect(maker(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'painting', { timeout: 15_000 });
    await expect(maker(page)).toContainText('A picture is being made…');
    await expect(maker(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'ready', { timeout: 25_000 });
    await expect(candidate(page).locator('img.candidate-image')).toBeVisible();
    await expect(candidate(page).locator('[data-scene]')).toContainText('A lamp room high above a grey sea');
    await expect(candidate(page)).toContainText('What the co-author pictured');
    await expect(candidate(page).locator('[data-card-preview]')).toBeVisible();
    await expect(candidate(page).locator('input[type=range][name=position]')).toBeVisible();
    await expect(candidate(page).getByLabel('Position')).toHaveValue('50');
    await expect(maker(page).getByRole('button', { name: 'Keep' })).toBeVisible();
    await expect(maker(page).getByRole('button', { name: 'Make another' })).toBeVisible();
    await expect(maker(page).getByRole('button', { name: 'Discard' })).toBeVisible();
  });

  test('moving the slider moves the preview; Keep stores the picture at that position, shrunk and as WebP, and clears the candidate', async ({ page }) => {
    await setNotes(page, 'The lamp room, the ledger and the tide.');
    await open(page);
    if ((await status(page)) !== 'ready') await makeOne(page);
    const bg = candidate(page).locator('[data-card-preview] [data-story-bg]');
    const slider = candidate(page).getByLabel('Position');
    await slider.fill('20');
    expect(await bg.evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 20%');
    await slider.fill('80');
    expect(await bg.evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 80%');
    expect((await page.request.get(`/stories/${storyId}/picture`)).status()).toBe(404);
    await maker(page).getByRole('button', { name: 'Keep' }).click();
    await expect(candidate(page)).toHaveCount(0);
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
    await expect(kept(page)).toBeVisible();
    const picture = await page.request.get(`/stories/${storyId}/picture`);
    expect(picture.status()).toBe(200);
    expect(picture.headers()['content-type']).toContain('image/webp');
    const size = await page.evaluate(async (url) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      return Math.max(bitmap.width, bitmap.height);
    }, `/stories/${storyId}/picture`);
    expect(size).toBeLessThanOrEqual(1600);
    await page.goto('/');
    const bgCard = card(page).locator('[data-story-bg]');
    await expect(bgCard).toHaveCount(1);
    expect(await bgCard.evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 80%');
  });

  test('Make another gives a new candidate and leaves the kept picture; Discard leaves it too', async ({ page }) => {
    await open(page);
    const keptSrc = await kept(page).locator('img').first().getAttribute('src');
    await makeOne(page);
    await expect(kept(page).locator('img').first()).toHaveAttribute('src', keptSrc!);
    const first = await candidate(page).locator('img.candidate-image').getAttribute('src');
    await maker(page).getByRole('button', { name: 'Make another' }).click();
    // the old candidate stays until the new run replaces it; the new one has its own address
    await expect.poll(() => page.evaluate(() => document.querySelector('[data-candidate] img.candidate-image')?.getAttribute('src') ?? null), { timeout: 25_000 }).not.toBe(first);
    await expect(candidate(page)).toBeVisible();
    await expect(kept(page).locator('img').first()).toHaveAttribute('src', keptSrc!);
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
    await expect(candidate(page)).toHaveCount(0);
    await expect(kept(page).locator('img').first()).toHaveAttribute('src', keptSrc!);
  });

  test("the kept picture's slider saves as it moves: a reload shows it and the Stories page follows", async ({ page }) => {
    await open(page);
    const slider = kept(page).getByLabel('Position');
    await expect(slider).toHaveValue('80');
    await Promise.all([page.waitForResponse((r) => r.url().includes('/picture/position') && r.ok()), slider.fill('35')]);
    await page.reload();
    await expect(kept(page).getByLabel('Position')).toHaveValue('35');
    expect(await kept(page).locator('[data-card-preview] [data-story-bg]').evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 35%');
    await page.goto('/');
    expect(await card(page).locator('[data-story-bg]').evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 35%');
  });

  test('quick key presses on the kept slider end on the expected value, even when the saves answer out of order, and it persists', async ({ page }) => {
    await open(page);
    const slider = kept(page).getByRole('slider', { name: 'Position of the kept picture' });
    await expect(slider).toHaveValue('35');
    let n = 0;
    await page.route('**/picture/position', async (route) => {
      await new Promise((r) => setTimeout(r, [250, 20, 120, 10, 60][n++ % 5]));
      await route.continue();
    });
    await slider.focus();
    const last = page.waitForResponse((r) => r.url().includes('/picture/position') && r.request().postDataJSON().position === 40);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await last;
    await expect(slider).toHaveValue('40');
    await page.unroute('**/picture/position');
    await page.reload();
    await expect(kept(page).getByRole('slider', { name: 'Position of the kept picture' })).toHaveValue('40');
  });

  test('a failed picture shows the reason with Try again and Discard', async ({ page }) => {
    await setNotes(page, '[failpic] The lamp room and the tide.');
    await open(page);
    await maker(page).getByRole('button', { name: 'Make another' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'failed', { timeout: 25_000 });
    await expect(maker(page)).toContainText('This connection answers, but it does not offer picture generation.');
    await expect(maker(page).getByRole('button', { name: 'Try again' })).toBeEnabled();
    await expect(maker(page).getByRole('button', { name: 'Discard' })).toBeVisible();
    await expect(kept(page)).toBeVisible();
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
  });

  test('Stop leaves the run stopped', async ({ page }) => {
    await setNotes(page, '[slow] The lamp room and the tide.');
    await open(page);
    await maker(page).getByRole('button', { name: 'Make another' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'writing');
    await maker(page).getByRole('button', { name: 'Stop' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'stopped', { timeout: 25_000 });
    await expect(maker(page)).toContainText('Stopped.');
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
  });

  test('leaving the page during a run and coming back shows the run still followed', async ({ page }) => {
    await setNotes(page, '[slow] The lamp room and the tide.');
    await open(page);
    await maker(page).getByRole('button', { name: 'Make another' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'writing');
    await page.goto('/');
    await page.goto(`/stories/${storyId}/settings`);
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', /^(writing|painting)$/);
    await expect(maker(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'ready', { timeout: 30_000 });
    await expect(candidate(page).locator('[data-scene]')).toBeVisible();
    await maker(page).getByRole('button', { name: 'Discard' }).click();
  });

  test('Remove asks to confirm; then the Stories card has no picture', async ({ page }) => {
    await open(page);
    await kept(page).getByRole('button', { name: 'Remove' }).click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-confirm-cancel]').click();
    await expect(dialog).toBeHidden();
    await expect(kept(page)).toBeVisible();
    await kept(page).getByRole('button', { name: 'Remove' }).click();
    await dialog.locator('[data-confirm-ok]').click();
    await expect(kept(page)).toHaveCount(0);
    await expect(maker(page)).toContainText('No picture yet');
    expect((await page.request.get(`/stories/${storyId}/picture`)).status()).toBe(404);
    await page.goto('/');
    await expect(card(page).locator('[data-story-bg]')).toHaveCount(0);
  });

  test('a discard that fails after a good save says so: the picture is saved, the candidate stays with Discard', async ({ page }) => {
    await open(page);
    await makeOne(page);
    await page.route('**/settings?/discardPicture', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'failure', status: 400, data: '[]' }) }));
    await maker(page).getByRole('button', { name: 'Keep' }).click();
    await expect(maker(page).locator('[data-keep-error]')).toHaveText('The picture is saved, but the candidate could not be removed. Press Discard to remove it.');
    await expect(candidate(page)).toBeVisible();
    await expect(maker(page).getByText('Picture saved')).toHaveCount(0);
    await page.unroute('**/settings?/discardPicture');
    await maker(page).getByRole('button', { name: 'Discard' }).click();
    await expect(maker(page)).toHaveAttribute('data-story-picture-status', 'none');
    await expect(kept(page)).toBeVisible();
  });

  test('keyboard: every control is reachable; the two sliders have their own names and the previews are hidden from the accessibility tree', async ({ page }) => {
    await open(page);
    await makeOne(page);
    const own = candidate(page).getByRole('slider', { name: 'Position of the candidate' });
    await expect(kept(page).getByRole('slider', { name: 'Position of the kept picture' })).toHaveCount(1);
    await expect(maker(page).getByRole('slider')).toHaveCount(2);
    await expect(maker(page).locator('[data-card-preview]').first()).toHaveAttribute('aria-hidden', 'true');
    await expect(maker(page).locator('[data-card-preview]')).toHaveCount(2);
    for (const name of ['Keep', 'Make another', 'Discard', 'Position']) {
      const control = name === 'Position' ? own : maker(page).getByRole('button', { name });
      await control.focus();
      await expect(control).toBeFocused();
    }
    await own.press('ArrowRight');
    await expect(own).toHaveValue('51');
    await maker(page).getByRole('button', { name: 'Discard' }).click();
  });

  test('Delete story sits last on the page, asks first, and the story is gone from the Stories page', async ({ page }) => {
    await page.goto(`/stories/${emptyId}/settings`);
    await page.waitForLoadState('networkidle');
    const block = page.locator('[data-block="delete-story"]');
    await expect(page.locator('section#story-settings > *:last-child')).toHaveAttribute('data-block', 'delete-story');
    const title = await page.locator('#story-title').inputValue();

    await block.getByRole('button', { name: 'Delete story' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toContainText(`Delete "${title}"`);
    await expect(dialog).toContainText('This cannot be undone.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${emptyId}/settings$`));

    await block.getByRole('button', { name: 'Delete story' }).click();
    await dialog.getByRole('button', { name: 'Delete story' }).click();
    await expect(page).toHaveURL(BASE + '/');
    await expect(page.locator('[data-story-card]', { hasText: title })).toHaveCount(0);
    expect((await page.goto(`/stories/${emptyId}/settings`))?.status()).toBe(404);
  });

});

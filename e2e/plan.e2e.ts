import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4435;
const BASE = `http://127.0.0.1:${PORT}`;

test.describe('the plan page', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; connectionId: number };
  let dialogs: string[] = [];

  /** Opens a page and waits until it is live. */
  async function open(page: Page, path: string): Promise<void> {
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  /** Opens the story's Plan page. */
  async function openPlan(page: Page): Promise<void> {
    await open(page, `/stories/${ids.storyId}/plan`);
  }

  /** The planned cards, in display order. */
  const cards = (page: Page) => page.locator('[data-planned]');

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-plan-'));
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
      if (Date.now() > deadline) throw new Error('the plan app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('the story rail opens the Plan page, which starts empty', async ({ page }) => {
    await open(page, `/stories/${ids.storyId}`);
    await expect(page.locator('#planned-line')).toContainText('Nothing planned');
    await page.locator('[data-rail]').getByRole('link', { name: 'Plan', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}/plan$`));
    await expect(page.locator('#plan-page h1')).toHaveText('Plan');
    await expect(page.locator('#story-premise')).toBeVisible();
    await expect(page.locator('#plan-empty')).toHaveText('Nothing planned yet. Ask for directions below, or add a chapter by hand.');
    await expect(cards(page)).toHaveCount(0);
  });

  test('a typed premise survives a reload, and the Workspace Sent row names it', async ({ page }) => {
    await openPlan(page);
    const field = page.locator('#story-premise');
    const saved = page.waitForResponse((r) => r.url().includes(`/api/stories/${ids.storyId}/autosave`) && r.request().method() === 'POST');
    await field.fill('What this story is: fog, a lamp, and the people who keep it.');
    await saved;
    await page.reload();
    await expect(page.locator('#story-premise')).toHaveValue('What this story is: fog, a lamp, and the people who keep it.');
    await open(page, `/stories/${ids.storyId}`);
    await expect(page.locator('[data-row="sent"]')).toContainText('premise');
  });

  test('adding two chapters keeps their titles and beats through a reload', async ({ page }) => {
    await openPlan(page);
    await page.getByRole('button', { name: '+ Add a planned chapter' }).click();
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole('button', { name: '+ Add a planned chapter' }).click();
    await expect(cards(page)).toHaveCount(2);
    const first = cards(page).nth(0);
    const second = cards(page).nth(1);
    await first.getByLabel('Title', { exact: true }).fill('The device');
    await first.getByLabel('Beats (one per line)', { exact: true }).fill('she is shown it\nit hums');
    await second.getByLabel('Title', { exact: true }).fill('A false kindness');
    await second.getByLabel('Beats (one per line)', { exact: true }).fill('he lies');
    await page.waitForTimeout(900);
    await page.reload();
    await expect(cards(page)).toHaveCount(2);
    await expect(cards(page).nth(0).getByLabel('Title', { exact: true })).toHaveValue('The device');
    await expect(cards(page).nth(0).getByLabel('Beats (one per line)', { exact: true })).toHaveValue('she is shown it\nit hums');
    await expect(cards(page).nth(1).getByLabel('Title', { exact: true })).toHaveValue('A false kindness');
    await expect(cards(page).nth(1).getByLabel('Beats (one per line)', { exact: true })).toHaveValue('he lies');
  });

  test('Move down reorders the cards, and a reload keeps the order', async ({ page }) => {
    await openPlan(page);
    const firstId = await cards(page).nth(0).getAttribute('data-planned');
    await cards(page).nth(0).getByRole('button', { name: 'Move down' }).click();
    await expect(cards(page).nth(1)).toHaveAttribute('data-planned', firstId!);
    await page.reload();
    await expect(cards(page).nth(1)).toHaveAttribute('data-planned', firstId!);
  });

  test('Delete asks first, and confirming removes the card', async ({ page }) => {
    await openPlan(page);
    const first = cards(page).nth(0);
    const id = (await first.getAttribute('data-planned'))!;
    await first.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#confirm-dialog')).toBeVisible();
    await page.locator('#confirm-dialog [data-confirm-cancel]').click();
    await expect(page.locator(`[data-planned="${id}"]`)).toBeVisible();
    await page.locator(`[data-planned="${id}"]`).getByRole('button', { name: 'Delete' }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator(`[data-planned="${id}"]`)).toHaveCount(0);
  });

  /**
   * Fills the ask bar and presses Where next? or How could this end?.
   * @param page the page
   * @param opts kind, count and lean
   */
  async function ask(page: Page, opts: { kind?: 'next' | 'ending'; count: number; lean: string }): Promise<void> {
    await page.getByLabel('How many chapters', { exact: true }).selectOption(String(opts.count));
    await page.getByLabel('Lean toward…', { exact: true }).fill(opts.lean);
    await page.getByRole('button', { name: opts.kind === 'ending' ? 'How could this end?' : 'Where next?' }).click();
  }

  const directions = (page: Page) => page.locator('[data-direction]');

  test('an ask shows three directions with their chapters, and what was sent holds the premise, the plan and the lean', async ({ page }) => {
    await openPlan(page);
    await ask(page, { kind: 'next', count: 3, lean: 'toward the fog' });
    await expect(directions(page)).toHaveCount(3, { timeout: 20_000 });
    const first = directions(page).first();
    await expect(first).toContainText('The device in the cellar');
    await expect(first).toContainText('Under the floor');
    await expect(first).toContainText('Mara hears a hum below the chart room');
    await expect(first.getByRole('button', { name: 'Take' })).toBeVisible();
    await expect(first.getByRole('button', { name: 'Dismiss' })).toBeVisible();
    await expect(page.locator('[data-meter]').first()).toBeVisible();
    await page.getByRole('link', { name: 'what was sent' }).first().click();
    const sent = page.locator('.sent-view');
    await expect(sent).toContainText('What this story is: fog, a lamp, and the people who keep it.');
    await expect(sent).toContainText('## Planned ahead');
    await expect(sent).toContainText('over the next 3 chapters');
    await expect(sent).toContainText('Lean toward: toward the fog');
  });

  test('Take adds every chapter of a direction to the outline and removes the direction', async ({ page }) => {
    await openPlan(page);
    const before = await cards(page).count();
    const direction = directions(page).first();
    await expect(direction).toContainText('The device in the cellar');
    await direction.getByRole('button', { name: 'Take' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Added to the plan' })).toBeVisible();
    await expect(directions(page)).toHaveCount(2);
    await expect(cards(page)).toHaveCount(before + 2);
    const added = cards(page).nth(before);
    await expect(added.getByLabel('Title', { exact: true })).toHaveValue('Under the floor');
    await expect(added.getByLabel('Beats (one per line)', { exact: true })).toHaveValue('Mara hears a hum below the chart room\nher father\'s key still fits the hatch');
    await expect(cards(page).nth(before + 1).getByLabel('Title', { exact: true })).toHaveValue('It asks');
    await page.reload();
    await expect(cards(page).nth(before).getByLabel('Title', { exact: true })).toHaveValue('Under the floor');
    await expect(cards(page).nth(before).getByLabel('Beats (one per line)', { exact: true })).toHaveValue('Mara hears a hum below the chart room\nher father\'s key still fits the hatch');
  });

  test('a second ask keeps the directions of the first and adds its own under a new heading', async ({ page }) => {
    await openPlan(page);
    await expect(directions(page)).toHaveCount(2);
    await ask(page, { count: 2, lean: 'the causeway' });
    await expect(directions(page)).toHaveCount(5, { timeout: 20_000 });
    await expect(page.locator('[data-ask]')).toHaveCount(2);
    await expect(page.locator('[data-ask] h2').first()).toContainText('Where next? · next 2 chapters · leaning toward the causeway');
    // the newest ask is listed first; clear it so the next test sees the first ask's two
    await page.locator('[data-ask]').first().getByRole('button', { name: 'Dismiss all' }).click();
    await expect(page.locator('[data-ask]')).toHaveCount(1);
    await expect(directions(page)).toHaveCount(2);
  });

  test('Dismiss removes one direction, and Dismiss all clears the ask', async ({ page }) => {
    await openPlan(page);
    await expect(directions(page)).toHaveCount(2);
    await directions(page).first().getByRole('button', { name: 'Dismiss' }).click();
    await expect(directions(page)).toHaveCount(1);
    await page.reload();
    await expect(directions(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Dismiss all' }).click();
    await expect(page.locator('[data-ask]')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('[data-ask]')).toHaveCount(0);
  });

  test('an unreadable reply says so, with what was sent', async ({ page }) => {
    await openPlan(page);
    await ask(page, { count: 2, lean: '[unreadable] toward the fog' });
    await expect(page.locator('[data-ask-failure="unreadable"]')).toHaveText("The writer's reply could not be read as directions. Ask again.", { timeout: 20_000 });
    await expect(directions(page)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'what was sent' }).first()).toBeVisible();
  });

  test('Stop ends a live ask and leaves no directions', async ({ page }) => {
    await openPlan(page);
    await ask(page, { count: 2, lean: '[slow] toward the fog' });
    await expect(page.locator('[data-ask-status="live"]')).toHaveText('The writer is thinking about directions…', { timeout: 10_000 });
    // the run shows in the model activity, with the way back to this page
    await expect(page.locator('[data-model-activity]').first()).toHaveAttribute('data-busy', '');
    await page.locator('#ask-bar').getByRole('button', { name: '■ Stop' }).click();
    await expect(page.getByRole('button', { name: 'Where next?' })).toBeVisible({ timeout: 20_000 });
    // a stopped ask is not a failure, and leaves nothing
    await expect(page.locator('[data-ask-failure]')).toHaveCount(0);
    await expect(directions(page)).toHaveCount(0);
  });

  test('an ending ask is named as an ending and sends that request', async ({ page }) => {
    await openPlan(page);
    await ask(page, { kind: 'ending', count: 2, lean: 'let the light go out' });
    await expect(page.locator('[data-ask] h2')).toContainText('How could this end? · in about 2 chapters · leaning toward let the light go out', { timeout: 20_000 });
    await page.getByRole('link', { name: 'what was sent' }).first().click();
    await expect(page.locator('.sent-view')).toContainText('come to an end in about 2 chapters');
    await expect(page.locator('.sent-view')).toContainText('Lean toward: let the light go out');
  });

  const plannedTitles = async (page: Page): Promise<string[]> =>
    page.locator('[data-planned] input[name="title"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

  test('the Workspace names the next planned chapter, and Use in guide there adds it to what is typed', async ({ page }) => {
    await openPlan(page);
    const title = await cards(page).first().getByLabel('Title', { exact: true }).inputValue();
    const beats = (await cards(page).first().getByLabel('Beats (one per line)', { exact: true }).inputValue()).split('\n').filter((b) => b.trim() !== '');
    await open(page, `/stories/${ids.storyId}`);
    const line = page.locator('#planned-line');
    await expect(line).toContainText(`Planned: ${title}`);
    await expect(line.getByRole('link', { name: 'Plan' })).toHaveAttribute('href', `/stories/${ids.storyId}/plan`);
    await page.locator('#guide').fill('My own opening.');
    await line.getByRole('button', { name: 'Use in guide' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Planned chapter copied to the guide' })).toBeVisible();
    await expect(page.locator('#guide')).toHaveValue(['My own opening.', '', title, ...beats.map((b) => `- ${b}`)].join('\n'));
    await expect(line).toContainText('in the guide');
    await page.waitForTimeout(1200); // past the autosave pause: nothing overwrites it
    await page.reload();
    await expect(page.locator('#guide')).toHaveValue(['My own opening.', '', title, ...beats.map((b) => `- ${b}`)].join('\n'));
    await page.locator('#guide').fill('');
    await page.waitForTimeout(1200);
  });

  test('Use in guide, Generate, Accept: the card becomes a written row, and a rework does not put it back', async ({ page }) => {
    await openPlan(page);
    const first = cards(page).first();
    const title = await first.getByLabel('Title', { exact: true }).inputValue();
    const beats = (await first.getByLabel('Beats (one per line)', { exact: true }).inputValue()).split('\n').filter((b) => b.trim() !== '');
    await first.getByRole('button', { name: 'Use in guide' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}$`));
    await expect(page.locator('#guide')).toHaveValue([title, ...beats.map((b) => `- ${b}`)].join('\n'));

    await page.getByRole('button', { name: 'Generate' }).click();
    await expect(page.locator('#draft-card')).toBeVisible({ timeout: 25_000 });
    await page.locator('#draft-card').getByRole('button', { name: /Accept as chapter/ }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator('#draft-card')).toHaveCount(0, { timeout: 25_000 });

    // the Workspace now names the card after it, or says nothing is planned
    const after = page.locator('#planned-line');
    await expect(after).not.toContainText(`Planned: ${title}`);
    await expect(after).not.toContainText('in the guide');

    await openPlan(page);
    const written = page.locator('[data-written]', { hasText: title });
    await expect(written).toHaveCount(1);
    expect(await plannedTitles(page)).not.toContain(title);
    const chapterId = Number(await written.getAttribute('data-written'));
    await page.reload();
    await expect(page.locator('[data-written]', { hasText: title })).toHaveCount(1);
    expect(await plannedTitles(page)).not.toContain(title);

    await open(page, `/chapters/${chapterId}`);
    await page.getByRole('button', { name: 'Rework', exact: true }).click();
    await expect(page).toHaveURL(/\/review\/\d+$/);
    await page.getByRole('button', { name: 'Save to chapter' }).click();
    const confirm = page.locator('#confirm-dialog');
    if (await confirm.isVisible().catch(() => false)) await confirm.locator('[data-confirm-ok]').click();
    await openPlan(page);
    await expect(page.locator('[data-written]', { hasText: title })).toHaveCount(1);
    expect(await plannedTitles(page)).not.toContain(title);
  });

  /**
   * Opens the Plan page with a fresh ask's three directions and at least `planned` planned cards: earlier asks are
   * dismissed, so no used mark carries over.
   * @param page the page
   * @param planned how many planned cards at least
   */
  async function freshDirections(page: Page, planned = 1): Promise<void> {
    await openPlan(page);
    for (;;) {
      const all = page.getByRole('button', { name: 'Dismiss all' });
      if ((await all.count()) === 0) break;
      await all.first().click();
      await page.waitForTimeout(300);
    }
    while ((await cards(page).count()) < planned) {
      const n = await cards(page).count();
      await page.getByRole('button', { name: '+ Add a planned chapter' }).click();
      await expect(cards(page)).toHaveCount(n + 1);
    }
    await ask(page, { count: 3, lean: 'toward the coast' });
    await expect(directions(page)).toHaveCount(3, { timeout: 20_000 });
  }

  const direction = (page: Page, title: string) => page.locator('[data-direction]', { hasText: title });
  const beatRow = (page: Page, text: string) => page.locator('[data-beat]', { hasText: text });

  test('+ on a beat adds it to the chosen chapter, marks it used, and a reload keeps both', async ({ page }) => {
    await freshDirections(page);
    const card = cards(page).first();
    const id = (await card.getAttribute('data-planned'))!;
    await page.locator('#plan-target').selectOption(id);
    const before = await card.getByLabel('Beats (one per line)', { exact: true }).inputValue();
    const row = beatRow(page, 'a boat arrives before the storm');
    await expect(row).not.toHaveAttribute('data-used', /.*/);
    await row.getByRole('button', { name: /^Add to Chapter \d+/ }).click();
    await expect(page.locator('#toaster li', { hasText: /Added to Chapter \d+/ })).toBeVisible();
    await expect(card.getByLabel('Beats (one per line)', { exact: true })).toHaveValue(before.trim() === '' ? 'a boat arrives before the storm' : `${before.trimEnd()}\na boat arrives before the storm`);
    await expect(row).toHaveAttribute('data-used', '');
    await row.scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 250);
    await page.waitForTimeout(400);
    // the target line stays in view under the top bar while the directions are scrolled
    await expect(page.locator('#plan-target')).toBeInViewport();
    await page.reload();
    await expect(cards(page).first().getByLabel('Beats (one per line)', { exact: true })).toHaveValue(/a boat arrives before the storm$/);
    await expect(beatRow(page, 'a boat arrives before the storm')).toHaveAttribute('data-used', '');
  });

  test('+ on a beat with "A new chapter" creates a card titled with the direction chapter and makes it the target', async ({ page }) => {
    await freshDirections(page);
    const before = await cards(page).count();
    await page.locator('#plan-target').selectOption('new');
    await beatRow(page, 'a boat arrives before the storm').getByRole('button', { name: 'Add to A new chapter' }).click();
    await expect(cards(page)).toHaveCount(before + 1);
    const added = cards(page).last();
    await expect(added.getByLabel('Title', { exact: true })).toHaveValue('The stranger');
    await expect(added.getByLabel('Beats (one per line)', { exact: true })).toHaveValue('a boat arrives before the storm');
    await expect(page.locator('#toaster li', { hasText: /Added as Chapter \d+/ })).toBeVisible();
    await expect(page.locator('#plan-target')).toHaveValue((await added.getAttribute('data-planned'))!);
  });

  test('+ on a direction chapter adds a card with its title and both beats, and the chapter is marked used', async ({ page }) => {
    await freshDirections(page);
    const before = await cards(page).count();
    const head = direction(page, 'A false kindness').locator('[data-chapter-head]', { hasText: 'Bread and salt' });
    await head.getByRole('button', { name: 'Add as a new chapter' }).click();
    await expect(cards(page)).toHaveCount(before + 1);
    const added = cards(page).last();
    await expect(added.getByLabel('Title', { exact: true })).toHaveValue('Bread and salt');
    await expect(added.getByLabel('Beats (one per line)', { exact: true })).toHaveValue('the village invites him to stay\nMara finds his charts of the causeway');
    await expect(head).toHaveAttribute('data-used', '');
    await page.reload();
    await expect(direction(page, 'A false kindness').locator('[data-chapter-head]', { hasText: 'Bread and salt' })).toHaveAttribute('data-used', '');
  });

  test('+ on a direction chapter leaves "A new chapter" as the target', async ({ page }) => {
    await freshDirections(page);
    await page.locator('#plan-target').selectOption('new');
    const before = await cards(page).count();
    await direction(page, 'A false kindness').locator('[data-chapter-head]', { hasText: 'The stranger' }).getByRole('button', { name: 'Add as a new chapter' }).click();
    await expect(cards(page)).toHaveCount(before + 1);
    await expect(page.locator('#toaster li', { hasText: /Added as Chapter \d+/ })).toBeVisible();
    await expect(page.locator('#plan-target')).toHaveValue('new');
  });

  test('text typed in the target beats box and not yet saved is kept, with the beat after it', async ({ page }) => {
    await freshDirections(page);
    const box = cards(page).first().getByLabel('Beats (one per line)', { exact: true });
    await page.locator('#plan-target').selectOption((await cards(page).first().getAttribute('data-planned'))!);
    await box.fill('typed just now');
    await beatRow(page, 'a boat arrives before the storm').getByRole('button', { name: /^Add to / }).click();
    await expect(page.locator('#toaster li', { hasText: /Added to Chapter \d+/ })).toBeVisible();
    await expect(box).toHaveValue('typed just now\na boat arrives before the storm');
    await page.reload();
    await expect(cards(page).first().getByLabel('Beats (one per line)', { exact: true })).toHaveValue('typed just now\na boat arrives before the storm');
  });

  test('the target card cannot be typed in while an add is on its way, and typing after it keeps the added beat', async ({ page }) => {
    await freshDirections(page);
    const box = cards(page).first().getByLabel('Beats (one per line)', { exact: true });
    await page.locator('#plan-target').selectOption((await cards(page).first().getAttribute('data-planned'))!);
    await box.fill('before the add');
    // hold the add back, so the moment between the card's save and the re-read can be looked at
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/plan?/addBeat', async (route) => {
      await held;
      await route.continue();
    });
    await beatRow(page, 'a boat arrives before the storm').getByRole('button', { name: /^Add to / }).click();
    await expect(box).toHaveAttribute('readonly', '');
    release();
    await expect(box).toHaveValue('before the add\na boat arrives before the storm');
    await expect(box).not.toHaveAttribute('readonly', /.*/);
    await page.unroute('**/plan?/addBeat');
    await box.pressSequentially('\nand after it');
    await box.blur();
    await page.reload();
    await expect(cards(page).first().getByLabel('Beats (one per line)', { exact: true })).toHaveValue('before the add\na boat arrives before the storm\nand after it');
  });

  test('− on an added beat takes its line out of the chapter again, and the beat can be added anew', async ({ page }) => {
    await freshDirections(page);
    const card = cards(page).first();
    const box = card.getByLabel('Beats (one per line)', { exact: true });
    await page.locator('#plan-target').selectOption((await card.getAttribute('data-planned'))!);
    await box.fill('kept line');
    const row = beatRow(page, 'a boat arrives before the storm');
    await row.getByRole('button', { name: /^Add to / }).click();
    await expect(box).toHaveValue('kept line\na boat arrives before the storm');
    await expect(row.getByRole('button', { name: /^Add to / })).toHaveCount(0);
    await row.getByRole('button', { name: 'Remove from the plan' }).click();
    await expect(page.locator('#toaster li', { hasText: /Removed from Chapter \d+/ })).toBeVisible();
    await expect(box).toHaveValue('kept line');
    await expect(row).not.toHaveAttribute('data-used', /.*/);
    await expect(row.getByRole('button', { name: /^Add to / })).toBeVisible();
    await page.reload();
    await expect(cards(page).first().getByLabel('Beats (one per line)', { exact: true })).toHaveValue('kept line');
  });

  test('− on an added chapter removes the card it made', async ({ page }) => {
    await freshDirections(page);
    const before = await cards(page).count();
    const head = direction(page, 'A false kindness').locator('[data-chapter-head]', { hasText: 'Bread and salt' });
    await head.getByRole('button', { name: 'Add as a new chapter' }).click();
    await expect(cards(page)).toHaveCount(before + 1);
    await head.getByRole('button', { name: 'Remove this chapter from the plan' }).click();
    await expect(cards(page)).toHaveCount(before);
    await expect(head).not.toHaveAttribute('data-used', /.*/);
  });

  test('focusing another planned card makes it the target', async ({ page }) => {
    await freshDirections(page, 2);
    const first = (await cards(page).nth(0).getAttribute('data-planned'))!;
    const second = (await cards(page).nth(1).getAttribute('data-planned'))!;
    await cards(page).nth(1).getByLabel('Beats (one per line)', { exact: true }).focus();
    await expect(page.locator('#plan-target')).toHaveValue(second);
    await cards(page).nth(0).getByLabel('Beats (one per line)', { exact: true }).focus();
    await expect(page.locator('#plan-target')).toHaveValue(first);
  });

  test('a reply written as prose says so, and Use as draft keeps it as the draft on the Workspace', async ({ page }) => {
    await openPlan(page);
    await ask(page, { kind: 'next', count: 3, lean: '[prose]' });
    await expect(page.locator('#ask-failure')).toContainText('The writer wrote text instead of directions. Ask again, or keep what it wrote as a draft.', { timeout: 20_000 });
    await page.locator('#ask-bar').getByRole('button', { name: 'Use as draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}$`));
    await expect(page.locator('#draft-card')).toContainText('The fog came in over the causeway');
  });
});

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDITOR_PROMPT, SEEDED_EDITOR } from './fixtures';

const PORT = 4440;
const BASE = `http://127.0.0.1:${PORT}`;

// Asks, adds to the guide and an Accept write to the seeded story, so this file runs its own server and database.
test.describe('the Ideas tab of the story page', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; connectionId: number };

  /** Opens the story page and waits until it is live. */
  async function open(page: Page): Promise<void> {
    await page.goto(`/stories/${ids.storyId}`);
    await page.waitForLoadState('networkidle');
  }

  const panel = (page: Page) => page.locator('[data-ideas]');
  const directions = (page: Page) => page.locator('[data-idea-direction]');
  const direction = (page: Page, title: string) => page.locator('[data-idea-direction]', { hasText: title });
  const beat = (page: Page, text: string) => page.locator('[data-idea-beat]', { hasText: text });
  const guide = (page: Page) => page.locator('#guide');

  /**
   * Types a whole text into the guide box and waits until it is saved.
   * @param page the page, on the story page
   * @param text the guide's text
   */
  async function setGuide(page: Page, text: string): Promise<void> {
    await guide(page).fill(text);
    await guide(page).blur();
    await expect(page.locator('[data-autosave]', { has: guide(page) })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  }

  /**
   * Adds a beat of the current ask to a planned card on the Plan page, then opens the story page, which names it on its
   * planned line (with Use in guide).
   * @param page the page
   */
  async function planCard(page: Page): Promise<void> {
    await page.goto(`/stories/${ids.storyId}/plan`);
    await page.waitForLoadState('networkidle');
    await page.locator('[data-beat]', { hasText: 'Mara refuses to sign' }).getByRole('button', { name: /^Add to / }).first().click();
    await expect(page.locator('#toaster li', { hasText: /Added (to|as) Chapter \d+/ })).toBeVisible();
    await open(page);
    await expect(page.locator('#planned-line').getByRole('button', { name: 'Use in guide' })).toBeVisible();
  }

  /**
   * Presses Where next? in the panel with a lean.
   * @param page the page, on the story page
   * @param lean what to lean toward
   */
  async function ask(page: Page, lean: string): Promise<void> {
    await panel(page).getByLabel('Lean toward', { exact: true }).fill(lean);
    await panel(page).getByRole('button', { name: 'Where next?' }).click();
  }

  /** Opens the story page with no directions but those of one fresh ask (three), so no used mark carries over. */
  async function fresh(page: Page): Promise<void> {
    await open(page);
    await dismissAll(page);
    await ask(page, 'toward the coast');
    await expect(directions(page)).toHaveCount(3, { timeout: 20_000 });
  }

  /** Dismisses every direction the panel shows. */
  async function dismissAll(page: Page): Promise<void> {
    for (let n = await directions(page).count(); n > 0; n--) {
      await directions(page).first().getByRole('button', { name: 'Dismiss this direction' }).click();
      await expect(directions(page)).toHaveCount(n - 1);
    }
  }

  /**
   * Sets the global editor's model (the mock's reply is chosen by it).
   * @param request the API context
   * @param model the model id
   */
  async function setEditorModel(request: APIRequestContext, model: string): Promise<void> {
    const res = await request.post('/settings/editor?/saveEditor', {
      form: {
        connection_id: String(ids.connectionId),
        model,
        temperature: '0.2',
        max_tokens: '8000',
        reasoning_effort: 'medium',
        context_length: String(SEEDED_EDITOR.contextLength),
        prompt: DEFAULT_EDITOR_PROMPT,
      },
      headers: { origin: BASE },
    });
    expect(res.ok()).toBe(true);
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-ideas-'));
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
      if (Date.now() > deadline) throw new Error('the ideas app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(async () => {
    // the server must be gone before its database is: one still writing to a removed directory prints a disk I/O error
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = new Promise<void>((resolve) => server.once('exit', () => resolve()));
      server.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test('an ask from the panel brings directions without leaving the page', async ({ page }) => {
    await open(page);
    await expect(page.locator('[data-ideas-empty]')).toBeVisible();
    const url = page.url();
    await ask(page, 'toward the fog');
    await expect(directions(page)).toHaveCount(3, { timeout: 20_000 });
    expect(page.url()).toBe(url);
    const first = directions(page).first();
    await expect(first).toContainText('The device in the cellar');
    await expect(first).toContainText('The lamp is not a lamp.');
    await expect(first).toContainText('Under the floor');
    await expect(first).toContainText('Mara hears a hum below the chart room');
    await expect(page.locator('[data-ideas-empty]')).toHaveCount(0);
    await expect(page.getByText('Loose ideas')).toBeVisible();
    // the lean is kept for the next ask
    await page.reload();
    await expect(panel(page).getByLabel('Lean toward', { exact: true })).toHaveValue('toward the fog');
  });

  test('+ puts the beat on a new last line of the guide and dims it', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'My opening.\n- the lamp gutters');
    const row = beat(page, 'Mara hears a hum below the chart room');
    await expect(row).not.toHaveAttribute('data-used', /.*/);
    await row.getByRole('button', { name: 'Add to the guide' }).click();
    const expected = 'My opening.\n- the lamp gutters\n- Mara hears a hum below the chart room';
    await expect(guide(page)).toHaveValue(expected);
    await expect(row).toHaveAttribute('data-used', '');
    await expect(row.getByRole('button', { name: 'Add to the guide' })).toHaveCount(0);
    await page.reload();
    await expect(guide(page)).toHaveValue(expected);
    await expect(beat(page, 'Mara hears a hum below the chart room')).toHaveAttribute('data-used', '');
  });

  test('typing then + keeps the typed text', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'Start.');
    await guide(page).focus();
    await guide(page).press('ControlOrMeta+End');
    await guide(page).pressSequentially(' my own line');
    await beat(page, 'a boat arrives before the storm').getByRole('button', { name: 'Add to the guide' }).click();
    await expect(guide(page)).toHaveValue('Start. my own line\na boat arrives before the storm');
    await page.reload();
    await expect(guide(page)).toHaveValue('Start. my own line\na boat arrives before the storm');
  });

  test('a double click adds the beat once', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'Once.');
    const row = beat(page, 'the village invites him to stay');
    await row.getByRole('button', { name: 'Add to the guide' }).dblclick();
    await expect(row).toHaveAttribute('data-used', '');
    await page.waitForTimeout(600);
    await expect(guide(page)).toHaveValue('Once.\nthe village invites him to stay');
    await expect(panel(page).locator('.error-slot')).toBeHidden();
  });

  test('− takes the line out again; an edited line stays', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'Kept.');
    const row = beat(page, 'a boat arrives before the storm');
    await row.getByRole('button', { name: 'Add to the guide' }).click();
    await expect(guide(page)).toHaveValue('Kept.\na boat arrives before the storm');
    await row.getByRole('button', { name: 'Remove from the guide' }).click();
    await expect(guide(page)).toHaveValue('Kept.');
    await expect(row).not.toHaveAttribute('data-used', /.*/);
    await row.getByRole('button', { name: 'Add to the guide' }).click();
    await expect(guide(page)).toHaveValue('Kept.\na boat arrives before the storm');
    await setGuide(page, 'Kept.\na boat arrives before the storm, late');
    await row.getByRole('button', { name: 'Remove from the guide' }).click();
    await expect(row).not.toHaveAttribute('data-used', /.*/);
    await expect(guide(page)).toHaveValue('Kept.\na boat arrives before the storm, late');
    await page.reload();
    await expect(guide(page)).toHaveValue('Kept.\na boat arrives before the storm, late');
  });

  test('+ all on an empty guide writes the title and every beat', async ({ page }) => {
    await fresh(page);
    await setGuide(page, '');
    const chapter = direction(page, 'The device in the cellar').locator('[data-idea-chapter]', { hasText: 'Under the floor' });
    await chapter.getByRole('button', { name: 'Add every beat to the guide' }).click();
    await expect(guide(page)).toHaveValue("Under the floor\nMara hears a hum below the chart room\nher father's key still fits the hatch");
    await expect(page.locator('#toaster li', { hasText: '2 beats added to the guide' })).toBeVisible();
    await expect(chapter.locator('[data-idea-beat][data-used]')).toHaveCount(2);
    await expect(chapter.getByRole('button', { name: 'Add every beat to the guide' })).toHaveCount(0);
  });

  test('the guide box is read-only while an add is out', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'Held.');
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**?/addIdeaBeat', async (route) => {
      await held;
      await route.continue();
    });
    await beat(page, 'she lies to it about the light').getByRole('button', { name: 'Add to the guide' }).click();
    await expect(guide(page)).toHaveAttribute('readonly', '');
    release();
    await expect(guide(page)).toHaveValue('Held.\nshe lies to it about the light');
    await expect(guide(page)).not.toHaveAttribute('readonly', /.*/);
    await page.unroute('**?/addIdeaBeat');
  });

  test('the focus moves to the beat\'s − after a + from the keyboard, and back to its + after the −', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'Focus.');
    const row = beat(page, 'the village invites him to stay');
    const plus = row.getByRole('button', { name: 'Add to the guide' });
    await expect(plus).toHaveAccessibleDescription('the village invites him to stay');
    await plus.focus();
    await page.keyboard.press('Enter');
    const minus = row.getByRole('button', { name: 'Remove from the guide' });
    await expect(minus).toBeFocused();
    await expect(minus).toHaveAccessibleDescription(/the village invites him to stay/);
    await expect(guide(page)).toHaveValue('Focus.\nthe village invites him to stay');
    await page.keyboard.press('Enter');
    await expect(row.getByRole('button', { name: 'Add to the guide' })).toBeFocused();
    await expect(guide(page)).toHaveValue('Focus.');
  });

  test('+ all from the keyboard leaves the focus on the chapter\'s first −', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'All.');
    const chapter = direction(page, 'The device in the cellar').locator('[data-idea-chapter]', { hasText: 'Under the floor' });
    await chapter.getByRole('button', { name: 'Add every beat to the guide' }).focus();
    await page.keyboard.press('Enter');
    await expect(chapter.getByRole('button', { name: 'Remove from the guide' }).first()).toBeFocused();
  });

  test('Generate and Use in guide wait while an add is out, and the beat stays in the guide', async ({ page }) => {
    await fresh(page);
    await planCard(page);
    await setGuide(page, 'Gated.');
    const generate = page.locator('#generate-btn');
    const use = page.locator('#planned-line').getByRole('button', { name: 'Use in guide' });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**?/addIdeaBeat', async (route) => {
      await held;
      await route.continue();
    });
    await beat(page, 'a boat arrives before the storm').getByRole('button', { name: 'Add to the guide' }).click();
    await expect(generate).toBeDisabled();
    await expect(use).toBeDisabled();
    release();
    await expect(guide(page)).toHaveValue('Gated.\na boat arrives before the storm');
    await expect(generate).toBeEnabled();
    await expect(use).toBeEnabled();
    await page.unroute('**?/addIdeaBeat');
    // Use in guide now posts the guide with the beat in it, so the beat stays
    await use.click();
    await expect(page.locator('#planned-line')).toContainText('in the guide');
    await expect(guide(page)).toHaveValue(/^Gated\.\na boat arrives before the storm\n/);
    await page.reload();
    await expect(guide(page)).toHaveValue(/^Gated\.\na boat arrives before the storm\n/);
  });

  test('a + waits while Use in guide is out, and what Use in guide wrote stays', async ({ page }) => {
    await fresh(page);
    await planCard(page);
    await setGuide(page, 'Used.');
    const plus = beat(page, 'she lies to it about the light').getByRole('button', { name: 'Add to the guide' });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**?/usePlanned', async (route) => {
      await held;
      await route.continue();
    });
    await page.locator('#planned-line').getByRole('button', { name: 'Use in guide' }).click();
    await expect(plus).toBeDisabled();
    await expect(page.locator('#generate-btn')).toBeDisabled();
    release();
    await expect(page.locator('#planned-line')).toContainText('in the guide');
    await expect(plus).toBeEnabled();
    await page.unroute('**?/usePlanned');
    const withCard = await guide(page).inputValue();
    expect(withCard.startsWith('Used.\n')).toBe(true);
    expect(withCard.length).toBeGreaterThan('Used.\n'.length);
    await plus.click();
    // the beat goes on a new last line, in the guide's list style
    const escaped = withCard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(guide(page)).toHaveValue(new RegExp(`^${escaped}\\n(- )?she lies to it about the light$`));
  });

  test('a beat added here shows used on the Plan page with no −', async ({ page }) => {
    await fresh(page);
    await beat(page, "the device answers in her father's voice").getByRole('button', { name: 'Add to the guide' }).click();
    await expect(beat(page, "the device answers in her father's voice")).toHaveAttribute('data-used', '');
    await page.goto(`/stories/${ids.storyId}/plan`);
    await page.waitForLoadState('networkidle');
    const row = page.locator('[data-beat]', { hasText: "the device answers in her father's voice" });
    await expect(row).toHaveAttribute('data-used', '');
    await expect(row.getByRole('button')).toHaveCount(0);
  });

  test('a beat added to a planned card on the Plan page shows used here with no −', async ({ page }) => {
    await fresh(page);
    await page.goto(`/stories/${ids.storyId}/plan`);
    await page.waitForLoadState('networkidle');
    await page.locator('[data-beat]', { hasText: 'Mara refuses to sign' }).getByRole('button', { name: /^Add to / }).click();
    await expect(page.locator('#toaster li', { hasText: /Added (to|as) Chapter \d+/ })).toBeVisible();
    await open(page);
    const row = beat(page, 'Mara refuses to sign');
    await expect(row).toHaveAttribute('data-used', '');
    await expect(row.getByRole('button')).toHaveCount(0);
  });

  test('after Accept the beats stay dimmed and have no −', async ({ page }) => {
    await fresh(page);
    await setGuide(page, 'The last of the light.');
    const row = beat(page, 'Mara finds his charts of the causeway');
    await row.getByRole('button', { name: 'Add to the guide' }).click();
    await expect(row.getByRole('button', { name: 'Remove from the guide' })).toBeVisible();
    await page.getByRole('button', { name: 'Generate' }).click();
    await expect(page.locator('#draft-card')).toBeVisible({ timeout: 25_000 });
    await page.locator('#draft-card').getByRole('button', { name: /Accept as chapter/ }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator('#draft-card')).toHaveCount(0, { timeout: 25_000 });
    await expect(guide(page)).toHaveValue('');
    await expect(row).toHaveAttribute('data-used', '');
    await expect(row.getByRole('button')).toHaveCount(0);
    await page.reload();
    await expect(beat(page, 'Mara finds his charts of the causeway')).toHaveAttribute('data-used', '');
    await expect(beat(page, 'Mara finds his charts of the causeway').getByRole('button')).toHaveCount(0);
  });

  test('ending directions do not show here', async ({ page }) => {
    await open(page);
    await dismissAll(page);
    await page.goto(`/stories/${ids.storyId}/plan`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Lean toward…', { exact: true }).fill('let the light go out');
    await page.getByRole('button', { name: 'How could this end?' }).click();
    await expect(page.locator('[data-ask] h2').first()).toContainText('How could this end?', { timeout: 20_000 });
    await open(page);
    await expect(directions(page)).toHaveCount(0);
    await expect(page.locator('[data-ideas-empty]')).toBeVisible();
  });

  test('a refused add brings its sentence into view at the top of the panel', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 500 });
    await fresh(page);
    const last = directions(page).last();
    const title = (await last.locator('h3').textContent())!.trim();
    // another tab dismisses the direction, so the "+" left on this page is refused
    const other = await context.newPage();
    await open(other);
    await direction(other, title).getByRole('button', { name: 'Dismiss this direction' }).click();
    await expect(direction(other, title)).toHaveCount(0);
    await other.close();
    await last.getByRole('button', { name: 'Add to the guide' }).last().click();
    const slot = panel(page).locator('.error-slot');
    await expect(slot).not.toBeEmpty();
    await expect(slot).toBeInViewport();
    // the refusal re-reads the page too, so the direction dismissed in the other tab goes here as well
    await expect(direction(page, title)).toHaveCount(0);
  });

  test('dismiss removes the direction', async ({ page }) => {
    await fresh(page);
    await direction(page, 'A false kindness').getByRole('button', { name: 'Dismiss this direction' }).click();
    await expect(directions(page)).toHaveCount(2);
    await expect(direction(page, 'A false kindness')).toHaveCount(0);
    await page.reload();
    await expect(directions(page)).toHaveCount(2);
    await expect(direction(page, 'A false kindness')).toHaveCount(0);
  });

  test('an ask refused because notes are running shows its sentence in the panel', async ({ page, request }) => {
    await setEditorModel(request, 'mock-editor-slow');
    try {
      await page.goto(`/stories/${ids.storyId}/notes`);
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: 'Suggest from chapter' }).click();
      await expect(page.locator('[data-run-status="reading"]')).toBeVisible();
      await open(page);
      await ask(page, 'toward the fog');
      const slot = panel(page).locator('.error-slot');
      await expect(slot).toContainText('The editor is still reading for the notes. Wait for it or press Stop.');
      await expect(slot.getByRole('link', { name: 'open the notes' })).toHaveAttribute('href', `/stories/${ids.storyId}/notes`);
      await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}$`));
    } finally {
      await setEditorModel(request, SEEDED_EDITOR.model);
    }
  });
});

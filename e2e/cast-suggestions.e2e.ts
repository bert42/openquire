import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAST_TEXTS, DEFAULT_EDITOR_PROMPT, SEEDED_EDITOR } from './fixtures';

const PORT = 4441;
const BASE = `http://127.0.0.1:${PORT}`;

const block = (page: Page) => page.locator('#cast-suggestions');
const people = (page: Page) => block(page).locator('[data-person-card]');
const chips = (page: Page) => page.locator('[data-block="cast"] .cast-chip');
const cards = (page: Page) => block(page).locator('[data-suggestion-card]');
const card = (page: Page, n: number) => cards(page).nth(n - 1);
const reading = (page: Page) => block(page).locator('[data-run-status="reading"]');
const notice = (page: Page) => block(page).locator('.callout');
const dialog = (page: Page) => page.locator('#confirm-dialog');
const runError = (page: Page) => page.locator('#cast-run .error-slot');
const history = (page: Page) => page.locator('#cast-history');
const layer = (page: Page) => page.locator('#cast-layer');

/** Mara's In this story after the second suggestion: the quote named her filled, the whole passage (placeholder and all) is replaced. */
const MARA_STORY_APPLIED = 'Mara Quill keeps the bell rope dry and rings the bell alone.';

// Applying, skipping and restoring write to the seeded cast story, so this file runs its own server and database.
test.describe('the cast suggestions on the Cast page', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { connectionId: number; notesStoryId: number; castStoryId: number; maraId: number; ivoId: number };
  let dialogs: string[] = [];

  /**
   * Sets the global editor's model (the mock's reply is chosen by it); '' clears it.
   * @param request the API context
   * @param model the model id
   */
  async function setModel(request: APIRequestContext, model: string, contextLength: number = SEEDED_EDITOR.contextLength): Promise<void> {
    const res = await request.post('/settings/editor?/saveEditor', {
      form: {
        connection_id: String(ids.connectionId),
        model,
        temperature: '0.2',
        max_tokens: '8000',
        reasoning_effort: 'medium',
        context_length: String(contextLength),
        prompt: DEFAULT_EDITOR_PROMPT,
      },
      headers: { origin: BASE },
    });
    expect(res.ok()).toBe(true);
  }

  /** Puts both members' four texts back to CAST_TEXTS. */
  async function resetTexts(request: APIRequestContext): Promise<void> {
    for (const [id, t] of [
      [ids.maraId, CAST_TEXTS.mara],
      [ids.ivoId, CAST_TEXTS.ivo],
    ] as const) {
      for (const field of ['personality', 'looks', 'voice'] as const) {
        const res = await request.post(`/api/characters/${id}/autosave`, { form: { field, value: t[field] }, headers: { origin: BASE } });
        expect(res.ok()).toBe(true);
      }
      const res = await request.post(`/api/stories/${ids.castStoryId}/cast/${id}/autosave`, { form: { field: 'layer', value: t.story }, headers: { origin: BASE } });
      expect(res.ok()).toBe(true);
    }
  }

  /**
   * Opens the cast story's Cast page.
   * @param page the page
   * @param member the member to select, else the first
   */
  async function open(page: Page, member?: number): Promise<void> {
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto(`/stories/${ids.castStoryId}/cast${member ? `?member=${member}` : ''}`);
    await page.waitForLoadState('networkidle');
  }

  /** Clicks a start button, confirms a start-over when asked, and waits for the five cards. */
  async function start(page: Page, button: string | RegExp = 'Suggest from chapter 2'): Promise<void> {
    await block(page).getByRole('button', { name: button }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions: it started at once
    }
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(reading(page)).toHaveCount(0);
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-cast-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync(
      'bun',
      ['-e', "import { seed, addCastStory } from './e2e/seed.ts'; const db = process.argv.at(-1); console.log(JSON.stringify({ ...seed(db), ...addCastStory(db) }))", db],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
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
      if (Date.now() > deadline) throw new Error('the cast app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.beforeEach(async ({ request }) => {
    dialogs = [];
    await setModel(request, 'mock-editor');
    await resetTexts(request);
  });

  test.afterEach(() => {
    expect(dialogs).toEqual([]);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('Suggest from chapter 2 reads, survives a reload, and the cards come grouped by character with where each lands', async ({ page, request }) => {
    await setModel(request, 'mock-editor-slow');
    await open(page);
    await expect(block(page).getByRole('heading', { name: 'From the chapters' })).toBeVisible();
    await expect(block(page)).toContainText('The editor has not read the chapters for the cast yet.');
    await expect(block(page).getByRole('button', { name: 'Suggest from chapter 2' })).toHaveAttribute('data-model', '');
    await expect(block(page).getByRole('button', { name: 'Read every chapter' })).toHaveAttribute('data-model', '');
    await block(page).getByRole('button', { name: 'Suggest from chapter 2' }).click();
    await expect(reading(page)).toContainText('the editor is reading…');
    await expect(reading(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await page.reload();
    await expect(reading(page)).toContainText('the editor is reading…');
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(reading(page)).toHaveCount(0);

    // two groups, in reply order; the stranger's suggestion was dropped
    const groups = block(page).locator('[data-cast-group]');
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0).locator('h3')).toHaveText('Mara Quill');
    await expect(groups.nth(1).locator('h3')).toHaveText('Ivo Brand');
    await expect(groups.nth(0).locator('[data-suggestion-card]')).toHaveCount(3);
    await expect(card(page, 1)).toContainText('Looks · every story');
    await expect(card(page, 1)).toContainText('A rope burn across her right palm.');
    await expect(card(page, 1)).toContainText('The bell rope burnt her hand in the gale.');
    await expect(card(page, 1)).toContainText('chapter 2');
    await expect(card(page, 1)).toContainText(/Also changes Mara Quill in: (The Tide Table, The Lighthouse Ledger|The Lighthouse Ledger, The Tide Table)\./);
    await expect(card(page, 2)).toContainText('In this story');
    await expect(card(page, 2)).not.toContainText('Also changes');
    await expect(card(page, 3)).toContainText('Voice · every story');
    await expect(card(page, 4)).toContainText('Voice · every story');
    await expect(card(page, 4)).not.toContainText('Also changes');
    await expect(card(page, 5)).toContainText('Personality · every story');
    // the passage the fifth names is not in his text: it says so and offers only Skip
    await expect(card(page, 5)).not.toHaveAttribute('data-applicable', '');
    await expect(card(page, 5)).toContainText('This passage is no longer in the text, so the change cannot be applied.');
    await expect(card(page, 5).getByRole('button', { name: 'Apply' })).toHaveCount(0);
    await expect(card(page, 5).getByRole('button', { name: 'Skip' })).toBeVisible();
    await expect(block(page)).toContainText('5 pending · 0 applied · 0 skipped');
    // nothing changed until a suggestion is applied; read to the newest chapter, so not behind
    await expect(layer(page)).toHaveValue(CAST_TEXTS.mara.story);
    await expect(block(page).locator('[data-cast-behind]')).toHaveCount(0);
    await expect(block(page).getByRole('link', { name: 'what was sent' })).toHaveAttribute('href', /^\/generations\/\d+\/request$/);
  });

  test('Apply shows in the member\'s field and on the library sheet; Skip folds; Apply all; Restore brings the texts back', async ({ page }) => {
    await open(page);
    await start(page);
    await card(page, 2).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 2)).toHaveAttribute('data-state', 'applied');
    await expect(layer(page)).toHaveValue(MARA_STORY_APPLIED);
    await card(page, 1).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 1)).toHaveAttribute('data-state', 'applied');
    await card(page, 5).getByRole('button', { name: 'Skip' }).click();
    await expect(card(page, 5)).toHaveAttribute('data-state', 'skipped');
    await expect(block(page)).toContainText('2 pending · 2 applied · 1 skipped');

    await block(page).getByRole('button', { name: /Apply all/ }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(block(page)).toContainText('0 pending · 4 applied · 1 skipped');
    await expect(notice(page)).toContainText('Applied 2. Nothing is left pending.');

    await page.goto(`/characters/${ids.maraId}`);
    await expect(page.locator('#character-looks')).toHaveValue('Tall, with grey eyes. A rope burn across her right palm.');
    await expect(page.locator('#character-voice')).toHaveValue('Low and slow, hoarse since the gale.');
    await page.goto(`/characters/${ids.ivoId}`);
    await expect(page.locator('#character-voice')).toHaveValue('Quick.');

    await open(page);
    const entries = history(page).locator('li');
    await expect(entries).toHaveCount(2);
    const maraEntry = entries.filter({ hasText: 'Mara Quill' });
    await expect(maraEntry).toContainText('before suggestions');
    await maraEntry.getByRole('button', { name: 'Restore' }).click();
    await expect(dialog(page)).toContainText("Put Mara Quill's texts back to this version?");
    await expect(dialog(page)).not.toContainText('changed since');
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(layer(page)).toHaveValue(CAST_TEXTS.mara.story);
    await expect(entries).toHaveCount(3);
    await expect(entries.first()).toContainText('before a restore');
    await page.goto(`/characters/${ids.maraId}`);
    await expect(page.locator('#character-looks')).toHaveValue(CAST_TEXTS.mara.looks);
  });

  test('typing in In this story and at once applying a suggestion to it saves the typing first, then applies on it', async ({ page }) => {
    await open(page);
    await start(page);
    const typed = `${CAST_TEXTS.mara.story} She hums to the gulls.`;
    // a slow save: without waiting for it, the apply would land first and the save would then write over it
    await page.route('**/api/stories/*/cast/*/autosave', async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await layer(page).fill(typed);
    // no pause and no wait for the save: the click itself must not race the autosave
    await card(page, 2).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 2)).toHaveAttribute('data-state', 'applied');
    const expected = `${MARA_STORY_APPLIED} She hums to the gulls.`;
    await expect(layer(page)).toHaveValue(expected);
    // a late save would land within the autosave pause: wait past it, then read what the server holds
    await page.waitForTimeout(2500);
    await page.unroute('**/api/stories/*/cast/*/autosave');
    await page.reload();
    await expect(layer(page)).toHaveValue(expected);
  });

  test('a failed save of In this story stops the apply and says so; the button is ready again', async ({ page }) => {
    await open(page);
    await start(page);
    await page.route('**/api/stories/*/cast/*/autosave', (route) => route.fulfill({ status: 500, body: 'down' }));
    const typed = `${CAST_TEXTS.mara.story} She hums to the gulls.`;
    await layer(page).fill(typed);
    await card(page, 2).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 2).locator('.error-slot')).toContainText('In this story could not be saved, so nothing was applied.');
    await expect(card(page, 2)).toHaveAttribute('data-state', 'pending');
    await expect(card(page, 2).getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
    await expect(layer(page)).toHaveValue(typed);
    // Apply all is stopped the same way
    await block(page).getByRole('button', { name: /Apply all/ }).click();
    await expect(page.locator('#cast-cards-refusal')).toContainText('In this story could not be saved, so nothing was applied.');
    await expect(block(page)).toContainText('5 pending · 0 applied');
    await page.unroute('**/api/stories/*/cast/*/autosave');
    // once it saves, the apply goes out on the saved text
    await card(page, 2).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 2)).toHaveAttribute('data-state', 'applied');
    await expect(layer(page)).toHaveValue(`${MARA_STORY_APPLIED} She hums to the gulls.`);
  });

  test('while an apply is out the In this story box takes no typing, so nothing stale is saved over the result', async ({ page }) => {
    await open(page);
    await start(page);
    await page.route(/\?\/applyCast$/, async (route) => {
      await new Promise((r) => setTimeout(r, 1000));
      await route.continue();
    });
    await card(page, 2).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(layer(page)).toHaveAttribute('readonly', '');
    await expect(card(page, 2)).toHaveAttribute('data-state', 'applied');
    await expect(layer(page)).not.toHaveAttribute('readonly', '');
    await expect(layer(page)).toHaveValue(MARA_STORY_APPLIED);
    await page.unroute(/\?\/applyCast$/);
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(layer(page)).toHaveValue(MARA_STORY_APPLIED);
  });

  test('a story longer than the editor context is read in parts instead of being refused', async ({ page, request }) => {
    // a context of 5 holds not even the first chapter: the refusal names what the first chapter alone needs
    // (the editor that finds nothing, so the second part's request is no longer than the first's)
    await setModel(request, 'mock-editor-none', 5);
    await open(page);
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    await expect(runError(page)).toContainText('but the editor model takes 5.');
    const first = Number((await runError(page).textContent())!.match(/about ([\d,]+) tokens/)![1]!.replace(/,/g, ''));
    // room for the first chapter and no more: the two chapters no longer fit one request
    await setModel(request, 'mock-editor-none', first);
    await page.reload();
    const sentLink = block(page).getByRole('link', { name: 'what was sent' });
    const idOf = (href: string | null): number => Number(href?.match(/generations\/(\d+)/)?.[1] ?? 0);
    const before = (await sentLink.count()) > 0 ? idOf(await sentLink.getAttribute('href')) : 0;
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions: it started at once
    }
    // two requests went out after the one shown before: the newest is the second part's
    await expect.poll(async () => ((await sentLink.count()) > 0 ? idOf(await sentLink.getAttribute('href')) : 0), { timeout: 15_000 }).toBeGreaterThan(before + 1);
    await expect(reading(page)).toHaveCount(0);
    await expect(runError(page)).toHaveText('');
    await expect(notice(page)).toContainText('The editor has nothing to change in the cast, and found nobody missing from it.');
    await expect(block(page).locator('[data-cast-nothing-hint]').getByRole('link', { name: 'editor settings' })).toHaveAttribute('href', '/settings/editor');
    await expect(block(page).locator('[data-run-read]')).toHaveText('Read every chapter');
    await sentLink.click();
    await expect(page.locator('body')).toContainText('# Chapters 2 to 2 of the story');
    await expect(page.locator('body')).not.toContainText('## Chapter 1');
  });

  test('starting again over undecided suggestions asks first; Cancel keeps the set, Start again replaces it', async ({ page }) => {
    await open(page);
    await start(page);
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('There are 5 suggestions you have not decided on.');
    await dialog(page).locator('[data-confirm-cancel]').click();
    await expect(cards(page)).toHaveCount(5);
    await expect(reading(page)).toHaveCount(0);
    await expect(runError(page)).toHaveText('');
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(block(page)).toContainText('5 pending · 0 applied · 0 skipped');
  });

  test('a passage a hand edit took away cannot be applied; a restore after a hand edit says those changes go too', async ({ page }) => {
    await open(page);
    await start(page);
    await card(page, 3).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(card(page, 3)).toHaveAttribute('data-state', 'applied');
    await layer(page).fill('She sleeps in the lamp room.');
    await layer(page).blur();
    // the page re-read the cast: the passage the story suggestion quotes is gone
    await expect(card(page, 2)).not.toHaveAttribute('data-applicable', '');
    await expect(card(page, 2)).toContainText('This passage is no longer in the text, so the change cannot be applied.');
    await expect(card(page, 2).getByRole('button', { name: 'Apply' })).toHaveCount(0);
    await expect(layer(page)).toHaveValue('She sleeps in the lamp room.');

    const maraEntry = history(page).locator('li', { hasText: 'Mara Quill' }).first();
    await maraEntry.getByRole('button', { name: 'Restore' }).click();
    await expect(dialog(page)).toContainText("Mara Quill's texts were changed since; those changes are undone too.");
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(layer(page)).toHaveValue(CAST_TEXTS.mara.story);
  });

  test('Stop ends a run and leaves the older suggestions as they were', async ({ page, request }) => {
    await open(page);
    await start(page);
    await setModel(request, 'mock-editor-slow');
    await block(page).getByRole('button', { name: 'Suggest from chapter 2' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(reading(page)).toContainText('the editor is reading…');
    await reading(page).getByRole('button', { name: 'Stop' }).click();
    await expect(reading(page)).toHaveCount(0);
    await expect(notice(page)).toContainText('Stopped before the editor finished.');
    await expect(cards(page)).toHaveCount(5);
    await expect(block(page)).toContainText('5 pending');
  });

  test('a live notes run refuses a cast run with its sentence, and a live cast run refuses a notes run with the cast\'s', async ({ page, request }) => {
    await setModel(request, 'mock-editor-slow');
    await page.goto(`/stories/${ids.castStoryId}/notes`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Build notes from the story' }).click();
    await expect(page.locator('[data-run-status="reading"]')).toBeVisible();
    await open(page);
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions
    }
    await expect(runError(page)).toContainText('The editor is still reading for the notes. Wait for it or press Stop.');
    await expect(runError(page).getByRole('link', { name: 'open the notes' })).toHaveAttribute('href', `/stories/${ids.castStoryId}/notes`);

    // once the notes run is over, a cast run starts and the notes page is refused while it reads
    await expect(async () => {
      const res = await request.get('/api/activity');
      expect(JSON.stringify(await res.json())).not.toContain('"notes"');
    }).toPass({ timeout: 10_000 });
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions
    }
    await expect(reading(page)).toBeVisible();
    await page.goto(`/stories/${ids.castStoryId}/notes`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Build notes from the story' }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided notes suggestions
    }
    await expect(page.locator('#notes-run .error-slot')).toContainText('The editor is still reading for the cast. Wait for it or press Stop.');
    await expect(page.locator('#notes-run .error-slot').getByRole('link', { name: 'open the cast' })).toHaveAttribute('href', `/stories/${ids.castStoryId}/cast`);
    await open(page);
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
  });

  test('with no editor model the buttons are off and the block links to the settings', async ({ page, request }) => {
    await setModel(request, '');
    await open(page);
    await expect(block(page).getByRole('button', { name: 'Suggest from chapter 2' })).toBeDisabled();
    await expect(block(page).getByRole('button', { name: 'Read every chapter' })).toBeDisabled();
    await expect(page.locator('#cast-run').getByRole('link', { name: 'Choose one' })).toHaveAttribute('href', '/settings/editor');
  });

  test('at phone width the block fits without sideways scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await expect(cards(page).first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('the people of the chapters who are not in the cast get a card each: a new one with a drafted sheet, a library one as herself; Add, Skip', async ({ page, request }) => {
    await setModel(request, 'mock-editor-people');
    await open(page);
    await block(page).getByRole('button', { name: 'Read every chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(people(page)).toHaveCount(3, { timeout: 15_000 });
    await expect(reading(page)).toHaveCount(0);
    await expect(block(page).getByRole('heading', { name: 'New people' })).toBeVisible();
    await expect(block(page)).toContainText('3 to decide · 0 decided');
    await expect(cards(page)).toHaveCount(0);
    await expect(block(page).getByRole('button', { name: /^Apply all/ })).toHaveCount(0);

    const [tess, ewan, brine] = [people(page).nth(0), people(page).nth(1), people(page).nth(2)];
    await expect(tess).toContainText('Tess Marrow');
    await expect(tess).toContainText('New character');
    await expect(tess.locator('dt')).toHaveText(['Personality', 'Looks', 'In this story']);
    await expect(tess).toContainText("Red-haired, with a ferryman's shoulders.");
    await expect(tess).toContainText('She argues with Mara on the quay.');
    await expect(tess).toContainText('chapter 1');
    await expect(ewan).toContainText('In your library');
    await expect(ewan.locator('dt')).toHaveText(['In this story']);
    await expect(ewan).not.toContainText('Not his sheet.');
    await expect(brine).toContainText('The chapters say too little for a sheet');

    await tess.getByRole('button', { name: 'Add to cast' }).click();
    await expect(tess).toHaveAttribute('data-state', 'added');
    await expect(chips(page)).toHaveText([/Mara Quill/, /Ivo Brand/, /Tess Marrow/]);
    await expect(tess.getByRole('link', { name: 'open the sheet' })).toHaveAttribute('href', /^\/characters\/\d+$/);
    await tess.getByRole('link', { name: 'show in the cast' }).click();
    await expect(layer(page)).toHaveValue('She wants the bell rope for her ferry.');
    await page.getByRole('link', { name: 'open the sheet' }).first().click();
    await expect(page.getByLabel('Looks')).toHaveValue("Red-haired, with a ferryman's shoulders.");
    await expect(page.getByLabel('Personality')).toHaveValue('Blunt, and fond of a wager.');

    await open(page);
    await people(page).nth(1).getByRole('button', { name: 'Add Ewan Hale from your library' }).click();
    await expect(people(page).nth(1)).toHaveAttribute('data-state', 'added');
    await expect(chips(page)).toHaveText([/Mara Quill/, /Ivo Brand/, /Tess Marrow/, /Ewan Hale/]);
    await people(page).nth(2).getByRole('button', { name: 'Skip' }).click();
    await expect(people(page).nth(2)).toHaveAttribute('data-state', 'skipped');
    await expect(block(page)).toContainText('0 to decide · 3 decided');
    await expect(chips(page)).toHaveCount(4);
  });

  test('an import with "Then build the cast from these chapters" starts the run and lands on the Cast page', async ({ page, request }) => {
    await setModel(request, 'mock-editor-people');
    await page.goto(`/stories/${ids.castStoryId}/import`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Paste text').fill('# Chapter Three · The Wall\n\nOld Brine shouted from the harbour wall until Tess rowed out to him.');
    await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
    const build = page.getByLabel(/Then build the cast from these chapters/);
    await expect(build).toBeChecked();
    // nothing is undecided after the test before this one, so it replaces nothing
    await expect(page.locator('[data-build-cast-replaces]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Import 1 checked chapters' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.castStoryId}/cast`));
    await expect(page.locator('#toaster li', { hasText: 'Imported 1 chapter. The editor is reading them for the cast.' })).toBeVisible();
    // Tess and Ewan are in the cast now, so only the third is proposed; the run read all three chapters
    await expect(people(page)).toHaveCount(1, { timeout: 15_000 });
    await expect(people(page).first()).toContainText('Old Brine');
    await expect(people(page).first()).toHaveAttribute('data-state', 'pending');
    await expect(block(page).locator('[data-run-read]')).toHaveText('Read every chapter');
    await expect(block(page).getByRole('button', { name: 'Suggest from chapter 3' })).toBeVisible();

    // with Old Brine undecided, the next import says what building the cast would replace
    await page.goto(`/stories/${ids.castStoryId}/import`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Paste text').fill('# Chapter Four\n\nNothing happened.');
    await page.locator('[data-block="text"]').getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('[data-build-cast-replaces]')).toHaveText('This replaces the 1 suggestion you have not decided on yet on the Cast page.');
  });
});

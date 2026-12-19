import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDITOR_PROMPT, NOTES_CHAPTER_TITLES, NOTES_SHAPE, SEEDED_EDITOR, openChapters } from './fixtures';

const PORT = 4427;
const BASE = `http://127.0.0.1:${PORT}`;

const notesField = (page: Page) => page.locator('#story-notes');
const cards = (page: Page) => page.locator('[data-suggestion-card]');
const card = (page: Page, n: number) => cards(page).nth(n - 1);
const reading = (page: Page) => page.locator('[data-run-status="reading"]');
const notice = (page: Page) => page.locator('#notes-screen .callout');
const dialog = (page: Page) => page.locator('#confirm-dialog');
const runError = (page: Page) => page.locator('#notes-run .error-slot');
const history = (page: Page) => page.locator('#notes-history');
const offer = (page: Page) => page.locator('#notes-offer');

/** NOTES_SHAPE after Apply all applies the four applicable suggestions; the missing-line one stays pending. */
const APPLIED_ALL =
  'SETTING\n\n- the lighthouse stands at the causeway end\n- the lamp is lit\n- the ledger is kept\n- the causeway is under water at high tide\n\nPEOPLE\n\n- Mara: the keeper of the light\n- the keeper is gone\n\nSOUNDS\n\n- the gulls cry over the water';

// Applying, skipping and restoring write to the seeded notes story, so this file runs its own server and database.
test.describe('the story notes suggestions screen', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; notesStoryId: number; emptyStoryId: number; connectionId: number; reviewStoryId: number; reviewDraftId: number };
  let dialogs: string[] = [];

  /**
   * Sets the global editor's model (the mock's reply is chosen by it); '' clears it.
   * @param request the API context
   * @param model the model id
   */
  async function setModel(request: APIRequestContext, model: string): Promise<void> {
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

  /** Puts the notes story's notes back to the invented caps shape. */
  async function resetNotes(request: APIRequestContext): Promise<void> {
    const res = await request.post(`/api/stories/${ids.notesStoryId}/autosave`, { form: { field: 'notes', value: NOTES_SHAPE }, headers: { origin: BASE } });
    expect(res.ok()).toBe(true);
  }

  /** Opens the notes story's suggestions screen. */
  async function open(page: Page): Promise<void> {
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto(`/stories/${ids.notesStoryId}/notes`);
    await page.waitForLoadState('networkidle');
  }

  /** Clicks a start button, confirms a start-over when asked, and waits for the five cards. */
  async function start(page: Page, button = 'Suggest from chapter'): Promise<void> {
    await page.getByRole('button', { name: button }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions: it started at once
    }
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-notes-'));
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
      if (Date.now() > deadline) throw new Error('the notes app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
    const res = await fetch(`${BASE}/api/stories/${ids.notesStoryId}/autosave`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: BASE },
      body: new URLSearchParams({ field: 'notes', value: NOTES_SHAPE }),
    });
    if (!res.ok) throw new Error(`setting the notes failed: ${res.status}`);
  });

  test.beforeEach(async ({ request }) => {
    dialogs = [];
    await setModel(request, 'mock-editor');
    await resetNotes(request);
  });

  test.afterEach(() => {
    expect(dialogs).toEqual([]);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('Suggest from chapter starts a run, the reading state survives a reload, and the cards come when it ends', async ({ page, request }) => {
    await setModel(request, 'mock-editor-slow');
    await open(page);
    await expect(notesField(page)).toHaveValue(NOTES_SHAPE);
    await page.getByRole('button', { name: 'Suggest from chapter' }).click();
    await expect(reading(page)).toContainText('the editor is reading…');
    await expect(reading(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    // the notes stay editable while the editor reads, and a reload re-attaches
    await page.reload();
    await expect(reading(page)).toContainText('the editor is reading…');
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(reading(page)).toHaveCount(0);
    await expect(cards(page).nth(0)).toHaveAttribute('data-op', 'add');
    await expect(cards(page).nth(0)).toContainText('under SETTING');
    await expect(cards(page).nth(1)).toHaveAttribute('data-op', 'replace');
    await expect(cards(page).nth(2)).toHaveAttribute('data-op', 'remove');
    await expect(cards(page).nth(4)).toContainText('new section SOUNDS');
    // the line the fourth suggestion names is not in the notes
    await expect(cards(page).nth(3)).not.toHaveAttribute('data-applicable', '');
    await expect(cards(page).nth(3)).toContainText('This line is no longer in the notes.');
    // nothing changed until a suggestion is applied
    await expect(notesField(page)).toHaveValue(NOTES_SHAPE);
    await expect(page.locator('#notes-run').getByRole('link', { name: 'what was sent' })).toHaveAttribute('href', /^\/generations\/\d+\/request$/);
  });

  test('a run whose stream cannot be reached stops looking busy and says so; a reload follows it again', async ({ page, request }) => {
    await setModel(request, 'mock-editor-slow');
    await open(page);
    // the connection to the run's stream drops at once, every time: the page re-attaches once, then gives up
    await page.route('**/generations/*/stream', (route) => route.abort());
    await page.getByRole('button', { name: 'Suggest from chapter' }).click();
    try {
      await dialog(page).waitFor({ state: 'visible', timeout: 1500 });
      await dialog(page).locator('[data-confirm-ok]').click();
    } catch {
      // no undecided suggestions: it started at once
    }
    // the editor still reads on the server (3 s), but the page no longer looks busy
    await expect(page.locator('#notes-lost')).toHaveText('Lost the connection to OpenQuire. Reload the page to see the latest text.', { timeout: 2500 });
    await expect(page.locator('#notes-lost')).toHaveAttribute('role', 'alert');
    await expect(reading(page)).toHaveCount(0);
    await page.unroute('**/generations/*/stream');
    await page.reload();
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(page.locator('#notes-lost')).toHaveCount(0);
  });

  test('a line a hand edit took away refuses in place, writes nothing, and shows the new text selectable', async ({ page }) => {
    await open(page);
    await start(page);
    const removed = NOTES_SHAPE.replace('- Mara: the keeper\n', '');
    await notesField(page).fill(removed);
    await notesField(page).blur();
    const replaceCard = card(page, 2);
    // the page re-read the notes: the server says the line is gone
    await expect(replaceCard).not.toHaveAttribute('data-applicable', '');
    await expect(replaceCard).toContainText('This line is no longer in the notes.');
    await replaceCard.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(replaceCard.locator('.error-slot')).toContainText('This line is no longer in the notes.');
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}/notes$`));
    await expect(notesField(page)).toHaveValue(removed);
    await expect(replaceCard.locator('.sc-next')).toHaveText('- Mara: the keeper of the light');
    expect(await notesField(page).inputValue()).not.toContain('keeper of the light');
  });

  test('Edit turns the new line into a field; Apply writes the edited line and marks the card', async ({ page }) => {
    await open(page);
    await start(page);
    const addCard = card(page, 1);
    await addCard.getByRole('button', { name: 'Edit' }).click();
    const field = addCard.locator('textarea[name="text"]');
    await expect(field).toBeVisible();
    await field.fill('- the causeway is under water at night');
    await addCard.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(addCard).toHaveAttribute('data-state', 'applied');
    await expect(notesField(page)).toHaveValue(NOTES_SHAPE.replace('- the ledger is kept\n', '- the ledger is kept\n- the causeway is under water at night\n'));
  });

  test('Skip folds the card as skipped; the count falls', async ({ page }) => {
    await open(page);
    await start(page);
    await card(page, 3).getByRole('button', { name: 'Skip' }).click();
    await expect(card(page, 3)).toHaveAttribute('data-state', 'skipped');
    await expect(page.locator('#notes-screen')).toContainText('1 skipped');
    await expect(page.locator('#notes-screen')).toContainText('4 pending');
  });

  test('starting again over undecided suggestions asks first; Cancel keeps the set, Start again replaces it', async ({ page }) => {
    await open(page);
    await start(page);
    await page.getByRole('button', { name: 'Build notes from the story' }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('There are 5 suggestions you have not decided on.');
    await dialog(page).locator('[data-confirm-cancel]').click();
    await expect(cards(page)).toHaveCount(5);
    await expect(reading(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Build notes from the story' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    await expect(page.locator('#notes-screen')).toContainText('5 pending');
  });

  test('an unreadable reply leaves the older suggestions pending; a run with nothing to change says so', async ({ page, request }) => {
    await open(page);
    await start(page);
    await setModel(request, 'mock-editor-garbage');
    await page.getByRole('button', { name: 'Suggest from chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(notice(page)).toContainText("The editor's reply could not be read. Check again, or look at the raw reply.");
    await expect(page.getByText('The raw reply', { exact: true })).toBeVisible();
    await expect(cards(page)).toHaveCount(5);
    await expect(page.locator('#notes-screen')).toContainText('5 pending');

    await setModel(request, 'mock-editor-none');
    await page.getByRole('button', { name: 'Suggest from chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(notice(page)).toContainText('The editor has nothing to change in the notes.');
    await expect(cards(page)).toHaveCount(0);
    await expect(page.locator('#notes-reasoning summary')).toHaveText('How the editor read it');
  });

  test('Apply changes the notes once, the card collapses to ✓ applied, and a reload shows the history', async ({ page }) => {
    await open(page);
    await start(page);
    const replaceCard = card(page, 2);
    await replaceCard.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(replaceCard).toHaveAttribute('data-state', 'applied');
    await expect(notesField(page)).toHaveValue(NOTES_SHAPE.replace('- Mara: the keeper\n', '- Mara: the keeper of the light\n'));
    await page.reload();
    await expect(cards(page).nth(1)).toHaveAttribute('data-state', 'applied');
    await expect(cards(page).nth(1).locator('summary')).toContainText('applied');
    await expect(page.locator('#notes-screen')).toContainText('1 applied');
    await expect(history(page)).toContainText('before suggestions');
    await expect(history(page).getByRole('button', { name: 'Restore notes from before these suggestions' })).toBeVisible();
    // the same suggestion cannot be applied twice: it has no Apply once applied
    await expect(cards(page).nth(1).getByRole('button', { name: 'Apply' })).toHaveCount(0);
  });

  test('Apply all writes every applicable suggestion, leaves the missing-line one pending, and Restore can be undone', async ({ page }) => {
    await open(page);
    await start(page);
    await page.getByRole('button', { name: /Apply all/ }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('Apply all 4 suggestions to the story notes?');
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(notesField(page)).toHaveValue(APPLIED_ALL);
    await expect(page.locator('#notes-screen')).toContainText('1 pending');
    await expect(page.locator('#notes-screen')).toContainText('4 applied');

    await history(page).getByRole('button', { name: 'Restore notes from before these suggestions' }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(notesField(page)).toHaveValue(NOTES_SHAPE);
    // the restore kept the applied notes in a snapshot of its own; restoring it brings them back
    const row = history(page).locator('.snapshots li', { hasText: 'before a restore' }).first();
    await row.getByRole('button', { name: 'Restore' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(notesField(page)).toHaveValue(APPLIED_ALL);
  });

  test('Stop ends a run and leaves the older suggestions as they were', async ({ page, request }) => {
    await open(page);
    await start(page);
    await setModel(request, 'mock-editor-slow');
    await page.getByRole('button', { name: 'Suggest from chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(reading(page)).toContainText('the editor is reading…');
    await reading(page).getByRole('button', { name: 'Stop' }).click();
    await expect(reading(page)).toHaveCount(0);
    await expect(notice(page)).toContainText('Stopped before the editor finished.');
    await expect(cards(page)).toHaveCount(5);
    await expect(page.locator('#notes-screen')).toContainText('5 pending');
  });

  test('with no editor model the buttons are off and the panel links to the settings', async ({ page, request }) => {
    await setModel(request, '');
    await open(page);
    await expect(page.getByRole('button', { name: 'Suggest from chapter' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Build notes from the story' })).toBeDisabled();
    await expect(page.locator('#notes-run').getByRole('link', { name: 'Choose one' })).toHaveAttribute('href', '/settings/editor');
    // started from the workbench notes block, the refusal lands on the suggestions screen and shows there
    await page.goto(`/stories/${ids.notesStoryId}`);
    await page.waitForLoadState('networkidle');
    await page.locator('#context-strip').getByRole('button', { name: 'SETTING', exact: true }).click();
    await page.locator('.notes-actions').getByRole('button', { name: 'Build notes from the story' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}/notes$`));
    await expect(runError(page)).toContainText('Set a connection and model for the editor first');
  });

  test('a story with no chapters says so and cannot start a run', async ({ page }) => {
    await page.goto(`/stories/${ids.emptyStoryId}/notes`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#notes-run')).toContainText('No chapters yet; import or write one first.');
    await expect(page.getByRole('button', { name: 'Suggest from chapter' })).toHaveCount(0);
  });

  test('the chapter page and the notes block start a run and land on the suggestions screen', async ({ page }) => {
    await page.goto(`/stories/${ids.notesStoryId}`);
    await page.waitForLoadState('networkidle');
    await openChapters(page);
    await page.locator('#storyline').getByRole('link', { name: new RegExp(NOTES_CHAPTER_TITLES[0]!) }).click();
    await page.getByRole('button', { name: 'Suggest notes updates' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}/notes$`));
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
    // the notes block's summary link carries the count and opens the same screen
    await page.goto(`/stories/${ids.notesStoryId}`);
    const suggestions = page.locator('.notes-suggestions');
    await expect(suggestions).toHaveText('5 suggestions');
    await suggestions.click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}/notes$`));
    await expect(cards(page)).toHaveCount(5);
  });

  test('after Accept the story offers the new chapter; after Save to chapter the chapter page offers it', async ({ page, request }) => {
    // Accept from the review screen: the story page carries the offer for the new chapter
    await page.goto(`/review/${ids.reviewDraftId}`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Accept chapter' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.reviewStoryId}\\?offer=\\d+$`));
    await expect(offer(page)).toContainText('Suggest story-notes updates from Chapter 4?');
    await offer(page).getByRole('button', { name: 'Not now' }).click();
    await expect(page).not.toHaveURL(/offer=/);
    await expect(offer(page)).toHaveCount(0);
    await expect(reading(page)).toHaveCount(0);

    // Accept from the workbench: Generate a draft, Accept it, and the offer names the new chapter
    await page.goto(`/stories/${ids.notesStoryId}`);
    await page.locator('#guide').fill('Write the next chapter of the tide table.');
    await page.locator('#generate-btn').click();
    await expect(page.locator('#generate-btn')).toHaveText('Generate', { timeout: 20_000 });
    await page.locator('#draft-card').getByRole('button', { name: /Accept as chapter/ }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}\\?offer=\\d+$`));
    await expect(offer(page)).toContainText('Suggest story-notes updates from Chapter 3?');
    await offer(page).getByRole('button', { name: 'Not now' }).click();
    await expect(page).not.toHaveURL(/offer=/);

    // Save to chapter from a rework: the chapter page carries the offer
    await page.goto(`/stories/${ids.notesStoryId}`);
    await page.waitForLoadState('networkidle');
    await openChapters(page);
    await page.locator('#storyline').getByRole('link', { name: new RegExp(NOTES_CHAPTER_TITLES[0]!) }).click();
    await page.getByRole('button', { name: 'Rework' }).click();
    await expect(page).toHaveURL(/\/review\/\d+$/);
    await page.getByRole('button', { name: 'Save to chapter' }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/\\d+\\?offer=\\d+$`));
    await expect(offer(page)).toContainText('Suggest story-notes updates from Chapter 1?');
    await offer(page).getByRole('button', { name: 'Suggest' }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.notesStoryId}/notes$`));
    await expect(cards(page)).toHaveCount(5, { timeout: 15_000 });
  });

  test('an offer naming another story\'s chapter shows nothing', async ({ page }) => {
    await page.goto(`/stories/${ids.notesStoryId}?offer=1`);
    await page.waitForLoadState('networkidle');
    await expect(offer(page)).toHaveCount(0);
  });
});

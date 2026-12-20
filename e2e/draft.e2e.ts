import { expect, test, type Browser, type Page } from '@playwright/test';
import { openChapters } from './fixtures';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4415;
const BASE = `http://127.0.0.1:${PORT}`;
/** The mock's slow reply: this much, then 12 s of silence, then the rest. */
const PART_ONE = 'Chapter text part one. ';
const BUSY_TEXT = 'The co-author is still writing. Wait for it or press Stop.';
const ACCEPTED_TEXT = 'This chapter was already accepted; reload the page';
/** The description of every control that calls the model. */
const MODEL_CALL_TEXT = 'Calls the model: uses your credits and takes a moment.';

const guide = (page: Page) => page.locator('#guide');
const generateButton = (page: Page) => page.locator('#generate-btn');
const stopButton = (page: Page) => page.locator('[data-block="guide"]').getByRole('button', { name: /Stop/ });
const card = (page: Page) => page.locator('#draft-card');
const streamed = (page: Page) => page.locator('#draft-card[data-streaming] .draft-prose');
const prose = (page: Page) => page.locator('#draft-card[data-draft] .draft-prose');
const guideError = (page: Page) => page.locator('[data-block="guide"] .error-slot');
const draftError = (page: Page) => page.locator('#draft-block .error-slot');
const versionBadge = (page: Page) => card(page).locator('[data-version]');
const editBox = (page: Page) => card(page).locator('textarea');
const editButton = (page: Page) => card(page).getByRole('button', { name: /^(Edit|Done)$/ });
const regenerate = (page: Page) => card(page).getByRole('button', { name: /Regenerate/ });
const accept = (page: Page) => card(page).getByRole('button', { name: /Accept as chapter/ });
const meterValue = async (page: Page) => Number(/≈(\d+)/.exec((await page.locator('[data-meter]').textContent()) ?? '')![1]);

// Every Generate and Accept writes (drafts, chapters, a fresh thread), so this file runs its own server on a scratch
// database seeded like the shared one.
test.describe('the guide and draft block', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; emptyStoryId: number };
  /** The context meter before this file wrote anything: three chapters, no draft. */
  let meterAtStart = 0;

  /**
   * Opens the seeded story and waits until the page is live.
   * @param page the page
   * @param storyId the story (the full one by default)
   */
  async function open(page: Page, storyId = ids.storyId): Promise<void> {
    await page.goto(`/stories/${storyId}`);
    await page.waitForLoadState('networkidle');
  }

  /**
   * A second tab on the story, as a stale browser tab would be.
   * @param browser the browser
   */
  async function otherTab(browser: Browser): Promise<Page> {
    const page = await browser.newPage({ baseURL: BASE });
    await open(page);
    return page;
  }

  /**
   * Types a guide and generates.
   * @param page the page
   * @param text the guide
   */
  async function generate(page: Page, text: string): Promise<void> {
    await guide(page).fill(text);
    await generateButton(page).click();
  }

  /** Waits until the draft has finished: Generate is free again and the stored draft shows. */
  async function settled(page: Page): Promise<void> {
    await expect(generateButton(page)).toHaveText('Generate', { timeout: 20_000 });
    await expect(card(page)).toHaveAttribute('data-draft', /\d+/);
  }

  /**
   * Counts the generation streams the page opens from now on.
   * @param page the page
   * @returns a function reading the count
   */
  function countStreams(page: Page): () => number {
    let n = 0;
    page.on('request', (r) => {
      if (/\/generations\/\d+\/stream$/.test(new URL(r.url()).pathname)) n++;
    });
    return () => n;
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-draft-'));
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
      if (Date.now() > deadline) throw new Error('the draft app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a refused Generate shows under the guide, with the link to the story\'s writer settings, which opens them', async ({ page }) => {
    await open(page, ids.emptyStoryId);
    await expect(page.locator('#draft-block')).toContainText('Write a guide, then Generate');
    await generate(page, 'Open the shelf.');
    await expect(guideError(page)).toContainText('Set a connection and model for the writer first');
    await expect(draftError(page)).toBeHidden();
    await expect(generateButton(page)).toHaveText('Generate');
    await expect(guide(page)).toHaveValue('Open the shelf.');
    // the empty story has its own writer settings (with no model), so the link goes to them
    await guideError(page).getByRole('link', { name: "open this story's writer settings" }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.emptyStoryId}/writer$`));
    await expect(page.getByRole('switch', { name: 'This story uses its own writer settings' })).toBeChecked();
    await expect(page.locator('#story-writer').getByLabel('Model', { exact: true })).toHaveValue('');
  });

  test('Generate streams into a new draft v1, which ends rendered with its model and the guide used', async ({ page }) => {
    await open(page);
    await expect(page.locator('#draft-block')).toContainText('Write a guide, then Generate');
    meterAtStart = await meterValue(page);
    await generate(page, 'Mara finds the keeper.');
    await expect(prose(page).locator('h1')).toHaveText('Chapter Four · Mock', { timeout: 20_000 });
    await expect(prose(page).locator('p')).toHaveText('Generated body.');
    await expect(versionBadge(page)).toHaveText('v1 of 1');
    await expect(card(page)).toContainText('mock-large');
    await expect(card(page).locator('details.guide-used pre')).toHaveText('Mara finds the keeper.');
    await expect(card(page)).not.toContainText('guide changed since this version');
    await expect(generateButton(page)).toHaveText('Generate');
    await expect(stopButton(page)).toHaveCount(0);
    await page.reload();
    await expect(prose(page).locator('h1')).toHaveText('Chapter Four · Mock');
    await expect(guide(page)).toHaveValue('Mara finds the keeper.');
  });

  test('what was sent for the draft opens in the card and shows the chapters as assistant messages and the filled template', async ({ page }) => {
    await open(page);
    await card(page).getByRole('link', { name: 'what was sent' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    const sent = card(page).locator('.sent-view');
    const assistant = sent.locator('[data-role="assistant"] pre.sent-pre');
    await expect(assistant).toHaveCount(3);
    await expect(assistant.nth(0)).toContainText('# Chapter One · Low Tide');
    await expect(assistant.nth(2)).toContainText('# Chapter Three · High Water');
    const last = sent.locator('[data-role]').last();
    await expect(last).toHaveAttribute('data-role', 'user');
    expect(await last.locator('pre.sent-pre').textContent()).toBe(
      'Write Chapter 4 of the story, following the guide below. Begin with a heading in the form "# <title>": the title only, without a chapter number.\n\nGUIDE:\nMara finds the keeper.',
    );
  });

  test('Regenerate makes v2; ‹ and › step between the versions', async ({ page }) => {
    await open(page);
    await regenerate(page).click();
    await expect(versionBadge(page)).toHaveText('v2 of 2', { timeout: 20_000 });
    await settled(page);
    await expect(prose(page).locator('h1')).toHaveText('Chapter Four · Mock');
    await card(page).getByRole('button', { name: 'Previous version' }).click();
    await expect(versionBadge(page)).toHaveText('v1 of 2');
    await expect(card(page).getByRole('button', { name: 'Previous version' })).toBeDisabled();
    await card(page).getByRole('button', { name: 'Next version' }).click();
    await expect(versionBadge(page)).toHaveText('v2 of 2');
    await expect(card(page).getByRole('button', { name: 'Next version' })).toBeDisabled();
    await page.reload();
    await expect(versionBadge(page)).toHaveText('v2 of 2');
  });

  test('a guide edited and generated within 100 ms is the guide sent; ⌘/Ctrl+Enter in the guide generates', async ({ page }) => {
    await open(page);
    await guide(page).fill('Typed fast, sent at once.');
    const typedAt = Date.now();
    await generateButton(page).click();
    expect(Date.now() - typedAt).toBeLessThan(100);
    await expect(versionBadge(page)).toHaveText('v3 of 3', { timeout: 20_000 });
    await settled(page);
    await expect(card(page).locator('details.guide-used pre')).toHaveText('Typed fast, sent at once.');
    await card(page).getByRole('link', { name: 'what was sent' }).click();
    await expect(card(page).locator('.sent-view [data-role]').last().locator('pre.sent-pre')).toHaveText(/GUIDE:\nTyped fast, sent at once\.$/);
    await guide(page).fill('By keyboard.');
    await guide(page).press('ControlOrMeta+Enter');
    await expect(versionBadge(page)).toHaveText('v4 of 4', { timeout: 20_000 });
    await settled(page);
    await expect(card(page).locator('details.guide-used pre')).toHaveText('By keyboard.');
    // the guide changes after this version: the card says so once the change is saved
    await guide(page).fill('A different plan.');
    await expect(card(page)).toContainText('guide changed since this version', { timeout: 5000 });
  });

  test('Edit, type, Done shows the edited text and the badge; Revert restores the generated text', async ({ page }) => {
    await open(page);
    await expect(card(page).getByText('edited', { exact: true })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: 'Revert to generated' })).toHaveCount(0);
    await editButton(page).click();
    await expect(editButton(page)).toHaveText('Done');
    await expect(prose(page)).toBeHidden();
    await expect(editBox(page)).toHaveValue('# Chapter Four · Mock\n\nGenerated body.');
    await editBox(page).fill('# Chapter Four · Mine\n\nMy own words.');
    await editButton(page).click();
    await expect(editButton(page)).toHaveText('Edit');
    await expect(editBox(page)).toHaveCount(0);
    await expect(prose(page).locator('h1')).toHaveText('Chapter Four · Mine');
    await expect(prose(page).locator('p')).toHaveText('My own words.');
    await expect(card(page).getByText('edited', { exact: true })).toBeVisible();
    await page.reload();
    await expect(prose(page).locator('p')).toHaveText('My own words.');
    await card(page).getByRole('button', { name: 'Revert to generated' }).click();
    await expect(prose(page).locator('p')).toHaveText('Generated body.');
    await expect(card(page).getByText('edited', { exact: true })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: 'Revert to generated' })).toHaveCount(0);
  });

  test('Revert while the edit box holds unsaved typing keeps the generated text', async ({ page }) => {
    await open(page);
    await editButton(page).click();
    await editBox(page).fill('# Chapter Four · Mine\n\nSaved by Done.');
    await editButton(page).click();
    await expect(prose(page).locator('p')).toHaveText('Saved by Done.');
    await editButton(page).click();
    await editBox(page).fill('# Chapter Four · Mine\n\nTyped, then reverted.');
    // a click that leaves the focus in the box (no blur save first): the typing is still only in the box
    await card(page).getByRole('button', { name: 'Revert to generated' }).dispatchEvent('click');
    await expect(prose(page).locator('p')).toHaveText('Generated body.');
    // past the autosave pause: nothing writes the typing back
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(prose(page).locator('p')).toHaveText('Generated body.');
    await expect(card(page).getByText('edited', { exact: true })).toHaveCount(0);
  });

  test('a failed Generate shows the provider message in the draft and flashes Generate red', async ({ page }) => {
    await open(page);
    await generate(page, 'FAIL on purpose');
    await expect(generateButton(page)).toHaveAttribute('data-state', 'fail', { timeout: 20_000 });
    await expect(card(page).locator('.error')).toContainText('mock exploded');
    await expect(guideError(page)).toBeHidden();
    await expect(generateButton(page)).toHaveText('Generate');
  });

  test('while a draft is written: a stale tab is refused Regenerate under the draft and edits with the busy text; reload re-attaches once', async ({ page, browser }) => {
    test.setTimeout(60_000);
    const stale = await otherTab(browser);
    await editButton(stale).click();
    await open(page);
    await generate(page, 'SLOW and steady');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await expect(card(page).getByRole('button', { name: /Regenerate/ })).toHaveCount(0);

    // the stale tab still shows the finished draft: editing it is refused on the field, Regenerate under the draft
    await editBox(stale).fill('Edited while it writes.');
    await expect(stale.locator('#draft-card .field-error')).toHaveText(BUSY_TEXT, { timeout: 5000 });
    // Done with the save refused keeps the edit box open, with the text and the reason
    await editButton(stale).click();
    await expect(editButton(stale)).toHaveText('Done');
    await expect(editBox(stale)).toHaveValue('Edited while it writes.');
    await expect(stale.locator('#draft-card .field-error')).toHaveText(BUSY_TEXT);
    await regenerate(stale).click();
    await expect(draftError(stale)).toHaveText(BUSY_TEXT);
    await expect(guideError(stale)).toBeHidden();
    await stale.close();

    const streams = countStreams(page);
    await page.reload();
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await page.waitForTimeout(1000);
    expect(await streamed(page).textContent()).toBe(PART_ONE);
    await expect(generateButton(page)).toHaveText('Generating…');
    await expect(generateButton(page)).toHaveAttribute('aria-busy', 'true');
    await expect(stopButton(page)).toBeVisible();
    await expect(prose(page)).toHaveText('Chapter text part one. Part two.', { timeout: 20_000 });
    expect(streams()).toBe(1);
    await expect(generateButton(page)).toHaveText('Generate');
    await expect(stopButton(page)).toHaveCount(0);
  });

  test('Stop keeps the partial text and frees Generate', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page);
    await generate(page, 'SLOW, then stopped');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await stopButton(page).click();
    await expect(prose(page)).toHaveText('Chapter text part one.', { timeout: 5000 });
    await expect(card(page)).toContainText('Stopped before the draft finished.');
    await expect(generateButton(page)).toHaveText('Generate');
    await expect(generateButton(page)).toBeEnabled();
    await expect(stopButton(page)).toHaveCount(0);
  });

  test('a refused Revert keeps the typing in the edit box: Done still tries to save it and stays open with the reason', async ({ page, browser }) => {
    test.setTimeout(60_000);
    await open(page);
    await editButton(page).click();
    await editBox(page).fill('# Chapter Four · Mine\n\nA hand edit, saved.');
    await editButton(page).click();
    await expect(card(page).getByText('edited', { exact: true })).toBeVisible();
    const stale = await otherTab(browser);
    await editButton(stale).click();
    await generate(page, 'SLOW, while a stale tab reverts');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);

    // typed, then Revert at once (focus stays in the box): the revert is refused while the draft is written
    await editBox(stale).fill('Typed before a refused revert.');
    await card(stale).getByRole('button', { name: 'Revert to generated' }).dispatchEvent('click');
    await expect(draftError(stale)).toHaveText(BUSY_TEXT);
    await expect(editBox(stale)).toHaveValue('Typed before a refused revert.');
    // the typing is still to be saved: Done tries, is refused too, and keeps the box open with the reason
    await editButton(stale).click();
    await expect(stale.locator('#draft-card .field-error')).toHaveText(BUSY_TEXT, { timeout: 5000 });
    await expect(editButton(stale)).toHaveText('Done');
    await expect(editBox(stale)).toHaveValue('Typed before a refused revert.');
    await stale.close();
    await expect(prose(page)).toHaveText('Chapter text part one. Part two.', { timeout: 20_000 });
  });

  /**
   * Asks a slow brainstorm question and, while its answer streams, types into the draft's edit box: the save is refused
   * as busy. Returns once the answer has finished, with the edit box still open and red.
   * @param page the page
   * @param text the edit
   */
  async function editRefusedWhileAnswering(page: Page, text: string): Promise<void> {
    await open(page);
    await page.locator('#brainstorm-question').fill('SLOW, while the draft is edited');
    await page.locator('#ask-btn').click();
    await expect.poll(() => page.locator('#brainstorm-answer[data-streaming] .answer-text').textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await editButton(page).click();
    await editBox(page).fill(text);
    await expect(page.locator('#draft-card .field-error')).toHaveText(BUSY_TEXT, { timeout: 5000 });
    await expect(page.locator('#brainstorm-answer[data-answer] .answer-text')).toHaveText('Chapter text part one. Part two.', { timeout: 20_000 });
    await expect(editButton(page)).toHaveText('Done');
  }

  test('an edit refused as busy is saved by Done once the answer has finished', async ({ page }) => {
    test.setTimeout(60_000);
    const text = '# Chapter Four · Busy\n\nEdited while the co-author answered.';
    await editRefusedWhileAnswering(page, text);
    // nothing typed since the refusal: Done itself saves it now, and closes
    await editButton(page).click();
    await expect(editButton(page)).toHaveText('Edit');
    await expect(prose(page)).toContainText('Edited while the co-author answered.');
    await page.reload();
    await expect(prose(page)).toContainText('Edited while the co-author answered.');
  });

  test('an edit refused as busy is still stored when the page is left in-app after the answer has finished', async ({ page }) => {
    test.setTimeout(60_000);
    const text = '# Chapter Four · Left\n\nEdited, refused, then left for a chapter.';
    await editRefusedWhileAnswering(page, text);
    await openChapters(page);
    await page.locator('#storyline .chapter-list > li a').first().click();
    await expect(page).toHaveURL(/\/chapters\/\d+$/);
    await expect.poll(async () => {
      await open(page);
      return prose(page).textContent();
    }, { timeout: 10_000 }).toContain('Edited, refused, then left for a chapter.');
  });

  test('text typed in the edit box and accepted at once is the chapter; the page moves on to the next chapter', async ({ page, browser }) => {
    await open(page);
    await generate(page, 'Bring Mara home.');
    await settled(page);
    const stale = await otherTab(browser);
    // the editor has not read it: a quiet line says so, the door to the editor is Editor check, and Accept says it first
    await expect(card(page).locator('[data-unchecked]')).toHaveText('The editor has not read this draft yet.');
    await expect(card(page).getByRole('button', { name: 'Editor check', exact: true })).toHaveAttribute('data-model', '');
    await editButton(page).click();
    await editBox(page).fill('# Chapter Four · Home\n\nTyped right before Accept.');
    await accept(page).click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toContainText('The editor has not read this draft. Accept this draft as the next chapter? This closes the current brainstorm thread.');
    await dialog.locator('[data-confirm-ok]').click();

    await expect(page.locator('#toaster li', { hasText: 'Chapter 4 accepted' })).toBeVisible();
    await openChapters(page);
    const rows = page.locator('#storyline .chapter-list > li');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(3)).toHaveAttribute('aria-current', 'true');
    await expect(rows.nth(3)).toContainText('Chapter Four · Home');
    await expect(page.locator('#brainstorm-question')).toHaveValue('');
    await expect(guide(page)).toHaveValue('');
    await expect(page.locator('#draft-block')).toContainText('Write a guide, then Generate');
    await expect(page.locator('[data-block="guide"]')).toContainText('Guide · chapter 5');
    // four chapters now, against three before this file began (the draft the meter counted since is gone with its thread)
    await expect.poll(() => meterValue(page)).toBeGreaterThan(meterAtStart);

    // a stale tab still on the accepted thread is told to reload
    await generate(stale, 'One more?');
    await expect(guideError(stale)).toHaveText(ACCEPTED_TEXT);
    await stale.close();

    await rows.nth(3).locator('a').click();
    await expect(page.locator('main')).toContainText('Typed right before Accept.');
  });

  test('Generate and Ask carry the model mark and its description; Save and test carries none', async ({ page }) => {
    await open(page);
    for (const button of [generateButton(page), page.locator('#ask-btn')]) {
      await expect(button).toHaveAttribute('data-model', '');
      await expect(button.locator('svg.lucide-sparkles')).toHaveCount(1);
      await expect(button).toHaveAccessibleDescription(MODEL_CALL_TEXT);
      await expect(button).toHaveAttribute('title', MODEL_CALL_TEXT);
    }
    await expect(generateButton(page)).toHaveAccessibleName('Generate');
    await page.goto('/settings/connections');
    await page.waitForLoadState('networkidle');
    await page.locator('#add-connection').getByRole('radio', { name: 'Other' }).click();
    const save = page.locator('#add-connection').getByRole('button', { name: 'Save and test' });
    await expect(save).toHaveCount(1);
    await expect(save).not.toHaveAttribute('data-model');
    await expect(save.locator('svg.lucide-sparkles')).toHaveCount(0);
    await expect(save).toHaveAccessibleDescription('');
  });

  test('the top bar shows the slow draft as writing…, linked to the Workspace, also from Settings, then idle again', async ({ page }) => {
    test.setTimeout(60_000);
    const activity = page.locator('header [data-model-activity]');
    await open(page);
    await expect(activity).toHaveText('model idle');
    await generate(page, 'SLOW, for the activity in the top bar');
    await expect(activity.getByRole('link', { name: 'writing…' })).toHaveAttribute('href', `/stories/${ids.storyId}`, { timeout: 10_000 });
    await expect(activity).toHaveAttribute('role', 'status');
    await page.goto('/settings/connections');
    await expect(activity.getByRole('link', { name: 'writing…' })).toHaveAttribute('href', `/stories/${ids.storyId}`);
    await expect(activity).toHaveText('model idle', { timeout: 25_000 });
    await expect(activity.getByRole('link')).toHaveCount(0);
  });
});

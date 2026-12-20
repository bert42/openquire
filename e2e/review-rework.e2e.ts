import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EDITOR_FINDINGS, REVIEW_DRAFT, REVIEW_DRAFT_PARAGRAPHS } from './fixtures';

const PORT = 4423;
const BASE = `http://127.0.0.1:${PORT}`;

/** The review story's first chapter as this file seeds it: its heading, then the review draft's paragraphs. */
const CHAPTER_ONE = `# Chapter One · The Green Light\n\n${REVIEW_DRAFT}`;
const ORIGINAL_ONE = 'Ewan saw the green light from the cliff path and knew the smugglers were back.';
const PATCH = EDITOR_FINDINGS[0]!.patch!;
const ACCEPT_TEXT = 'Accept this draft as the next chapter? 4 finding(s) are still open. This closes the current brainstorm thread.';
const DISCARD_TEXT = 'Discard this rework? Its changes and history are deleted; the chapter stays as it is.';
const CHANGED_TEXT = 'The chapter was changed since this rework started. Save anyway and replace it?';

const bar = (page: Page) => page.locator('#review-bar');
const barButton = (page: Page, name: string) => bar(page).getByRole('button', { name, exact: true });
const checkButton = (page: Page) => page.locator('#check-btn');
const pill = (page: Page) => page.locator('#review-bar [data-status]');
const cards = (page: Page) => page.locator('[data-finding-card]');
const card = (page: Page, title: string) => cards(page).filter({ hasText: title });
const dialog = (page: Page) => page.locator('#confirm-dialog');
const toastOf = (page: Page, text: string) => page.locator('#toaster li', { hasText: text });
const storylineRow = (page: Page, chapterId: number) => page.locator(`#storyline li[data-chapter="${chapterId}"]`);
const callout = (page: Page) => page.locator('#rework-callout');
const chapterText = (page: Page) => page.locator('.chapter-text');

// Accepting, reworking and saving change the review story, so this file runs its own server on a scratch database
// seeded like the shared one, with the review story's first chapter holding the text the mock editor's findings point at.
/**
 * Starts recording every data-state the element takes (an ActionButton's busy, ok and fail flashes).
 * @param page the page
 * @param selector the element
 */
async function watchStates(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    const seen: string[] = [];
    (window as unknown as { __states: string[] }).__states = seen;
    new MutationObserver(() => seen.push(el.getAttribute('data-state') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-state'] });
  }, selector);
}

/** The data-states recorded since watchStates. */
const seenStates = (page: Page) => page.evaluate(() => (window as unknown as { __states: string[] }).__states);

test.describe('accept from review; rework on the chapter page', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { reviewStoryId: number; reviewDraftId: number; chapterOneId: number; chapterTwoId: number };
  /** The review URL of the first rework of chapter one (saved in the third test). */
  let firstRework = '';
  /** Messages of any native dialog the page opened (none may). */
  let dialogs: string[] = [];

  /**
   * Opens a page, failing the test on any native dialog.
   * @param page the page
   * @param url where to go
   */
  async function open(page: Page, url: string): Promise<void> {
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto(url);
    await page.waitForLoadState('networkidle');
  }

  /**
   * Answers the confirm dialog with OK after checking its question.
   * @param page the page
   * @param text the question it must ask
   */
  async function confirmWith(page: Page, text: string): Promise<void> {
    await expect(dialog(page)).toContainText(text);
    await dialog(page).locator('[data-confirm-ok]').click();
  }

  /** Presses Check (again) and waits until the editor has finished reading. */
  async function check(page: Page): Promise<void> {
    await checkButton(page).click();
    await expect(checkButton(page)).toHaveText(/Check again/, { timeout: 15_000 });
    await expect(pill(page)).not.toContainText('reading');
  }

  /**
   * Opens a rework of a chapter from its chapter page and waits for its review screen.
   * @param page the page
   * @param chapterId the chapter
   * @returns the review URL
   */
  async function rework(page: Page, chapterId: number): Promise<string> {
    await open(page, `/chapters/${chapterId}`);
    await page.getByRole('button', { name: 'Rework', exact: true }).click();
    await page.waitForURL(/\/review\/\d+$/);
    await expect(bar(page).locator('h1')).toHaveText(/^Reworking Chapter \d+$/);
    return new URL(page.url()).pathname;
  }

  /** How many revisions the chapter has (its revisions page). */
  async function revisionCount(page: Page, chapterId: number): Promise<number> {
    await open(page, `/chapters/${chapterId}/revisions`);
    return page.locator('.timeline > li').count();
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-rework-'));
    const db = join(dir, 'openquire.db');
    const script = [
      "import { seed } from './e2e/seed.ts';",
      "import { openDb } from './src/lib/server/db.ts';",
      "import { chapters } from './src/lib/server/storyline/repo.ts';",
      'const path = process.argv.at(-1);',
      'const ids = seed(path);',
      'const db = openDb(path);',
      'const [one, two] = chapters.list(db, ids.reviewStoryId);',
      'chapters.update(db, one.id, process.env.CHAPTER_ONE, new Date(), false);',
      'db.close();',
      'console.log(JSON.stringify({ ...ids, chapterOneId: one.id, chapterTwoId: two.id }));',
    ].join('\n');
    const seeded = spawnSync('bun', ['-e', script, db], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, CHAPTER_ONE } });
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
      if (Date.now() > deadline) throw new Error('the app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.beforeEach(() => {
    dialogs = [];
  });

  test.afterEach(() => {
    expect(dialogs).toEqual([]);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('Accept chapter with open findings names them, lands on the story with a toast, and closes the review', async ({ page }) => {
    await open(page, `/review/${ids.reviewDraftId}`);
    await expect(barButton(page, 'Save to chapter')).toHaveCount(0);
    await check(page);
    await expect(pill(page)).toContainText('4 open');
    await barButton(page, 'Accept chapter').click();
    await confirmWith(page, ACCEPT_TEXT);
    await page.waitForURL(new RegExp(`/stories/${ids.reviewStoryId}\\?offer=\\d+$`));
    await expect(toastOf(page, 'Chapter 4 accepted')).toBeVisible();
    await expect(page.locator('#storyline li[data-chapter]')).toHaveCount(4);

    await open(page, `/review/${ids.reviewDraftId}`);
    await expect(bar(page).locator('h1')).toHaveText('Reviewing draft v1 of Chapter 4');
    await expect(page.locator('#review-closed')).toHaveText('This chapter was already accepted.');
    await expect(page.locator('[data-paragraph]')).toHaveCount(6);
    await expect(checkButton(page)).toHaveCount(0);
    await expect(barButton(page, 'Accept chapter')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'History' })).toHaveCount(0);
    await expect(cards(page)).toHaveCount(0);
    await expect(bar(page).getByRole('link', { name: '← Workbench' })).toBeVisible();
  });

  test('Rework opens a review of the chapter text; the chapter page then shows the rework instead of Edit', async ({ page }) => {
    firstRework = await rework(page, ids.chapterOneId);
    await expect(bar(page).locator('h1')).toHaveText('Reworking Chapter 1');
    await expect(page.locator('[data-paragraph="2"] .para-prose')).toHaveText(REVIEW_DRAFT_PARAGRAPHS[0]!);
    await expect(barButton(page, 'Save to chapter')).toBeVisible();
    await expect(barButton(page, 'Discard rework')).toBeVisible();
    await expect(barButton(page, 'Accept chapter')).toHaveCount(0);
    await expect(page.locator('#chapter-changed')).toHaveCount(0);

    await bar(page).getByRole('link', { name: '← Chapter' }).click();
    await page.waitForURL(new RegExp(`/chapters/${ids.chapterOneId}$`));
    await expect(callout(page)).toContainText('Rework in progress');
    await expect(callout(page).getByRole('link', { name: 'Resume' })).toHaveAttribute('href', firstRework);
    await expect(callout(page).getByRole('button', { name: 'Discard' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Rework', exact: true })).toHaveCount(0);
    await expect(storylineRow(page, ids.chapterOneId).locator('[data-reworking]')).toHaveText('reworking');
    await expect(storylineRow(page, ids.chapterTwoId).locator('[data-reworking]')).toHaveCount(0);

    // ?edit=1 shows the read view with the callout
    await open(page, `/chapters/${ids.chapterOneId}?edit=1`);
    await expect(callout(page)).toBeVisible();
    await expect(page.locator('#chapter-body')).toHaveCount(0);
    await expect(chapterText(page)).toContainText(REVIEW_DRAFT_PARAGRAPHS[2]!);
  });

  test('Resume, check, apply a patch, keep a finding, Save to chapter: the chapter has the patched text and a new revision', async ({ page }) => {
    const before = await revisionCount(page, ids.chapterOneId);
    await open(page, `/chapters/${ids.chapterOneId}`);
    await callout(page).getByRole('link', { name: 'Resume' }).click();
    await page.waitForURL(new RegExp(`${firstRework}$`));
    await check(page);
    const hands = card(page, 'His hands are bound');
    await hands.getByRole('button', { name: 'Show fix' }).click();
    await hands.getByRole('button', { name: 'Apply patch' }).click();
    await expect(hands).toHaveAttribute('data-state', 'fixed');
    await card(page, 'Two men, not three').getByRole('button', { name: 'Keep as is' }).click();
    await expect(card(page, 'Two men, not three')).toHaveAttribute('data-state', 'kept');

    // History waits while a paragraph is in hand edit
    const history = page.getByRole('button', { name: 'History' });
    await expect(history).toBeEnabled();
    await page.locator('[data-paragraph="2"]').hover();
    await page.getByRole('button', { name: 'Edit paragraph 2', exact: true }).click();
    await expect(history).toBeDisabled();
    await page.locator('[data-paragraph="2"] textarea').press('Escape');
    await expect(page.locator('[data-paragraph="2"] textarea')).toHaveCount(0);
    await expect(history).toBeEnabled();

    await barButton(page, 'Save to chapter').click();
    await page.waitForURL(new RegExp(`/chapters/${ids.chapterOneId}\\?offer=\\d+$`));
    await expect(toastOf(page, 'Chapter 1 saved')).toBeVisible();
    await expect(chapterText(page)).toContainText(PATCH);
    await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
    await expect(callout(page)).toHaveCount(0);
    await expect(storylineRow(page, ids.chapterOneId).locator('[data-reworking]')).toHaveCount(0);
    expect(await revisionCount(page, ids.chapterOneId)).toBe(before + 1);

    await open(page, firstRework);
    await expect(page.locator('#review-closed')).toHaveText('This rework was already saved.');
    await expect(barButton(page, 'Save to chapter')).toHaveCount(0);
    await expect(bar(page).getByRole('link', { name: '← Chapter' })).toBeVisible();
  });

  test('a rework of a chapter changed meanwhile saves only after its own confirm; kept findings carry over', async ({ page }) => {
    const url = await rework(page, ids.chapterOneId);
    await expect(page.locator('#kept')).toContainText('Kept as is (1)');
    await page.locator('#kept summary').click();
    await expect(page.locator('#kept')).toContainText('Two men, not three');

    // the chapter goes back to its first text while the rework is open
    await open(page, `/chapters/${ids.chapterOneId}/revisions`);
    await page.locator('.timeline > li').last().getByRole('button', { name: 'Restore this text' }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await page.waitForURL(new RegExp(`/chapters/${ids.chapterOneId}$`));
    await expect(chapterText(page)).toContainText(ORIGINAL_ONE);

    await open(page, url);
    await expect(page.locator('#chapter-changed')).toHaveText('The chapter was changed since this rework started.');
    await watchStates(page, '#save-rework-btn');
    await barButton(page, 'Save to chapter').click();
    // the changed-chapter refusal becomes a question, not a failure: no red flash before the confirm
    await expect(dialog(page)).toContainText(CHANGED_TEXT);
    expect(await seenStates(page)).not.toContain('fail');
    await confirmWith(page, CHANGED_TEXT);
    await page.waitForURL(new RegExp(`/chapters/${ids.chapterOneId}\\?offer=\\d+$`));
    await expect(toastOf(page, 'Chapter 1 saved')).toBeVisible();
    await expect(chapterText(page)).toContainText(PATCH);
    await expect(chapterText(page)).not.toContainText(ORIGINAL_ONE);
  });

  test('Discard rework, from the bar or from the chapter page, leaves the chapter as it was', async ({ page }) => {
    await open(page, `/chapters/${ids.chapterOneId}`);
    const text = (await chapterText(page).textContent())!;
    const url = await rework(page, ids.chapterOneId);
    await page.locator('[data-paragraph="2"]').hover();
    await page.getByRole('button', { name: 'Edit paragraph 2', exact: true }).click();
    await page.locator('[data-paragraph="2"] textarea').fill('A line nobody keeps.');
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('[data-paragraph="2"] .para-prose')).toHaveText('A line nobody keeps.');
    await barButton(page, 'Discard rework').click();
    await confirmWith(page, DISCARD_TEXT);
    await page.waitForURL(new RegExp(`/chapters/${ids.chapterOneId}$`));
    await expect(toastOf(page, 'Rework discarded')).toBeVisible();
    await expect(chapterText(page)).toHaveText(text);
    await expect(callout(page)).toHaveCount(0);
    expect((await page.goto(url))!.status()).toBe(404);

    await rework(page, ids.chapterOneId);
    await open(page, `/chapters/${ids.chapterOneId}`);
    await callout(page).getByRole('button', { name: 'Discard' }).click();
    await confirmWith(page, DISCARD_TEXT);
    await expect(callout(page)).toHaveCount(0);
    await expect(toastOf(page, 'Rework discarded')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
    await expect(chapterText(page)).toHaveText(text);
  });

  test('Editor check on a chapter page opens a rework of the chapter and starts the check in one click', async ({ page }) => {
    await open(page, `/chapters/${ids.chapterOneId}`);
    const button = page.getByRole('button', { name: 'Editor check', exact: true });
    await expect(button).toHaveAttribute('data-model', '');
    await button.click();
    // the address loses ?check=1 at once, so a reload starts nothing
    await page.waitForURL(/\/review\/\d+$/);
    await expect(bar(page).locator('h1')).toHaveText('Reworking Chapter 1');
    await expect(checkButton(page)).toHaveText(/Check again/, { timeout: 15_000 });
    await expect(cards(page).first()).toBeVisible();

    // the chapter page then shows the rework, and the button is gone until it is saved or discarded
    await open(page, `/chapters/${ids.chapterOneId}`);
    await expect(callout(page)).toContainText('Rework in progress');
    await expect(page.getByRole('button', { name: 'Editor check', exact: true })).toHaveCount(0);
    await callout(page).getByRole('button', { name: 'Discard' }).click();
    await confirmWith(page, DISCARD_TEXT);
    await expect(callout(page)).toHaveCount(0);
  });

  test('a chapter moved to the trash takes its rework with it', async ({ page }) => {
    const url = await rework(page, ids.chapterTwoId);
    await open(page, `/chapters/${ids.chapterOneId}`);
    const row = storylineRow(page, ids.chapterTwoId);
    await expect(row.locator('[data-reworking]')).toBeVisible();
    await row.hover();
    await row.getByRole('button', { name: /^Delete "/ }).click();
    await dialog(page).locator('[data-confirm-ok]').click();
    await expect(row).toHaveCount(0);
    expect((await page.goto(url))!.status()).toBe(404);
  });
});

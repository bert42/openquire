import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EDITOR_FINDINGS, REVIEW_DRAFT_PARAGRAPHS, REWRITE_REPLY } from './fixtures';

const PORT = 4421;
const BASE = `http://127.0.0.1:${PORT}`;

const pill = (page: Page) => page.locator('#review-bar [data-status]');
const checkButton = (page: Page) => page.locator('#check-btn');
const paragraphs = (page: Page) => page.locator('[data-paragraph]:not([data-rewrite-row])');
const paragraph = (page: Page, n: number) => page.locator(`[data-paragraph="${n}"] .para-prose`);
const row = (page: Page, n: number) => page.locator(`[data-paragraph="${n}"]`);
const cards = (page: Page) => page.locator('[data-finding-card]');
const card = (page: Page, title: string) => cards(page).filter({ hasText: title });
const select = (page: Page, n: number) => page.getByRole('button', { name: `Select paragraph ${n}`, exact: true });
const pencil = (page: Page, n: number) => page.getByRole('button', { name: `Edit paragraph ${n}`, exact: true });
const selectionBar = (page: Page) => page.locator('#selection-bar');
const preview = (page: Page) => page.locator('#rewrite-preview');
const tab = (page: Page, name: string) => preview(page).getByRole('tab', { name, exact: true });
const history = (page: Page) => page.locator('#history-dialog');
const HINT = 'Decide on the rewrite first: use it, try again or discard it.';
const [BOOTS, NOBODY] = REWRITE_REPLY.split('\n\n') as [string, string];
const P2_EDIT = 'Two men had come up the stair with him, and neither of them would look at the lamp.';

// Hand edits, rewrites and going back all change the draft, so this file runs its own server on a scratch database
// seeded like the shared one; the shared review story stays as the seed made it.
test.describe('hand edit, partial rewrite and history in the review screen', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { reviewDraftId: number };
  /** Messages of any dialog the page opened (none may). */
  let dialogs: string[] = [];

  /**
   * Opens the review screen of the seeded draft, failing the test on any native dialog.
   * @param page the page
   */
  async function open(page: Page): Promise<void> {
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto(`/review/${ids.reviewDraftId}`);
    await page.waitForLoadState('networkidle');
  }

  /**
   * Selects a run of paragraphs (a click, then a shift-click) and asks the writer to rewrite it.
   * @param page the page
   * @param from first paragraph
   * @param to last paragraph
   * @param instruction what to change
   */
  async function rewrite(page: Page, from: number, to: number, instruction: string): Promise<void> {
    await select(page, from).click();
    if (to !== from) await select(page, to).click({ modifiers: ['Shift'] });
    await selectionBar(page).getByRole('textbox').fill(instruction);
    await selectionBar(page).getByRole('button', { name: 'Rewrite with writer' }).click();
    await expect(preview(page)).toBeVisible();
  }

  /** Waits until the rewrite has finished: the Changes tab is chosen for it. */
  const finished = (page: Page) => expect(tab(page, 'Changes')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });

  /** The step labels of the history dialog, newest first. */
  const stepLabels = (page: Page) => history(page).locator('[data-step] .step-label').allTextContents();

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-rewrite-'));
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

  test('a paragraph edited by hand is saved into the whole text', async ({ page }) => {
    await open(page);
    await checkButton(page).click();
    await expect(checkButton(page)).toHaveText(/Check again/, { timeout: 15_000 });
    await expect(cards(page)).toHaveCount(4);
    // a double-click opens the edit box too, and Esc is Done
    await paragraph(page, 1).dblclick();
    await expect(row(page, 1).locator('textarea')).toHaveValue(REVIEW_DRAFT_PARAGRAPHS[0]!);
    await row(page, 1).locator('textarea').press('Escape');
    await expect(row(page, 1).locator('textarea')).toHaveCount(0);
    await row(page, 2).hover();
    await pencil(page, 2).click();
    const box = row(page, 2).locator('textarea');
    await expect(box).toHaveValue(REVIEW_DRAFT_PARAGRAPHS[1]!);
    await expect(box).toBeFocused();
    // one paragraph at a time: no other pencil while this one is open; no Check while a paragraph is in the box
    await expect(pencil(page, 3)).toHaveCount(0);
    await expect(checkButton(page)).toBeDisabled();
    await box.fill(P2_EDIT);
    await expect(row(page, 2).locator('.field-pill')).toHaveText('✓ saved');
    await row(page, 2).getByRole('button', { name: 'Done' }).click();
    await expect(box).toHaveCount(0);
    await expect(checkButton(page)).toBeEnabled();
    await expect(paragraph(page, 2)).toHaveText(P2_EDIT);
    await page.reload();
    await expect(paragraph(page, 2)).toHaveText(P2_EDIT);
    for (const n of [1, 3, 4, 5, 6]) await expect(paragraph(page, n)).toHaveText(REVIEW_DRAFT_PARAGRAPHS[n - 1]!);
    await expect(pill(page)).toContainText('text changed since the last check');
  });

  test('Apply patch, for the history to go back past', async ({ page }) => {
    await open(page);
    const hands = card(page, 'His hands are bound');
    await hands.getByRole('button', { name: 'Show fix' }).click();
    await hands.getByRole('button', { name: 'Apply patch' }).click();
    await expect(hands).toHaveAttribute('data-state', 'fixed');
    await expect(paragraph(page, 3)).toContainText(EDITOR_FINDINGS[0]!.patch!);
  });

  test('a selected run gets a preview of the rewrite; Discard leaves the text and the history as they were', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'History' }).click();
    await expect(history(page)).toBeVisible();
    const before = await stepLabels(page);
    await page.keyboard.press('Escape');
    await expect(history(page)).toHaveCount(0);
    const p3 = await paragraph(page, 3).textContent();

    // clicking a selected paragraph clears the selection
    await select(page, 2).click();
    await expect(selectionBar(page)).toContainText('1 paragraph');
    await select(page, 2).click();
    await expect(selectionBar(page)).toHaveCount(0);

    // plain clicks build a run: another paragraph grows it to reach that one, a picked one is taken out again
    await select(page, 2).click();
    await select(page, 5).click();
    await expect(selectionBar(page)).toContainText('4 paragraphs');
    await select(page, 2).click();
    await expect(selectionBar(page)).toContainText('3 paragraphs');
    await expect(select(page, 2)).toHaveAttribute('aria-pressed', 'false');
    await select(page, 4).click();
    await expect(selectionBar(page)).toContainText('1 paragraph');
    await expect(select(page, 3)).toHaveAttribute('aria-pressed', 'true');
    await select(page, 3).click();
    await expect(selectionBar(page)).toHaveCount(0);

    await select(page, 3).click();
    await select(page, 4).click({ modifiers: ['Shift'] });
    await expect(selectionBar(page)).toContainText('2 paragraphs');
    await expect(select(page, 3)).toHaveAttribute('aria-pressed', 'true');
    await expect(select(page, 4)).toHaveAttribute('aria-pressed', 'true');
    // the bar sits under the run
    await expect(row(page, 4).locator('#selection-bar')).toHaveCount(1);
    const input = selectionBar(page).getByRole('textbox');
    await input.fill('Make the arrival tenser.');
    await input.press('ControlOrMeta+Enter');

    await expect(preview(page)).toContainText("Writer's rewrite of 2 paragraphs");
    await expect(preview(page)).toContainText('Make the arrival tenser.');
    await finished(page);
    await expect(preview(page).getByRole('link', { name: 'what was sent' })).toHaveAttribute('href', /^\/generations\/\d+\/request$/);
    await expect(preview(page).locator('ins').first()).toBeVisible();
    await expect(preview(page).locator('del').first()).toBeVisible();
    await tab(page, 'New').click();
    await expect(preview(page).locator('.rp-body')).toContainText(BOOTS);
    await expect(preview(page).locator('.rp-body')).toContainText(NOBODY);
    await tab(page, 'Original').click();
    await expect(preview(page).locator('.rp-body')).toContainText(p3!);
    await expect(preview(page).locator('.rp-body')).toContainText(REVIEW_DRAFT_PARAGRAPHS[3]!);

    // everything else waits for the decision
    await expect(preview(page)).toContainText(HINT);
    await expect(page.getByRole('button', { name: /^Select paragraph/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Edit paragraph/ })).toHaveCount(0);
    await expect(card(page, 'The oil can was emptied')).toHaveAttribute('inert', '');

    await preview(page).getByRole('button', { name: 'Discard' }).click();
    await expect(preview(page)).toHaveCount(0);
    await expect(paragraph(page, 3)).toHaveText(p3!);
    await expect(paragraph(page, 4)).toHaveText(REVIEW_DRAFT_PARAGRAPHS[3]!);
    await page.getByRole('button', { name: 'History' }).click();
    await expect.poll(() => stepLabels(page)).toEqual(before);
    await page.keyboard.press('Escape');
  });

  test('Try again while the rewrite still streams gives the second preview, with no error', async ({ page }) => {
    await open(page);
    await rewrite(page, 3, 4, 'SLOW: make the arrival tenser.');
    await expect(preview(page)).toContainText('The boots came down the iron stair,');
    await expect(preview(page).getByRole('button', { name: /Stop/ })).toBeVisible();
    await preview(page).getByRole('button', { name: 'Edit instruction' }).click();
    await preview(page).getByRole('textbox').fill('Shorter.');
    await preview(page).getByRole('button', { name: 'Try again' }).click();
    await expect(preview(page).locator('.rp-instruction')).toHaveText('Shorter.', { timeout: 10_000 });
    await finished(page);
    await tab(page, 'New').click();
    await expect(preview(page).locator('.rp-body')).toContainText(NOBODY);
    await expect(preview(page).locator('.error-slot')).toHaveText('');
    await expect(preview(page).getByRole('button', { name: /Stop/ })).toHaveCount(0);
  });

  test('Use this puts the rewrite in place of the run; findings on that text grey out', async ({ page }) => {
    await open(page);
    const before = await paragraphs(page).locator('.para-prose').allTextContents();
    await preview(page).getByRole('button', { name: 'Use this' }).click();
    await expect(preview(page)).toHaveCount(0);
    await expect(paragraphs(page)).toHaveCount(6);
    await expect(paragraph(page, 3)).toHaveText(BOOTS);
    await expect(paragraph(page, 4)).toHaveText(NOBODY);
    for (const n of [1, 2, 5, 6]) await expect(paragraph(page, n)).toHaveText(before[n === 5 || n === 6 ? n - 3 : n - 1]!);
    await expect(card(page, 'Two men, not three')).toHaveAttribute('data-outdated', '');
    await expect(card(page, 'His hands are bound')).toHaveAttribute('data-state', 'fixed');
  });

  test('Rewrite with writer on a finding prefills the instruction; using it resolves the finding', async ({ page }) => {
    await open(page);
    const voice = card(page, '<script>alert(1)</script>');
    await voice.click();
    await voice.getByRole('button', { name: 'Rewrite with writer' }).click();
    await expect(selectionBar(page)).toContainText('1 paragraph');
    await expect(row(page, 5).locator('#selection-bar')).toHaveCount(1);
    const input = selectionBar(page).getByRole('textbox');
    await expect(input).toHaveValue(EDITOR_FINDINGS[2]!.explanation);
    await expect(input).toBeFocused();
    await selectionBar(page).getByRole('button', { name: 'Rewrite with writer' }).click();
    await finished(page);
    await preview(page).getByRole('button', { name: 'Use this' }).click();
    await expect(preview(page)).toHaveCount(0);
    await expect(voice).toHaveAttribute('data-state', 'fixed');
    // fixed by the writer's rewrite, not by a patch
    await expect(voice.locator('.fc-done')).toHaveAttribute('title', 'Fixed');
    await expect(voice).toContainText('✓');
    await expect(paragraphs(page)).toHaveCount(7);
  });

  test('a reload while the writer still streams re-attaches to the preview', async ({ page }) => {
    await open(page);
    await rewrite(page, 1, 1, 'SLOW, please.');
    await expect(preview(page)).toContainText('The boots came down the iron stair,');
    await page.reload();
    await expect(preview(page)).toContainText("Writer's rewrite of 1 paragraph");
    await expect(preview(page)).toContainText('The boots came down the iron stair,');
    await expect(preview(page).getByRole('button', { name: /Stop/ })).toBeVisible();
    await preview(page).getByRole('button', { name: 'Discard' }).click();
    await expect(preview(page)).toHaveCount(0);
    await expect(paragraph(page, 1)).toHaveText(REVIEW_DRAFT_PARAGRAPHS[0]!);
  });

  test('History lists the steps; going back to the step before the patch restores the text and reopens the finding', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'History' }).click();
    const labels = await stepLabels(page);
    expect(labels).toEqual([`Writer rewrite: ${EDITOR_FINDINGS[2]!.explanation}`, 'Writer rewrite: Shorter.', "Editor's patch: His hands are bound", 'Your edit', 'Generated']);
    await expect(history(page).locator('[data-step][data-current]')).toHaveCount(1);
    await expect(history(page).locator('[data-step]').first()).toHaveAttribute('data-current', '');
    const edit = history(page).locator('[data-step]').filter({ hasText: 'Your edit' });
    await expect(edit).toContainText(/just now|min ago/);
    await edit.getByRole('button', { name: 'View' }).click();
    await expect(history(page).locator('.step-view')).toContainText(P2_EDIT);
    await expect(history(page).locator('.step-view')).toContainText(REVIEW_DRAFT_PARAGRAPHS[2]!);
    await edit.getByRole('button', { name: 'Go back to this' }).click();
    await expect(page.locator('#confirm-dialog')).toContainText('Go back to this version? Your current text stays in the history.');
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(paragraph(page, 3)).toHaveText(REVIEW_DRAFT_PARAGRAPHS[2]!);
    await expect(paragraph(page, 2)).toHaveText(P2_EDIT);
    await expect(paragraphs(page)).toHaveCount(6);
    await expect(card(page, 'His hands are bound')).toHaveAttribute('data-state', 'open');
    await expect.poll(() => stepLabels(page)).toEqual(['Went back', `Writer rewrite: ${EDITOR_FINDINGS[2]!.explanation}`, 'Writer rewrite: Shorter.', "Editor's patch: His hands are bound", 'Your edit', 'Generated']);
  });
});

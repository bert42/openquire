import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDITOR_PROMPT, EDITOR_FINDINGS, REVIEW_DRAFT_PARAGRAPHS, SEEDED_EDITOR } from './fixtures';

const PORT = 4419;
const BASE = `http://127.0.0.1:${PORT}`;

const bar = (page: Page) => page.locator('#review-bar');
const pill = (page: Page) => page.locator('#review-bar [data-status]');
const checkButton = (page: Page) => page.locator('#check-btn');
const stopButton = (page: Page) => bar(page).getByRole('button', { name: /Stop/ });
const barError = (page: Page) => page.locator('#review-bar .error-slot');
const paragraphs = (page: Page) => page.locator('[data-paragraph]');
const paragraph = (page: Page, n: number) => page.locator(`[data-paragraph="${n}"] .para-text`);
const cards = (page: Page) => page.locator('[data-finding-card]');
const card = (page: Page, title: string) => cards(page).filter({ hasText: title });
const notice = (page: Page) => page.locator('#review-notice');
const kept = (page: Page) => page.locator('#kept');
const sentLink = (page: Page) => bar(page).getByRole('link', { name: 'what was sent' });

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

// Check, Apply patch and Keep write to the draft, so this file runs its own server on a scratch database seeded like
// the shared one: the shared review story stays as the seed made it.
test.describe('the review screen', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { reviewStoryId: number; reviewDraftId: number; connectionId: number };
  /** Messages of any dialog the page opened (none may). */
  let dialogs: string[] = [];

  /**
   * Sets the global editor's model (the mock's reply is chosen by it); '' clears it.
   * @param request the API context
   * @param model the model id
   */
  async function setEditor(request: APIRequestContext, model: string): Promise<void> {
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

  /**
   * Opens the review screen of the seeded draft, failing the test on any dialog.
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

  /** Presses Check (again) and waits until the editor has finished reading. */
  async function check(page: Page): Promise<void> {
    await checkButton(page).click();
    await expect(checkButton(page)).toHaveText(/Check again/, { timeout: 15_000 });
    await expect(pill(page)).not.toContainText('reading');
  }

  /** The finding ids of the cards, in page order. */
  const cardIds = (page: Page) => cards(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.findingCard));

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-review-'));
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
      if (Date.now() > deadline) throw new Error('the review app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.beforeEach(() => {
    dialogs = [];
  });

  test.afterEach(async ({ request }) => {
    expect(dialogs).toEqual([]);
    await setEditor(request, SEEDED_EDITOR.model);
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('the review screen of a draft never checked says so and waits for Check', async ({ page }) => {
    await open(page);
    await expect(paragraphs(page)).toHaveCount(6);
    await expect(paragraph(page, 1)).toHaveText(REVIEW_DRAFT_PARAGRAPHS[0]!);
    await expect(pill(page)).toHaveText('not checked yet');
    await expect(bar(page)).toContainText('Reviewing draft v1 of Chapter 4');
    await expect(checkButton(page)).toHaveText('Check');
    await expect(cards(page)).toHaveCount(0);
  });

  test('Editor check on the workbench draft opens the review screen of that draft and starts the check in one click', async ({ page }) => {
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await page.waitForLoadState('networkidle');
    const draft = page.locator('#draft-card');
    await expect(draft.locator('[data-unchecked]')).toHaveText('The editor has not read this draft yet.');
    await draft.getByRole('button', { name: 'Editor check', exact: true }).click();
    // the address loses ?check=1 at once, so a reload starts nothing
    await expect(page).toHaveURL(new RegExp(`/review/${ids.reviewDraftId}$`));
    await expect(bar(page)).toContainText('Reviewing draft v1 of Chapter 4');
    await expect(checkButton(page)).toHaveText(/Check again/, { timeout: 15_000 });
    await expect(cards(page)).toHaveCount(4);
    await page.reload();
    await expect(checkButton(page)).toHaveText('Check again');
    // back on the workbench the draft counts as read
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await expect(draft.getByRole('button', { name: 'Review · 4 open' })).toBeVisible();
    await expect(draft.locator('[data-unchecked]')).toHaveCount(0);
  });

  test('Check shows the findings beside their paragraphs; editor text is shown as text', async ({ page }) => {
    await open(page);
    await watchStates(page, '#check-btn');
    await check(page);
    // a check that read well flashes green; what was sent to the editor is a quiet link in the bar
    await expect.poll(() => seenStates(page)).toContain('ok');
    expect(await seenStates(page)).not.toContain('fail');
    await expect(sentLink(page)).toHaveAttribute('href', /^\/generations\/\d+\/request$/);
    await expect(cards(page)).toHaveCount(4);
    await expect(page.locator('mark.finding')).toHaveCount(3);
    await expect(paragraph(page, 3).locator('mark.finding')).toHaveText(EDITOR_FINDINGS[0]!.quote);
    // the continuity quote is not in the text: no underline, the card shows the quote, and it is plainly open
    const oil = card(page, 'The oil can was emptied');
    await expect(oil).toContainText(EDITOR_FINDINGS[3]!.quote);
    await expect(oil).toHaveAttribute('data-state', 'open');
    await expect(oil).not.toHaveAttribute('data-outdated', '');
    await expect(oil).not.toContainText('text changed, check again');
    await expect(oil.getByRole('button', { name: 'Show fix' })).toBeVisible();
    await expect(oil.getByRole('button', { name: 'Keep as is' })).toBeVisible();
    await expect(page.locator(`[data-paragraph="6"] [data-finding-card]`)).toHaveCount(1);
    // Review Focus 4: the script title is plain text
    await expect(card(page, '<script>alert(1)</script>')).toBeVisible();
    await expect(pill(page)).toContainText('checked · 4 open · 0 resolved');
    // the workbench's button now opens the review with the open count
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await expect(page.locator('#draft-card').getByRole('button', { name: 'Review · 4 open' })).toBeVisible();
  });

  test('a card opens on click or from its underline, one at a time, with the patch as a diff', async ({ page }) => {
    await open(page);
    const hands = card(page, 'His hands are bound');
    await hands.getByRole('button', { name: 'Show fix' }).click();
    await expect(hands).toHaveAttribute('data-open', '');
    await expect(hands.locator('del')).toHaveText(EDITOR_FINDINGS[0]!.quote);
    await expect(hands.locator('ins')).toHaveText(EDITOR_FINDINGS[0]!.patch!);
    await expect(hands.getByRole('button', { name: 'Apply patch' })).toBeVisible();
    await paragraph(page, 4).locator('mark.finding').click();
    await expect(card(page, 'Two men, not three')).toHaveAttribute('data-open', '');
    // the editor was in doubt about this one: the card says so, the sure ones do not
    await expect(card(page, 'Two men, not three')).toHaveAttribute('data-confidence', 'possible');
    await expect(card(page, 'Two men, not three').locator('.fc-possible')).toHaveText('possible');
    await expect(hands).toHaveAttribute('data-confidence', 'sure');
    await expect(hands).not.toHaveAttribute('data-open', '');
    await expect(paragraph(page, 4).locator('mark.finding.active')).toHaveCount(1);
  });

  test('open findings out of sight are announced at the window edge; a click goes to the nearest one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 320 });
    await open(page);
    const below = page.locator('.more-below');
    await expect(below).toHaveText(/^↓ (1 finding|\d+ findings) below$/);
    await expect(page.locator('.more-above')).toHaveCount(0);
    await below.click();
    await expect(page.locator('[data-finding-card][data-open]')).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator('.more-above')).toHaveText(/^↑ (1 finding|\d+ findings) above$/);
  });

  test('Apply patch changes the paragraph and resolves the finding, with no live link', async ({ page }) => {
    await open(page);
    const voice = card(page, '<script>alert(1)</script>');
    await voice.click();
    await expect(voice.locator('ins')).toHaveText(EDITOR_FINDINGS[2]!.patch!);
    await voice.getByRole('button', { name: 'Apply patch' }).click();
    await expect(paragraph(page, 5)).toContainText('"Easy now," Ewan said.');
    await expect(paragraph(page, 5)).not.toContainText('Okay, guys');
    await expect(voice).toHaveAttribute('data-state', 'fixed');
    await expect(voice).toContainText('✓');
    await expect(voice.locator('.fc-done')).toHaveAttribute('title', 'Fixed');
    await expect(pill(page)).toContainText('1 resolved');
    await expect(pill(page)).toContainText('text changed since the last check');
    await expect(paragraph(page, 5).locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  test('Keep as is moves a finding to the kept group; Report again brings it back', async ({ page }) => {
    await open(page);
    const count = card(page, 'Two men, not three');
    await count.getByRole('button', { name: 'Keep as is' }).click();
    await expect(kept(page)).toContainText('Kept as is (1)');
    await expect(page.locator('[data-paragraph="4"] [data-finding-card]')).toHaveCount(0);
    await kept(page).locator('summary').click();
    await kept(page).getByRole('button', { name: 'Report again' }).click();
    await expect(page.locator('[data-paragraph="4"] [data-finding-card]')).toHaveCount(1);
    await expect(kept(page)).toHaveCount(0);
    // kept again, for the checks that follow
    await card(page, 'Two men, not three').getByRole('button', { name: 'Keep as is' }).click();
    await expect(kept(page)).toContainText('Kept as is (1)');
  });

  test('a check with nothing to flag says so and keeps the kept group', async ({ page, request }) => {
    await setEditor(request, 'mock-editor-none');
    await open(page);
    await check(page);
    await expect(notice(page)).toContainText('The editor found nothing to flag.');
    // what the editor weighed is there to open
    const reasoning = page.locator('#editor-reasoning');
    await expect(reasoning.locator('summary')).toHaveText('How the editor read it');
    await reasoning.locator('summary').click();
    await expect(reasoning.locator('pre')).toHaveText('Weighed the oil can and let it stand.');
    await expect(kept(page)).toContainText('Kept as is (1)');
  });

  test('a fenced reply is read like a plain one', async ({ page, request }) => {
    await setEditor(request, 'mock-editor-fenced');
    await open(page);
    await check(page);
    // the kept one is not reported again; the fixed one is (only a kept finding holds back an equal one), unlocated,
    // since its quote left the text with the patch
    await expect(cards(page)).toHaveCount(5);
    await expect(notice(page)).toHaveCount(0);
  });

  test('dealing with the last open finding does not claim the editor found nothing', async ({ page }) => {
    await open(page);
    const open_ = page.locator('[data-finding-card][data-state="open"]');
    const titles = await open_.evaluateAll((els) => els.map((e) => e.querySelector('h3')!.textContent!));
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) {
      await card(page, title).getByRole('button', { name: 'Keep as is' }).click();
      await expect(kept(page).locator('[data-finding-card]', { hasText: title })).toHaveCount(1);
    }
    await expect(pill(page)).toContainText('· 0 open ·');
    await expect(notice(page)).toHaveCount(0);
    // back as they were, for the checks that follow
    await kept(page).locator('summary').click();
    for (const title of titles) await kept(page).locator('[data-finding-card]', { hasText: title }).getByRole('button', { name: 'Report again' }).click();
    await expect(page.locator('[data-finding-card][data-state="open"]')).toHaveCount(titles.length);
  });

  test('an unreadable reply says so and shows the raw reply', async ({ page, request }) => {
    await setEditor(request, 'mock-editor-garbage');
    await open(page);
    const before = await cardIds(page);
    await watchStates(page, '#check-btn');
    await check(page);
    await expect(notice(page)).toContainText("The editor's reply could not be read. Check again, or look at the raw reply.");
    // a reply that could not be read is not a success: red, never green
    await expect.poll(() => seenStates(page)).toContain('fail');
    expect(await seenStates(page)).not.toContain('ok');
    await notice(page).locator('summary').click();
    await expect(notice(page).locator('pre')).toHaveText('I could not do that.');
    expect(await cardIds(page)).toEqual(before);
  });

  test('with no editor model, Check is refused in the bar with a link to the settings', async ({ page, request }) => {
    await setEditor(request, '');
    await open(page);
    await checkButton(page).click();
    await expect(barError(page)).toContainText('Set a connection and model for the editor first');
    await expect(barError(page).getByRole('link')).toHaveAttribute('href', '/settings/editor');
    // the same refusal when the check starts on arrival (the workbench's Editor check), and the screen stays open
    await page.goto(`/review/${ids.reviewDraftId}?check=1`);
    await expect(barError(page)).toContainText('Set a connection and model for the editor first');
    await expect(page).toHaveURL(new RegExp(`/review/${ids.reviewDraftId}$`));
    await expect(paragraphs(page)).toHaveCount(6);
  });

  test('a reload while the editor reads re-attaches; the findings come when it ends', async ({ page, request }) => {
    await setEditor(request, 'mock-editor-slow');
    await open(page);
    const before = await cardIds(page);
    await checkButton(page).click();
    await expect(pill(page)).toHaveText('the editor is reading…');
    await page.reload();
    await expect(pill(page)).toHaveText('the editor is reading…');
    await expect(notice(page)).toContainText('The editor is reading…');
    await expect(checkButton(page)).toBeDisabled();
    await expect(pill(page)).toContainText('checked ·', { timeout: 15_000 });
    await expect(notice(page)).toHaveCount(0);
    // the kept one, the fixed one, and three new (only the kept one holds an equal finding back)
    await expect(cards(page)).toHaveCount(5);
    expect(await cardIds(page)).not.toEqual(before);
  });

  test('Stop ends a check and leaves the findings as they were', async ({ page, request }) => {
    await setEditor(request, 'mock-editor-slow');
    await open(page);
    const before = await cardIds(page);
    await watchStates(page, '#check-btn');
    await checkButton(page).click();
    await expect(pill(page)).toHaveText('the editor is reading…');
    await stopButton(page).click();
    await expect(pill(page)).not.toContainText('reading', { timeout: 10_000 });
    await expect(stopButton(page)).toHaveCount(0);
    // a Stop is neither a success nor a failure: no flash
    await page.waitForTimeout(400);
    expect((await seenStates(page)).filter((s) => s === 'ok' || s === 'fail')).toEqual([]);
    expect(await cardIds(page)).toEqual(before);
  });
});

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { STORY_NOTES } from './fixtures';

const ORIGIN = 'http://127.0.0.1:4399';
const BUSY_TEXT = 'The co-author is still writing. Wait for it or press Stop.';
const ACCEPTED_TEXT = 'This chapter was already accepted; reload the page';

/** Posts an autosave the way the page does (same-origin form post). */
function autosave(request: APIRequestContext, path: string, field: string, value: string) {
  return request.post(path, { form: { field, value }, headers: { origin: ORIGIN } });
}

/** The ids of the seeded story and its archived thread, as the demo page shows them. */
async function ids(page: Page): Promise<{ storyId: number; threadId: number }> {
  const kit = page.locator('#kit');
  return { storyId: Number(await kit.getAttribute('data-story-id')), threadId: Number(await kit.getAttribute('data-archived-thread-id')) };
}

const notes = (page: Page) => page.locator('#notes');
const notesField = (page: Page) => page.locator('[data-autosave]:has(#notes)');

/** Opens the demo with the seeded notes and waits until the page is interactive. */
async function open(page: Page): Promise<void> {
  await page.goto('/dev/kit');
  await expect(notes(page)).toHaveValue(STORY_NOTES);
  await page.waitForFunction(() => document.querySelector('#notes') !== null && 'onpagehide' in window);
  await page.waitForLoadState('networkidle');
}

/**
 * Puts the caret in the notes at a character index (default: the end).
 * @param at caret index; negative counts from the end
 */
async function caretAt(page: Page, at = -0): Promise<void> {
  await notes(page).evaluate((el: HTMLTextAreaElement, i: number) => {
    el.focus();
    const pos = i < 0 || Object.is(i, -0) ? el.value.length + i : i;
    el.setSelectionRange(pos, pos);
  }, at);
}

/** Types text at the end of the notes. */
async function typeAtEnd(page: Page, text: string): Promise<void> {
  await caretAt(page);
  await page.keyboard.type(text);
}

test.afterEach(async ({ page, request }) => {
  // Put the seeded notes back for the other e2e files.
  if (!page.isClosed()) await page.goto('about:blank');
  const res = await autosave(request, '/api/stories/1/autosave', 'notes', STORY_NOTES);
  expect(res.status()).toBe(204);
});

test('the e2e build serves the kit demo', async ({ page }) => {
  const res = await page.goto('/dev/kit');
  expect(res?.status()).toBe(200);
});

test('typing shows saving…, then ✓ saved, which fades; a reload shows the saved text', async ({ page }) => {
  await open(page);
  const field = notesField(page);
  const pill = field.locator('.field-pill');
  await typeAtEnd(page, ' The lamp was lit.');
  await expect(field).toHaveAttribute('data-state', 'pending');
  await expect(pill).toHaveText('saving…');
  await expect(field).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect(pill).toHaveText('✓ saved');
  await expect(field).not.toHaveAttribute('data-state', /.*/, { timeout: 3000 });
  await expect(pill).toHaveText('');
  await page.reload();
  await expect(notes(page)).toHaveValue(`${STORY_NOTES} The lamp was lit.`);
});

test('a refused save shows not saved and the reason under the field, and stays red', async ({ page }) => {
  await open(page);
  const box = page.locator('#archived-question');
  const field = page.locator('[data-autosave]:has(#archived-question)');
  await box.click();
  await page.keyboard.type('Why the ledger?');
  await expect(field).toHaveAttribute('data-state', 'failed', { timeout: 3000 });
  await expect(field.locator('.field-pill')).toHaveText('not saved');
  const reason = page.locator('#archived-question-save-error');
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText(ACCEPTED_TEXT);
  await expect(box).toHaveAttribute('aria-describedby', 'archived-question-save-error');
  await page.waitForTimeout(2500);
  await expect(field).toHaveAttribute('data-state', 'failed');
  await expect(box).toHaveValue('Why the ledger?');
});

test('blur saves at once, without waiting for the pause', async ({ page }) => {
  await open(page);
  const saves: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/autosave')) saves.push(r.postData() ?? '');
  });
  await typeAtEnd(page, ' Gone.');
  await page.locator('#long').focus();
  await expect(notesField(page)).toHaveAttribute('data-state', 'saved', { timeout: 700 });
  expect(saves.length).toBe(1);
});

test('typing and reloading at once still saves the text and shows it after the reload', async ({ page }) => {
  await open(page);
  await typeAtEnd(page, ' Unsaved yet.');
  await expect(notesField(page)).toHaveAttribute('data-state', 'pending');
  await page.reload();
  await expect(notes(page)).toHaveValue(`${STORY_NOTES} Unsaved yet.`);
  await expect(notesField(page)).not.toHaveAttribute('data-state', /pending|failed/, { timeout: 3000 });
  // A fresh tab (no session storage) gets the text from the server.
  const fresh = await page.context().newPage();
  await fresh.goto('/dev/kit');
  await expect(notes(fresh)).toHaveValue(`${STORY_NOTES} Unsaved yet.`);
  await fresh.close();
});

test('closing the tab with a save pending still saves the text', async ({ page, context }) => {
  await open(page);
  await typeAtEnd(page, ' Closed fast.');
  await expect(notesField(page)).toHaveAttribute('data-state', 'pending');
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage();
  await expect
    .poll(async () => {
      await next.goto('/dev/kit');
      return notes(next).inputValue();
    })
    .toBe(`${STORY_NOTES} Closed fast.`);
});

test('typing in the middle of a long auto-growing textarea keeps the caret and both scroll positions', async ({ page }) => {
  await open(page);
  const long = page.locator('#long');
  await long.scrollIntoViewIfNeeded();
  const max = await page.evaluate(() => Math.round(window.innerHeight * 0.6));
  const box = await long.boundingBox();
  expect(Math.round(box!.height)).toBeLessThanOrEqual(max + 1);
  // Caret in the middle of the text, its line in view.
  const caret = await long.evaluate((el: HTMLTextAreaElement) => {
    const at = el.value.indexOf('Line 40:');
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = el.scrollHeight / 2 - el.clientHeight / 2;
    return at;
  });
  const before = await page.evaluate(() => ({ inner: (document.querySelector('#long') as HTMLTextAreaElement).scrollTop, page: window.scrollY }));
  await page.keyboard.type('Tide. ');
  const after = await long.evaluate((el: HTMLTextAreaElement) => ({ caret: el.selectionStart, inner: el.scrollTop, page: window.scrollY }));
  expect(after.caret).toBe(caret + 'Tide. '.length);
  expect(after.inner).toBe(before.inner);
  expect(after.page).toBe(before.page);
});

test('a short auto-growing field grows with its text and keeps the caret', async ({ page }) => {
  await open(page);
  const start = (await notes(page).boundingBox())!.height;
  await caretAt(page, 0);
  await page.keyboard.type('One.\nTwo.\nThree.\nFour.\nFive.\nSix.\nSeven.\n');
  expect((await notes(page).boundingBox())!.height).toBeGreaterThan(start);
  expect(await notes(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('One.\nTwo.\nThree.\nFour.\nFive.\nSix.\nSeven.\n'.length);
});

test('a form button is busy while its form submits, then flashes ✓ and shows the toast', async ({ page }) => {
  await open(page);
  const btn = page.locator('#slow');
  await btn.click();
  await expect(btn).toHaveAttribute('data-state', 'busy');
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveAttribute('aria-busy', 'true');
  await expect(btn.locator('.btn-label')).toHaveText('Working…');
  await expect(btn.locator('.btn-spinner')).toBeVisible();
  await expect(btn).toHaveAttribute('data-state', 'ok', { timeout: 3000 });
  await expect(btn).toBeEnabled();
  await expect(btn.locator('.btn-label')).toHaveText('Slow OK');
  await expect(page.locator('#toaster li', { hasText: 'Done after a while' })).toBeVisible();
  await expect(btn).not.toHaveAttribute('data-state', /.*/, { timeout: 2000 });
});

test('a refused form action flashes red and fills the error slot; the next success empties it', async ({ page }) => {
  await open(page);
  const btn = page.locator('#refuse');
  await btn.click();
  await expect(btn).toHaveAttribute('data-state', 'busy');
  await expect(btn.locator('.btn-label')).toHaveText('Trying…');
  await expect(btn).toHaveAttribute('data-state', 'fail', { timeout: 3000 });
  const slot = page.locator('[data-block="buttons"] .error-slot');
  await expect(slot).toBeVisible();
  await expect(slot).toHaveAttribute('role', 'alert');
  await expect(slot).toHaveText(BUSY_TEXT);
  await expect(btn).not.toHaveAttribute('data-state', /.*/, { timeout: 2000 });
  await page.locator('#slow').click();
  await expect(page.locator('#slow')).toHaveAttribute('data-state', 'ok', { timeout: 3000 });
  await expect(slot).toBeHidden();
});

test('a click action that fails flashes red; busy from outside shows the busy label', async ({ page }) => {
  await open(page);
  const fail = page.locator('#click-fail');
  await fail.click();
  await expect(fail).toHaveAttribute('data-state', 'busy');
  await expect(fail.locator('.btn-label')).toHaveText('Failing…');
  await expect(fail).toHaveAttribute('data-state', 'fail', { timeout: 2000 });
  await expect(fail.locator('.btn-label')).toHaveText('Click fails');

  const ext = page.locator('#external');
  await page.locator('#external-busy').check();
  await expect(ext).toHaveAttribute('data-state', 'busy');
  await expect(ext).toBeDisabled();
  await expect(ext.locator('.btn-label')).toHaveText('Streaming…');
  await page.locator('#external-busy').uncheck();
  await expect(ext).not.toHaveAttribute('data-state', /.*/);
  await expect(ext.locator('.btn-label')).toHaveText('External');
});

test('the model section: a marked button and link, and the activity indicator idle, waiting and busy', async ({ page }) => {
  await open(page);
  const described = 'Calls the model: uses your credits and takes a moment.';
  const marked = page.locator('#model-call');
  await expect(marked).toHaveAccessibleName('Ask the model');
  await expect(marked).toHaveAccessibleDescription(described);
  await expect(marked.locator('svg.lucide-sparkles')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'A marked link' })).toHaveAccessibleDescription(described);
  await expect(page.locator('#model-activity-idle [role="status"]')).toHaveText('model idle');
  await expect(page.locator('#model-activity-waiting [role="status"]')).toHaveText('waiting for the model…');
  const busy = page.locator('#model-activity-busy [role="status"]');
  await expect(busy).toHaveText('writing… +1');
  await expect(busy.getByRole('link', { name: 'writing… +1' })).toHaveAttribute('href', '#model-activity-busy');
});

test('confirm: OK runs the action; Cancel and Esc do not', async ({ page }) => {
  await open(page);
  const btn = page.locator('#confirmed');
  const dialog = page.locator('#confirm-dialog');

  await btn.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Are you sure?');
  await expect(dialog).toContainText('Really run it?');
  await dialog.locator('[data-confirm-cancel]').click();
  await expect(dialog).toBeHidden();
  await expect(btn.locator('.btn-label')).toHaveText('Confirmed (0)');

  await btn.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(btn.locator('.btn-label')).toHaveText('Confirmed (0)');

  await btn.click();
  await expect(dialog.locator('[data-confirm-ok]')).toBeFocused();
  await dialog.locator('[data-confirm-ok]').click();
  await expect(dialog).toBeHidden();
  await expect(btn.locator('.btn-label')).toHaveText('Confirmed (1)');
  await expect(btn).toHaveAttribute('data-state', 'ok');
});

test('a dialog animates on open, and not with reduced motion', async ({ page }) => {
  await open(page);
  const dialog = page.locator('#confirm-dialog');
  const btn = page.locator('#confirmed');
  await btn.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => getComputedStyle(el).animationName)).not.toBe('none');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await btn.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('the server sees its real http origin, and same-origin posts work from 127.0.0.1 and from localhost', async ({ page }) => {
  await open(page);
  await expect(page.locator('#kit')).toHaveAttribute('data-origin', ORIGIN);
  for (const base of [ORIGIN, 'http://localhost:4399']) {
    await page.goto(`${base}/dev/kit`);
    await page.waitForLoadState('networkidle');
    const btn = page.locator('#slow');
    await btn.click();
    await expect(btn).toHaveAttribute('data-state', 'ok', { timeout: 3000 });
    await typeAtEnd(page, ` From ${new URL(base).hostname}.`);
    await expect(notesField(page)).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  }
});

test('autosave endpoints answer 204, or the refusal as plain text', async ({ page, request }) => {
  await open(page);
  const { storyId, threadId } = await ids(page);
  const ok = await autosave(request, `/api/stories/${storyId}/autosave`, 'notes', STORY_NOTES);
  expect(ok.status()).toBe(204);

  const cases: [string, string, number, string][] = [
    [`/api/stories/${storyId}/autosave`, 'colour', 400, 'Unknown story field: colour'],
    [`/api/stories/${storyId}/autosave`, 'title', 400, 'Title cannot be empty.'],
    ['/api/stories/9999/autosave', 'notes', 404, 'Story not found'],
    [`/api/threads/${threadId}/autosave`, 'guide', 409, ACCEPTED_TEXT],
    [`/api/threads/${threadId}/autosave`, 'question', 409, ACCEPTED_TEXT],
    [`/api/threads/${threadId}/autosave`, 'notes', 400, 'Unknown thread field: notes'],
    ['/api/threads/9999/autosave', 'guide', 404, 'Thread not found'],
    ['/api/drafts/9999/autosave', 'text', 404, 'Draft not found'],
    ['/api/drafts/9999/autosave', 'body', 400, 'Unknown draft field: body'],
  ];
  // a cross-site form post meets SvelteKit's own origin check first; anything else (JSON here) meets the guard
  const foreign = await request.post(`/api/stories/${storyId}/autosave`, { form: { field: 'notes', value: 'x' }, headers: { origin: 'http://evil.example' } });
  expect([foreign.status(), await foreign.text()]).toEqual([403, 'Cross-site POST form submissions are forbidden']);
  const foreignJson = await request.post(`/api/stories/${storyId}/autosave`, { data: { field: 'notes', value: 'x' }, headers: { origin: 'http://evil.example' } });
  expect([foreignJson.status(), await foreignJson.text()]).toEqual([403, 'Forbidden: cross-site request refused.']);
  for (const [path, field, status, text] of cases) {
    const res = await autosave(request, path, field, '');
    expect({ path, field, status: res.status(), text: await res.text() }).toEqual({ path, field, status, text });
    expect(res.headers()['content-type']).toBe('text/plain; charset=utf-8');
  }
});

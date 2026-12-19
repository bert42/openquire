import { expect, test, type Page } from '@playwright/test';
import { CHAPTER_TITLES, openChapters } from './fixtures';

const fieldOf = (page: Page, id: string) => page.locator('[data-autosave]', { has: page.locator(`#${id}`) });
const toastOf = (page: Page, text: string) => page.locator('#toaster li', { hasText: text });

/** Opens the seeded story's first chapter from the storyline. */
async function openFirstChapter(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('a.story-card', { hasText: 'The Lighthouse Ledger' }).click();
  await openChapters(page);
  await page.locator('#storyline').getByRole('link', { name: CHAPTER_TITLES[0] }).click();
  await expect(page).toHaveURL(/\/chapters\/\d+$/);
  await page.waitForLoadState('networkidle');
}

// Runs against the shared seeded server: the edit is undone by restoring the original revision.
test.describe.configure({ mode: 'serial' });

test('the chapter page shows the rendered text in the reading measure', async ({ page }) => {
  await openFirstChapter(page);
  await expect(page.getByRole('heading', { name: CHAPTER_TITLES[0], level: 1 })).toBeVisible();
  const text = page.locator('.chapter-text');
  await expect(text.locator('p')).toHaveText('The lamp room smelled of salt and cold brass. Mara counted the ledger twice.');
  // the text's own heading repeats the page title, so it is hidden
  await expect(text.locator('h1')).toBeHidden();
  await expect(text).toHaveCSS('font-family', /^"?Source Serif 4 Variable/);
  // the font is the app's own file, and it is the one the text is drawn in
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('17px "Source Serif 4 Variable"'))).toBe(true);
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.family.includes('Source Serif 4') && f.status === 'loaded').length)).toBeGreaterThan(0);
  expect(await text.evaluate((el) => getComputedStyle(el).maxWidth)).not.toBe('none');
  await expect(page.locator('#storyline li[aria-current="true"]')).toHaveText(new RegExp(CHAPTER_TITLES[0]!));
  await expect(page.locator('[data-crumb]')).toHaveText(`The Lighthouse Ledger › ${CHAPTER_TITLES[0]}`);
  await expect(page.locator('#left').getByRole('link', { name: '← The Lighthouse Ledger' })).toBeVisible();
});

test('an unknown chapter is a 404', async ({ page }) => {
  expect((await page.goto('/chapters/99999'))?.status()).toBe(404);
  expect((await page.goto('/chapters/99999/revisions'))?.status()).toBe(404);
});

test('editing saves the text as a revision, and restoring the original brings it back', async ({ page }) => {
  await openFirstChapter(page);
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\?edit=1$/);
  const box = page.getByLabel('Chapter text (Markdown)');
  await expect(box).toHaveValue(/^# Chapter One · Low Tide\n\nThe lamp room smelled/);
  await box.fill('# Chapter One · Low Tide\n\nRewritten by the e2e test.');
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await page.getByRole('link', { name: 'Done editing' }).click();
  await expect(page).toHaveURL(/\/chapters\/\d+$/);
  await expect(page.locator('.chapter-text p')).toHaveText('Rewritten by the e2e test.');

  await page.getByRole('link', { name: 'Revisions' }).click();
  await expect(page).toHaveURL(/\/revisions$/);
  await expect(page.getByRole('heading', { name: `Revisions of ${CHAPTER_TITLES[0]}`, level: 1 })).toBeVisible();
  const items = page.locator('.timeline > li');
  // newest first: the edit, then the original
  await expect(items.first()).toContainText('edit');
  await expect(items.last()).toContainText('create');
  await items.last().locator('summary').click();
  await expect(items.last().locator('.chapter-text')).toContainText('The lamp room smelled of salt');
  await page.waitForLoadState('networkidle');
  await items.last().getByRole('button', { name: 'Restore this text' }).click();
  const dialog = page.locator('#confirm-dialog');
  await expect(dialog).toContainText(`Restore this version of "${CHAPTER_TITLES[0]}"? The current text is kept as a revision.`);
  await dialog.locator('[data-confirm-ok]').click();
  await expect(page).toHaveURL(/\/chapters\/\d+$/);
  await expect(toastOf(page, 'Revision restored')).toBeVisible();
  await expect(page.locator('.chapter-text p')).toHaveText('The lamp room smelled of salt and cold brass. Mara counted the ledger twice.');
  // the replaced text was kept as a revision
  await page.getByRole('link', { name: 'Revisions' }).click();
  await expect(page.locator('.timeline > li')).toHaveCount(3);
});

test('a heading change renames the chapter in the storyline once saved', async ({ page }) => {
  await openFirstChapter(page);
  await page.getByRole('link', { name: 'Edit' }).click();
  const box = page.getByLabel('Chapter text (Markdown)');
  const original = await box.inputValue();
  await box.fill(original.replace('Low Tide', 'Ebb'));
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect(page.locator('#storyline').getByRole('link', { name: 'Chapter One · Ebb' })).toBeVisible();
  await box.fill(original);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect(page.locator('#storyline').getByRole('link', { name: CHAPTER_TITLES[0] })).toBeVisible();
});

test('the Title box rewrites the heading line, and an empty title gives the chapter its number back', async ({ page }) => {
  await openFirstChapter(page);
  await page.getByRole('link', { name: 'Edit' }).click();
  const box = page.getByLabel('Chapter text (Markdown)');
  const title = page.getByLabel('Title', { exact: true });
  const original = await box.inputValue();
  await expect(title).toHaveValue(CHAPTER_TITLES[0]!);

  await title.fill('Low Tide');
  await expect(box).toHaveValue(/^# Low Tide\n\nThe lamp room smelled/);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect(page.locator('#storyline').getByRole('link', { name: 'Low Tide', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Low Tide', level: 1 })).toBeVisible();

  await title.fill('');
  await expect(box).toHaveValue(/^The lamp room smelled/);
  await expect(page.locator('#storyline').getByRole('link', { name: 'Chapter 1', exact: true })).toBeVisible();
  await expect(title).toHaveAttribute('placeholder', 'Chapter 1');

  // a heading typed in the text shows in the Title box
  await box.fill(original);
  await expect(title).toHaveValue(CHAPTER_TITLES[0]!);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect(page.locator('#storyline').getByRole('link', { name: CHAPTER_TITLES[0] })).toBeVisible();
});

test('Done editing with a failed save stays in the editor, keeps the text and shows the reason', async ({ page }) => {
  await openFirstChapter(page);
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\?edit=1$/);
  const box = page.getByLabel('Chapter text (Markdown)');
  const original = await box.inputValue();
  await page.route('**/api/chapters/*/autosave', (route) =>
    route.fulfill({ status: 400, contentType: 'text/plain; charset=utf-8', body: 'Refused by the e2e test.' }),
  );
  await box.fill(`${original}\n\nNot saved yet.`);
  // before the autosave pause ends: Done editing has to save first, and the save fails
  await page.getByRole('link', { name: 'Done editing' }).click();
  await expect(page.locator('#chapter-body-save-error')).toHaveText('Refused by the e2e test.');
  await expect(page).toHaveURL(/\?edit=1$/);
  await expect(box).toHaveValue(/Not saved yet\.$/);
  await page.unroute('**/api/chapters/*/autosave');
  // typed back to what the server holds: nothing left to save
  await box.fill(original);
  await expect(fieldOf(page, 'chapter-body')).not.toHaveAttribute('data-state');
  await page.reload();
  await expect(page.getByLabel('Chapter text (Markdown)')).toHaveValue(original);
});

test('moving a chapter from the storyline on a chapter page stays on that page', async ({ page }) => {
  await openFirstChapter(page);
  const url = page.url();
  const rows = page.locator('#storyline .chapter-list > li');
  await rows.first().hover();
  await page.getByRole('button', { name: `Move "${CHAPTER_TITLES[0]}" down` }).click();
  await expect(rows.locator('a')).toHaveText([CHAPTER_TITLES[1]!, CHAPTER_TITLES[0]!, CHAPTER_TITLES[2]!]);
  expect(page.url()).toBe(url);
  await expect(page.getByRole('heading', { name: CHAPTER_TITLES[0], level: 1 })).toBeVisible();
  await rows.nth(1).hover();
  await page.getByRole('button', { name: `Move "${CHAPTER_TITLES[0]}" up` }).click();
  await expect(rows.locator('a')).toHaveText(CHAPTER_TITLES);
  expect(page.url()).toBe(url);
});

/** ~130 KB of synthetic accented prose: far over 64 KiB however it is encoded. */
const LONG_PROSE = Array.from({ length: 1400 }, (_, i) => `Ő a(z) ${i}. bekezdés: a világítótorony lámpája még égett, és Mara újraszámolta a főkönyvet.`).join('\n\n');

/** Opens the first chapter's edit box; returns it and the text the server holds. */
async function editFirstChapter(page: Page) {
  await openFirstChapter(page);
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page).toHaveURL(/\?edit=1$/);
  const box = page.getByLabel('Chapter text (Markdown)');
  return { box, original: await box.inputValue() };
}

/** Puts the first chapter's text back (the shared server). */
async function putBack(page: Page, original: string): Promise<void> {
  const box = page.getByLabel('Chapter text (Markdown)');
  await box.fill(original);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
}

test('a chapter edit far over 64 KiB of accented text saves, and Done shows it, also after a reload', async ({ page }) => {
  const { box, original } = await editFirstChapter(page);
  const long = `# ${CHAPTER_TITLES[0]}\n\n${LONG_PROSE}`;
  expect(encodeURIComponent(long).length).toBeGreaterThan(64 * 1024);
  await box.fill(long);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  await expect(page.locator('#chapter-body-save-error')).toBeHidden();
  await page.getByRole('link', { name: 'Done editing' }).click();
  await expect(page).toHaveURL(/\/chapters\/\d+$/);
  await expect(page.locator('.chapter-text p').last()).toHaveText(/1399\. bekezdés/);
  await page.reload();
  await expect(page.locator('.chapter-text p')).toHaveCount(1400);
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Chapter text (Markdown)')).toHaveValue(long);
  await putBack(page, original);
});

test('typing far over 64 KiB and reloading at once keeps the text, and the server gets it', async ({ page }) => {
  const { box, original } = await editFirstChapter(page);
  const long = `# ${CHAPTER_TITLES[0]}\n\nReloaded at once.\n\n${LONG_PROSE}`;
  await box.fill(long);
  await expect(fieldOf(page, 'chapter-body')).toHaveAttribute('data-state', 'pending');
  await page.reload();
  await expect(page.getByLabel('Chapter text (Markdown)')).toHaveValue(long);
  await expect(fieldOf(page, 'chapter-body')).not.toHaveAttribute('data-state', /pending|failed/, { timeout: 5000 });
  // a fresh tab (no session storage) gets the text from the server
  const fresh = await page.context().newPage();
  await fresh.goto(page.url());
  await expect(fresh.getByLabel('Chapter text (Markdown)')).toHaveValue(long);
  await fresh.close();
  await putBack(page, original);
});

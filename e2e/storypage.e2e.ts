import { expect, test, type Page } from '@playwright/test';
import { CHAPTER_TITLES, IDEA_PAD, openChapters, seedIds, STORY_NOTES } from './fixtures';

const fieldOf = (page: Page, id: string) => page.locator('[data-autosave]', { has: page.locator(`#${id}`) });
const rows = (page: Page) => page.locator('#storyline .chapter-list > li');

/**
 * Opens a seeded story from the Stories page and returns its id.
 * @param page the page
 * @param title the story's title
 */
async function openStory(page: Page, title = 'The Lighthouse Ledger'): Promise<number> {
  await page.goto('/');
  await page.locator('a.story-card', { hasText: title }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  return Number(/\/stories\/(\d+)/.exec(page.url())![1]);
}

// These tests run against the shared seeded server: every change they make is put back before they end.
test.describe.configure({ mode: 'serial' });

test('the strip comes first, then the guide and draft, then brainstorm', async ({ page }) => {
  await openStory(page);
  const order = await page.locator('#context-strip, #guide-draft, #brainstorm').evaluateAll((els) => els.map((e) => e.id));
  expect(order).toEqual(['context-strip', 'guide-draft', 'brainstorm']);
});

test('story notes open from the strip, autosave, fold with Close and Esc, and keep a pending save', async ({ page }) => {
  await openStory(page);
  const strip = page.locator('#context-strip');
  await expect(strip).toHaveAttribute('aria-label', 'Sent with every request');
  const chip = strip.getByRole('button', { name: 'Story notes', exact: true });
  await expect(page.locator('#story-notes')).toHaveCount(0);
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  const notes = page.locator('#story-notes');
  await expect(notes).toBeVisible();
  await expect(notes).toHaveValue(STORY_NOTES);
  // the box has its own scroll inside a bounded height
  expect(await notes.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThanOrEqual(352 + 2);

  // a pending save is flushed by Close, and focus goes back to the chip
  await notes.fill(`${STORY_NOTES} The lamp still turns.`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(notes).toBeHidden();
  await expect(chip).toBeFocused();
  await page.reload();
  await expect(page.locator('#story-notes')).toHaveCount(0);
  await page.locator('#context-strip').getByRole('button', { name: 'Story notes', exact: true }).click();
  await expect(page.locator('#story-notes')).toHaveValue(`${STORY_NOTES} The lamp still turns.`);

  // Esc with focus in the field folds it too
  await page.locator('#story-notes').press('Escape');
  await expect(page.locator('#story-notes')).toBeHidden();
  await page.locator('#context-strip').getByRole('button', { name: 'Story notes', exact: true }).click();
  await page.locator('#story-notes').fill(STORY_NOTES);
  await expect(fieldOf(page, 'story-notes')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('#story-notes')).toBeHidden();
});

test('a notes text in the caps shape gets a chip per heading; a chip opens at its line', async ({ page, request, baseURL }) => {
  const id = await openStory(page);
  const filler = Array.from({ length: 30 }, (_, i) => `- setting line ${i + 1}`).join('\n');
  const shape = `SETTING\n\n${filler}\n\nPEOPLE\n\n- Mara: the keeper\n\nSOUNDS\n\n- the gulls cry over the water\n`;
  const beforePeople = `SETTING\n\n${filler}\n\n`;
  const set = await request.post(`/api/stories/${id}/autosave`, { form: { field: 'notes', value: shape }, headers: { origin: baseURL! } });
  expect(set.status()).toBe(204);
  await page.reload();
  const strip = page.locator('#context-strip');
  await expect(strip.getByRole('button', { name: 'SETTING', exact: true })).toBeVisible();
  const people = strip.getByRole('button', { name: 'PEOPLE', exact: true });
  await expect(people).toBeVisible();
  await expect(strip.getByRole('button', { name: 'SOUNDS', exact: true })).toBeVisible();
  await people.click();
  const field = page.locator('#story-notes');
  await expect(field).toHaveValue(shape);
  const caret = await field.evaluate((e) => (e as HTMLTextAreaElement).selectionStart);
  expect(shape.slice(0, caret)).toBe(beforePeople);
  expect(await field.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  // folding with the pressed chip
  await people.click();
  await expect(field).toBeHidden();
  await expect(people).toBeFocused();
  // put the seeded notes back
  const reset = await request.post(`/api/stories/${id}/autosave`, { form: { field: 'notes', value: STORY_NOTES }, headers: { origin: baseURL! } });
  expect(reset.status()).toBe(204);
  await page.reload();
});

test('twelve headings stay on one row of seven chips and +N; a deleted heading leaves no stale chip; blank notes offer + add notes', async ({ page, request, baseURL }) => {
  const id = await openStory(page);
  const setNotes = async (value: string) => {
    const res = await request.post(`/api/stories/${id}/autosave`, { form: { field: 'notes', value }, headers: { origin: baseURL! } });
    expect(res.status()).toBe(204);
    await page.reload();
    await page.waitForLoadState('networkidle');
  };
  const twelve = Array.from({ length: 12 }, (_, i) => `SECTION ${String.fromCharCode(65 + i)}\n\n- a line\n`).join('\n');
  await setNotes(twelve);
  const strip = page.locator('#context-strip');
  const chips = strip.locator('[data-row="notes"] [data-notes-chip]');
  await expect(chips).toHaveCount(8);
  await expect(chips.nth(6)).toHaveText('SECTION G');
  await expect(chips.nth(7)).toHaveText('+5');
  // the strip is still three thin rows: nowhere near the height the notes themselves would take
  expect(await strip.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(220);  // the label sits beside the chips, as in the other rows, also when they wrap
  const label = await strip.locator('[data-row="notes"] .row-label').boundingBox();
  const first = await chips.first().boundingBox();
  expect(Math.abs(label!.y - first!.y)).toBeLessThan(12);
  // +N opens the notes at the top
  await chips.nth(7).click();
  const field = page.locator('#story-notes');
  await expect(field).toBeVisible();
  expect(await field.evaluate((e) => e.scrollTop)).toBe(0);
  expect(await field.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThanOrEqual(354);

  // open at a section, then delete that heading: after the save its chip is gone and none is pressed for a line that left
  await strip.getByRole('button', { name: 'SECTION B', exact: true }).click();
  await field.fill(twelve.replace('SECTION B\n\n- a line\n\n', ''));
  await expect(fieldOf(page, 'story-notes')).toHaveAttribute('data-state', 'saved', { timeout: 4000 });
  await expect(strip.getByRole('button', { name: 'SECTION B', exact: true })).toHaveCount(0);
  await expect(strip.locator('[data-notes-chip][aria-pressed="true"]')).toHaveCount(0);
  await expect(field).toBeVisible();

  // all text gone: one dashed chip, and the field stays open while it is being typed in
  await field.fill('');
  await expect(fieldOf(page, 'story-notes')).toHaveAttribute('data-state', 'saved', { timeout: 4000 });
  await page.reload();
  await expect(page.locator('#context-strip [data-notes-chip]')).toHaveCount(1);
  await expect(page.locator('#context-strip [data-notes-chip]')).toHaveText('+ add notes');
  await setNotes(STORY_NOTES);
});

test('the storyline lists the chapters and highlights the latest accepted one', async ({ page }) => {
  await openStory(page);
  await openChapters(page);
  // the tab names it Chapters; the list itself is labelled for assistive tech
  await expect(page.locator('#storyline')).toHaveAttribute('aria-label', 'Storyline');
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES);
  await expect(page.locator('#storyline li[aria-current="true"]')).toHaveText(new RegExp(CHAPTER_TITLES[2]!));
  await expect(page.locator('#storyline li[aria-current="true"]')).toHaveCount(1);
});

test('chapter actions show on hover', async ({ page }) => {
  await openStory(page);
  await openChapters(page);
  const actions = rows(page).nth(1).locator('.chapter-actions');
  await expect(actions).toHaveCSS('opacity', '0');
  await rows(page).nth(1).hover();
  await expect(actions).toHaveCSS('opacity', '1');
  // the first has no Move up, the last no Move down
  await expect(rows(page).first().getByRole('button', { name: /up$/ })).toHaveCount(0);
  await expect(rows(page).last().getByRole('button', { name: /down$/ })).toHaveCount(0);
});

test('moving a chapter down and back up restores the order', async ({ page }) => {
  await openStory(page);
  await openChapters(page);
  await rows(page).first().hover();
  await page.getByRole('button', { name: `Move "${CHAPTER_TITLES[0]}" down` }).click();
  await expect(rows(page).locator('a')).toHaveText([CHAPTER_TITLES[1]!, CHAPTER_TITLES[0]!, CHAPTER_TITLES[2]!]);
  await rows(page).nth(1).hover();
  await page.getByRole('button', { name: `Move "${CHAPTER_TITLES[0]}" up` }).click();
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES);
  await page.reload();
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES);
});

test('a deleted chapter goes to the trash after a confirm, and Restore brings it back', async ({ page }) => {
  await openStory(page);
  await openChapters(page);
  const dialog = page.locator('#confirm-dialog');
  await rows(page).last().hover();
  await page.getByRole('button', { name: `Delete "${CHAPTER_TITLES[2]}"` }).click();
  await expect(dialog).toContainText(`Delete "${CHAPTER_TITLES[2]}"? It moves to the trash and can be restored.`);
  // Cancel keeps it
  await dialog.locator('[data-confirm-cancel]').click();
  await expect(rows(page)).toHaveCount(3);
  await rows(page).last().hover();
  await page.getByRole('button', { name: `Delete "${CHAPTER_TITLES[2]}"` }).click();
  await expect(dialog.locator('[data-confirm-ok]')).toHaveText('Delete');
  await dialog.locator('[data-confirm-ok]').click();
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES.slice(0, 2));

  await page.locator('#storyline').getByRole('link', { name: 'Trash' }).click();
  await expect(page).toHaveURL(/\/stories\/\d+\/trash$/);
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
  const item = page.locator('.trash-items > li', { hasText: CHAPTER_TITLES[2]! });
  await expect(item).toContainText('deleted just now');
  await page.waitForLoadState('networkidle');
  await item.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('The trash is empty')).toBeVisible();
  // the storyline on the trash page follows
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES);

  await page.locator('[data-rail]').getByRole('link', { name: 'Write', exact: true }).click();
  await expect(rows(page).locator('a')).toHaveText(CHAPTER_TITLES);
  await expect(page.locator('#storyline li[aria-current="true"]')).toHaveText(new RegExp(CHAPTER_TITLES[2]!));
});

test('the idea pad autosaves', async ({ page }) => {
  await openStory(page);
  const pad = page.locator('#idea-pad');
  await expect(page.locator('#right')).toContainText('Loose ideas');
  await expect(page.locator('#right')).toContainText('private · never sent');
  await expect(pad).toHaveValue(IDEA_PAD);
  await pad.fill(`${IDEA_PAD}\n\nThe keeper kept a second ledger.`);
  await expect(fieldOf(page, 'idea-pad')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await page.reload();
  await expect(page.locator('#idea-pad')).toHaveValue(`${IDEA_PAD}\n\nThe keeper kept a second ledger.`);
  await page.locator('#idea-pad').fill(IDEA_PAD);
  await expect(fieldOf(page, 'idea-pad')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
});

test('appending to the idea pad adds the text under the chapter; an empty selection is refused', async ({ page, request, baseURL }) => {
  const id = await openStory(page);
  const headers = { origin: baseURL!, 'x-sveltekit-action': 'true', accept: 'application/json' };
  const refused = await request.post(`/stories/${id}?/appendToPad`, { form: { text: '  ', chapter: '4' }, headers });
  const refusal = await refused.json();
  expect(refusal).toMatchObject({ type: 'failure', status: 400 });
  expect(refusal.data).toContain('Nothing to add to the idea pad.');
  const ok = await request.post(`/stories/${id}?/appendToPad`, { form: { text: 'A gull on the lamp.', chapter: '4' }, headers });
  const body = await ok.json();
  expect(body.type).toBe('success');
  expect(body.data).toContain('Saved to idea pad');
  await page.reload();
  await expect(page.locator('#idea-pad')).toHaveValue(/A gull on the lamp\./);
  const reset = await request.post(`/api/stories/${id}/autosave`, { form: { field: 'idea_pad', value: IDEA_PAD }, headers: { origin: baseURL! } });
  expect(reset.status()).toBe(204);
});

test('the context meter shows the estimate against the model limit', async ({ page }) => {
  await openStory(page);
  const meter = page.locator('[data-meter]');
  await expect(meter).toHaveAttribute('role', 'meter');
  await expect(meter).toContainText('≈');
  await expect(meter).toContainText('/ 32000');
  await expect(meter).toHaveAttribute('data-level', 'ok');
});

test('the meter is in the strip and follows a notes save', async ({ page }) => {
  await openStory(page);
  const meter = page.locator('[data-meter]');
  await expect(page.locator('#context-strip #meter')).toBeVisible();
  const before = Number(/≈(\d+)/.exec((await meter.textContent()) ?? '')![1]);
  await page.locator('#context-strip').getByRole('button', { name: 'Story notes', exact: true }).click();
  await page.locator('#story-notes').fill(`${STORY_NOTES} ${'The tide rose over the causeway. '.repeat(20)}`);
  await expect(fieldOf(page, 'story-notes')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect.poll(async () => Number(/≈(\d+)/.exec((await meter.textContent()) ?? '')![1])).toBeGreaterThan(before);
  await page.locator('#story-notes').fill(STORY_NOTES);
  await expect(fieldOf(page, 'story-notes')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  await expect.poll(async () => Number(/≈(\d+)/.exec((await meter.textContent()) ?? '')![1])).toBe(before);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
});

test('a chapter point of view is chosen beside the guide, survives a reload and reaches the request', async ({ page }) => {
  await openStory(page);
  const pov = page.locator('#guide-draft .pov');
  await expect(pov).toContainText('Point of view');
  await expect(pov).toContainText('follows the story');
  await pov.getByRole('radio', { name: 'Mara Quill' }).check();
  await expect(pov).toContainText("use the story's");
  await expect(pov.getByRole('radio', { name: 'Mara Quill' })).toBeChecked();
  await expect(page.locator('#context-strip [data-row="sent"]')).toContainText("from Mara Quill's point of view");

  await page.reload();
  const again = page.locator('#guide-draft .pov');
  await expect(again.getByRole('radio', { name: 'Mara Quill' })).toBeChecked();
  await expect(again).toContainText("use the story's");

  await page.locator('#guide').fill('Write the next chapter from Mara.');
  await page.locator('#generate-btn').click();
  await expect(page.locator('#generate-btn')).toHaveText('Generate', { timeout: 20_000 });
  await page.locator('#draft-card').getByRole('link', { name: 'what was sent' }).click();
  const sent = page.locator('#draft-card .sent-view');
  await expect(sent).toContainText('## Point of view');
  await expect(sent).toContainText('Mara Quill');

  // the review screen's selection bar says whose eyes the draft was written through
  // opened by address: Editor check on the card would start a check as well
  await page.goto(`/review/${await page.locator('#draft-card').getAttribute('data-draft')}`);
  await expect(page).toHaveURL(/\/review\/\d+$/);
  await page.getByRole('button', { name: 'Select paragraph 1', exact: true }).click();
  await expect(page.locator('#selection-bar')).toContainText("from Mara Quill's point of view");
  await page.goBack();
  await expect(page.locator('#guide-draft .pov')).toContainText("use the story's");

  // use the story's returns this chapter to following
  await page.locator('#guide-draft .pov').getByRole('button', { name: "use the story's" }).click();
  await expect(page.locator('#guide-draft .pov')).toContainText('follows the story');
  await expect(page.locator('#guide-draft .pov').getByRole('radio', { name: 'Narrator' })).toBeChecked();

  // put the guide back so the shared story's meter is as the other tests expect
  await page.locator('#guide').fill('');
  await expect(fieldOf(page, 'guide')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
});

test('the cast chips open the cast page, and + add opens the picker on arrival', async ({ page }) => {
  const id = await openStory(page);
  const strip = page.locator('#context-strip');
  const mara = strip.getByRole('link', { name: 'Mara Quill' });
  await expect(mara).toHaveAttribute('href', new RegExp(`/stories/${id}/cast\\?member=\\d+$`));
  await strip.getByRole('link', { name: '+ add', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/stories/${id}/cast\\?add=1$`));
  await expect(page.getByRole('button', { name: '+ Add from library' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-block="cast-picker"]')).toBeVisible();
});

test('a story without a model limit shows a neutral token chip, and an empty storyline', async ({ page }) => {
  await openStory(page, 'The Empty Shelf');
  await openChapters(page);
  await expect(page.locator('.meter-chip')).toHaveText(/^≈\d+ tok$/);
  await expect(page.locator('[role="meter"]')).toHaveCount(0);
  await expect(page.locator('#storyline')).toContainText('No chapters yet');
  await expect(page.locator('#storyline').getByRole('link', { name: 'Import chapters' })).toBeVisible();
  // empty notes get one dashed chip, and the field is not in the page until it is opened
  await expect(page.locator('#context-strip').getByRole('button', { name: '+ add notes', exact: true })).toBeVisible();
  await expect(page.locator('#story-notes')).toHaveCount(0);
});

test('story settings follow an in-app move to another story\'s settings: fields and saves belong to that story', async ({ page }) => {
  const { storyId, emptyStoryId } = seedIds();
  await page.goto(`/stories/${storyId}/settings`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#story-title')).toHaveValue('The Lighthouse Ledger');
  // an in-app link to the other story's settings: SvelteKit keeps the page component and only changes its data
  await page.evaluate((href) => {
    const a = Object.assign(document.createElement('a'), { href, id: 'e2e-hop', textContent: 'hop' });
    document.getElementById('story-settings')!.append(a);
  }, `/stories/${emptyStoryId}/settings`);
  const loads: string[] = [];
  page.on('load', () => loads.push(page.url()));
  await page.locator('#e2e-hop').click();
  await expect(page).toHaveURL(new RegExp(`/stories/${emptyStoryId}/settings$`));
  expect(loads).toEqual([]); // no full page load
  await expect(page.locator('#story-title')).toHaveValue('The Empty Shelf');

  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST') posts.push(new URL(r.url()).pathname);
  });
  const byline = page.locator('#story-byline');
  const before = await byline.inputValue();
  await byline.fill(`${before} (e2e)`);
  await expect(fieldOf(page, 'story-byline')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
  expect(posts).toEqual([`/api/stories/${emptyStoryId}/autosave`]);
  await byline.fill(before);
  await expect(fieldOf(page, 'story-byline')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
});

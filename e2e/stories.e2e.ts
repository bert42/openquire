import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedIds } from './fixtures';

const FRESH_PORT = 4412;
const FRESH = `http://127.0.0.1:${FRESH_PORT}`;

const fieldOf = (page: Page, id: string) => page.locator('[data-autosave]', { has: page.locator(`#${id}`) });
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cardOf = (page: Page, title: string) => page.locator('a.story-card').filter({ has: page.locator('.story-card-title', { hasText: new RegExp(`^${escapeRegExp(title)}$`) }) });

/**
 * Opens a story from the Stories page by clicking its card.
 * @param page the page
 * @param title the story's title
 */
async function openStory(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await cardOf(page, title).click();
  await expect(page).toHaveURL(/\/stories\/\d+$/);
  await page.waitForLoadState('networkidle');
}

/**
 * Adds a named character on the New story form with + New character; her chip comes selected.
 * @param page the page, on /stories/new
 * @param name the new character's name
 */
async function addNewCharacter(page: Page, name: string): Promise<void> {
  const who = page.getByRole('group', { name: 'Who is in it?' });
  await who.getByRole('button', { name: '+ New character' }).click();
  await who.getByLabel('New character name').fill(name);
  await who.getByLabel('New character name').press('Enter');
  await expect(who.getByRole('checkbox', { name })).toBeChecked();
}

/** Opens a story's settings through the story rail. */
async function openStorySettings(page: Page, title: string): Promise<void> {
  await openStory(page, title);
  await page.locator('[data-rail]').getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.waitForLoadState('networkidle');
}

// The seeded server (4399) is only read here. Everything that writes runs against a second server on an empty
// database, so no other e2e file sees a changed story and the empty state can be tested at all.
test.describe('on a fresh database', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: FRESH });

  let server: ChildProcess;
  let dir = '';

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-fresh-'));
    server = spawn('bun', ['./build'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: { ...process.env, OPENQUIRE_DB: join(dir, 'openquire.db'), HOST: '127.0.0.1', PORT: String(FRESH_PORT), OPENQUIRE_PORT: String(FRESH_PORT), ORIGIN: FRESH },
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(FRESH)).status === 200) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('the fresh-database app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('an empty database shows the welcome line and only the New story card', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(`${FRESH}/`);
    await expect(page.getByText('No stories yet. Start the first one.')).toBeVisible();
    await expect(page.locator('a.story-card')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /New story/ })).toBeVisible();
    await expect(page.getByLabel('Title')).toHaveCount(0);
  });

  test('the New story card opens the form', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: /New story/ }).click();
    await expect(page).toHaveURL(/\/stories\/new$/);
    await expect(page.getByRole('heading', { name: 'New story' })).toBeVisible();
    await expect(page.getByLabel('Title')).toBeVisible();
  });

  test('a blank title is refused with a message and what was typed stays', async ({ page }) => {
    await page.goto('/stories/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Title').fill('   ');
    const who = page.getByRole('group', { name: 'Who is in it?' });
    await expect(who.getByText('Pick any number, or none and add them later.')).toBeVisible();
    await addNewCharacter(page, 'Mara');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page.locator('.error-slot')).toHaveText('Title is required.');
    await expect(page.getByLabel('Title')).toHaveValue('   ');
    await expect(who.getByRole('checkbox', { name: 'Mara' })).toBeChecked();
    await expect(page).toHaveURL(/\/stories\/new$/);
    // nothing was created by the refusal
    await page.goto('/characters');
    await expect(page.locator('.character-card')).toHaveCount(0);
  });

  test('creating a story lands on its page; the Stories page shows its card', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: /New story/ }).click();
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Title').fill('Salt and Signal');
    await addNewCharacter(page, 'Mara');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    await expect(page.getByRole('heading', { name: 'Salt and Signal', level: 1 })).toBeVisible();
    await expect(page.locator('#context-strip .cast-chip > span:last-child')).toHaveText(['Mara']);
    // the rail holds only this story's links
    await expect(page.locator('[data-rail]').getByRole('navigation', { name: 'Stories' })).toHaveCount(0);
    // the Stories page lists it, and / does not redirect
    await page.goto('/');
    await expect(page).toHaveURL(`${FRESH}/`);
    const card = cardOf(page, 'Salt and Signal');
    await expect(card).toContainText('with Mara');
    await expect(card).toContainText('0 chapters');
    await card.click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
  });

  test('an unknown story is a 404', async ({ page }) => {
    const res = await page.goto('/stories/9999');
    expect(res?.status()).toBe(404);
  });

  test('story settings autosave: a reload shows the typed values', async ({ page }) => {
    await openStorySettings(page, 'Salt and Signal');
    await page.getByLabel('Kicker', { exact: false }).fill('A lighthouse story');
    await expect(fieldOf(page, 'story-kicker')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.getByLabel('Byline').fill('by Someone');
    await page.getByLabel('Lede', { exact: false }).fill('A short intro.');
    await page.getByLabel('Your name', { exact: false }).fill('Keeper');
    await expect(fieldOf(page, 'story-lede')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await expect(fieldOf(page, 'story-user-name')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.getByLabel('Brainstorm instruction', { exact: true }).fill('Talk it over first.');
    await expect(fieldOf(page, 'story-brainstorm')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.reload();
    await expect(page.getByLabel('Kicker', { exact: false })).toHaveValue('A lighthouse story');
    await expect(page.getByLabel('Byline')).toHaveValue('by Someone');
    await expect(page.getByLabel('Lede', { exact: false })).toHaveValue('A short intro.');
    await expect(page.getByLabel('Your name', { exact: false })).toHaveValue('Keeper');
    await expect(page.getByLabel('Brainstorm instruction', { exact: true })).toHaveValue('Talk it over first.');
  });

  test('the title autosaves, a blank title is refused under the field, and the trail follows', async ({ page }) => {
    await openStorySettings(page, 'Salt and Signal');
    const title = page.getByLabel('Title', { exact: true });
    await title.fill('');
    await expect(fieldOf(page, 'story-title')).toHaveAttribute('data-state', 'failed', { timeout: 3000 });
    await expect(page.getByText('Title cannot be empty.')).toBeVisible();
    await title.fill('Salt and Signal II');
    await expect(fieldOf(page, 'story-title')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await expect(page.locator('[data-crumb] a')).toHaveText('Salt and Signal II');
    // going back to the story shows the new title without a reload
    await page.locator('[data-rail]').getByRole('link', { name: 'Write' }).click();
    await expect(page.getByRole('heading', { name: 'Salt and Signal II', level: 1 })).toBeVisible();
    // and the Stories page shows the new title on its card
    await page.goto('/');
    await expect(cardOf(page, 'Salt and Signal II')).toBeVisible();
    await expect(cardOf(page, 'Salt and Signal')).toHaveCount(0);
  });

  test('the generate instruction warns when {guide} is missing, and Reset to default saves the default', async ({ page }) => {
    await openStorySettings(page, 'Salt and Signal II');
    const template = page.locator('#story-template');
    const warning = page.locator('#template-warning');
    const defaultText = await template.inputValue();
    expect(defaultText).toContain('{guide}');
    await expect(warning).toBeHidden();
    await template.fill('Write chapter {n}.');
    await expect(warning).toHaveText("This instruction has no {guide} placeholder — your guide won't be sent");
    await expect(fieldOf(page, 'story-template')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.reload();
    await expect(page.locator('#template-warning')).toBeVisible();
    await page.getByRole('button', { name: 'Reset to default' }).first().click();
    await expect(template).toHaveValue(defaultText);
    await expect(warning).toBeHidden();
    await expect(fieldOf(page, 'story-template')).toHaveAttribute('data-state', 'saved', { timeout: 3000 });
    await page.reload();
    await expect(template).toHaveValue(defaultText);
  });

  test('a SillyTavern card (JSON) imported on the import page becomes a library character in the story\'s cast', async ({ page }) => {
    await openStory(page, 'Salt and Signal II');
    await page.locator('[data-rail]').getByRole('link', { name: 'Import', exact: true }).click();
    await expect(page).toHaveURL(/\/import$/);
    await page.waitForLoadState('networkidle');
    const block = page.locator('[data-block="card-import"]');
    // nothing chosen: refused
    await block.getByRole('button', { name: 'Import card' }).click();
    await expect(block.locator('.card-error')).toHaveText('Choose a character card (.png or .json) first.');
    const card = { spec: 'chara_card_v2', data: { name: 'Captain Ines', description: 'A weathered captain.', personality: 'Dry', system_prompt: 'Answer as the captain.' } };
    await block.getByLabel('Card (.png or .json)').setInputFiles({ name: 'card.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(card)) });
    await block.getByRole('button', { name: 'Import card' }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?dropped=1$/);
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Captain Ines');
    await expect(page.getByLabel('Personality')).toHaveValue('A weathered captain.\n\nPersonality: Dry');
    await expect(page.locator('[data-block="used-in"]')).toContainText('Salt and Signal II');
    await page.goto('/');
    await expect(cardOf(page, 'Salt and Signal II')).toContainText('with Mara, Captain Ines');
  });

  test('a card that is not a card is refused with the reason', async ({ page }) => {
    await openStory(page, 'Salt and Signal II');
    await page.locator('[data-rail]').getByRole('link', { name: 'Import', exact: true }).click();
    await page.waitForLoadState('networkidle');
    const block = page.locator('[data-block="card-import"]');
    await block.getByLabel('Card (.png or .json)').setInputFiles({ name: 'card.json', mimeType: 'application/json', buffer: Buffer.from('not json') });
    await block.getByRole('button', { name: 'Import card' }).click();
    await expect(block.locator('.card-error')).toContainText('Could not read the card: This file does not contain valid character JSON');
  });

  test('a new character made on the New story form is in the library, on the Characters page', async ({ page }) => {
    await page.goto('/characters');
    const mara = page.locator('.character-card').filter({ has: page.locator('.character-name', { hasText: /^Mara$/ }) });
    await expect(mara).toHaveCount(1);
    await expect(mara).toContainText('in 1 story');
  });

  test('a new story with an existing character: she is in its cast; a refusal keeps the pick', async ({ page }) => {
    await page.goto('/stories/new');
    await page.waitForLoadState('networkidle');
    const who = page.getByRole('group', { name: 'Who is in it?' });
    const mara = who.getByRole('checkbox', { name: 'Mara' });
    await expect(mara).not.toBeChecked();
    await expect(who.getByRole('checkbox', { name: 'Captain Ines' })).not.toBeChecked();
    // a user clicks the chip; the checkbox inside is only for the form and assistive tech
    await who.locator('label', { has: page.getByRole('checkbox', { name: 'Mara' }) }).click();
    await expect(mara).toBeChecked();
    await page.getByLabel('Title').fill('  ');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page.locator('.error-slot')).toHaveText('Title is required.');
    await expect(who.getByRole('checkbox', { name: 'Mara' })).toBeChecked();
    await expect(who.getByRole('checkbox', { name: 'Captain Ines' })).not.toBeChecked();
    await page.getByLabel('Title').fill('The Second Lamp');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    await expect(page.locator('#context-strip .cast-chip > span:last-child')).toHaveText(['Mara']);
    await page.locator('[data-rail]').getByRole('link', { name: 'Cast', exact: true }).click();
    await expect(page).toHaveURL(/\/cast$/);
    await expect(page.locator('[data-block="cast"] .cast-chip .cast-chip-name')).toHaveText(['Mara']);
    // the same Mara, not a copy: the library still has one
    await page.goto('/characters');
    const library = page.locator('.character-card').filter({ has: page.locator('.character-name', { hasText: /^Mara$/ }) });
    await expect(library).toHaveCount(1);
    await expect(library).toContainText('in 2 stories');
    await page.goto('/');
    await expect(cardOf(page, 'The Second Lamp')).toContainText('with Mara');
  });

  test('a title or a new name already in use is refused with its sentence and what was typed stays', async ({ page }) => {
    await page.goto('/stories/new');
    await page.waitForLoadState('networkidle');
    const who = page.getByRole('group', { name: 'Who is in it?' });
    await page.getByLabel('Title').fill('  the second   LAMP ');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page.locator('.error-slot')).toHaveText('A story titled "the second   LAMP" already exists.');
    await expect(page.getByLabel('Title')).toHaveValue('  the second   LAMP ');
    await expect(page).toHaveURL(/\/stories\/new$/);
    await page.getByLabel('Title').fill('The Third Lamp');
    // the library's Mara is a chip too, so the name is matched exactly here
    await who.getByRole('button', { name: '+ New character' }).click();
    await who.getByLabel('New character name').fill('MARA');
    await who.getByLabel('New character name').press('Enter');
    await expect(who.getByRole('checkbox', { name: 'MARA', exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page.locator('.error-slot')).toHaveText('A character named "MARA" already exists.');
    await expect(page.getByLabel('Title')).toHaveValue('The Third Lamp');
    await expect(who.getByRole('checkbox', { name: 'MARA', exact: true })).toBeChecked();
    // nothing was created by the refusals
    await page.goto('/');
    await expect(cardOf(page, 'The Third Lamp')).toHaveCount(0);
    await page.goto('/characters');
    await expect(page.locator('.character-card').filter({ has: page.locator('.character-name', { hasText: /^MARA$/ }) })).toHaveCount(0);
  });

  test('a new story with nobody in it reads "no cast yet" on its card', async ({ page }) => {
    await page.goto('/stories/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Title').fill('The Quiet Harbour');
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    await expect(page.getByRole('heading', { name: 'The Quiet Harbour', level: 1 })).toBeVisible();
    await expect(page.locator('#context-strip .cast-chip > span:last-child')).toHaveCount(0);
    await page.goto('/');
    await expect(cardOf(page, 'The Quiet Harbour')).toContainText('no cast yet');
  });
});

test('/ does not redirect and shows one card per story, with its lines', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveURL(/127\.0\.0\.1:4399\/$/);
  const titles = page.locator('a.story-card .story-card-title');
  await expect(titles).toHaveCount(4);
  for (const title of ['The Lighthouse Ledger', 'The Empty Shelf', 'The Signal Lamp', 'The Tide Table']) await expect(cardOf(page, title)).toBeVisible();
  await expect(cardOf(page, 'The Tide Table')).toContainText('with Mara Quill');
  await expect(cardOf(page, 'The Tide Table')).toContainText('2 chapters');
  await expect(cardOf(page, 'The Signal Lamp')).toContainText('3 chapters · draft');
  await expect(cardOf(page, 'The Empty Shelf')).toContainText('0 chapters');
  await expect(cardOf(page, 'The Lighthouse Ledger')).toContainText('3 chapters');
});

test('the rail holds only the story\'s own links and has Notes', async ({ page }) => {
  const { storyId } = seedIds();
  await page.goto(`/stories/${storyId}`);
  const rail = page.locator('[data-rail]');
  await expect(rail.getByRole('navigation', { name: 'Stories' })).toHaveCount(0);
  await expect(rail.getByRole('link', { name: '+ New story' })).toHaveCount(0);
  await expect(rail.getByRole('link', { name: 'Notes', exact: true })).toHaveAttribute('href', `/stories/${storyId}/notes`);
  await expect(rail.getByRole('link', { name: 'Import', exact: true })).toHaveAttribute('href', `/stories/${storyId}/import`);
});

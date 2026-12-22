import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedIds, stripedPng } from './fixtures';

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
    await page.locator('[data-rail]').getByRole('link', { name: 'Write', exact: true }).click();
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

test('a card reads "3 chapters · draft · worked on today" in one line; a character without a portrait shows her initial', async ({ page }) => {
  await page.goto('/');
  const card = cardOf(page, 'The Signal Lamp');
  await expect(card.locator('.story-card-line').filter({ hasText: 'worked on' })).toHaveText(/^3 chapters · draft · worked on (today|yesterday|\d{1,2} \w{3}( \d{4})?)$/);
  await expect(card.locator('.story-card-line')).toHaveCount(2);
  await expect(card.locator('.story-card-title')).toHaveAttribute('title', 'The Signal Lamp');
  const face = card.locator('[data-cast-faces] [data-face]');
  await expect(face).toHaveCount(1);
  await expect(face).toHaveText('E');
  await expect(face.locator('img')).toHaveCount(0);
});

const LAYOUT_PORT = 4445;
const LAYOUT = `http://127.0.0.1:${LAYOUT_PORT}`;

test.describe('the Stories page layout', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: LAYOUT, viewport: { width: 1600, height: 1400 } });

  let server: ChildProcess;
  let dir = '';
  let stripedId = 0;
  let longId = 0;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-stories-page-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seedStoriesPage } from './e2e/seed.ts'; console.log(JSON.stringify(seedStoriesPage(process.argv.at(-1))))", db], { cwd: process.cwd(), encoding: 'utf8' });
    if (seeded.status !== 0) throw new Error(`seeding failed: ${seeded.stderr}`);
    ({ stripedId, longId } = JSON.parse(seeded.stdout.trim().split('\n').at(-1)!) as { stripedId: number; longId: number });
    server = spawn('bun', ['./build'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: { ...process.env, OPENQUIRE_DB: db, HOST: '127.0.0.1', PORT: String(LAYOUT_PORT), OPENQUIRE_PORT: String(LAYOUT_PORT), ORIGIN: LAYOUT },
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(LAYOUT)).status === 200) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('the stories-page app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Posts a PNG as a story's picture, at a position, through the real route. */
  async function givePicture(page: Page, id: number, bytes: Uint8Array, position?: number): Promise<number> {
    const res = await page.request.post(`/stories/${id}/picture`, {
      headers: { origin: LAYOUT },
      multipart: { picture: { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(bytes) }, ...(position === undefined ? {} : { position: String(position) }) },
    });
    expect(res.status()).toBe(200);
    return ((await res.json()) as { version: number }).version;
  }

  test('posting a picture for a story that does not exist answers 404', async ({ page }) => {
    const res = await page.request.post('/stories/99999/picture', { headers: { origin: LAYOUT }, multipart: { picture: { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(40, 40)) } } });
    expect(res.status()).toBe(404);
  });

  test('one card per row, each wide; New story and Characters share the last row', async ({ page }) => {
    await page.goto('/');
    const cards = page.locator('a.story-card[data-story-card]');
    await expect(cards).toHaveCount(7);
    const boxes = await cards.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })));
    for (const b of boxes) expect(b.w).toBeGreaterThanOrEqual(1000);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.h);
    const add = await page.getByRole('link', { name: /New story/ }).boundingBox();
    const people = await page.locator('a.characters-card').boundingBox();
    expect(add && people).toBeTruthy();
    expect(Math.abs(add!.y - people!.y)).toBeLessThan(2);
    expect(add!.x + add!.width).toBeLessThanOrEqual(people!.x);
    expect(add!.y).toBeGreaterThanOrEqual(boxes.at(-1)!.y + boxes.at(-1)!.h);
  });

  test('Posters shows two cards per row with the picture on top at full strength, is remembered, and Rows brings the wide cards back', async ({ page }) => {
    await givePicture(page, stripedId, stripedPng(), 20);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const view = page.getByRole('group', { name: 'How the stories are shown' });
    await expect(view.getByRole('button', { name: 'Rows' })).toHaveAttribute('aria-pressed', 'true');
    await view.getByRole('button', { name: 'Posters' }).click();
    await expect(view.getByRole('button', { name: 'Posters' })).toHaveAttribute('aria-pressed', 'true');
    const rects = () => page.locator('a.story-card[data-story-card]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })));
    const posters = await rects();
    expect(posters.length).toBe(7);
    expect(Math.abs(posters[0]!.y - posters[1]!.y)).toBeLessThan(2);
    expect(posters[0]!.x + posters[0]!.w).toBeLessThanOrEqual(posters[1]!.x);
    expect(posters[2]!.y).toBeGreaterThanOrEqual(posters[0]!.y + posters[0]!.h);
    for (const b of posters) expect(b.w).toBeLessThan(800);
    const striped = cardOf(page, 'Striped');
    const bg = striped.locator('[data-story-bg]');
    expect(await bg.evaluate((e) => getComputedStyle(e).opacity)).toBe('1');
    const card = (await striped.boundingBox())!;
    const pic = (await bg.boundingBox())!;
    expect(Math.abs(pic.width - card.width)).toBeLessThan(3);
    expect(Math.abs(pic.width / pic.height - 2)).toBeLessThan(0.05);
    const text = (await striped.locator('.story-card-text').boundingBox())!;
    expect(text.y).toBeGreaterThanOrEqual(pic.y + pic.height - 1);
    const blank = cardOf(page, 'Plain Twin').locator('[data-story-blank]');
    await expect(blank).toBeVisible();
    await expect(blank).toHaveText('P');
    const add = (await page.getByRole('link', { name: /New story/ }).boundingBox())!;
    const people = (await page.locator('a.characters-card').boundingBox())!;
    expect(Math.abs(add.y - people.y)).toBeLessThan(2);
    expect(add.y).toBeGreaterThanOrEqual(Math.max(...posters.map((b) => b.y + b.h)));

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(view.getByRole('button', { name: 'Posters' })).toHaveAttribute('aria-pressed', 'true');
    expect((await rects())[0]!.w).toBeLessThan(800);

    await page.setViewportSize({ width: 500, height: 1200 });
    for (const b of await rects()) expect(b.w).toBeGreaterThan(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1600, height: 1400 });

    await view.getByRole('button', { name: 'Rows' }).click();
    for (const b of await rects()) expect(b.w).toBeGreaterThanOrEqual(1000);
    await expect(blank).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('openquire.stories.view'))).toBeNull();
  });

  test('as a row the picture shows across the card: only the part under the text is covered', async ({ page }) => {
    await givePicture(page, stripedId, stripedPng(), 20);
    await page.goto('/');
    const striped = cardOf(page, 'Striped');
    const card = (await striped.boundingBox())!;
    const pic = (await striped.locator('[data-story-bg]').boundingBox())!;
    expect(Math.abs(pic.width - card.width)).toBeLessThan(3);
    const cover = await striped.locator('.story-card-text').evaluate((e) => {
      const box = e.getBoundingClientRect();
      return { textRight: box.right, coverRight: box.right + parseFloat(getComputedStyle(e, '::before').right) * -1 };
    });
    expect(cover.coverRight).toBeGreaterThan(cover.textRight);
    expect(cover.coverRight - card.x).toBeLessThan(card.width * 0.4);
  });

  test('the cast shows as faces: names as alt, an initial, at most five and "+N", none for no cast', async ({ page }) => {
    await page.goto('/');
    const two = cardOf(page, 'Two Faces');
    await expect(two.locator('[data-cast-faces] img')).toHaveCount(2);
    await expect(two.locator('[data-cast-faces] img').nth(0)).toHaveAttribute('alt', 'Ada Vale');
    await expect(two.locator('[data-cast-faces] img').nth(1)).toHaveAttribute('alt', 'Ben Rook');
    await expect(two.locator('[data-more]')).toHaveCount(0);
    const one = cardOf(page, 'One Plain');
    await expect(one.locator('[data-cast-faces] [data-face]')).toHaveText(['P']);
    const seven = cardOf(page, 'Seven Hands');
    await expect(seven.locator('[data-cast-faces] [data-face]')).toHaveCount(5);
    await expect(seven.locator('[data-more]')).toHaveText('+2');
    await expect(cardOf(page, 'Nobody').locator('[data-cast-faces]')).toHaveCount(0);
    await expect(cardOf(page, 'Nobody')).toContainText('no cast yet');
    await expect(cardOf(page, 'Nobody').locator('.story-card-line').last()).toHaveText(/^0 chapters · worked on (today|yesterday|\d{1,2} \w{3}( \d{4})?)$/);
  });

  test('on a 360px phone the five faces and the "+N" circle stay inside the card', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    const seven = cardOf(page, 'Seven Hands');
    const more = seven.locator('[data-more]');
    await expect(more).toHaveText('+2');
    const box = (await seven.boundingBox())!;
    const dot = (await more.boundingBox())!;
    expect(dot.x).toBeGreaterThanOrEqual(box.x);
    expect(dot.x + dot.width).toBeLessThanOrEqual(box.x + box.width);
    expect(dot.y + dot.height).toBeLessThanOrEqual(box.y + box.height);
    for (const face of await seven.locator('[data-face]').all()) {
      const b = (await face.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
    }
  });

  test('a story picture sits behind the card at its position; a story without one has none; the height is the same', async ({ page }) => {
    await givePicture(page, stripedId, stripedPng(), 20);
    await page.goto('/');
    const striped = cardOf(page, 'Striped');
    const bg = striped.locator('[data-story-bg]');
    await expect(bg).toHaveCount(1);
    await expect(bg).toHaveAttribute('alt', '');
    await expect(bg).toHaveAttribute('loading', 'lazy');
    expect(await bg.evaluate((e) => getComputedStyle(e).objectPosition)).toBe('50% 20%');
    expect(await bg.getAttribute('src')).toMatch(new RegExp(`^/stories/${stripedId}/picture\\?v=\\d+$`));
    await expect(cardOf(page, 'Plain Twin').locator('[data-story-bg]')).toHaveCount(0);
    const heights = await Promise.all(['Striped', 'Plain Twin'].map(async (t) => (await cardOf(page, t).boundingBox())!.height));
    expect(heights[0]).toBe(heights[1]);
    expect(heights[0]).toBeGreaterThan(150);
    expect(heights[0]).toBeLessThan(190);
  });

  test('at 500px wide the faces sit under the text and nothing overlaps or scrolls sideways', async ({ page }) => {
    await page.setViewportSize({ width: 500, height: 1200 });
    await page.goto('/');
    for (const title of ['Two Faces', 'Seven Hands', 'Striped']) {
      const card = cardOf(page, title);
      const text = (await card.locator('.story-card-text').boundingBox())!;
      const faces = (await card.locator('[data-cast-faces]').boundingBox())!;
      const box = (await card.boundingBox())!;
      expect(faces.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      expect(faces.x + faces.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(box.height).toBeGreaterThan(text.height + faces.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  const LONG_TITLE = 'The Extraordinarily Long and Winding Chronicle of the Lighthouse Keeper and the Tide';
  for (const scheme of ['light', 'dark'] as const) {
    for (const [width, title] of [
      [1600, 'Striped'],
      [1600, LONG_TITLE],
      [500, 'Striped'],
      [500, LONG_TITLE],
    ] as const) {
    test(`text over a harsh picture keeps 4.5:1 in ${scheme}, ${width}px wide, ${title === 'Striped' ? 'short' : 'long'} text`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1400 });
      await page.emulateMedia({ colorScheme: scheme });
      await givePicture(page, stripedId, stripedPng(), 20);
      await givePicture(page, longId, stripedPng(), 20);
      await page.goto('/');
      const card = cardOf(page, title);
      const bg = card.locator('[data-story-bg]');
      await expect.poll(() => bg.evaluate((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0)).toBe(true);
      const items = await card.evaluate((el) => {
        const origin = el.getBoundingClientRect();
        return ['.story-card-title', '.story-card-line'].flatMap((sel) =>
          [...el.querySelectorAll(sel)].map((t) => {
            const range = document.createRange();
            range.selectNodeContents(t);
            const text = range.getBoundingClientRect();
            // clipped lines (a clamped title, an ellipsis) are not drawn, so only the element's own box counts
            const box = t.getBoundingClientRect();
            const left = Math.max(text.left, box.left);
            const top = Math.max(text.top, box.top);
            const right = Math.min(text.right, box.right);
            const bottom = Math.min(text.bottom, box.bottom);
            return { x: Math.floor(left - origin.x), y: Math.floor(top - origin.y), w: Math.ceil(right - left), h: Math.ceil(bottom - top), color: getComputedStyle(t).color };
          }),
        );
      });
      expect(items.length).toBe(3);
      await page.addStyleTag({ content: '.story-card-title, .story-card-line { visibility: hidden !important; }' });
      const shot = (await card.screenshot()).toString('base64');
      const ratios = await page.evaluate(
        async ({ shot, items }) => {
          const img = new Image();
          img.src = `data:image/png;base64,${shot}`;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(img, 0, 0);
          const lum = (r: number, g: number, b: number) => {
            const c = [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
          };
          return items.map((it) => {
            ctx.fillStyle = '#000';
            ctx.fillStyle = it.color;
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillRect(0, 0, 1, 1);
            const [tr, tg, tb] = ctx.getImageData(0, 0, 1, 1).data;
            const text = lum(tr!, tg!, tb!);
            ctx.drawImage(img, 0, 0);
            const px = ctx.getImageData(Math.max(0, it.x), Math.max(0, it.y), it.w, it.h).data;
            let lo = 1;
            let hi = 0;
            for (let i = 0; i < px.length; i += 4) {
              const l = lum(px[i]!, px[i + 1]!, px[i + 2]!);
              lo = Math.min(lo, l);
              hi = Math.max(hi, l);
            }
            const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            return Math.min(ratio(text, lo), ratio(text, hi));
          });
        },
        { shot, items },
      );
      for (const r of ratios) expect(r).toBeGreaterThanOrEqual(4.5);
    });
    }
  }
});

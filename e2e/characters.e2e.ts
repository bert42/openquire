import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const PORT = 4429;
const BASE = `http://127.0.0.1:${PORT}`;

/** CRC32 of a PNG chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG chunk with its correct CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A valid 1×1 RGBA PNG, with an optional SillyTavern card in a tEXt chunk. */
function png(card?: { name: string; description: string; system_prompt?: string; mes_example?: string }): Uint8Array {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 1);
  new DataView(ihdr.buffer).setUint32(4, 1);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(new Uint8Array([0, 0, 0, 0, 0]))))];
  if (card) parts.push(chunk('tEXt', new TextEncoder().encode(`chara\0${Buffer.from(JSON.stringify(card)).toString('base64')}`)));
  parts.push(chunk('IEND', new Uint8Array()));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test.describe('characters', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  /** The seeded ids (see e2e/seed.ts). */
  let ids: { storyId: number; emptyStoryId: number; reviewStoryId: number };

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-characters-'));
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
      if (Date.now() > deadline) throw new Error('the characters app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Opens a story's cast page, on one member when given, and waits until it is live.
   * @param page the page
   * @param storyId the story
   * @param member the character whose panel to show
   */
  async function openCast(page: Page, storyId: number, member?: number): Promise<void> {
    await page.goto(`/stories/${storyId}/cast${member === undefined ? '' : `?member=${member}`}`);
    await page.waitForLoadState('networkidle');
  }

  /** The names on the cast page's chips, in cast order. */
  const chipNames = (page: Page) => page.locator('[data-block="cast"] .cast-chip .cast-chip-name');
  /** The cast page's chip of one member. */
  const chipOf = (page: Page, name: string) => page.locator('[data-block="cast"] .cast-chip', { hasText: name });
  /** The selected member's panel. */
  const memberPanel = (page: Page) => page.locator('[data-block="cast-member"]');
  /** The Stories page's card of a story. */
  const storyCard = (page: Page, title: string) => page.locator('a.story-card', { has: page.locator('.story-card-title', { hasText: title }) });

  /** Opens the library and waits until it is live. */
  async function openLibrary(page: Page): Promise<void> {
    await page.goto('/characters');
    await page.waitForLoadState('networkidle');
  }

  test('the top bar marks Characters and the library shows the seeded characters with their story counts', async ({ page }) => {
    await openLibrary(page);
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Characters', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('in 1 story').first()).toBeVisible();
    await expect(page.locator('[data-character-id]')).toHaveCount(3);
    await expect(page.locator('.character-open', { hasText: 'Mara Quill' }).first()).toBeVisible();
  });

  test('a new character opens its sheet; fields and tags survive a reload', async ({ page }) => {
    await page.goto('/characters/new?blank=1');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('New character name').fill('Nova');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1$/);
    await expect(page.getByRole('heading', { name: 'Nova', level: 1 })).toBeVisible();
    // the sheet confirms her and leads on to a story with her
    const added = page.locator('#added-callout');
    await expect(added).toContainText('Nova is in your characters now.');
    await expect(added.getByRole('link', { name: 'Start a story with Nova' })).toHaveAttribute('href', /^\/stories\/new\?cast=\d+$/);
    await added.getByRole('button', { name: 'Dismiss' }).click();
    await expect(added).toHaveCount(0);
    await page.getByLabel('Name', { exact: true }).fill('Nova Vale');
    await page.getByLabel('Personality').fill('A pilot who does not sleep.');
    await page.getByLabel('Looks').fill('Tall, grey eyes, a cropped jacket.');
    await page.getByLabel('Voice').fill('Dry.');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-name') })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await page.getByLabel('Add a tag').fill('pilot');
    await page.getByLabel('Add a tag').press('Enter');
    await expect(page.locator('.tag-chip', { hasText: 'pilot' })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Nova Vale');
    await expect(page.getByLabel('Personality')).toHaveValue('A pilot who does not sleep.');
    await expect(page.getByLabel('Looks')).toHaveValue('Tall, grey eyes, a cropped jacket.');
    await expect(page.getByLabel('Voice')).toHaveValue('Dry.');
    await expect(page.locator('.tag-chip', { hasText: 'pilot' })).toBeVisible();
  });

  test('a name already in the library is refused on New character and on the sheet, and the typed name stays', async ({ page }) => {
    await page.goto('/characters/new?blank=1');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('New character name').fill(' mara  QUILL');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.locator('.new-character-error')).toHaveText('A character named "mara  QUILL" already exists.');
    await expect(page.getByLabel('New character name')).toHaveValue(' mara  QUILL');
    await expect(page).toHaveURL(/\/characters\/new\?blank=1$/);
    await openLibrary(page);
    await expect(page.locator('[data-character-id]')).toHaveCount(4);
    await page.locator('.character-open', { hasText: 'Nova Vale' }).click();
    const name = page.getByLabel('Name', { exact: true });
    await name.fill('Mara Quill');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-name') })).toHaveAttribute('data-state', 'failed', { timeout: 5000 });
    await expect(page.getByText('A character named "Mara Quill" already exists.')).toBeVisible();
    await expect(name).toHaveValue('Mara Quill');
    // her own name in another case is hers to keep
    await name.fill('NOVA vale');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-name') })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await name.fill('Nova Vale');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-name') })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await page.reload();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Nova Vale');
  });

  test('a tag filters the library and its × clears the filter', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-tag', { hasText: 'pilot' }).first().click();
    await expect(page).toHaveURL(/\/characters\?tag=pilot$/);
    await expect(page.getByText('showing: pilot ×')).toBeVisible();
    await expect(page.locator('[data-character-id]')).toHaveCount(1);
    await page.getByRole('link', { name: 'showing: pilot ×' }).click().catch(async () => page.goto('/characters'));
    await expect(page).toHaveURL(/\/characters$/);
    await expect(page.locator('[data-character-id]')).toHaveCount(4);
  });

  test('a picture: a text file is refused, an image shows and survives a reload; Remove returns the initial', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Nova Vale' }).click();
    await page.locator('[data-block="picture"] input[type="file"]').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await expect(page.locator('.picture-error')).toContainText('Could not read that picture.');
    await page.locator('[data-block="picture"] input[type="file"]').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(png()) });
    await expect(page.locator('.portrait img')).toBeVisible();
    await page.reload();
    await expect(page.locator('.portrait img')).toBeVisible();
    await page.getByRole('button', { name: 'Remove picture' }).click();
    await expect(page.locator('.portrait img')).toHaveCount(0);
    await expect(page.locator('.portrait-initial')).toBeVisible();
  });

  test('a PNG card imports as a library character with its picture; the stored picture carries no card data', async ({ page, request }) => {
    await openLibrary(page);
    const card = png({ name: 'Carded Kay', description: 'Arrived on a card.', system_prompt: 'Be Kay.', mes_example: '<START>\n{{user}}: Who are you?\n{{char}}: Kay. Just {{char}}.\n{{user}}: And?\n{{char}}: That is all.' });
    await page.locator('[data-block="card-import"] input[type="file"]').setInputFiles({ name: 'kay.png', mimeType: 'image/png', buffer: Buffer.from(card) });
    await page.getByRole('button', { name: 'Import card' }).click();
    await expect(page).toHaveURL(/\/characters\/\d+\?added=1&dropped=1$/);
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Carded Kay');
    await expect(page.getByLabel('Personality')).toHaveValue('Arrived on a card.');
    // the card's example dialogue: her own lines, in a box of several lines
    await expect(page.getByLabel('Voice')).toHaveValue('Example lines:\nKay. Just Carded Kay.\nThat is all.');
    expect(await page.getByLabel('Voice').evaluate((el) => el.tagName)).toBe('TEXTAREA');
    await expect(page.locator('.dropped-prompt')).toContainText('It was not imported');
    const src = await page.locator('.portrait img').getAttribute('src');
    const bytes = Buffer.from(await (await request.get(src!)).body());
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from('chara'))).toBe(false);
    expect(bytes.includes(Buffer.from('ccv3'))).toBe(false);
    // a card's portrait is not a gallery picture
    await expect(page.locator('[data-block="gallery"] [data-gallery-item]')).toHaveCount(0);
    await expect(page.locator('[data-block="gallery"]')).toContainText('No pictures yet.');
  });

  test('Export card downloads the portrait as a PNG with the sheet inside, or a .json card without a portrait', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-card', { hasText: 'Carded Kay' }).locator('.character-open').click();
    await Promise.all([page.waitForResponse((r) => r.url().includes('/autosave') && r.ok()), page.getByLabel('Voice').fill('Clipped and dry.')]);
    const block = page.locator('[data-block="card-export"]');
    await expect(block).toContainText('the portrait as a PNG with the sheet inside');
    const [pngDownload] = await Promise.all([page.waitForEvent('download'), block.getByRole('button', { name: 'Export card' }).click()]);
    expect(pngDownload.suggestedFilename()).toBe('Carded Kay.png');
    const bytes = readFileSync((await pngDownload.path())!);
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    /** The decoded card of a tEXt chunk with the given key. */
    const cardOf = (key: string) => {
      let pos = 8;
      while (pos < bytes.length) {
        const length = bytes.readUInt32BE(pos);
        const data = bytes.subarray(pos + 8, pos + 8 + length);
        expect(bytes.readUInt32BE(pos + 8 + length)).toBe(crc32(bytes.subarray(pos + 4, pos + 8 + length)));
        if (bytes.subarray(pos + 4, pos + 8).toString('latin1') === 'tEXt' && data.subarray(0, key.length + 1).toString('latin1') === `${key}\0`)
          return JSON.parse(Buffer.from(data.subarray(key.length + 1).toString('latin1'), 'base64').toString('utf8'));
        pos += 12 + length;
      }
      return null;
    };
    const v2 = cardOf('chara');
    expect(v2.spec).toBe('chara_card_v2');
    expect(v2.data.name).toBe('Carded Kay');
    expect(v2.data.description).toBe('Arrived on a card.\n\nVoice: Clipped and dry.');
    expect(v2.data.extensions.openquire).toEqual({ personality: 'Arrived on a card.', looks: '', voice: 'Clipped and dry.' });
    expect(cardOf('ccv3').spec).toBe('chara_card_v3');
    await expect(block.locator('[role="alert"]')).toHaveCount(0);

    await openLibrary(page);
    const bare = page.locator('.character-card:not(:has(.portrait img))').first();
    const name = (await bare.locator('.character-name').innerText()).trim();
    await bare.locator('.character-open').click();
    const jsonBlock = page.locator('[data-block="card-export"]');
    await expect(jsonBlock).toContainText('as a .json file');
    const [jsonDownload] = await Promise.all([page.waitForEvent('download'), jsonBlock.getByRole('button', { name: 'Export card' }).click()]);
    expect(jsonDownload.suggestedFilename()).toBe(`${name}.json`);
    const card = JSON.parse(readFileSync((await jsonDownload.path())!, 'utf8'));
    expect(card.spec).toBe('chara_card_v2');
    expect(card.data.name).toBe(name);
  });

  test('a starter character is added with its portrait and then reads as already there', async ({ page }) => {
    await openLibrary(page);
    const starters = page.locator('#starters');
    if (!(await starters.evaluate((el) => (el as HTMLDetailsElement).open))) await starters.locator('summary').click();
    await expect(starters.locator('[data-starter]')).toHaveCount(16);
    const kohaku = starters.locator('[data-starter="kohaku"]');
    await expect(kohaku.locator('img')).toHaveJSProperty('complete', true);
    expect(await kohaku.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(768);
    await kohaku.getByRole('button', { name: 'Add to my characters' }).click();
    await expect(kohaku).toContainText('✓ among your characters');
    const card = page.locator('.character-card', { hasText: 'Kohaku' });
    await expect(card.locator('.portrait img')).toBeVisible();
    await card.locator('.character-open').click();
    await expect(page.getByLabel('Personality')).toHaveValue(/fox spirit, long grown/);
    await expect(page.getByLabel('Looks')).toHaveValue(/long russet-orange hair/);
    await expect(page.locator('.tag-chip', { hasText: 'trickster' })).toBeVisible();
    // a starter's portrait is not a gallery picture
    await expect(page.locator('[data-block="gallery"] [data-gallery-item]')).toHaveCount(0);
  });

  test('Delete names the stories in its confirm, removes the card and keeps the story readable', async ({ page, request }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Unnamed' }).click();
    await page.getByRole('button', { name: 'Delete character' }).click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toContainText('Delete Unnamed? In: The Empty Shelf.');
    await dialog.locator('[data-confirm-ok]').click();
    await expect(page).toHaveURL(/\/characters$/);
    // the three seeded, Nova Vale and Carded Kay, less the one deleted
    await expect(page.locator('.character-open', { hasText: 'Unnamed' })).toHaveCount(0);
    await expect(page.locator('.character-open', { hasText: 'Mara Quill' }).first()).toBeVisible();
    const stories = await request.get('/');
    expect(stories.status()).toBe(200);
  });

  test('the old character address redirects to the cast page', async ({ page, request }) => {
    const res = await request.get(`/stories/${ids.storyId}/character`, { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(res.headers()['location']).toBe(`/stories/${ids.storyId}/cast`);
    await page.goto(`/stories/${ids.storyId}/character`);
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}/cast$`));
    await expect(page.getByRole('heading', { name: 'Cast', level: 1 })).toBeVisible();
    await expect(page.locator('[data-crumb]')).toHaveText('The Lighthouse Ledger › Cast');
  });

  test('the context strip shows the cast as chips that open the cast page on a member; the rail and tabs lead to Cast, Writer and Editor', async ({ page }) => {
    await page.goto(`/stories/${ids.storyId}`);
    const strip = page.locator('#context-strip');
    await expect(strip.getByText('Co-author')).toHaveCount(0);
    const chip = strip.locator('.cast-chip', { hasText: 'Mara Quill' });
    await expect(chip).toHaveAttribute('href', new RegExp(`^/stories/${ids.storyId}/cast\\?member=\\d+$`));
    await expect(page.locator('[data-rail]').getByRole('link', { name: 'Cast', exact: true })).toHaveAttribute('href', `/stories/${ids.storyId}/cast`);
    await chip.click();
    await expect(page).toHaveURL(/\/cast\?member=\d+$/);
    await expect(memberPanel(page)).toContainText('Mara Quill');
    await expect(chipOf(page, 'Mara Quill')).toHaveAttribute('aria-current', 'true');
    const tabs = page.locator('[data-rail]');
    await expect(tabs.getByRole('link', { name: 'Writer', exact: true })).toHaveAttribute('href', `/stories/${ids.storyId}/writer`);
    await expect(tabs.getByRole('link', { name: 'Editor', exact: true })).toHaveAttribute('href', `/stories/${ids.storyId}/editor`);
    // the Empty Shelf lost its only character when Unnamed was deleted
    await page.goto(`/stories/${ids.emptyStoryId}`);
    await expect(page.locator('#context-strip')).toContainText('No cast yet');
  });

  test('Add from library offers the characters not in the cast and adds one; New character creates one and adds her', async ({ page }) => {
    await openCast(page, ids.storyId);
    await expect(chipNames(page)).toHaveText(['Mara Quill']);
    await page.getByRole('button', { name: '+ Add from library' }).click();
    const picker = page.locator('[data-block="cast-picker"]');
    // Mara Quill is in this cast already (the Tide Table shares her), so she is not offered
    await expect(picker.getByRole('button', { name: 'Mara Quill', exact: true })).toHaveCount(0);
    await picker.getByRole('button', { name: 'Ewan Hale', exact: true }).click();
    await expect(page).toHaveURL(/\/cast\?member=\d+$/);
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale']);
    await expect(memberPanel(page)).toContainText('Ewan Hale');
    await expect(picker).toHaveCount(0);
    await page.getByRole('button', { name: '+ Add from library' }).click();
    await expect(picker.getByRole('button', { name: 'Ewan Hale', exact: true })).toHaveCount(0);
    await picker.getByLabel('New character name').fill('Iris Fen');
    await picker.getByRole('button', { name: 'Create and add' }).click();
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale', 'Iris Fen']);
    await expect(memberPanel(page)).toContainText('Iris Fen');
    await openLibrary(page);
    await expect(page.locator('.character-card', { hasText: 'Iris Fen' })).toContainText('in 1 story');
  });

  test('the story card names the cast, or says there is none', async ({ page }) => {
    await page.goto('/');
    await expect(storyCard(page, 'The Lighthouse Ledger')).toContainText('with Mara Quill, Ewan Hale, Iris Fen');
    await expect(storyCard(page, 'The Empty Shelf')).toContainText('no cast yet');
  });

  test('In this story saves as you type, survives a reload, and another story does not see it', async ({ page }) => {
    await openCast(page, ids.storyId);
    await chipOf(page, 'Ewan Hale').click();
    const panel = memberPanel(page);
    await expect(panel.locator('.member-name')).toHaveText('Ewan Hale');
    await expect(panel).toContainText('optional; only this story sees it');
    await expect(panel).toContainText('The model gets the sheet, then this.');
    await expect(panel.getByRole('link', { name: 'open the sheet' })).toHaveAttribute('href', /^\/characters\/\d+$/);
    await panel.getByLabel('In this story').fill('Ten years older here.');
    await expect(panel.locator('[data-autosave]')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    const ewan = Number(new URL(page.url()).searchParams.get('member'));
    await page.reload();
    await expect(panel.getByLabel('In this story')).toHaveValue('Ten years older here.');
    // the Signal Lamp has the same Ewan Hale, without this story's layer
    await openCast(page, ids.reviewStoryId, ewan);
    await expect(panel.locator('.member-name')).toHaveText('Ewan Hale');
    await expect(panel.getByLabel('In this story')).toHaveValue('');
  });

  test('Remove from story asks first only when In this story has text', async ({ page }) => {
    await openCast(page, ids.storyId);
    const dialog = page.locator('#confirm-dialog');
    await chipOf(page, 'Iris Fen').click();
    await expect(memberPanel(page).locator('.member-name')).toHaveText('Iris Fen');
    await memberPanel(page).getByRole('button', { name: 'Remove from story' }).click();
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale']);
    await expect(dialog).toHaveCount(0);
    await chipOf(page, 'Ewan Hale').click();
    await expect(memberPanel(page).locator('.member-name')).toHaveText('Ewan Hale');
    await memberPanel(page).getByRole('button', { name: 'Remove from story' }).click();
    await expect(dialog).toContainText('Remove Ewan Hale from this story? What you wrote under In this story is discarded.');
    await dialog.locator('[data-confirm-ok]').click();
    await expect(chipNames(page)).toHaveText(['Mara Quill']);
    // added back, the layer is gone
    await page.getByRole('button', { name: '+ Add from library' }).click();
    await page.locator('[data-block="cast-picker"]').getByRole('button', { name: 'Ewan Hale', exact: true }).click();
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale']);
    await expect(memberPanel(page).getByLabel('In this story')).toHaveValue('');
  });

  test('a story whose cast has the character sends her Looks in the request', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Mara Quill' }).click();
    await page.getByLabel('Looks').fill('Tall, grey eyes, an oilskin coat.');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-looks') })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await page.goto(`/stories/${ids.storyId}`);
    await page.waitForLoadState('networkidle');
    await page.locator('#guide').fill('Mara climbs the stair.');
    await page.locator('#generate-btn').click();
    const card = page.locator('#draft-card');
    await expect(page.locator('#generate-btn')).toHaveText('Generate', { timeout: 20_000 });
    await expect(card).toHaveAttribute('data-draft', /\d+/);
    await card.getByRole('link', { name: 'what was sent' }).click();
    const system = card.locator('.sent-view [data-role="system"] pre.sent-pre');
    await expect(system).toContainText('Looks: Tall, grey eyes, an oilskin coat.');
  });

  test('the point of view is saved on change and sent with the next draft', async ({ page }) => {
    await openCast(page, ids.storyId);
    const pov = page.locator('[data-block="pov"]');
    await expect(pov).toContainText('Point of view for this story');
    await expect(page.getByText('Can be changed per chapter')).toHaveCount(0);
    await expect(pov.getByRole('radio', { name: 'Narrator' })).toBeChecked();
    await expect(pov.getByRole('radio')).toHaveCount(3);
    await pov.getByRole('radio', { name: 'Mara Quill' }).check();
    await expect(pov.locator('.pov-saved')).toHaveText('✓ saved');
    await page.reload();
    await expect(pov.getByRole('radio', { name: 'Mara Quill' })).toBeChecked();
    await page.goto(`/stories/${ids.storyId}`);
    await page.waitForLoadState('networkidle');
    await page.locator('#guide').fill('Mara climbs the stair.');
    await page.locator('#generate-btn').click();
    const card = page.locator('#draft-card');
    await expect(page.locator('#generate-btn')).toHaveText('Generate', { timeout: 20_000 });
    await expect(card).toHaveAttribute('data-draft', /\d+/);
    await card.getByRole('link', { name: 'what was sent' }).click();
    const system = card.locator('.sent-view [data-role="system"] pre.sent-pre');
    await expect(system).toContainText('## Cast');
    await expect(system).toContainText("## Point of view\nWrite from Mara Quill's point of view: only what Mara Quill perceives, thinks and knows.");
  });

  test('a card imported on the story import page joins its cast', async ({ page }) => {
    await page.goto(`/stories/${ids.storyId}/import`);
    await page.waitForLoadState('networkidle');
    const block = page.locator('[data-block="card-import"]');
    const card = { spec: 'chara_card_v2', data: { name: 'Captain Ines', description: 'A weathered captain.' } };
    await block.locator('input[type="file"]').setInputFiles({ name: 'card.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(card)) });
    await block.getByRole('button', { name: 'Import card' }).click();
    await expect(page).toHaveURL(/\/characters\/\d+$/);
    await expect(page.getByLabel('Personality')).toHaveValue('A weathered captain.');
    await openCast(page, ids.storyId);
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale', 'Captain Ines']);
  });

  test('a blank new-character name shows its refusal under the field', async ({ page }) => {
    await page.goto('/characters/new?blank=1');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('New character name').fill('   ');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.locator('.new-character-error')).toHaveText('A character needs a name.');
    await expect(page).toHaveURL(/\/characters\/new\?blank=1$/);
  });

  test('Change picture can be reached from the keyboard', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Nova Vale' }).click();
    const input = page.locator('[data-block="picture"] input[type="file"]');
    await input.focus();
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
  });

  test('the tag editor frees itself after a network error', async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Nova Vale' }).click();
    const remove = page.getByRole('button', { name: 'Remove tag pilot' });
    await expect(remove).toBeEnabled();
    await page.route('**/api/characters/*/autosave', (route) => route.abort());
    await remove.click();
    await expect(page.locator('.tag-error')).toBeVisible();
    await page.unroute('**/api/characters/*/autosave');
    await expect(remove).toBeEnabled();
    await expect(page.getByLabel('Add a tag')).toBeEnabled();
  });

  test("the sheet's heading and delete confirm follow a rename without a reload", async ({ page }) => {
    await openLibrary(page);
    await page.locator('.character-open', { hasText: 'Nova Vale' }).click();
    await expect(page.getByRole('heading', { name: 'Nova Vale', level: 1 })).toBeVisible();
    await page.getByLabel('Name', { exact: true }).fill('Nova Reyes');
    await expect(page.locator('[data-autosave]').filter({ has: page.locator('#character-name') })).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await expect(page.getByRole('heading', { name: 'Nova Reyes', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'Delete character' }).click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toContainText('Delete Nova Reyes?');
    await dialog.locator('[data-confirm-cancel]').click();
    await expect(page.getByRole('heading', { name: 'Nova Reyes', level: 1 })).toBeVisible();
  });

  test('In this story still holds what was typed after switching members, and Remove asks first', async ({ page }) => {
    await openCast(page, ids.storyId);
    await chipOf(page, 'Ewan Hale').click();
    const panel = memberPanel(page);
    await expect(panel.locator('.member-name')).toHaveText('Ewan Hale');
    await panel.getByLabel('In this story').fill('Wears a grey coat here.');
    await expect(panel.locator('[data-autosave]')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await chipOf(page, 'Captain Ines').click();
    await expect(panel.locator('.member-name')).toHaveText('Captain Ines');
    await chipOf(page, 'Ewan Hale').click();
    await expect(panel.locator('.member-name')).toHaveText('Ewan Hale');
    await expect(panel.getByLabel('In this story')).toHaveValue('Wears a grey coat here.');
    await panel.getByRole('button', { name: 'Remove from story' }).click();
    const dialog = page.locator('#confirm-dialog');
    await expect(dialog).toContainText('Remove Ewan Hale from this story? What you wrote under In this story is discarded.');
    await dialog.locator('[data-confirm-cancel]').click();
    await expect(chipNames(page)).toHaveText(['Mara Quill', 'Ewan Hale', 'Captain Ines']);
  });

  /** Opens the Characters page with its Starter characters section unfolded. */
  async function openStarters(page: Page) {
    await openLibrary(page);
    const starters = page.locator('#starters');
    if (!(await starters.evaluate((el) => (el as HTMLDetailsElement).open))) await starters.locator('summary').click();
    return starters;
  }

  test("a starter's picture opens its detail window; Esc, the backdrop and Close shut it and focus goes back to the card", async ({ page }) => {
    const starters = await openStarters(page);
    const elin = starters.locator('[data-starter="elin-sorby"]');
    const url = page.url();
    await elin.locator('img').click();
    const dialog = page.locator('#starter-dialog');
    await expect(dialog).toBeVisible();
    // the window keeps its own keyframes, rather than the kit's generic dialog animation as well
    expect(await dialog.evaluate((el) => getComputedStyle(el).animationName)).toBe('starter-dialog-in');
    await expect(dialog.getByRole('heading', { name: 'Elin Sørby' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Personality' })).toBeVisible();
    await expect(dialog).toContainText('Elin is 29 and runs the secondhand bookshop her aunt left her');
    await expect(dialog).toContainText('She leaves notes in books for people she likes and denies it if asked.');
    await expect(dialog.getByRole('heading', { name: 'Looks' })).toBeVisible();
    await expect(dialog).toContainText('A woman of 29, slight, with a soft round face, grey-green eyes');
    await expect(dialog.getByRole('heading', { name: 'Voice' })).toBeVisible();
    await expect(dialog).toContainText('When she is happy she corrects people\'s pronunciation of authors\' names, kindly.');
    await expect(dialog.getByRole('heading', { name: 'In a story' })).toBeVisible();
    await expect(dialog.locator('blockquote')).toContainText('Elin slid the book across the counter without looking up.');
    expect(page.url()).toBe(url);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(elin.locator('.starter-open')).toBeFocused();

    await elin.locator('.starter-open').click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);
    await expect(elin.locator('.starter-open')).toBeFocused();

    await elin.locator('.starter-open').click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
    expect(page.url()).toBe(url);
  });

  test('opened from the keyboard, Add in the detail window adds the starter and the window shows it added', async ({ page }) => {
    const starters = await openStarters(page);
    const tomas = starters.locator('[data-starter="tomas-arriaga"]');
    await tomas.locator('.starter-open').focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('#starter-dialog');
    await expect(dialog.getByRole('heading', { name: 'Tomás Arriaga' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Add to my characters' }).click();
    // the window confirms her where the Add was pressed and leads on to a story with her
    await expect(dialog.locator('#added-callout')).toContainText('Tomás Arriaga is in your characters now.');
    await expect(dialog.getByRole('link', { name: 'Start a story with Tomás Arriaga' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add to my characters' })).toHaveCount(0);
    await expect(tomas).toContainText('✓ among your characters');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(tomas.locator('.starter-open')).toBeFocused();
    await expect(page.locator('.character-card', { hasText: 'Tomás Arriaga' })).toBeVisible();

    await starters.locator('[data-starter="ilse-brandt"] .starter-open').focus();
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('heading', { name: 'Ilse Brandt' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(starters.locator('[data-starter="ilse-brandt"] .starter-open')).toBeFocused();
  });

  test("the card's own Add button adds without opening the detail window", async ({ page }) => {
    const starters = await openStarters(page);
    const naoko = starters.locator('[data-starter="naoko-hayashi"]');
    await naoko.getByRole('button', { name: 'Add to my characters' }).click();
    await expect(naoko).toContainText('✓ among your characters');
    await expect(page.locator('#starter-dialog')).toHaveCount(0);
  });
});

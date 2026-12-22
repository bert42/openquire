import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4447;
const BASE = `http://127.0.0.1:${PORT}`;

/** The Banned phrases card on a story's Writer page. */
const card = (page: Page) => page.locator('[data-block="banned-phrases"]');

// The list is written into the story and a draft is generated, so this file runs its own server and database.
test.describe('banned phrases', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { summaryStoryId: number; chapterIds: number[] };

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-banned-'));
    const db = join(dir, 'openquire.db');
    const seeded = spawnSync('bun', ['-e', "import { seed, addSummaryStory } from './e2e/seed.ts'; seed(process.argv.at(-1)); console.log(JSON.stringify(addSummaryStory(process.argv.at(-1))))", db], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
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
      if (Date.now() > deadline) throw new Error('the banned phrases app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a page and waits until it is live. */
  async function open(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  /**
   * Types a list into the box and waits for its autosave to answer.
   * @param status the answer expected: 204 (saved) or 400 (refused)
   */
  async function save(page: Page, box: ReturnType<Page['locator']>, text: string, status = 204): Promise<void> {
    const answered = page.waitForResponse((r) => r.url().includes('/autosave') && r.status() === status);
    await box.fill(text);
    await box.blur();
    await answered;
  }

  test('the list saves as typed, counts its phrases and refuses one that is too long', async ({ page }) => {
    await open(page, `/stories/${ids.summaryStoryId}`);
    await expect(page.locator('#context-strip [data-sent-banned]')).toHaveCount(0);
    await open(page, `/stories/${ids.summaryStoryId}/writer`);
    await expect(card(page).locator('[data-banned-count]')).toContainText('No banned phrases.');
    const box = card(page).getByLabel('One word or phrase per line');
    await save(page, box, 'The Causeway\n\ncounted the   stones\nthe causeway\nnever in the text');
    await expect(card(page).locator('[data-banned-count]')).toContainText('3 banned phrases.');
    await page.reload();
    await expect(box).toHaveValue('The Causeway\n\ncounted the   stones\nthe causeway\nnever in the text');

    await save(page, box, 'x'.repeat(81), 400);
    await expect(card(page)).toContainText('A banned phrase can be 80 characters at most.');
    // the refused list was not stored: the Workspace still counts the three saved before
    await save(page, box, 'The Causeway\ncounted the stones\nnever in the text');
    await expect(card(page)).not.toContainText('A banned phrase can be 80 characters at most.');
    await expect(card(page).locator('[data-banned-count]')).toContainText('3 banned phrases.');
  });

  test('a draft request carries the list, and the draft marks and counts what slipped through', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, `/stories/${ids.summaryStoryId}`);
    const sentLink = page.locator('#context-strip [data-sent-banned]');
    await expect(sentLink).toHaveText('3 banned phrases');
    await expect(sentLink).toHaveAttribute('href', `/stories/${ids.summaryStoryId}/writer#banned-phrases`);
    // the chapters link is still the only one of its kind
    await expect(page.locator('#context-strip [data-sent-chapters]')).toHaveCount(1);

    await page.locator('#guide').fill('[fogprose] Fog on the causeway.');
    await page.locator('#generate-btn').click();
    const draft = page.locator('#draft-card[data-draft]');
    await expect(draft.locator('.draft-prose p').first()).toContainText('The fog came in over the causeway', { timeout: 20_000 });
    await expect(draft.locator('[data-banned-found]')).toContainText('16 banned phrases found: “The Causeway” (8), “counted the stones” (8).');
    await expect(draft.locator('mark.banned')).toHaveCount(16);
    await expect(draft.locator('mark.banned').first()).toHaveText('the causeway');
    await expect(draft.locator('mark.banned').nth(1)).toHaveText('counted the stones');
    // the marks are not part of the text: the edit box holds it plain, and the line follows the edit
    await draft.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = draft.getByLabel('Draft text');
    await expect(editor).toHaveValue(/^# Chapter Four · Fog\n\nThe fog came in over the causeway and Mara counted the stones by touch\./);
    await editor.fill('# Fog\n\nThe fog came in and Mara counted the stones by touch.');
    await expect(draft.locator('[data-banned-found]')).toContainText('1 banned phrase found: “counted the stones”.');
    await draft.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(draft.locator('mark.banned')).toHaveCount(1);
    await expect(draft.locator('[data-banned-found]')).toContainText('1 banned phrase found');

    await draft.getByRole('link', { name: 'what was sent' }).click();
    const sent = draft.locator('.sent-view');
    const systems = sent.locator('[data-role="system"] pre.sent-pre');
    await expect(systems.last()).toHaveText('Never use any of these words or phrases in the text you write, in any capitalisation. Say it another way:\n- The Causeway\n- counted the stones\n- never in the text');
  });

  test('an emptied list sends nothing and marks nothing', async ({ page }) => {
    await open(page, `/stories/${ids.summaryStoryId}/writer`);
    const box = card(page).getByLabel('One word or phrase per line');
    await save(page, box, '');
    await open(page, `/stories/${ids.summaryStoryId}`);
    await expect(page.locator('#context-strip [data-sent-banned]')).toHaveCount(0);
    const draft = page.locator('#draft-card[data-draft]');
    await expect(draft.locator('.draft-prose')).toContainText('counted the stones');
    await expect(draft.locator('mark.banned')).toHaveCount(0);
    await expect(draft.locator('[data-banned-found]')).toHaveCount(0);
  });
});

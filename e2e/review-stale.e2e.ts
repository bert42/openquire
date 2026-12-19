import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EDITOR_FINDINGS, openChapters } from './fixtures';

const PORT = 4425;
const BASE = `http://127.0.0.1:${PORT}`;
const STALE = 'This text was changed elsewhere. Reload the page; your typing is still in the box.';
const PATCHED = '"Easy now," Ewan said.';

const draftCard = (page: Page) => page.locator('#draft-card');
const draftBox = (page: Page) => draftCard(page).locator('textarea');
const draftError = (page: Page) => page.locator('#draft-block .error-slot');
const paragraph = (page: Page, n: number) => page.locator(`[data-paragraph="${n}"] .para-text`);
const card = (page: Page, title: string) => page.locator('[data-finding-card]').filter({ hasText: title });
const pencil = (page: Page, n: number) => page.getByRole('button', { name: `Edit paragraph ${n}`, exact: true });

// Two pages on the same draft: what one writes must not be overwritten silently by the other. This file changes the
// draft, so it runs its own server on a scratch database seeded like the shared one.
test.describe('a stale page cannot overwrite the draft', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { reviewStoryId: number; reviewDraftId: number };

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-stale-'));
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
      if (Date.now() > deadline) throw new Error('the stale-page app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('consecutive autosaves from one edit box all land', async ({ page }) => {
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await page.waitForLoadState('networkidle');
    await draftCard(page).getByRole('button', { name: 'Edit', exact: true }).click();
    const field = draftCard(page).locator('[data-autosave]');
    for (const word of [' One.', ' Two.', ' Three.']) {
      await draftBox(page).press('End');
      await draftBox(page).pressSequentially(word);
      await expect(field).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    }
    await expect(draftCard(page).locator('.field-error')).toBeHidden();
    await draftCard(page).getByRole('button', { name: 'Done', exact: true }).click();
    await expect(draftCard(page)).toContainText('One. Two. Three.');
  });

  test('two edit boxes opened on the same young edit step: the first writer wins, the second is refused', async ({ browser }) => {
    // the test before leaves a hand edit younger than five minutes as the latest step: saves coalesce into it
    const [first, second] = [await browser.newPage(), await browser.newPage()];
    for (const p of [first, second]) {
      await p.goto(`/stories/${ids.reviewStoryId}`);
      await p.waitForLoadState('networkidle');
      await draftCard(p).getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(draftBox(p)).toBeVisible();
    }
    await draftBox(first).press('End');
    await draftBox(first).pressSequentially(' First box.');
    await expect(draftCard(first).locator('[data-autosave]')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await draftBox(second).press('End');
    await draftBox(second).pressSequentially(' Second box.');
    await expect(draftCard(second).locator('.field-error')).toHaveText(STALE, { timeout: 5000 });
    // the first box keeps saving on its own answers
    await draftBox(first).pressSequentially(' More.');
    await expect(draftCard(first).locator('[data-autosave]')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
    await expect(draftCard(first).locator('.field-error')).toBeHidden();
    const check = await browser.newPage();
    await check.goto(`/stories/${ids.reviewStoryId}`);
    await expect(draftCard(check)).toContainText('First box. More.');
    await expect(draftCard(check)).not.toContainText('Second box.');
    await Promise.all([first.close(), second.close(), check.close()]);
  });

  test('a patch applied in the review screen survives typing in a workbench page and a review hand edit opened before it', async ({ browser }) => {
    const workbench = await browser.newPage();
    await workbench.goto(`/stories/${ids.reviewStoryId}`);
    await workbench.waitForLoadState('networkidle');
    await draftCard(workbench).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(draftBox(workbench)).toBeVisible();

    const handEdit = await browser.newPage();
    await handEdit.goto(`/review/${ids.reviewDraftId}`);
    await handEdit.waitForLoadState('networkidle');
    await pencil(handEdit, 1).click();
    await expect(handEdit.locator('#para-edit-1')).toBeVisible();

    const review = await browser.newPage();
    await review.goto(`/review/${ids.reviewDraftId}`);
    await review.waitForLoadState('networkidle');
    await review.locator('#check-btn').click();
    await expect(review.locator('#check-btn')).toHaveText(/Check again/, { timeout: 15_000 });
    const voice = card(review, EDITOR_FINDINGS[2]!.title);
    await voice.click();
    await voice.getByRole('button', { name: 'Apply patch' }).click();
    await expect(paragraph(review, 5)).toContainText(PATCHED);

    // the workbench box was opened before the patch: its typing is refused, under the field, and stays in the box
    await draftBox(workbench).press('End');
    await draftBox(workbench).pressSequentially(' Typed in the old tab.');
    await expect(draftCard(workbench).locator('.field-error')).toHaveText(STALE, { timeout: 5000 });
    await expect(draftBox(workbench)).toHaveValue(/Typed in the old tab\.$/);
    // Accept carries the same stale text: refused under the draft, no chapter made
    await draftCard(workbench).getByRole('button', { name: /Accept as chapter/ }).click();
    await workbench.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(draftError(workbench)).toHaveText(STALE);

    // the review hand edit was opened before the patch too
    await handEdit.locator('#para-edit-1').press('End');
    await handEdit.locator('#para-edit-1').pressSequentially(' Typed in the hand edit.');
    await expect(handEdit.locator('.para-editor .field-error')).toHaveText(STALE, { timeout: 5000 });

    await review.reload();
    await expect(paragraph(review, 5)).toContainText(PATCHED);
    await expect(review.locator('main')).not.toContainText('Typed in the');
    await Promise.all([workbench.close(), handEdit.close(), review.close()]);
  });

  test("Accept pressed while the edit box's save is still answering waits for it and is accepted", async ({ page }) => {
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await page.waitForLoadState('networkidle');
    await draftCard(page).getByRole('button', { name: 'Edit', exact: true }).click();
    // the save lands on the server at once, but its answer (the new base) reaches the page only 2 s later
    await page.route('**/api/drafts/*/autosave', async (route) => {
      const response = await route.fetch();
      await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({ response });
    });
    await draftBox(page).press('End');
    await draftBox(page).pressSequentially(' Typed just before Accept.');
    await expect(draftCard(page).locator('[data-autosave]')).toHaveAttribute('data-state', 'pending');
    await page.waitForTimeout(1200); // past the autosave pause: the save is out, its answer not yet in
    await draftBox(page).pressSequentially('!'); // and one more keystroke the box has not saved yet
    await draftCard(page).getByRole('button', { name: /Accept as chapter/ }).click();
    await page.locator('#confirm-dialog [data-confirm-ok]').click();
    await expect(page.locator('#toaster li', { hasText: 'accepted' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(STALE)).toHaveCount(0);
    await page.goto(`/stories/${ids.reviewStoryId}`);
    await openChapters(page);
    await expect(page.locator('#storyline')).toBeVisible();
  });
});

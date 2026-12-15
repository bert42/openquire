import { expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4414;
const BASE = `http://127.0.0.1:${PORT}`;
/** The mock's slow reply: this much, then 12 s of silence, then the rest. */
const PART_ONE = 'Chapter text part one. ';

const question = (page: Page) => page.locator('#brainstorm-question');
const askButton = (page: Page) => page.locator('#ask-btn');
const stopButton = (page: Page) => page.locator('#brainstorm').getByRole('button', { name: /Stop/ });
const answer = (page: Page) => page.locator('#brainstorm-answer');
const streamed = (page: Page) => page.locator('#brainstorm-answer[data-streaming] .answer-text');
const finalText = (page: Page) => page.locator('#brainstorm-answer[data-answer] .answer-text');
const errorSlot = (page: Page) => page.locator('#brainstorm .error-slot');
const fieldOf = (page: Page, id: string) => page.locator('[data-autosave]', { has: page.locator(`#${id}`) });

// Every Ask writes (questions, answers, the guide, the pad), so this file runs its own server on a scratch database
// seeded like the shared one; no other e2e file sees its answers.
test.describe('the brainstorm block', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let ids: { storyId: number; emptyStoryId: number };

  /**
   * Opens the seeded story and waits until the page is live.
   * @param page the page
   * @param storyId the story (the full one by default)
   */
  async function open(page: Page, storyId = ids.storyId): Promise<void> {
    await page.goto(`/stories/${storyId}`);
    await page.waitForLoadState('networkidle');
  }

  /**
   * Types a question and asks it.
   * @param page the page
   * @param text the question
   */
  async function ask(page: Page, text: string): Promise<void> {
    await question(page).fill(text);
    await askButton(page).click();
  }

  /** Waits until the answer has finished: Ask is free again and the stored answer shows. */
  async function settled(page: Page): Promise<void> {
    await expect(askButton(page)).toHaveText('Ask', { timeout: 20_000 });
    await expect(answer(page)).toHaveAttribute('data-answer', /\d+/);
  }

  /** Waits until the streamed text is exactly the slow reply's first part, and checks it stays so (nothing doubled). */
  async function partOneOnce(page: Page): Promise<void> {
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await page.waitForTimeout(1000);
    expect(await streamed(page).textContent()).toBe(PART_ONE);
    await expect(askButton(page)).toHaveAttribute('aria-busy', 'true');
    await expect(askButton(page)).toHaveText('Thinking…');
    await expect(stopButton(page)).toBeVisible();
  }

  /**
   * Counts the generation streams the page opens from now on.
   * @param page the page
   * @returns a function reading the count
   */
  function countStreams(page: Page): () => number {
    let n = 0;
    page.on('request', (r) => {
      if (/\/generations\/\d+\/stream$/.test(new URL(r.url()).pathname)) n++;
    });
    return () => n;
  }

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-brainstorm-'));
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
      if (Date.now() > deadline) throw new Error('the brainstorm app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  test.afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('an empty question is refused in the brainstorm block', async ({ page }) => {
    await open(page);
    await expect(answer(page)).toContainText('Ask your co-author anything about the next chapter');
    await question(page).fill('   ');
    await askButton(page).click();
    await expect(errorSlot(page)).toHaveText('Write a question first.');
    await expect(askButton(page)).toHaveText('Ask');
  });

  test('Ask streams the answer, which ends as rendered Markdown; the question box keeps its text', async ({ page }) => {
    await open(page);
    await ask(page, 'What happens at the lighthouse next?');
    await expect(finalText(page).locator('h1')).toHaveText('Chapter Four · Mock');
    await expect(finalText(page).locator('p')).toHaveText('Generated body.');
    await expect(errorSlot(page)).toBeHidden();
    await expect(question(page)).toHaveValue('What happens at the lighthouse next?');
    await page.reload();
    await expect(question(page)).toHaveValue('What happens at the lighthouse next?');
    await expect(finalText(page).locator('h1')).toHaveText('Chapter Four · Mock');
  });

  test('a second Ask replaces the answer; THINK shows the thinking disclosure with its token count', async ({ page }) => {
    await open(page);
    await ask(page, 'THINK about the keeper');
    await expect(finalText(page)).toHaveText('Thought-through answer.');
    await expect(answer(page).locator('h1')).toHaveCount(0);
    const thinking = answer(page).locator('details.thinking');
    await expect(thinking.locator('summary')).toHaveText('thinking · 42 tokens');
    await expect(thinking).not.toHaveAttribute('open');
    await thinking.locator('summary').click();
    await expect(thinking.locator('.thinking-text')).toHaveText('Weighing the options. Settled on a plan.');
  });

  test('text typed just before the click is what is asked', async ({ page }) => {
    await open(page);
    await question(page).fill('Exactly these words, typed fast?');
    const typedAt = Date.now();
    await askButton(page).click();
    expect(Date.now() - typedAt).toBeLessThan(100);
    await settled(page);
    // what was sent opens inside the answer, as in the legacy app; the link still leads to its own page
    const link = answer(page).getByRole('link', { name: 'what was sent' });
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^\/generations\/\d+\/request$/);
    await link.click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    const sent = answer(page).locator('.sent-view');
    await expect(sent.locator('[data-role]').last()).toHaveAttribute('data-role', 'user');
    expect(await sent.locator('pre.sent-pre').last().textContent()).toBe('Exactly these words, typed fast?');
    await page.goto(href!);
    expect(await page.locator('pre.sent-pre').last().textContent()).toBe('Exactly these words, typed fast?');
  });

  test('what was sent shows the co-author instruction right before the question, and no earlier questions', async ({ page }) => {
    await open(page);
    // ⌘/Ctrl+Enter in the question box asks
    await question(page).fill('Which door does Mara open?');
    await question(page).press('ControlOrMeta+Enter');
    await settled(page);
    await answer(page).getByRole('link', { name: 'what was sent' }).click();
    const cards = answer(page).locator('.sent-view [data-role]');
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    await expect(cards.nth(n - 1)).toHaveAttribute('data-role', 'user');
    await expect(cards.nth(n - 1)).toContainText('Which door does Mara open?');
    await expect(cards.nth(n - 2)).toHaveAttribute('data-role', 'system');
    await expect(cards.nth(n - 2)).toContainText("This is a planning conversation between chapters, not a chapter. Answer as the story's co-author");
    for (const earlier of ['What happens at the lighthouse next?', 'THINK about the keeper', 'Exactly these words']) {
      await expect(answer(page).locator('.sent-view')).not.toContainText(earlier);
    }
  });

  test('reloading mid-stream shows the replay once, keeps Ask busy with Stop, and finishes', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page);
    await ask(page, 'SLOW and steady');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    const streams = countStreams(page);
    await page.reload();
    await partOneOnce(page);
    await expect(finalText(page)).toHaveText('Chapter text part one. Part two.', { timeout: 20_000 });
    // one connection carried the replay, the 12 s of silence and the rest: nothing dropped it on the way
    expect(streams()).toBe(1);
    await expect(askButton(page)).toHaveText('Ask');
    await expect(askButton(page)).toBeEnabled();
    await expect(stopButton(page)).toHaveCount(0);
  });

  test('leaving for the settings mid-stream and coming back shows the replay once and finishes', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page);
    await ask(page, 'SLOW again');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await page.locator('a[href="/settings"]').first().click();
    await expect(page).toHaveURL(/\/settings\/connections$/);
    const streams = countStreams(page);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.storyId}$`));
    await partOneOnce(page);
    await expect(finalText(page)).toHaveText('Chapter text part one. Part two.', { timeout: 20_000 });
    expect(streams()).toBe(1);
    await expect(askButton(page)).toHaveText('Ask');
  });

  test('Stop keeps the partial text and frees the button', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page);
    await ask(page, 'SLOW, then stopped');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe(PART_ONE);
    await stopButton(page).click();
    await expect(finalText(page)).toHaveText('Chapter text part one.', { timeout: 5000 });
    await expect(answer(page)).toContainText('Stopped before the answer finished.');
    await expect(askButton(page)).toHaveText('Ask');
    await expect(askButton(page)).toBeEnabled();
    await expect(stopButton(page)).toHaveCount(0);
  });

  test('a provider pause longer than the 15 s keep-alive keeps the one stream open, and the answer finishes', async ({ page }) => {
    test.setTimeout(90_000);
    await open(page);
    const streams = countStreams(page);
    await ask(page, 'LONGPAUSE, then go on');
    await expect.poll(() => streamed(page).textContent(), { timeout: 10_000 }).toBe('Before the pause. ');
    await expect(finalText(page)).toHaveText('Before the pause. After the pause.', { timeout: 45_000 });
    expect(streams()).toBe(1);
    await expect(answer(page)).not.toContainText('Lost the connection');
    await expect(askButton(page)).toHaveText('Ask');
  });

  test('⌘/Ctrl+Enter in the question box asks', async ({ page }) => {
    await open(page);
    const before = await answer(page).getAttribute('data-answer');
    await question(page).fill('Asked from the keyboard?');
    await question(page).press('ControlOrMeta+Enter');
    await expect(answer(page)).not.toHaveAttribute('data-answer', before ?? '', { timeout: 10_000 });
    await settled(page);
    await expect(finalText(page).locator('p')).toHaveText('Generated body.');
    await answer(page).getByRole('link', { name: 'what was sent' }).click();
    expect(await answer(page).locator('pre.sent-pre').last().textContent()).toBe('Asked from the keyboard?');
  });

  test('a failed answer shows the provider message in the brainstorm block and flashes Ask red', async ({ page }) => {
    await open(page);
    await ask(page, 'FAIL on purpose');
    await expect(askButton(page)).toHaveAttribute('data-state', 'fail');
    await expect(answer(page).locator('.error')).toContainText('mock exploded');
    await expect(askButton(page)).toHaveText('Ask');
  });

  test('raw HTML and javascript: links in an answer never run, while streaming or after', async ({ page }) => {
    // Records any script or javascript: link that ever enters the brainstorm block, streaming included.
    await page.addInitScript(() => {
      const w = window as unknown as { __unsafe: string[] };
      w.__unsafe = [];
      const check = (el: Element) => {
        if (!el.closest('#brainstorm')) return;
        for (const e of [el, ...el.querySelectorAll('*')]) {
          if (e.tagName === 'SCRIPT') w.__unsafe.push('script');
          if (/^\s*javascript:/i.test(e.getAttribute('href') ?? '')) w.__unsafe.push('href');
        }
      };
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'attributes' && r.target instanceof Element) check(r.target);
          for (const n of r.addedNodes) if (n instanceof Element) check(n);
        }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
    });
    await open(page);
    await ask(page, 'HTML please');
    await settled(page);
    // the raw HTML line is an HTML block to Markdown: escaped whole, so it shows as text
    await expect(finalText(page)).toContainText('<script>window.__pwned=1</script>');
    await expect(finalText(page).locator('script')).toHaveCount(0);
    // the next paragraph is real Markdown: the bold renders, and the javascript: link keeps its text but loses the link
    const para = finalText(page).locator('p', { has: page.locator('strong') });
    await expect(para.locator('strong')).toHaveText('bold');
    await expect(para).toHaveText('bold x');
    for (const href of await finalText(page).locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))) {
      expect(href).not.toMatch(/^\s*javascript:/i);
    }
    expect(await page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned)).toBeUndefined();
    expect(await page.evaluate(() => (window as unknown as { __unsafe: string[] }).__unsafe)).toEqual([]);
    await expect(page.locator('[href^="javascript:" i]')).toHaveCount(0);
  });

  test('Use as guide fills an empty guide, and adds to a non-empty one after a blank line, typed text included', async ({ page }) => {
    await open(page);
    await ask(page, 'Give me a plan');
    await settled(page);
    const guide = page.locator('#guide');
    await expect(guide).toHaveValue('');
    const useAsGuide = answer(page).getByRole('button', { name: 'Use as guide' });
    await useAsGuide.click();
    const ANSWER = '# Chapter Four · Mock\n\nGenerated body.';
    await expect(guide).toHaveValue(ANSWER);
    await expect(page.locator('#toaster li', { hasText: 'Answer copied to the guide' })).toBeVisible();
    // typed just before the click, before its autosave: kept as the base
    await guide.fill('My own plan.');
    await useAsGuide.click();
    await expect(guide).toHaveValue(`My own plan.\n\n${ANSWER}`);
    await page.waitForTimeout(1200); // past the autosave pause: nothing overwrites it
    await page.reload();
    await expect(page.locator('#guide')).toHaveValue(`My own plan.\n\n${ANSWER}`);
  });

  test('Use as draft puts the answer into a new draft version, ready to accept', async ({ page }) => {
    await open(page);
    await ask(page, 'Give me a plan');
    await settled(page);
    await answer(page).getByRole('button', { name: 'Use as draft' }).click();
    await expect(page.locator('#toaster li', { hasText: 'Answer copied to a new draft version' })).toBeVisible();
    const card = page.locator('#draft-card');
    await expect(card).toContainText('Generated body.');
    await expect(card.locator('[data-version]')).toHaveText('v1 of 1');
    await expect(card.getByRole('button', { name: '✓ Accept as chapter' })).toBeVisible();
    // no draft run made it, so there is no request to show
    await expect(card.getByRole('link', { name: 'what was sent' })).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#draft-card')).toContainText('Generated body.');
  });

  test('a selection in the answer can be saved to the idea pad', async ({ page }) => {
    await open(page);
    const save = answer(page).getByRole('button', { name: 'save selection to pad' });
    // nothing selected: it says so, as in the legacy app, and saves nothing
    await save.click();
    await expect(page.locator('#toaster li', { hasText: 'Select some text in the answer first' })).toBeVisible();
    await expect(save).toHaveText('save selection to pad');
    await finalText(page).locator('p').evaluate((p) => {
      const r = document.createRange();
      r.selectNodeContents(p);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await save.click();
    await expect(page.locator('#toaster li', { hasText: 'Saved to idea pad' })).toBeVisible();
    await expect(page.locator('#idea-pad')).toHaveValue(/\*From the chapter 4 brainstorm, \d{4}-\d{2}-\d{2}:\*\n\nGenerated body\.$/);
    // a selection outside the answer does not count
    await page.locator('h1').first().evaluate((h) => {
      const r = document.createRange();
      r.selectNodeContents(h);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    const before = await page.locator('#idea-pad').inputValue();
    await save.click();
    await expect(page.locator('#toaster li', { hasText: 'Select some text in the answer first' })).toHaveCount(2);
    await expect(page.locator('#idea-pad')).toHaveValue(before);
  });

  test('a story with no model says how to set one, with the link to its writer settings, which opens them', async ({ page }) => {
    await open(page, ids.emptyStoryId);
    await ask(page, 'Anyone there?');
    await expect(errorSlot(page)).toContainText('Set a connection and model for the writer first');
    await expect(question(page)).toHaveValue('Anyone there?');
    // the empty story has its own writer settings (with no model), so the link goes to them
    await errorSlot(page).getByRole('link', { name: "open this story's writer settings" }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${ids.emptyStoryId}/writer$`));
    await expect(page.getByRole('switch', { name: 'This story uses its own writer settings' })).toBeChecked();
    await expect(page.locator('#story-writer').getByLabel('Model', { exact: true })).toHaveValue('');
  });
});

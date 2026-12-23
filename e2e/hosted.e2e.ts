import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_MASTER_KEY } from '../test/helpers/master-key';
import { stripedPng } from './fixtures';

const PORT = 4437;
const BASE = `http://127.0.0.1:${PORT}`;
const A_MAIL = 'ann@example.org';
const B_MAIL = 'ben@example.org';
const C_MAIL = 'cara@example.org';
const D_MAIL = 'dora@example.org';
const E_MAIL = 'eve@example.org';
const F_MAIL = 'fay@example.org';
const TRIAL_KEY = 'trial-key-for-tests-0123456789';
const TRIAL_DONE = 'The free trial is used. Add a connection to keep writing.';

test.describe('hosted mode: two accounts in a browser', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: BASE });

  let server: ChildProcess;
  let dir = '';
  let mailDir = '';
  let a: BrowserContext;
  let b: BrowserContext;
  let pa: Page;
  let pb: Page;
  let c: BrowserContext;
  let pc: Page;
  /** The server's environment, which the admin tool is run with too. */
  let serverEnv: Record<string, string | undefined> = {};

  /** Opens a page and waits until it is live. */
  async function open(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }

  /** The link in the newest mail of the mail directory. */
  function newestLink(): string {
    const names = readdirSync(mailDir).sort();
    const mail = JSON.parse(readFileSync(join(mailDir, names[names.length - 1]!), 'utf8')) as { text: string };
    const m = /http:\/\/\S+\/auth\/\S+/.exec(mail.text);
    if (!m) throw new Error('no sign-in link in the newest mail');
    return m[0];
  }

  /** Asks for a link on /signin, opens it and presses Sign in. */
  async function signIn(page: Page, email: string): Promise<void> {
    await open(page, '/signin');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
    await expect(page.getByText('Check your inbox.')).toBeVisible();
    await open(page, newestLink());
    await expect(page.getByText(`Press the button to finish signing in as ${email}.`)).toBeVisible();
    await page.getByRole('button', { name: `Sign in as ${email}` }).click();
    await expect(page).toHaveURL(`${BASE}/`);
    await page.waitForLoadState('networkidle');
  }

  /** Asks for a link for an address from a fresh browser and returns it, unused. */
  async function linkFor(browser: Browser, email: string): Promise<string> {
    const ctx = await browser.newContext({ baseURL: BASE });
    const page = await ctx.newPage();
    await open(page, '/signin');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
    await expect(page.getByText('Check your inbox.')).toBeVisible();
    await ctx.close();
    return newestLink();
  }

  /** The contents of every file under a directory, as buffers with their paths. */
  function filesUnder(root: string): { path: string; bytes: Buffer }[] {
    const out: { path: string; bytes: Buffer }[] = [];
    for (const name of readdirSync(root)) {
      const p = join(root, name);
      if (statSync(p).isDirectory()) out.push(...filesUnder(p));
      else out.push({ path: p, bytes: readFileSync(p) });
    }
    return out;
  }

  /**
   * Runs the operator's tool with the server's environment and expects it to succeed.
   * @param args the command and its arguments
   */
  function admin(args: string[]): void {
    const r = spawnSync('bun', ['scripts/admin.ts', ...args], { cwd: process.cwd(), env: serverEnv, encoding: 'utf8' });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }

  /**
   * Makes a story from the New story form and returns to its page.
   * @param page the browser page
   * @param title the story's title
   * @param newCharacter a name to add to the cast as a new character, if any
   */
  async function createStory(page: Page, title: string, newCharacter?: string): Promise<void> {
    await open(page, '/stories/new');
    await page.getByLabel('Title', { exact: true }).fill(title);
    if (newCharacter) {
      await page.getByRole('button', { name: '+ New character' }).click();
      await page.getByLabel('New character name').fill(newCharacter);
      await page.getByLabel('New character name').press('Enter');
    }
    await page.getByRole('button', { name: 'Create story' }).click();
    await expect(page).toHaveURL(/\/stories\/\d+$/);
    await page.waitForLoadState('networkidle');
  }

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-hosted-'));
    mailDir = join(dir, 'mail');
    serverEnv = {
        ...process.env,
        OPENQUIRE_MODE: 'hosted',
        OPENQUIRE_DATA: join(dir, 'data'),
        OPENQUIRE_ORIGIN: BASE,
        OPENQUIRE_OPERATOR: 'Test Operator',
        OPENQUIRE_OPERATOR_COUNTRY: 'Testland',
        OPENQUIRE_CONTACT: 'abuse@example.org',
        OPENQUIRE_MAIL_DIR: mailDir,
        OPENQUIRE_TRUSTED_HOPS: '0',
        // a throwaway master key for the stored API keys (the base64 of 32 bytes)
        OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY,
        // small enough to reach in a test
        OPENQUIRE_LIMIT_STORIES: '2',
        OPENQUIRE_LIMIT_GALLERY: '2',
        // the mock provider is on 127.0.0.1, which the outbound rule refuses otherwise
        OPENQUIRE_TEST_ALLOW_OUTBOUND: '127.0.0.1:4398',
        // the free trial runs on the mock provider (the operator's own address needs no allowance)
        OPENQUIRE_TRIAL_BASE_URL: 'http://127.0.0.1:4398/v1',
        OPENQUIRE_TRIAL_MODEL: 'mock-large',
        OPENQUIRE_TRIAL_API_KEY: TRIAL_KEY,
        // the free editor check answers with the mock editor's four findings
        OPENQUIRE_TRIAL_EDITOR_MODEL: 'mock-editor',
        HOST: '127.0.0.1',
        PORT: String(PORT),
        OPENQUIRE_PORT: String(PORT),
        ORIGIN: BASE,
    };
    server = spawn('bun', ['./build'], { cwd: process.cwd(), stdio: 'inherit', env: serverEnv });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        // the sign-in page is public; / would redirect
        if ((await fetch(`${BASE}/signin`)).status === 200) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('the hosted app did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
    a = await browser.newContext({ baseURL: BASE });
    b = await browser.newContext({ baseURL: BASE });
    pa = await a.newPage();
    pb = await b.newPage();
    c = await browser.newContext({ baseURL: BASE });
    pc = await c.newPage();
  });

  test.afterAll(async () => {
    await a?.close();
    await b?.close();
    await c?.close();
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a visitor with no session is sent to /signin, and writes and the activity feed answer 401', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page).toHaveURL(`${BASE}/welcome`);
    await page.goto('/stories/1');
    await expect(page).toHaveURL(`${BASE}/signin`);
    const post = await ctx.request.post('/stories/new', { headers: { origin: BASE }, form: { title: 'x' }, maxRedirects: 0 });
    expect(post.status()).toBe(401);
    const feed = await ctx.request.get('/api/activity', { maxRedirects: 0 });
    expect(feed.status()).toBe(401);
    await ctx.close();
  });

  test('a fresh visitor opening / lands on the landing page: headline, trial line, eight pictures, the way in and the footer', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page).toHaveURL(`${BASE}/welcome`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Chapter thirty should remember chapter one.');
    await expect(page.getByRole('heading', { level: 2, name: 'Coming from SillyTavern?' })).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', 'A writing workbench for long stories with an LLM. Imports SillyTavern cards and chats. Open source, runs locally or hosted.');
    await expect(page.getByText('One brainstorm answer, one short chapter and one editor check are free. After that, bring your own API key (OpenRouter, OpenAI or any compatible provider).')).toBeVisible();
    await expect(page.getByText('Open source, AGPL-3.0. Runs on your own machine with your own models.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Install it yourself' })).toHaveAttribute('href', 'https://github.com/bert42/openquire');
    const pictures = page.locator('main img');
    await expect(pictures).toHaveCount(8);
    for (let i = 0; i < 6; i++) {
      const img = pictures.nth(i);
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    }
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', `${BASE}/landing/workspace.png`);
    const abuse = page.getByRole('link', { name: 'Report abuse' });
    await expect(abuse).toHaveAttribute('href', 'mailto:abuse@example.org');
    // the header offers both ways to the one sign-in form, on a phone too
    const nav = page.getByRole('navigation', { name: 'Account' });
    await expect(nav.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
    await expect(nav.getByRole('link', { name: 'Create account' })).toHaveAttribute('href', '/signin');
    // Try it leads to the sign-in page, which shows the agreement line and the footer
    await page.getByRole('link', { name: 'Try it' }).click();
    await expect(page).toHaveURL(`${BASE}/signin`);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in or create an account' })).toBeVisible();
    await expect(page.getByText('Enter your email address. We send you a link; if you are new, it creates your account.')).toBeVisible();
    await expect(page.getByText('By signing in you confirm that you are 18 or older and agree to the Terms and the Privacy notice.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Report abuse' })).toHaveAttribute('href', 'mailto:abuse@example.org');
    await page.locator('.agreement').getByRole('link', { name: 'Terms' }).click();
    await expect(page).toHaveURL(`${BASE}/terms`);
    await ctx.close();
  });

  test('on the landing page the Sign in link and the Create account button each lead to /signin, in one row on a phone', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 800 } });
    const page = await ctx.newPage();
    for (const name of ['Sign in', 'Create account']) {
      await page.goto('/welcome');
      const nav = page.getByRole('navigation', { name: 'Account' });
      await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Create account' })).toBeVisible();
      const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5).map((e) => e.tagName + '.' + String(e.className).slice(0, 40) + ' ' + Math.round(e.getBoundingClientRect().right) + ' ' + window.innerWidth + ' ' + document.documentElement.scrollWidth));
      expect(wide).toEqual([]);
      await nav.getByRole('link', { name }).click();
      await expect(page).toHaveURL(`${BASE}/signin`);
    }
    await ctx.close();
  });

  test('the Terms and the Privacy notice are public, filled in with the operator and readable on a phone', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 800 } });
    const page = await ctx.newPage();
    await page.goto('/terms');
    await expect(page.getByRole('heading', { level: 1, name: 'Terms of use' })).toBeVisible();
    const terms = await page.locator('main').innerText();
    expect(terms).toContain('Test Operator');
    expect(terms).toContain('Testland');
    expect(terms).not.toContain('{{');
    await expect(page.getByRole('link', { name: 'Report abuse' })).toHaveAttribute('href', 'mailto:abuse@example.org');
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    const privacy = await page.locator('main').innerText();
    expect(privacy).toContain('abuse@example.org');
    expect(privacy).not.toContain('{{');
    await expect(page.locator('main table')).toBeVisible();
    // the table scrolls inside its own box; the page itself does not scroll sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create account' })).toBeVisible();
    await page.getByRole('link', { name: 'OpenQuire' }).click();
    await expect(page).toHaveURL(`${BASE}/welcome`);
    await ctx.close();
  });

  test('A signs in by link and sees the empty Stories page, the Getting started card and the address', async () => {
    await signIn(pa, A_MAIL);
    await expect(pa.locator('#getting-started').getByRole('heading', { name: 'Getting started' })).toBeVisible();
    // the free trial is configured here, so the connection and models steps are done from the start
    await expect(pa.locator('#getting-started')).toContainText('2 of 7');
    await expect(pa.locator('[data-account]')).toHaveText(A_MAIL);
    await expect(pa.locator('a[href^="/stories/"]:not([href="/stories/new"])')).toHaveCount(0);
  });

  test('a signed-in browser opening /welcome lands on the Stories page, and the legal pages show the logo linking back to it', async () => {
    await open(pa, '/welcome');
    await expect(pa).toHaveURL(`${BASE}/`);
    await open(pa, '/terms');
    await expect(pa.getByRole('link', { name: 'OpenQuire', exact: true })).toHaveAttribute('href', '/');
    await expect(pa.getByRole('link', { name: 'Open OpenQuire' })).toHaveAttribute('href', '/');
    await expect(pa.getByRole('link', { name: 'Create account' })).toHaveCount(0);
    await open(pa, '/');
  });

  test('opening a link does not use it up; pressing Sign in after it was used shows the expired sentence', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const page = await ctx.newPage();
    await open(page, '/signin');
    await page.getByLabel('Email address').fill(A_MAIL);
    await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
    await expect(page.getByText('Check your inbox.')).toBeVisible();
    const link = newestLink();
    // merely opening it, twice, changes nothing: the button is still there and nobody is signed in
    await open(page, link);
    await open(page, link);
    await expect(page.getByText(`Press the button to finish signing in as ${A_MAIL}.`)).toBeVisible();
    await expect(page.getByRole('button', { name: `Sign in as ${A_MAIL}` })).toBeVisible();
    await open(page, '/');
    await expect(page).toHaveURL(`${BASE}/welcome`);
    // the button uses it once
    await open(page, link);
    await page.getByRole('button', { name: `Sign in as ${A_MAIL}` }).click();
    await expect(page).toHaveURL(`${BASE}/`);
    // a second visitor opening it after that sees the expired sentence and no button
    const ctx2 = await browser.newContext({ baseURL: BASE });
    const page2 = await ctx2.newPage();
    await open(page2, link);
    await expect(page2.getByText('That sign-in link has expired or was already used.')).toBeVisible();
    await expect(page2.getByRole('button', { name: /Sign in as/ })).toHaveCount(0);
    // and posting to it anyway is refused, to the sign-in page with the same sentence
    const post = await ctx2.request.post(link, { headers: { origin: BASE, accept: 'text/html' }, form: {}, maxRedirects: 0 });
    expect(post.status()).toBe(303);
    expect(post.headers()['location']).toBe('/signin?expired=1');
    await open(page2, '/signin?expired=1');
    await expect(page2.getByText('That sign-in link has expired or was already used.')).toBeVisible();
    await open(page2, '/');
    await expect(page2).toHaveURL(`${BASE}/welcome`);
    await ctx2.close();
    await ctx.close();
  });

  test("A adds the mock connection, sets the writer model, creates \"A's story\" and generates a draft", async () => {
    await open(pa, '/settings/connections');
    const f = pa.locator('#add-connection');
    await f.getByRole('radio', { name: 'Other' }).click();
    await f.getByLabel('Name', { exact: true }).fill('Mock');
    await f.getByLabel('Base URL').fill('http://127.0.0.1:4398/v1');
    await f.getByLabel('API key').fill('sk-test-hosted');
    await f.getByRole('button', { name: 'Save and test' }).click();
    await expect(pa.locator('[data-conn-id]')).toHaveCount(1);

    await open(pa, '/settings/writer');
    const form = pa.locator('#writer');
    await form.getByLabel('Connection').selectOption({ label: 'Mock' });
    await expect(form.getByLabel('Model', { exact: true }).locator('option[value="mock-large"]')).toHaveCount(1);
    await form.getByLabel('Model', { exact: true }).selectOption('mock-large');
    await form.getByRole('button', { name: 'Save writer' }).click();
    await expect(pa.locator('#toaster li', { hasText: /saved/ })).toBeVisible();

    await createStory(pa, "A's story");
    await expect(pa).toHaveURL(`${BASE}/stories/1`);
    await pa.locator('#guide').fill('Write the first chapter.');
    await pa.locator('#generate-btn').click();
    await expect(pa.locator('#draft-card[data-draft] .draft-prose')).toBeVisible({ timeout: 30_000 });
  });

  test('the add-connection card offers OpenRouter, OpenAI and Other, with no Local server and no environment-variable field', async () => {
    await open(pa, '/settings/connections');
    const f = pa.locator('#add-connection');
    await expect(f.getByRole('radio')).toHaveText(['OpenRouter', 'OpenAI', 'Other']);
    await expect(f.getByRole('radio', { name: 'Local server' })).toHaveCount(0);
    await f.getByRole('radio', { name: 'Other' }).click();
    await expect(f.getByLabel('API key')).toBeVisible();
    await expect(f.getByLabel('Environment variable name')).toHaveCount(0);
    await expect(f.getByText('environment variable', { exact: false })).toHaveCount(0);
  });

  test('saving a private or non-https address shows the address refusal and saves nothing', async () => {
    await open(pa, '/settings/connections');
    const f = pa.locator('#add-connection');
    for (const url of ['http://10.0.0.5/v1', 'https://127.0.0.1/v1']) {
      await f.getByRole('radio', { name: 'Other' }).click();
      await f.getByLabel('Name', { exact: true }).fill('Bad');
      await f.getByLabel('Base URL').fill(url);
      await f.getByLabel('API key').fill('sk-bad');
      await f.getByRole('button', { name: 'Save and test' }).click();
      await expect(f.getByRole('alert')).toHaveText('This address is not allowed here: use a public https address.');
      await expect(f.getByLabel('Base URL')).toHaveValue(url);
    }
    await open(pa, '/settings/connections');
    await expect(pa.locator('[data-conn-id]')).toHaveCount(1);
    await expect(pa.locator('[data-conn-id]')).not.toContainText('Bad');
  });

  test("the saved key is not in the user's database files, which hold it sealed", async () => {
    const files = filesUnder(join(dir, 'data', 'users'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(file.bytes.includes('sk-test-hosted'), file.path).toBe(false);
    expect(files.some((file) => file.bytes.includes('enc:v1:'))).toBe(true);
  });

  test('B signs in with another address and sees no stories and no connection', async ({ browser }) => {
    await signIn(pb, B_MAIL);
    // a link for A opened in B's browser says whose it is and that it would switch accounts (not pressed)
    await open(pb, await linkFor(browser, A_MAIL));
    await expect(pb.getByText(`Press the button to finish signing in as ${A_MAIL}.`)).toBeVisible();
    await expect(pb.getByText(`You are signed in as ${B_MAIL} now; this will switch accounts.`)).toBeVisible();
    await open(pb, '/');
    await expect(pb.locator('[data-account]')).toHaveText(B_MAIL);
    await expect(pb.locator('#getting-started')).toContainText('2 of 7');
    await expect(pb.getByText("A's story")).toHaveCount(0);
    await open(pb, '/settings/connections');
    await expect(pb.locator('[data-conn-id]')).toHaveCount(0);
  });

  test("B's story is also id 1: each sees their own at /stories/1", async () => {
    await createStory(pb, "B's story");
    await expect(pb).toHaveURL(`${BASE}/stories/1`);
    await expect(pb.getByText("B's story").first()).toBeVisible();
    await expect(pb.getByText("A's story")).toHaveCount(0);
    await open(pa, '/stories/1');
    await expect(pa.getByText("A's story").first()).toBeVisible();
    await expect(pa.getByText("B's story")).toHaveCount(0);
  });

  test("B asking for A's generation by id gets B's own or 404, never A's text", async () => {
    // A's own run has id 1 in A's database
    const own = await a.request.get('/generations/1/request.json');
    expect(own.status()).toBe(200);
    const ownText = await own.text();
    expect(ownText).toContain('Write the first chapter.');
    for (const path of ['/generations/1/stream', '/generations/1/request.json', '/generations/1/request']) {
      const res = await b.request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(404);
      expect(await res.text()).not.toContain('Write the first chapter.');
    }
    const abort = await b.request.post('/api/generations/1/abort', { headers: { origin: BASE }, maxRedirects: 0 });
    expect(abort.status()).toBe(404);
    // and A's run was not touched
    await open(pa, '/stories/1');
    await expect(pa.locator('#draft-card[data-draft] .draft-prose')).toBeVisible();
  });

  test('Sign out everywhere ends the sessions of a second A context too, and signing in again shows the story', async ({ browser }) => {
    const a2 = await browser.newContext({ baseURL: BASE });
    const p2 = await a2.newPage();
    await signIn(p2, A_MAIL);
    await open(p2, '/stories/1');
    await expect(p2.getByText("A's story").first()).toBeVisible();

    await open(pa, '/account');
    await expect(pa.locator('[data-account-email]')).toHaveText(A_MAIL);
    await pa.getByRole('button', { name: 'Sign out everywhere' }).click();
    await expect(pa).toHaveURL(`${BASE}/signin`);

    for (const page of [pa, p2]) {
      await page.goto('/stories/1');
      await expect(page).toHaveURL(`${BASE}/signin`);
      await page.goto('/');
      await expect(page).toHaveURL(`${BASE}/welcome`);
    }
    // B is untouched
    await open(pb, '/stories/1');
    await expect(pb.getByText("B's story").first()).toBeVisible();
    await a2.close();

    await signIn(pa, A_MAIL);
    await open(pa, '/stories/1');
    await expect(pa.getByText("A's story").first()).toBeVisible();
    await expect(pa.getByText("B's story")).toHaveCount(0);
  });

  test('a third story is refused with the limit sentence and the form keeps what was typed', async () => {
    await createStory(pa, 'Second story');
    await open(pa, '/stories/new');
    await pa.getByLabel('Title', { exact: true }).fill('Third story');
    await pa.getByRole('button', { name: 'Create story' }).click();
    await expect(pa.getByRole('alert').filter({ hasText: 'limit' })).toHaveText('You have reached the limit of 2 stories. Delete one to make room.');
    await expect(pa).toHaveURL(`${BASE}/stories/new`);
    await expect(pa.getByLabel('Title', { exact: true })).toHaveValue('Third story');
  });

  test('a third gallery picture is refused with the limit sentence and two remain', async () => {
    await open(pa, '/characters/new?blank=1');
    await pa.getByLabel('New character name').fill('Gallery Hosted');
    await pa.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(pa).toHaveURL(/\/characters\/\d+\?added=1$/);
    await pa.locator('#added-callout').getByRole('button', { name: 'Dismiss' }).click();
    const gallery = pa.locator('[data-block="gallery"]');
    await expect(gallery.locator('[data-gallery-item]')).toHaveCount(0);
    await gallery.locator('input[type="file"]').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(100, 100, 4)) },
      { name: 'two.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(100, 100, 6)) },
      { name: 'three.png', mimeType: 'image/png', buffer: Buffer.from(stripedPng(100, 100, 8)) },
    ]);
    await expect(gallery.locator('[role="alert"]')).toContainText('three.png: You have reached the limit of 2 pictures for this character. Delete one to make room.');
    await expect(gallery.locator('[data-gallery-item]')).toHaveCount(2);
    await expect(gallery.getByRole('heading', { name: 'Gallery · 2 pictures' })).toBeVisible();
    await pa.reload();
    await pa.waitForLoadState('networkidle');
    await expect(pa.locator('[data-block="gallery"] [data-gallery-item]')).toHaveCount(2);
  });

  test('a new account on the trial sees "Try it on our key", the character as next step, and the notice with all three left', async () => {
    await signIn(pc, C_MAIL);
    const card = pc.locator('#getting-started');
    await expect(card).toContainText('Try it on our key: 1 brainstorm answer, 1 chapter and 1 editor check, free.');
    await expect(card).toContainText('The trial picks the model.');
    await expect(card.locator('[data-step="connection"][data-done]')).toHaveCount(1);
    await expect(card.locator('[data-step="models"][data-done]')).toHaveCount(1);
    await expect(card.locator('[data-next]')).toHaveAttribute('data-step', 'character');
    await expect(card.getByRole('link', { name: 'or add your own connection' })).toHaveAttribute('href', '/settings/connections?guide=connection');
    await open(pc, '/settings/writer');
    const notice = pc.getByTestId('trial-notice');
    await expect(notice).toHaveText('Using the free trial: 1 brainstorm answer, 1 chapter and 1 editor check. Left: 1 brainstorm answer, 1 chapter and 1 editor check. Add a connection');
    await expect(notice.getByRole('link', { name: 'Add a connection' })).toHaveAttribute('href', '/settings/connections');
  });

  test('on the trial, a story with nothing in it is refused before the free answer is spent', async () => {
    await createStory(pc, "C's story");
    await expect(pc.locator('[data-no-cast]')).toHaveText('No cast yet: add a character so the writer knows who this story is about');
    await pc.locator('#brainstorm-question').fill('get ideas based on the title and character');
    await pc.locator('#ask-btn').click();
    const ask = pc.locator('#brainstorm .error-slot');
    await expect(ask).toContainText('Add a character or a premise first, so your free answer has something to work with.');
    await expect(ask.getByRole('link', { name: 'add a character' })).toHaveAttribute('href', /^\/stories\/\d+\/cast\?add=1$/);
    await open(pc, '/settings/writer');
    await expect(pc.getByTestId('trial-notice')).toContainText('Left: 1 brainstorm answer, 1 chapter and 1 editor check.');
  });

  test('on the trial: one Ask, one Generate and one Check, then each is refused with its sentence and link', async () => {
    const connections = { name: 'add a connection', href: '/settings/connections' };
    // the first run as a new user walks it: a starter, the confirmation, Start a story with her
    await open(pc, '/characters');
    const starter = pc.locator('#starters [data-starter]:not([data-added]):not([data-locked])').first();
    const name = (await starter.locator('.starter-name').textContent())!.trim();
    await starter.getByRole('button', { name: 'Add to my characters' }).click();
    const added = pc.locator('#added-callout');
    await expect(added).toContainText(`${name} is in your characters now.`);
    await added.getByRole('link', { name: `Start a story with ${name}` }).click();
    await expect(pc.locator('.who-chip', { hasText: name }).locator('input')).toBeChecked();
    await pc.getByLabel('Title', { exact: true }).fill('The first exile');
    await pc.getByRole('button', { name: 'Create story' }).click();
    await expect(pc).toHaveURL(/\/stories\/\d+$/);
    await pc.waitForLoadState('networkidle');
    await expect(pc.locator('#context-strip [data-row="cast"]')).toContainText(name);
    await pc.locator('#brainstorm-question').fill('get ideas based on the title and character');
    await pc.locator('#ask-btn').click();
    await expect(pc.locator('#brainstorm-answer[data-answer]')).toBeVisible({ timeout: 20_000 });
    await expect(pc.locator('#ask-btn')).toHaveText('Ask');
    // what the trial's model was sent holds the title and the character
    await pc.locator('#brainstorm-answer').getByRole('link', { name: 'what was sent' }).click();
    const system = pc.locator('#brainstorm-answer .sent-view [data-role="system"]').first();
    await expect(system).toContainText('Story title: The first exile');
    await expect(system).toContainText(`### ${name}`);

    await pc.locator('#brainstorm-question').fill('And after that?');
    await pc.locator('#ask-btn').click();
    const ask = pc.locator('#brainstorm .error-slot');
    await expect(ask).toContainText('That was the free brainstorm answer. Add your own key to ask more.');
    await expect(ask.getByRole('link', { name: connections.name })).toHaveAttribute('href', connections.href);

    await pc.locator('#guide').fill('Write the first chapter.');
    await pc.locator('#generate-btn').click();
    await expect(pc.locator('#draft-card[data-draft] .draft-prose')).toBeVisible({ timeout: 30_000 });
    await pc.getByRole('button', { name: /Regenerate/ }).click();
    const draft = pc.locator('#draft-block .error-slot');
    await expect(draft).toContainText('That was the free chapter. Add your own key to write more.');
    await expect(draft.getByRole('link', { name: connections.name })).toHaveAttribute('href', connections.href);

    // one editor check is free: Editor check opens the review, reads the draft and its findings show
    await pc.locator('#draft-card').getByRole('button', { name: 'Editor check', exact: true }).click();
    await expect(pc.locator('[data-finding-card]')).toHaveCount(4, { timeout: 20_000 });
    await expect(pc.locator('#check-btn')).toHaveText('Check again');
    // the second is refused with its sentence and link
    await pc.locator('#check-btn').click();
    const check = pc.locator('.error-slot').filter({ hasText: 'free editor check' });
    await expect(check).toContainText('That was the free editor check. Add your own key to check more.');
    await expect(check.getByRole('link', { name: connections.name })).toHaveAttribute('href', connections.href);
  });

  test('the writer settings say the trial is used, and the trial key is in no file under the data directory', async () => {
    await open(pc, '/settings/writer');
    await expect(pc.getByTestId('trial-notice')).toContainText(TRIAL_DONE);
    await expect(pc.getByTestId('trial-notice').getByRole('link', { name: 'Add a connection' })).toBeVisible();
    const files = filesUnder(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(file.bytes.includes(TRIAL_KEY), file.path).toBe(false);
  });

  test('on the trial, chapter summaries cannot be written: the Older chapters card says so and offers no button', async () => {
    await open(pc, '/stories/1/writer');
    const card = pc.locator('[data-block="older-chapters"]');
    await expect(card.getByRole('switch', { name: 'Send older chapters as summaries' })).toBeVisible();
    await expect(card.locator('[data-summary-unavailable="trial"]')).toHaveText('Not available on the free trial. Add your own API key to use summaries.');
    await expect(card.locator('[data-summary-unavailable="trial"]').getByRole('link', { name: 'Add your own API key' })).toHaveAttribute('href', '/settings/connections');
    await expect(card.getByRole('button', { name: 'Summarise the rest' })).toHaveCount(0);
  });

  test('on the trial, the map cannot be drawn: the Map page says so and offers no button', async () => {
    await open(pc, '/stories/1/map');
    const status = pc.locator('[data-block="map-status"]');
    await expect(status.locator('[data-map-unavailable="trial"]')).toHaveText('Not available on the free trial. Add your own API key to draw the map.');
    await expect(status.locator('[data-map-unavailable="trial"]').getByRole('link', { name: 'Add your own API key' })).toHaveAttribute('href', '/settings/connections');
    await expect(status.getByRole('button', { name: 'Draw the map' })).toHaveCount(0);
  });

  test('the first account, with a connection of its own, still generates on it', async () => {
    await open(pa, '/stories/2');
    await pa.locator('#guide').fill('Write another chapter.');
    await pa.locator('#generate-btn').click();
    await expect(pa.locator('#draft-card[data-draft] .draft-prose')).toBeVisible({ timeout: 30_000 });
    const req = await pa.context().request.get('/generations/2/request.json');
    expect(req.status()).toBe(200);
    expect(await req.text()).not.toContain('free trial of OpenQuire');
    await open(pa, '/settings/writer');
    await expect(pa.getByTestId('trial-notice')).toHaveCount(0);
    await expect(pa.locator('#getting-started')).toHaveCount(0);
  });
  test('the operator suspends an account: it lands on /account with the notice and no Delete, still downloads, and unsuspend brings its stories back', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const pe = await ctx.newPage();
    try {
      await signIn(pe, E_MAIL);
      await createStory(pe, "E's story");
      admin(['suspend', E_MAIL, '--reason', 'e2e']);
      await pe.goto('/');
      await expect(pe).toHaveURL(`${BASE}/account`);
      await expect(pe.getByText('This account is suspended. You can still download your data.')).toBeVisible();
      await expect(pe.getByRole('button', { name: 'Delete my account…' })).toHaveCount(0);
      const [download] = await Promise.all([pe.waitForEvent('download'), pe.getByTestId('download-everything').click()]);
      const bytes = readFileSync((await download.path())!);
      expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');

      admin(['unsuspend', E_MAIL, '--reason', 'e2e']);
      await open(pe, '/');
      await expect(pe).toHaveURL(`${BASE}/`);
      await expect(pe.getByText("E's story")).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('download everything gives a zip; a wrong address deletes nothing; the right one deletes the account, and the trial stays used', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const pd = await ctx.newPage();
    try {
      await signIn(pd, D_MAIL);
      // someone in the cast, so the trial has something to work with
      await createStory(pd, "D's story", 'Mara');
      await pd.locator('#brainstorm-question').fill('Who keeps the lighthouse?');
      await pd.locator('#ask-btn').click();
      await expect(pd.locator('#brainstorm-answer[data-answer]')).toBeVisible({ timeout: 20_000 });
      await expect(pd.locator('#ask-btn')).toHaveText('Ask');

      await open(pd, '/account');
      const [download] = await Promise.all([pd.waitForEvent('download'), pd.getByTestId('download-everything').click()]);
      expect(download.suggestedFilename()).toMatch(/^openquire-\d{4}-\d{2}-\d{2}\.zip$/);
      const bytes = readFileSync((await download.path())!);
      expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
      expect(bytes.length).toBeGreaterThan(100);

      await pd.getByRole('button', { name: 'Delete my account…' }).click();
      await pd.getByLabel('Email address').fill('someone@example.org');
      await pd.getByRole('button', { name: 'Delete everything' }).click();
      await expect(pd.getByText("That is not this account's address. Nothing was deleted.")).toBeVisible();
      await open(pd, '/');
      await expect(pd.getByText("D's story")).toBeVisible();

      await open(pd, '/account');
      await pd.getByRole('button', { name: 'Delete my account…' }).click();
      await pd.getByLabel('Email address').fill(` ${D_MAIL.toUpperCase()} `);
      await pd.getByRole('button', { name: 'Delete everything' }).click();
      await expect(pd).toHaveURL(`${BASE}/signin?deleted=1`);
      await expect(pd.getByText('Your account and everything in it was deleted.')).toBeVisible();

      // the same address makes a new, empty account whose trial answer is already used
      await signIn(pd, D_MAIL);
      await expect(pd.getByText("D's story")).toHaveCount(0);
      await createStory(pd, "D's second story");
      await pd.locator('#brainstorm-question').fill('Who keeps the lighthouse now?');
      await pd.locator('#ask-btn').click();
      await expect(pd.locator('#brainstorm .error-slot')).toContainText('That was the free brainstorm answer. Add your own key to ask more.');
    } finally {
      await ctx.close();
    }
  });

  test('a new account sees the mature starters locked (grey, no Add); with its own connection it can add them', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE });
    const pf = await ctx.newPage();
    try {
      await signIn(pf, F_MAIL);
      await open(pf, '/characters');
      const locked = pf.locator('#starters [data-starter][data-locked]');
      await expect(locked.first()).toBeVisible();
      const slug = (await locked.first().getAttribute('data-starter'))!;
      const card = pf.locator(`#starters [data-starter="${slug}"]`);
      await expect(card.locator('.starter-rating')).toHaveText('mature');
      await expect(card.getByRole('button', { name: 'Add to my characters' })).toHaveCount(0);
      await expect(card).toContainText('Not available on the free trial. Add your own API key to unlock.');
      await expect(card.getByRole('link', { name: 'Add your own API key' })).toHaveAttribute('href', '/settings/connections');
      expect(await card.locator('.starter-picture').evaluate((el) => getComputedStyle(el).filter)).toContain('grayscale');
      // the general ones are not locked
      await expect(pf.locator('#starters [data-starter]:not([data-locked])').first().getByRole('button', { name: 'Add to my characters' })).toBeVisible();

      await open(pf, '/settings/connections');
      const f = pf.locator('#add-connection');
      await f.getByRole('radio', { name: 'Other' }).click();
      await f.getByLabel('Name', { exact: true }).fill('Mock');
      await f.getByLabel('Base URL').fill('http://127.0.0.1:4398/v1');
      await f.getByLabel('API key').fill('sk-test-hosted-f');
      await f.getByRole('button', { name: 'Save and test' }).click();
      await expect(pf.locator('[data-conn-id]')).toHaveCount(1);

      await open(pf, '/characters');
      await expect(pf.locator('#starters [data-locked]')).toHaveCount(0);
      expect(await card.locator('.starter-picture').evaluate((el) => getComputedStyle(el).filter)).toBe('none');
      await card.getByRole('button', { name: 'Add to my characters' }).click();
      await expect(pf.locator('#added-callout')).toContainText('is in your characters now.');
      await expect(card).toHaveAttribute('data-added', '');
    } finally {
      await ctx.close();
    }
  });
});

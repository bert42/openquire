import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/lib/server/config';
import { openAccounts } from '../src/lib/server/hosted/accounts';
import { sendMail } from '../src/lib/server/hosted/mail';
import { requestLink } from '../src/lib/server/hosted/signin';
import { escapeHtml, signinMail, signinMailHtml } from '../src/lib/server/hosted/signin-mail';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const V = { email: 'mara@example.org', link: 'https://openquire.test/auth/abc_DEF-123', origin: 'https://openquire.test', contact: 'abuse@example.org' };

/** The count of non-overlapping occurrences of `part` in `s`. */
function count(s: string, part: string): number {
  return s.split(part).length - 1;
}

test('escapeHtml replaces the five special characters', () => {
  expect(escapeHtml('<a href="x">&\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('the HTML has the link once as an href and once as text, and the wording of the brief', () => {
  const html = signinMailHtml(V);
  expect(count(html, V.link)).toBe(2);
  expect(count(html, `href="${V.link}"`)).toBe(1);
  expect(count(html, `>${V.link}</span>`)).toBe(1);
  for (const s of ['Sign in to OpenQuire', 'Press the button to finish signing in as mara@example.org.', 'Or copy this address into your browser:', 'The link works once and for 20 minutes.', 'If you did not ask for this, you can ignore this mail; nobody gets in without the link.', 'name="color-scheme" content="light dark"', 'max-width:520px', '#f4efe8', '#fffdf8', '#e6dccb', '#3a3026', '#9a5a1f', "Georgia, 'Times New Roman', serif"]) {
    expect(html).toContain(s);
  }
  expect(html).toMatch(/>Sign in<\/a>/);
  expect(html).toContain('https://openquire.test · abuse@example.org');
});

test('the HTML escapes every interpolated value', () => {
  const html = signinMailHtml({ email: 'a<b>&"c@example.org', link: 'https://openquire.test/auth/x?a=1&b="2"', origin: 'https://o.test/<x>', contact: 'c&<d>@example.org' });
  expect(html).toContain('as a&lt;b&gt;&amp;&quot;c@example.org.');
  expect(html).not.toContain('a<b>');
  expect(html).toContain('href="https://openquire.test/auth/x?a=1&amp;b=&quot;2&quot;"');
  expect(html).toContain('https://o.test/&lt;x&gt; · c&amp;&lt;d&gt;@example.org');
  expect(html).not.toContain('<x>');
  expect(html).not.toContain('<d>');
});

test('the HTML names no resource but the link and the origin: no images, scripts, stylesheets or tracking', () => {
  const html = signinMailHtml(V);
  const stripped = html.split(V.link).join('').split(V.origin).join('');
  expect(stripped).not.toContain('http');
  for (const tag of ['<img', '<script', '<link', '<iframe', '@import', 'url(', 'src=']) expect(html).not.toContain(tag);
});

test('signinMail keeps the text part with the same link, and the subject', () => {
  const mail = signinMail(V);
  expect(mail.subject).toBe('Your OpenQuire sign-in link');
  expect(mail.to).toBe(V.email);
  expect(mail.text).toBe(`Open this link to sign in to OpenQuire:\n\n${V.link}\n\nIt works once and for 20 minutes. If you did not ask for it, ignore this mail.\n`);
  expect(mail.html).toBe(signinMailHtml(V));
});

test('requestLink mails both parts with one and the same link, and the file mode stores html', async () => {
  const config = loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-sm-')), OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_MAIL_DIR: mkdtempSync(join(tmpdir(), 'oq-sm-mail-')) });
  const accounts = openAccounts(':memory:');
  expect((await requestLink({ config, accounts }, { email: 'mara@example.org', address: '203.0.113.7', turnstileToken: null })).ok).toBe(true);
  const dir = config.hosted!.mailDir!;
  const [name] = readdirSync(dir);
  const stored = JSON.parse(readFileSync(join(dir, name!), 'utf8')) as { text: string; html?: string };
  const link = /https:\/\/openquire\.test\/auth\/[A-Za-z0-9_-]+/.exec(stored.text)![0];
  expect(stored.html).toBeDefined();
  expect(count(stored.html!, link)).toBe(2);
  expect(stored.html).toContain('as mara@example.org.');
});

test('a mail without html is stored without an html field', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-sm-plain-'));
  const config = loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_MAIL_DIR: dir });
  await sendMail(config, { to: 'a@example.org', subject: 'S', text: 'T' });
  const stored = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8'));
  expect(stored).toEqual({ to: 'a@example.org', subject: 'S', text: 'T' });
});

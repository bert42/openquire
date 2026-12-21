import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/lib/server/config';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const MK = { OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV };
const MASTER = new Uint8Array(Buffer.from(TEST_MASTER_KEY, 'base64'));

test('defaults', () => {
  const c = loadConfig({ HOME: '/h' });
  expect(c).toEqual({ port: 4317, dbPath: '/h/.local/share/openquire/openquire.db', host: '127.0.0.1', mode: 'local', hosted: null });
});
test('env overrides', () => {
  const c = loadConfig({ HOME: '/h', OPENQUIRE_PORT: '5000', OPENQUIRE_DB: '/x/q.db' });
  expect(c.port).toBe(5000);
  expect(c.dbPath).toBe('/x/q.db');
});
test('bad port throws a readable error', () => {
  expect(() => loadConfig({ HOME: '/h', OPENQUIRE_PORT: 'abc' })).toThrow('OPENQUIRE_PORT must be a port number');
  expect(() => loadConfig({ HOME: '/h', OPENQUIRE_PORT: '70000' })).toThrow('OPENQUIRE_PORT must be a port number');
});

test('local mode ignores the hosted variables', () => {
  const c = loadConfig({ HOME: '/h', OPENQUIRE_MODE: 'local', OPENQUIRE_DATA: '/d' });
  expect(c.mode).toBe('local');
  expect(c.hosted).toBeNull();
});
test('hosted mode needs the data directory and the origin', () => {
  expect(() => loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_ORIGIN: 'https://x.test' })).toThrow('OPENQUIRE_DATA');
  expect(() => loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d' })).toThrow('OPENQUIRE_ORIGIN');
});
const LIMITS = { stories: 20, chapters: 200, characters: 100, gallery: 30, pictureBytes: 2_097_152, userBytes: 52_428_800, bodyBytes: 10_485_760, runs: 2, requestsPerMinute: 60 };
test('hosted limits: defaults, overrides by their variables, and a bad one stops the start', () => {
  const env = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', ...MK };
  expect(loadConfig(env).hosted?.limits).toEqual(LIMITS);
  const set = loadConfig({
    ...env, OPENQUIRE_LIMIT_STORIES: '2', OPENQUIRE_LIMIT_CHAPTERS: '3', OPENQUIRE_LIMIT_CHARACTERS: '4', OPENQUIRE_LIMIT_GALLERY: '10', OPENQUIRE_LIMIT_PICTURE_BYTES: '5', OPENQUIRE_LIMIT_USER_BYTES: '6',
    OPENQUIRE_LIMIT_BODY_BYTES: '7', OPENQUIRE_LIMIT_RUNS: '8', OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE: '9',
  });
  expect(set.hosted?.limits).toEqual({ stories: 2, chapters: 3, characters: 4, gallery: 10, pictureBytes: 5, userBytes: 6, bodyBytes: 7, runs: 8, requestsPerMinute: 9 });
  expect(() => loadConfig({ ...env, OPENQUIRE_LIMIT_GALLERY: '0' })).toThrow('OPENQUIRE_LIMIT_GALLERY');
  expect(() => loadConfig({ ...env, OPENQUIRE_LIMIT_RUNS: '0' })).toThrow('OPENQUIRE_LIMIT_RUNS');
});
test('hosted mode defaults', () => {
  const c = loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', ...MK });
  expect(c.mode).toBe('hosted');
  expect(c.dbPath).toBe('');
  expect(c.hosted).toEqual({ dataDir: '/d', origin: 'https://x.test', trustedHops: 2, mailDir: '/nonexistent/openquire-test-mail', smtp: null, turnstile: null, allowOutbound: [], connectionTestsPerHour: 10, limits: LIMITS, masterKey: MASTER, trial: null, contact: 'abuse@example.org', operator: { name: 'Test Operator', country: 'Testland' }, blogDir: null });
});
test('hosted mode reads hops, mail dir and turnstile', () => {
  const c = loadConfig({
    OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test',
    OPENQUIRE_TRUSTED_HOPS: '1', OPENQUIRE_TURNSTILE_SECRET: 's', OPENQUIRE_TURNSTILE_SITEKEY: 'k', ...MK, OPENQUIRE_MAIL_DIR: '/m',
  });
  expect(c.hosted).toEqual({ dataDir: '/d', origin: 'https://x.test', trustedHops: 1, mailDir: '/m', smtp: null, turnstile: { secret: 's', sitekey: 'k' }, allowOutbound: [], connectionTestsPerHour: 10, limits: LIMITS, masterKey: MASTER, trial: null, contact: 'abuse@example.org', operator: { name: 'Test Operator', country: 'Testland' }, blogDir: null });
  expect(() => loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', OPENQUIRE_TRUSTED_HOPS: 'x' })).toThrow('OPENQUIRE_TRUSTED_HOPS');
  expect(() => loadConfig({ OPENQUIRE_MODE: 'weird', HOME: '/h' })).toThrow('OPENQUIRE_MODE');
});

const H = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', ...MK };
test('hosted origin: trailing slash stripped, bad ones stop the start', () => {
  expect(loadConfig({ ...H, OPENQUIRE_ORIGIN: 'https://x.test/' }).hosted?.origin).toBe('https://x.test');
  expect(loadConfig({ ...H, OPENQUIRE_ORIGIN: 'http://localhost:3000' }).hosted?.origin).toBe('http://localhost:3000');
  for (const bad of ['x.test', 'ftp://x.test', 'https://x.test/app', 'https://', 'https://x.test?a=1']) {
    expect(() => loadConfig({ ...H, OPENQUIRE_ORIGIN: bad })).toThrow('OPENQUIRE_ORIGIN');
  }
});
test('hosted turnstile: half set stops the start', () => {
  const o = { ...H, OPENQUIRE_ORIGIN: 'https://x.test' };
  expect(() => loadConfig({ ...o, OPENQUIRE_TURNSTILE_SECRET: 's' })).toThrow('OPENQUIRE_TURNSTILE_SITEKEY');
  expect(() => loadConfig({ ...o, OPENQUIRE_TURNSTILE_SITEKEY: 'k' })).toThrow('OPENQUIRE_TURNSTILE_SECRET');
});

const SMTP = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', ...MK, OPENQUIRE_MAIL_DIR: '', OPENQUIRE_SMTP_HOST: 'smtp.example.org', OPENQUIRE_MAIL_FROM: 'OpenQuire <noreply@example.org>' };
const NO_WAY = 'Hosted mode needs a way to send mail: set OPENQUIRE_SMTP_HOST (and OPENQUIRE_MAIL_FROM), or OPENQUIRE_MAIL_DIR for development, not both';
test('hosted mail: exactly one of the mail directory and SMTP', () => {
  const base = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', ...MK };
  expect(() => loadConfig({ ...base, OPENQUIRE_MAIL_DIR: '' })).toThrow(NO_WAY);
  expect(() => loadConfig({ ...base, OPENQUIRE_MAIL_DIR: '/m', OPENQUIRE_SMTP_HOST: 'smtp.example.org', OPENQUIRE_MAIL_FROM: 'a@example.org' })).toThrow(NO_WAY);
});
test('hosted SMTP: defaults, and every setting read', () => {
  const c = loadConfig(SMTP).hosted!;
  expect(c.mailDir).toBeNull();
  expect(c.smtp).toEqual({ host: 'smtp.example.org', port: 587, user: null, password: null, tlsServername: null, from: 'OpenQuire <noreply@example.org>' });
  const full = loadConfig({ ...SMTP, OPENQUIRE_SMTP_PORT: '465', OPENQUIRE_SMTP_USER: 'u', OPENQUIRE_SMTP_PASSWORD: 'p', OPENQUIRE_SMTP_TLS_SERVERNAME: 'mail.example.org' }).hosted!;
  expect(full.smtp).toEqual({ host: 'smtp.example.org', port: 465, user: 'u', password: 'p', tlsServername: 'mail.example.org', from: 'OpenQuire <noreply@example.org>' });
});
test('hosted SMTP: each bad setting stops the start naming its variable', () => {
  const { OPENQUIRE_MAIL_FROM: _from, ...noFrom } = SMTP;
  expect(() => loadConfig(noFrom)).toThrow('OPENQUIRE_MAIL_FROM');
  expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_USER: 'u' })).toThrow('OPENQUIRE_SMTP_PASSWORD');
  expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_USER: 'u', OPENQUIRE_SMTP_PASSWORD: 'p', OPENQUIRE_SMTP_PASSWORD_FILE: '/x' })).toThrow('only one of OPENQUIRE_SMTP_PASSWORD and OPENQUIRE_SMTP_PASSWORD_FILE');
  expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_PASSWORD: 'p' })).toThrow('OPENQUIRE_SMTP_USER');
  for (const bad of ['abc', '0', '70000', '58 7']) expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_PORT: bad })).toThrow('OPENQUIRE_SMTP_PORT');
  expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_USER: 'u', OPENQUIRE_SMTP_PASSWORD_FILE: '/nonexistent/pw' })).toThrow('OPENQUIRE_SMTP_PASSWORD_FILE could not be read');
});
test('hosted SMTP: the password file is read and trimmed, and an empty one is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-smtp-pw-'));
  writeFileSync(join(dir, 'pw'), '  s3cret\n');
  writeFileSync(join(dir, 'empty'), '\n');
  expect(loadConfig({ ...SMTP, OPENQUIRE_SMTP_USER: 'u', OPENQUIRE_SMTP_PASSWORD_FILE: join(dir, 'pw') }).hosted!.smtp!.password).toBe('s3cret');
  expect(() => loadConfig({ ...SMTP, OPENQUIRE_SMTP_USER: 'u', OPENQUIRE_SMTP_PASSWORD_FILE: join(dir, 'empty') })).toThrow('OPENQUIRE_SMTP_PASSWORD_FILE is empty');
});

test('hosted blog: unset means no blog; a readable directory is kept; anything else stops the start', () => {
  const env = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', ...MK };
  expect(loadConfig(env).hosted?.blogDir).toBeNull();
  expect(loadConfig({ ...env, OPENQUIRE_BLOG_DIR: '  ' }).hosted?.blogDir).toBeNull();
  const dir = mkdtempSync(join(tmpdir(), 'oq-blogdir-'));
  expect(loadConfig({ ...env, OPENQUIRE_BLOG_DIR: ` ${dir} ` }).hosted?.blogDir).toBe(dir);
  expect(() => loadConfig({ ...env, OPENQUIRE_BLOG_DIR: join(dir, 'missing') })).toThrow(`OPENQUIRE_BLOG_DIR must be a readable directory (got "${join(dir, 'missing')}")`);
  const notDir = join(dir, 'post.md');
  writeFileSync(notDir, 'x');
  expect(() => loadConfig({ ...env, OPENQUIRE_BLOG_DIR: notDir })).toThrow('OPENQUIRE_BLOG_DIR must be a readable directory');
  // local mode ignores it
  expect(loadConfig({ HOME: '/h', OPENQUIRE_BLOG_DIR: join(dir, 'missing') }).hosted).toBeNull();
});

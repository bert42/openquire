import { afterEach, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { loadConfig, type Config } from '../src/lib/server/config';
import { sendMail, smtpOptions } from '../src/lib/server/hosted/mail';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

/** A self-signed certificate for 127.0.0.1 and localhost, made once with the openssl tool. */
const CERT = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-smtp-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' });
  return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') };
})();

const PASSWORD = 'hunter2-not-for-logs';
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** What a stand-in server saw: the mails it accepted (raw DATA) and the commands it was sent. */
type Seen = { mails: { from: string; to: string[]; data: string }[]; commands: string[] };
type Behaviour = {
  /** Offers STARTTLS (default true). */
  starttls?: boolean;
  /** TLS from the start (port 465 style). */
  implicitTls?: boolean;
  /** Never answers anything, not even a greeting. */
  silent?: boolean;
  /** The login it accepts. */
  login?: { user: string; pass: string };
};

/**
 * A small SMTP server on 127.0.0.1: EHLO with STARTTLS and AUTH PLAIN, MAIL, RCPT, DATA, QUIT.
 * @returns its port, what it saw, and a stop function (also registered for cleanup)
 */
async function smtpServer(b: Behaviour = {}): Promise<{ port: number; seen: Seen }> {
  const seen: Seen = { mails: [], commands: [] };
  const serve = (raw: net.Socket) => {
    let socket: net.Socket = raw;
    socket.on('error', () => {});
    if (b.silent) return;
    let buffer = '';
    let secure = b.implicitTls === true;
    let current: { from: string; to: string[]; data: string } | null = null;
    let inData = false;
    const say = (s: string) => socket.write(s + '\r\n');
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          current!.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          seen.mails.push(current!);
          inData = false;
          say('250 queued');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        seen.commands.push(line.startsWith('AUTH') ? 'AUTH …' : line);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') {
          socket.write(['250-localhost', ...(b.starttls !== false && !secure ? ['250-STARTTLS'] : []), '250 AUTH PLAIN'].join('\r\n') + '\r\n');
        } else if (verb === 'STAR' && b.starttls === false) {
          say('502 5.5.1 STARTTLS is not available');
        } else if (verb === 'STAR') {
          say('220 go ahead');
          socket.removeListener('data', onData);
          const wrapped = new tls.TLSSocket(socket, { isServer: true, key: CERT.key, cert: CERT.cert });
          wrapped.on('error', () => {});
          wrapped.on('data', onData);
          socket = wrapped;
          secure = true;
          buffer = '';
          return;
        } else if (verb === 'AUTH') {
          const [user, pass] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0').slice(1);
          if (b.login && (user !== b.login.user || pass !== b.login.pass)) say('535 5.7.8 Authentication failed');
          else say('235 2.7.0 ok');
        } else if (verb === 'MAIL') {
          current = { from: /<(.*)>/.exec(line)?.[1] ?? '', to: [], data: '' };
          say('250 ok');
        } else if (verb === 'RCPT') {
          current!.to.push(/<(.*)>/.exec(line)?.[1] ?? '');
          say('250 ok');
        } else if (verb === 'DATA') {
          inData = true;
          say('354 go');
        } else if (verb === 'QUIT') {
          say('221 bye');
          socket.end();
          return;
        } else say('250 ok');
      }
    };
    socket.on('data', onData);
    say('220 localhost ESMTP');
  };
  const server = b.implicitTls ? tls.createServer({ key: CERT.key, cert: CERT.cert }, serve as (s: tls.TLSSocket) => void) : net.createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(() => server.close());
  return { port: (server.address() as net.AddressInfo).port, seen };
}

/** A hosted config that sends over SMTP to 127.0.0.1:<port>. */
function smtpConfig(port: number, extra: Record<string, string> = {}): Config {
  return loadConfig({
    OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV,
    OPENQUIRE_MAIL_DIR: '', OPENQUIRE_SMTP_HOST: '127.0.0.1', OPENQUIRE_SMTP_PORT: String(port), OPENQUIRE_MAIL_FROM: 'OpenQuire <noreply@example.org>',
    OPENQUIRE_SMTP_USER: 'mailer', OPENQUIRE_SMTP_PASSWORD: PASSWORD, ...extra,
  });
}

const MAIL = { to: 'mara@example.org', subject: 'Your sign-in link', text: 'Open this link to sign in.\r\nIt works once.\r\n' };
const TRUST = { ca: CERT.cert, timeoutMs: 3000 };

/** The header value (unfolded) in a raw message, or null. */
function header(raw: string, name: string): string | null {
  const head = raw.split('\r\n\r\n')[0]!.replace(/\r\n[ \t]+/g, ' ');
  return new RegExp('^' + name + ': (.*)$', 'im').exec(head)?.[1] ?? null;
}

test('a mail arrives over STARTTLS and login with the right From, To, Reply-To, Auto-Submitted and plain body', async () => {
  const { port, seen } = await smtpServer({ login: { user: 'mailer', pass: PASSWORD } });
  await sendMail(smtpConfig(port), MAIL, TRUST);
  expect(seen.mails.length).toBe(1);
  const m = seen.mails[0]!;
  expect(m.from).toBe('noreply@example.org');
  expect(m.to).toEqual(['mara@example.org']);
  expect(header(m.data, 'From')).toContain('noreply@example.org');
  expect(header(m.data, 'From')).toContain('OpenQuire');
  expect(header(m.data, 'To')).toBe('mara@example.org');
  expect(header(m.data, 'Reply-To')).toBe('abuse@example.org');
  expect(header(m.data, 'Auto-Submitted')).toBe('auto-generated');
  expect(header(m.data, 'Subject')).toBe('Your sign-in link');
  expect(header(m.data, 'Content-Type')).toMatch(/^text\/plain/);
  expect(m.data).not.toContain('text/html');
  expect(m.data.split('\r\n\r\n').slice(1).join('\r\n\r\n')).toContain('Open this link to sign in.');
});

test('a mail with an HTML part arrives as multipart/alternative with both parts, text first', async () => {
  const { port, seen } = await smtpServer({ login: { user: 'mailer', pass: PASSWORD } });
  await sendMail(smtpConfig(port), { ...MAIL, html: '<p>Open <a href="https://openquire.test/auth/x">this link</a> to sign in.</p>' }, TRUST);
  expect(seen.mails.length).toBe(1);
  const data = seen.mails[0]!.data;
  expect(header(data, 'Content-Type')).toMatch(/^multipart\/alternative;/);
  const plain = data.indexOf('Content-Type: text/plain');
  const html = data.indexOf('Content-Type: text/html');
  expect(plain).toBeGreaterThan(0);
  expect(html).toBeGreaterThan(plain);
  expect(data).toContain('Open this link to sign in.');
  expect(data).toContain('href=3D"https://openquire.test/auth/x"');
});

test('port 465 means TLS from the start', async () => {
  const { port, seen } = await smtpServer({ implicitTls: true });
  await sendMail(smtpConfig(port), MAIL, { ...TRUST, implicitTls: true });
  expect(seen.mails.length).toBe(1);
  expect(seen.commands).not.toContain('STARTTLS');
  const smtp = (port: number) => smtpConfig(1, { OPENQUIRE_SMTP_PORT: String(port) }).hosted!.smtp!;
  expect(smtpOptions(smtp(465))).toMatchObject({ secure: true, requireTLS: false });
  for (const p of [587, 25, 2525]) expect(smtpOptions(smtp(p))).toMatchObject({ secure: false, requireTLS: true });
  for (const p of [465, 587]) expect(JSON.stringify(smtpOptions(smtp(p)))).not.toContain('rejectUnauthorized');
});

test('a server that does not offer STARTTLS is refused: nothing is sent, not even the password', async () => {
  const { port, seen } = await smtpServer({ starttls: false });
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(sendMail(smtpConfig(port), MAIL, TRUST)).rejects.toThrow('The mail could not be sent');
    expect(seen.mails).toEqual([]);
    expect(seen.commands.some((c) => c.startsWith('AUTH') || c.startsWith('MAIL'))).toBe(false);
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
  }
});

test('a certificate that is not trusted is refused: nothing is sent', async () => {
  const { port, seen } = await smtpServer();
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(sendMail(smtpConfig(port), MAIL, { timeoutMs: 3000 })).rejects.toThrow('The mail could not be sent');
    expect(seen.mails).toEqual([]);
  } finally {
    logged.mockRestore();
  }
});

test('a wrong password fails with the cause logged and the password nowhere', async () => {
  const { port, seen } = await smtpServer({ login: { user: 'mailer', pass: 'something-else' } });
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const err = await sendMail(smtpConfig(port), MAIL, TRUST).then(() => null, (e: Error) => e);
    expect(err?.message).toBe('The mail could not be sent');
    expect(seen.mails).toEqual([]);
    const log = logged.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(log).toContain('535');
    expect(log).not.toContain(PASSWORD);
    expect(String(err?.stack)).not.toContain(PASSWORD);
  } finally {
    logged.mockRestore();
  }
});

test('a server that never answers fails within the timeout', async () => {
  const { port } = await smtpServer({ silent: true });
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  const started = Date.now();
  try {
    await expect(sendMail(smtpConfig(port), MAIL, { ca: CERT.cert, timeoutMs: 300 })).rejects.toThrow('The mail could not be sent');
    expect(Date.now() - started).toBeLessThan(3000);
  } finally {
    logged.mockRestore();
  }
});

test('without SMTP or a mail directory, sending says mail is not configured', async () => {
  const config = smtpConfig(1);
  await expect(sendMail({ ...config, hosted: { ...config.hosted!, smtp: null } }, MAIL)).rejects.toThrow('Mail is not configured');
});

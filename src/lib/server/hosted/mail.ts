import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTransport, type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { Config, SmtpConfig } from '../config';

/** One mail: the plain text, and optionally an HTML version of it (sent as multipart/alternative, text first). */
export type Mail = { to: string; subject: string; text: string; html?: string };

/** How long connecting, the server's greeting and a silent socket may take before a send fails: 15 seconds. */
const SMTP_TIMEOUT_MS = 15_000;

/** What only tests set: a certificate authority to trust (the stand-in server's self-signed one) and a shorter timeout. */
export type MailTestOptions = { ca?: string; timeoutMs?: number; /** Talk TLS from the start on any port (a test cannot bind 465). */ implicitTls?: boolean };

/**
 * Makes the SMTP transport from `smtpOptions`.
 * @param smtp the SMTP settings
 * @param test options only tests use
 */
function makeTransport(smtp: SmtpConfig, test?: MailTestOptions): Transporter {
  return createTransport(smtpOptions(smtp, test));
}

/** The one transport per SMTP configuration, made on first use and reused (so one per process). */
const transports = new WeakMap<SmtpConfig, Transporter>();

/**
 * The transport's options: TLS from the start on port 465, STARTTLS required on every other port (a server that does
 * not offer it is refused, nothing is sent), the server's certificate checked (never switched off), 15 second timeouts.
 * @param smtp the SMTP settings
 * @param test options only tests use (a trusted certificate, a shorter timeout)
 */
export function smtpOptions(smtp: SmtpConfig, test?: MailTestOptions): SMTPTransport.Options {
  const timeout = test?.timeoutMs ?? SMTP_TIMEOUT_MS;
  const implicit = test?.implicitTls ?? smtp.port === 465;
  return {
    host: smtp.host,
    port: smtp.port,
    secure: implicit,
    requireTLS: !implicit,
    auth: smtp.user !== null ? { user: smtp.user, pass: smtp.password ?? '' } : undefined,
    tls: { ...(smtp.tlsServername ? { servername: smtp.tlsServername } : {}), ...(test?.ca ? { ca: test.ca } : {}) },
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
  };
}

/**
 * Sends a mail. With SMTP configured it goes through nodemailer: From is OPENQUIRE_MAIL_FROM, Reply-To the contact
 * address, `Auto-Submitted: auto-generated`, the text part and, when the mail has one, the HTML part (multipart/alternative). Otherwise it is written to
 * `<OPENQUIRE_MAIL_DIR>/<timestamp>-<random>.json` with `to`, `subject`, `text` and, if any, `html` (for development and the browser tests). A failed SMTP send logs its
 * cause (never the credentials) and throws a plain error.
 * @param config the config; its hosted settings say how mail is sent
 * @param mail the mail
 * @param test options only tests use
 * @throws Error('Mail is not configured') with neither a mail directory nor SMTP; Error('The mail could not be sent') when SMTP fails
 */
export async function sendMail(config: Config, mail: Mail, test?: MailTestOptions): Promise<void> {
  const settings = config.hosted;
  if (settings?.smtp) {
    const smtp = settings.smtp;
    let transport = test ? undefined : transports.get(smtp);
    if (!transport) {
      transport = makeTransport(smtp, test);
      if (!test) transports.set(smtp, transport);
    }
    try {
      await transport.sendMail({
        from: smtp.from,
        to: mail.to,
        replyTo: settings.contact,
        subject: mail.subject,
        text: mail.text,
        ...(mail.html !== undefined ? { html: mail.html } : {}),
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
    } catch (e) {
      console.error('SMTP send failed:', describeFailure(e, smtp));
      throw new Error('The mail could not be sent');
    } finally {
      if (test) transport.close();
    }
    return;
  }
  const dir = settings?.mailDir;
  if (!dir) throw new Error('Mail is not configured');
  await mkdir(dir, { recursive: true });
  const name = `${Date.now()}-${randomBytes(6).toString('hex')}.json`;
  await writeFile(join(dir, name), JSON.stringify({ to: mail.to, subject: mail.subject, text: mail.text, ...(mail.html !== undefined ? { html: mail.html } : {}) }, null, 2), { flag: 'wx' });
}

/**
 * The cause of a failed send, for the log: the error's code and message with the password and the user's login
 * blanked out, in case the library or the server repeated them.
 * @param e what was thrown
 * @param smtp the SMTP settings whose secrets must not appear
 */
function describeFailure(e: unknown, smtp: SmtpConfig): string {
  const err = e as { code?: unknown; message?: unknown; response?: unknown };
  let text = [typeof err.code === 'string' ? err.code : '', typeof err.message === 'string' ? err.message : String(e), typeof err.response === 'string' ? err.response : '']
    .filter((s, i, all) => s !== '' && all.indexOf(s) === i)
    .join(': ');
  for (const secret of [smtp.password, smtp.user]) if (secret) text = text.split(secret).join('***');
  return text;
}

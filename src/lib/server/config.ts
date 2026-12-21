import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import type { ReasoningEffort } from './llm/client';
import { readMasterKey } from './policy/keys';

/** Port OpenQuire listens on when OPENQUIRE_PORT is not set. */
export const DEFAULT_PORT = 4317;

/** The free trial on the operator's key: the shared connection, its model, the caps per kind and the day's budget. */
export type TrialConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  /** The model of the free editor check (OPENQUIRE_TRIAL_EDITOR_MODEL); the trial model when unset. */
  editorModel: string;
  /** Output caps. */
  brainstormTokens: number;
  chapterTokens: number;
  checkTokens: number;
  /** The largest request, by estimated tokens. */
  inputTokens: number;
  /** What the shared key may spend per UTC day. */
  dailyTokens: number;
};

/** How to send mail over SMTP. Port 465 means TLS from the start; any other port needs STARTTLS (never plain). */
export type SmtpConfig = {
  host: string;
  port: number;
  /** The login; null when the server needs none. */
  user: string | null;
  /** The login's password, held only in memory; null when there is no user. */
  password: string | null;
  /** The name on the server's certificate when the host is an address; null to use the host. */
  tlsServername: string | null;
  /** The From header of every mail, e.g. `OpenQuire <noreply@example.org>`. */
  from: string;
};

/** What the hosted mode needs on top of the local config. */
export interface HostedConfig {
  dataDir: string;
  origin: string;
  trustedHops: number;
  /** Where mails are written instead of sent (OPENQUIRE_MAIL_DIR: development and tests); null when SMTP is used. */
  mailDir: string | null;
  /** The SMTP server mails go through (OPENQUIRE_SMTP_*, OPENQUIRE_MAIL_FROM); null when mails are written to mailDir. */
  smtp: SmtpConfig | null;
  turnstile: { secret: string; sitekey: string } | null;
  /** `host:port` pairs exempt from the outbound rule (OPENQUIRE_TEST_ALLOW_OUTBOUND): the test suites' mock provider only. */
  allowOutbound: string[];
  /** Connection tests and model-list fetches one account may make per hour. */
  connectionTestsPerHour: number;
  /** What one account is held to (OPENQUIRE_LIMIT_*): the counts, sizes, runs and request rate. */
  limits: { stories: number; chapters: number; characters: number; gallery: number; pictureBytes: number; userBytes: number; bodyBytes: number; runs: number; requestsPerMinute: number };
  /** The master key that seals stored API keys (OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE), held only in memory. */
  masterKey: Uint8Array;
  /** The free trial on the operator's key; null when none is configured. */
  trial: TrialConfig | null;
  /** The address for abuse reports and privacy requests (OPENQUIRE_CONTACT). */
  contact: string;
  /** Who runs this site (OPENQUIRE_OPERATOR and OPENQUIRE_OPERATOR_COUNTRY); named in the Terms and the Privacy notice. */
  operator: { name: string; country: string };
  /** The folder of blog posts (OPENQUIRE_BLOG_DIR, `<slug>.md` and `images/`); null when the site has no blog. */
  blogDir: string | null;
}

export interface Config {
  port: number;
  /** Path of the single database in local mode; '' and unused in hosted mode. */
  dbPath: string;
  host: '127.0.0.1';
  mode: 'local' | 'hosted';
  /** Hosted settings; null in local mode. */
  hosted: HostedConfig | null;
}

/** A config known to be in hosted mode: its hosted settings are there, so callers need no null check. */
export type HostedModeConfig = Config & { mode: 'hosted'; hosted: HostedConfig };

/**
 * Narrows a config to hosted mode, for code that only runs there (the hosted request path, its pages, the admin tool).
 * @param config a loaded config
 * @throws Error when the config is not in hosted mode
 */
export function hostedMode(config: Config): HostedModeConfig {
  if (config.mode !== 'hosted' || config.hosted === null) throw new Error('This needs the hosted config (OPENQUIRE_MODE=hosted)');
  return config as HostedModeConfig;
}

/**
 * Reads OpenQuire's configuration from an environment map.
 * @param env environment variables (usually process.env)
 * @returns the validated config; the host is always 127.0.0.1
 * @throws Error with a plain-words message when OPENQUIRE_PORT is not a valid port
 */
export function loadConfig(env: Record<string, string | undefined>): Config {
  let port = DEFAULT_PORT;
  const rawPort = env.OPENQUIRE_PORT;
  if (rawPort !== undefined && rawPort !== '') {
    const n = Number(rawPort);
    if (!/^\d+$/.test(rawPort.trim()) || n < 1 || n > 65535) {
      throw new Error(`OPENQUIRE_PORT must be a port number between 1 and 65535 (got "${rawPort}")`);
    }
    port = n;
  }
  const mode = (env.OPENQUIRE_MODE ?? '') || 'local';
  if (mode !== 'local' && mode !== 'hosted') throw new Error(`OPENQUIRE_MODE must be "local" or "hosted" (got "${mode}")`);
  if (mode === 'hosted') return { port, dbPath: '', host: '127.0.0.1', mode, hosted: loadHosted(env) };
  const home = env.HOME;
  const dbPath = env.OPENQUIRE_DB || (home ? `${home}/.local/share/openquire/openquire.db` : '');
  if (!dbPath) throw new Error('Set OPENQUIRE_DB or HOME so OpenQuire knows where to keep its database');
  return { port, dbPath, host: '127.0.0.1', mode, hosted: null };
}

/**
 * Reads the hosted-only settings.
 * @param env environment variables
 * @returns the hosted config
 * @throws Error naming the variable when OPENQUIRE_DATA or OPENQUIRE_ORIGIN is missing, OPENQUIRE_TRUSTED_HOPS is not a
 *   number, OPENQUIRE_TEST_ALLOW_OUTBOUND is not a list of host:port pairs, a limit is not a positive whole number, or
 *   the master key is missing, set twice or not 32 bytes (readMasterKey)
 */
function loadHosted(env: Record<string, string | undefined>): HostedConfig {
  const dataDir = env.OPENQUIRE_DATA?.trim();
  if (!dataDir) throw new Error('Hosted mode needs OPENQUIRE_DATA, the directory for the accounts and the users\' databases');
  const rawOrigin = env.OPENQUIRE_ORIGIN?.trim();
  if (!rawOrigin) throw new Error('Hosted mode needs OPENQUIRE_ORIGIN, the public address such as https://openquire.ai');
  const origin = rawOrigin.replace(/\/$/, '');
  if (!/^https?:\/\/[^/?#\s]+$/.test(origin)) {
    throw new Error(`OPENQUIRE_ORIGIN must start with http:// or https:// and have no path (got "${rawOrigin}")`);
  }
  let trustedHops = 2;
  const rawHops = env.OPENQUIRE_TRUSTED_HOPS;
  if (rawHops !== undefined && rawHops !== '') {
    if (!/^\d+$/.test(rawHops.trim())) throw new Error(`OPENQUIRE_TRUSTED_HOPS must be a whole number (got "${rawHops}")`);
    trustedHops = Number(rawHops);
  }
  const secret = env.OPENQUIRE_TURNSTILE_SECRET?.trim();
  const sitekey = env.OPENQUIRE_TURNSTILE_SITEKEY?.trim();
  if (secret && !sitekey) throw new Error('OPENQUIRE_TURNSTILE_SITEKEY is missing: set it together with OPENQUIRE_TURNSTILE_SECRET, or neither');
  if (sitekey && !secret) throw new Error('OPENQUIRE_TURNSTILE_SECRET is missing: set it together with OPENQUIRE_TURNSTILE_SITEKEY, or neither');
  return {
    dataDir,
    origin,
    trustedHops,
    turnstile: secret && sitekey ? { secret, sitekey } : null,
    allowOutbound: allowList(env.OPENQUIRE_TEST_ALLOW_OUTBOUND),
    connectionTestsPerHour: limit(env, 'OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR', 10),
    limits: {
      stories: limit(env, 'OPENQUIRE_LIMIT_STORIES', 20),
      chapters: limit(env, 'OPENQUIRE_LIMIT_CHAPTERS', 200),
      characters: limit(env, 'OPENQUIRE_LIMIT_CHARACTERS', 100),
      gallery: limit(env, 'OPENQUIRE_LIMIT_GALLERY', 30),
      pictureBytes: limit(env, 'OPENQUIRE_LIMIT_PICTURE_BYTES', 2_097_152),
      userBytes: limit(env, 'OPENQUIRE_LIMIT_USER_BYTES', 52_428_800),
      bodyBytes: limit(env, 'OPENQUIRE_LIMIT_BODY_BYTES', 10_485_760),
      runs: limit(env, 'OPENQUIRE_LIMIT_RUNS', 2),
      requestsPerMinute: limit(env, 'OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE', 60),
    },
    masterKey: readMasterKey(env),
    trial: readTrial(env),
    contact: readContact(env),
    operator: { name: required(env, 'OPENQUIRE_OPERATOR', 'the name of the person or company running this site (it appears in the Terms and the Privacy notice)'), country: required(env, 'OPENQUIRE_OPERATOR_COUNTRY', 'the country the operator is in (it appears in the Terms and the Privacy notice)') },
    ...readMailWay(env),
    blogDir: readBlogDir(env),
  };
}

/**
 * Reads OPENQUIRE_BLOG_DIR, the folder the blog's posts are read from at request time.
 * @param env environment variables
 * @returns the trimmed path, or null when it is unset or blank (no blog)
 * @throws Error naming the variable when it is set but not a directory this process can read
 */
function readBlogDir(env: Record<string, string | undefined>): string | null {
  const dir = env.OPENQUIRE_BLOG_DIR?.trim();
  if (!dir) return null;
  try {
    if (!statSync(dir).isDirectory()) throw new Error('not a directory');
    accessSync(dir, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error(`OPENQUIRE_BLOG_DIR must be a readable directory (got "${dir}")`);
  }
  return dir;
}

/**
 * Reads how mail is sent: exactly one of a mail directory (OPENQUIRE_MAIL_DIR) and an SMTP server (OPENQUIRE_SMTP_HOST).
 * @param env environment variables
 * @returns the mail directory or the SMTP settings; the other is null
 * @throws Error naming the variable when neither or both ways are set, OPENQUIRE_MAIL_FROM is missing or has no @,
 *   OPENQUIRE_SMTP_PORT is not a port number, a user has no password, both password forms (or a password without a user)
 *   are set, or the password file cannot be read or is empty
 */
function readMailWay(env: Record<string, string | undefined>): { mailDir: string | null; smtp: SmtpConfig | null } {
  const mailDir = env.OPENQUIRE_MAIL_DIR?.trim() || null;
  const host = env.OPENQUIRE_SMTP_HOST?.trim() || null;
  if ((mailDir === null) === (host === null)) {
    throw new Error('Hosted mode needs a way to send mail: set OPENQUIRE_SMTP_HOST (and OPENQUIRE_MAIL_FROM), or OPENQUIRE_MAIL_DIR for development, not both');
  }
  if (host === null) return { mailDir, smtp: null };
  const from = env.OPENQUIRE_MAIL_FROM?.trim();
  if (!from) throw new Error('Hosted mode needs OPENQUIRE_MAIL_FROM with SMTP, the sender of every mail such as "OpenQuire <noreply@example.org>"');
  if (!from.includes('@')) throw new Error(`OPENQUIRE_MAIL_FROM must hold an email address (got "${from}")`);
  let port = 587;
  const rawPort = env.OPENQUIRE_SMTP_PORT?.trim();
  if (rawPort) {
    if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) throw new Error(`OPENQUIRE_SMTP_PORT must be a port number between 1 and 65535 (got "${rawPort}")`);
    port = Number(rawPort);
  }
  const user = env.OPENQUIRE_SMTP_USER?.trim() || null;
  const passVar = env.OPENQUIRE_SMTP_PASSWORD;
  const passFile = env.OPENQUIRE_SMTP_PASSWORD_FILE?.trim();
  if (passVar && passFile) throw new Error('Set only one of OPENQUIRE_SMTP_PASSWORD and OPENQUIRE_SMTP_PASSWORD_FILE, not both');
  let password: string | null = null;
  if (user === null) {
    if (passVar || passFile) throw new Error('OPENQUIRE_SMTP_USER is missing: set it together with the SMTP password, or neither');
  } else {
    if (!passVar && !passFile) throw new Error('OPENQUIRE_SMTP_PASSWORD or OPENQUIRE_SMTP_PASSWORD_FILE is missing: OPENQUIRE_SMTP_USER needs a password');
    password = passVar ?? '';
    if (passFile) {
      try {
        password = readFileSync(passFile, 'utf8').trim();
      } catch {
        throw new Error('OPENQUIRE_SMTP_PASSWORD_FILE could not be read');
      }
      if (!password) throw new Error('OPENQUIRE_SMTP_PASSWORD_FILE is empty');
    }
  }
  return { mailDir: null, smtp: { host, port, user, password, tlsServername: env.OPENQUIRE_SMTP_TLS_SERVERNAME?.trim() || null, from } };
}

/**
 * Reads a required hosted variable.
 * @param env environment variables
 * @param name the variable's name
 * @param what what it holds, for the message
 * @returns the trimmed value
 * @throws Error "Hosted mode needs <name>, <what>" when unset or blank
 */
function required(env: Record<string, string | undefined>, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Hosted mode needs ${name}, ${what}`);
  return value;
}

/**
 * Reads OPENQUIRE_CONTACT, the address shown to users.
 * @param env environment variables
 * @returns the trimmed address
 * @throws Error naming the variable when it is missing or the value has no @
 */
function readContact(env: Record<string, string | undefined>): string {
  const value = required(env, 'OPENQUIRE_CONTACT', 'the email address for abuse reports and privacy requests');
  if (!value.includes('@')) throw new Error(`OPENQUIRE_CONTACT must be an email address (got "${value}")`);
  return value;
}

/**
 * Reads the free trial's settings: base URL, model and one key form together, or none of them. The editor check's model
 * (OPENQUIRE_TRIAL_EDITOR_MODEL) is optional and defaults to the trial model.
 * @param env environment variables
 * @returns the trial, or null when none of the three is set
 * @throws Error naming the variable(s) when the three are partly set, both key forms are set, the key file cannot be
 *   read or is empty, OPENQUIRE_TRIAL_REASONING is not off/low/medium/high, or a number is not a positive whole number
 */
function readTrial(env: Record<string, string | undefined>): TrialConfig | null {
  const baseUrl = env.OPENQUIRE_TRIAL_BASE_URL?.trim();
  const model = env.OPENQUIRE_TRIAL_MODEL?.trim();
  const keyVar = env.OPENQUIRE_TRIAL_API_KEY?.trim();
  const keyFile = env.OPENQUIRE_TRIAL_API_KEY_FILE?.trim();
  if (keyVar && keyFile) throw new Error('Set only one of OPENQUIRE_TRIAL_API_KEY and OPENQUIRE_TRIAL_API_KEY_FILE, not both');
  const reasoning = env.OPENQUIRE_TRIAL_REASONING?.trim() || 'off';
  if (!['off', 'low', 'medium', 'high'].includes(reasoning)) throw new Error(`OPENQUIRE_TRIAL_REASONING must be off, low, medium or high (got "${reasoning}")`);
  const numbers = {
    brainstormTokens: limit(env, 'OPENQUIRE_TRIAL_BRAINSTORM_TOKENS', 1500),
    chapterTokens: limit(env, 'OPENQUIRE_TRIAL_CHAPTER_TOKENS', 2500),
    checkTokens: limit(env, 'OPENQUIRE_TRIAL_CHECK_TOKENS', 2000),
    inputTokens: limit(env, 'OPENQUIRE_TRIAL_INPUT_TOKENS', 8000),
    dailyTokens: limit(env, 'OPENQUIRE_TRIAL_DAILY_TOKENS', 2_000_000),
  };
  if (!baseUrl && !model && !keyVar && !keyFile) return null;
  if (!baseUrl || !model || (!keyVar && !keyFile)) {
    throw new Error('Set OPENQUIRE_TRIAL_BASE_URL, OPENQUIRE_TRIAL_MODEL and a key (OPENQUIRE_TRIAL_API_KEY or OPENQUIRE_TRIAL_API_KEY_FILE) together, or none of them');
  }
  let apiKey = keyVar ?? '';
  if (keyFile) {
    try {
      apiKey = readFileSync(keyFile, 'utf8').trim();
    } catch {
      throw new Error('OPENQUIRE_TRIAL_API_KEY_FILE could not be read');
    }
    if (!apiKey) throw new Error('OPENQUIRE_TRIAL_API_KEY_FILE is empty');
  }
  const editorModel = env.OPENQUIRE_TRIAL_EDITOR_MODEL?.trim() || model;
  return { baseUrl, apiKey, model, editorModel, reasoningEffort: reasoning as ReasoningEffort, ...numbers };
}

/**
 * Reads OPENQUIRE_TEST_ALLOW_OUTBOUND: comma-separated `host:port` pairs (an IPv6 host in brackets), lower-cased.
 * @param raw the variable's value
 * @throws Error naming the variable when an entry is not host:port
 */
function allowList(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '');
  for (const e of entries) {
    if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}$/.test(e)) throw new Error(`OPENQUIRE_TEST_ALLOW_OUTBOUND must be comma-separated host:port pairs (got "${e}")`);
  }
  return entries;
}

/**
 * Reads a limit: a positive whole number, or the default when the variable is unset or blank.
 * @param env environment variables
 * @param name the variable's name
 * @param fallback the default
 * @throws Error naming the variable when it is not a positive whole number
 */
function limit(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${name} must be a positive whole number (got "${raw}")`);
  return Number(raw);
}

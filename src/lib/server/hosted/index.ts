import { error } from '@sveltejs/kit';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hostedMode, loadConfig } from '../config';
import { openAccounts } from './accounts';
import type { Hosted } from './request';
import { checkLegal } from './legal';
import { startIdleSweep } from './runtimes';
import { releaseTrialRuns } from './trial';

/** What the hosted pages and the hooks may use; nothing else imports hosted code. */
export { accountById, endAllSessions, endSession, linkState } from './accounts';
export { DELETED_TEXT, deleteAccount, WRONG_ADDRESS_TEXT } from './delete';
export { clientAddress } from './address';
export { blogOf, type Post } from './blog';
export { clearSessionCookie, sessionToken, setSessionCookie } from './cookie';
export { publicFrame } from './frame';
export { legalHtml } from './legal';
export { BLOG_DESCRIPTION, DEFAULT_SOCIAL_IMAGE, feedXml, jsonLdScript, postImageUrl, postJsonLd, robotsTxt, sitemapXml } from './seo';
export { hostedHandle, type Hosted } from './request';
export { finishSignIn, requestLink, TOO_MANY_NEW_ACCOUNTS } from './signin';

const KEY = Symbol.for('openquire.hosted.state');

/**
 * The hosted process state, or null in local mode. Local mode is told by OPENQUIRE_MODE alone, so it reads no config,
 * opens nothing and starts nothing here. The first call in hosted mode loads the config (a missing or bad variable
 * throws), opens `<OPENQUIRE_DATA>/accounts.db`, gives back the trial runs the last stop cut off and starts the idle sweep; later calls, also from a module Vite loaded
 * again, return the same state.
 */
export function hosted(): Hosted | null {
  if (process.env.OPENQUIRE_MODE !== 'hosted') return null;
  const slot = globalThis as unknown as Record<symbol, Hosted | undefined>;
  const existing = slot[KEY];
  if (existing) return existing;
  const config = hostedMode(loadConfig(process.env));
  checkLegal(config);
  const dataDir = config.hosted.dataDir;
  mkdirSync(dataDir, { recursive: true });
  const made: Hosted = { config, accounts: openAccounts(join(dataDir, 'accounts.db')) };
  slot[KEY] = made;
  // no run survives a restart: a trial run still marked running is given back to its user
  releaseTrialRuns(made.accounts);
  startIdleSweep(made.accounts, dataDir);
  return made;
}

/**
 * The hosted state for a hosted-only page or endpoint.
 * @throws a 404 in local mode, where the hosted pages do not exist
 */
export function hostedOr404(): Hosted {
  const h = hosted();
  if (!h) error(404, 'Not Found');
  return h;
}

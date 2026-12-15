import { renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Hosted } from './request';
import { DELETED_PREFIX, dropRuntime, USER_ID } from './runtimes';

/** Shown on the account page when the typed address is not the account's. */
export const WRONG_ADDRESS_TEXT = "That is not this account's address. Nothing was deleted.";
/** Shown on the sign-in page after an account deleted itself (/signin?deleted=1). */
export const DELETED_TEXT = 'Your account and everything in it was deleted.';

/**
 * Removes an account for good: its runtime, users/<id>/, the account row (sessions, usage), its sign-in links and events; writes an audit row without the address. trial_use stays.
 * In order, after checking the id is 20 characters of a-z0-9 and the resolved path sits directly under
 * `<dataDir>/users`: the user's runs are stopped and their database closed (dropRuntime); one accounts.db transaction
 * deletes the account row (its sessions, usage and daily counts go with it), its sign-in links (by address) and its
 * events (by account id and by address), and adds the audit row; only then is `users/<id>` renamed to
 * `users/.deleted-<id>-<ms>` (a name userRuntime can never open; skipped when there is no directory) and removed.
 * A failed transaction throws and has touched nothing on disk. Once the rows are gone the account is deleted: a failed
 * rename (the directory stays as `users/<id>`, counted as an orphan by the admin tool's stats) or a failed removal (the
 * idle sweep removes the `.deleted-` leftover, see removeDeleted) is logged and the call returns normally.
 * @param h the hosted config and accounts database
 * @param accountId the account
 * @param action who asked: the person (`self-delete`) or the operator (`delete`)
 * @param reason the operator's reason, kept in the audit row
 * @param now the time of the deletion
 * @throws Error for an id that is not 20 characters of a-z0-9, a path that is not directly under users/, or an unknown account
 */
export function deleteAccount(h: Hosted, accountId: string, action: 'self-delete' | 'delete', reason?: string, now: Date = new Date()): void {
  if (!USER_ID.test(accountId)) throw new Error('Not a valid user id');
  const users = resolve(h.config.hosted!.dataDir, 'users');
  const dir = resolve(users, accountId);
  if (dirname(dir) !== users || dir !== join(users, accountId)) throw new Error("Not a user's directory");
  const row = h.accounts.query('SELECT email FROM accounts WHERE id = ?').get(accountId) as { email: string } | null;
  if (!row) throw new Error('No such account');
  dropRuntime(h.config, accountId);
  h.accounts.transaction(() => {
    h.accounts.query('DELETE FROM accounts WHERE id = ?').run(accountId);
    h.accounts.query('DELETE FROM sign_in_links WHERE email = ?').run(row.email);
    h.accounts.query('DELETE FROM events WHERE account_id = ? OR email = ?').run(accountId, row.email);
    h.accounts.query('INSERT INTO audit (at, action, account_id, reason) VALUES (?, ?, ?, ?)').run(now.toISOString(), action, accountId, reason ?? null);
  })();
  // the account is gone now: what follows only tidies the disk, and a failure is logged, never thrown
  const trash = join(users, `${DELETED_PREFIX}${accountId}-${now.getTime()}`);
  try {
    renameSync(dir, trash);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(e);
    return; // no directory, or it stays where it is
  }
  try {
    rmSync(trash, { recursive: true, force: true });
  } catch (e) {
    console.error(e);
  }
}

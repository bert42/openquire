import type { Database } from 'bun:sqlite';
import { closeIdle } from '../../src/lib/server/hosted/runtimes';

/**
 * Closes a test's accounts database after closing the cached user runtimes (all of them without live work), so no
 * runtime left in the shared cache still points at a closed accounts database when a later test file runs closeIdle.
 * @param accounts the accounts database to close
 */
export function closeAccounts(accounts: Database): void {
  closeIdle(new Date(Date.now() + 365 * 86_400_000));
  accounts.close();
}

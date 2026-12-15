import type { Database } from 'bun:sqlite';
import { openDb } from '../../src/lib/server/db';

/** Fresh in-memory database with the full schema applied. */
export function testDb(): Database {
  return openDb(':memory:');
}

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig, type Config } from './config';
import { createData, type Data } from './data';
import { openDb } from './db';
import * as generations from './workbench/generations';
import type { Listener } from './workbench/generations';

export { LOCAL_OWNER_ID } from './db';

/** Everything a request works with: the config, the data facade and the open database behind it. */
export type Runtime = { config: Config; data: Data; db: Database };

const KEY = Symbol.for('openquire.runtime');
const CONTEXT_KEY = Symbol.for('openquire.runtime.context');
const slot = globalThis as unknown as Record<symbol, unknown>;
/** The per-request context, shared by every instance of this module in the process (Vite can load it more than once). */
const context = (slot[CONTEXT_KEY] ??= new AsyncLocalStorage<Runtime>()) as AsyncLocalStorage<Runtime>;

/**
 * The runtime of the current request. Inside withRuntime it is that context's runtime. Otherwise, in local mode, it is
 * the process-wide one: the first call creates the database directory, opens the database, marks generations a crash
 * left running as interrupted and builds the facade; later calls (also from a reloaded module) return the same object.
 * @throws Error 'No signed-in user for this request' in hosted mode outside a context
 */
export function runtime(): Runtime {
  const current = context.getStore();
  if (current) return current;
  const existing = slot[KEY] as Runtime | undefined;
  if (existing) return existing;
  const config = loadConfig(process.env);
  if (config.mode === 'hosted') throw new Error('No signed-in user for this request');
  if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true });
  const db = openDb(config.dbPath);
  generations.markInterrupted(db);
  generations.tidyOnOpen(db);
  const made: Runtime = { config, data: createData(db, process.env), db };
  slot[KEY] = made;
  return made;
}

/**
 * Runs fn with rt as the current runtime: runtime() inside it, and in everything it awaits or starts, returns rt.
 * @param rt the runtime to use
 * @param fn the work to run
 * @returns what fn returns
 */
export function withRuntime<T>(rt: Runtime, fn: () => T): T {
  return context.run(rt, fn);
}

/**
 * Whether a generation of the current runtime's database is running in this process.
 * @param genId generation id
 */
export function isRunning(genId: number): boolean {
  return generations.isRunning(runtime().db, genId);
}

/**
 * Listens to a running generation of the current runtime's database (see generations.subscribe).
 * @param genId generation id
 * @param l delta and end callbacks
 * @returns a function that stops listening
 */
export function subscribe(genId: number, l: Listener): () => void {
  return generations.subscribe(runtime().db, genId, l);
}

/**
 * Stops a running generation of the current runtime's database; no-op when it is not running there.
 * @param genId generation id
 */
export function abortGeneration(genId: number): void {
  generations.abortGeneration(runtime().db, genId);
}

import { LlmError, NotModelsError, TimeoutError, UnreachableError } from '../llm/client';
import { NO_IMAGES_TEXT, NoImagesError } from '../pictures/images';
import { EnvNotSetError } from './repo';

/** How long a connection test waits for the provider, whatever the connection's own generation timeout is. */
export const TEST_TIMEOUT_MS = 15000;

/** The kind of a failed test, which chooses the one hint shown to the user. */
export type FailureKind = 'key' | 'address' | 'unreachable' | 'timeout' | 'env' | 'not-models' | 'no-images' | 'other';

/** What a failed test shows: the provider's (or our) message, and one hint, '' for 'other'. */
export type Failure = { kind: FailureKind; message: string; hint: string };

/** Hosts that mean a server on this machine, which gets the "and that it is running" wording. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether a base URL points at a server on this machine.
 * @param baseUrl the connection's address
 */
function isLocal(baseUrl: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Formats a timeout length for a hint (0.2, 2.5, 15). */
function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

/** Plain-words message for a failed call: the provider's own text, or the unexpected error as before. */
function messageOf(e: unknown): string {
  if (e instanceof LlmError) return e.message;
  return `Unexpected error: ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * Sorts a failed connection test into the kind of problem and the one hint that helps.
 * @param e the thrown error
 * @param conn the connection that was tested
 * @param limitMs the test's own time limit (defaults to TEST_TIMEOUT_MS)
 */
export function describeFailure(e: unknown, conn: { baseUrl: string; apiKeyEnv: string | null }, limitMs: number = TEST_TIMEOUT_MS): Failure {
  if (e instanceof EnvNotSetError) {
    return { kind: 'env', message: messageOf(e), hint: `The variable ${e.variable} is not set where OpenQuire runs.` };
  }
  if (e instanceof NotModelsError) {
    return { kind: 'not-models', message: 'The server answered, but not with a model list.', hint: '' };
  }
  if (e instanceof NoImagesError) {
    return { kind: 'no-images', message: NO_IMAGES_TEXT, hint: 'Choose a connection and model that make pictures; many chat providers and local models do not.' };
  }
  if (e instanceof TimeoutError || (e instanceof Error && e.name === 'AbortError')) {
    return { kind: 'timeout', message: messageOf(e), hint: `The server did not answer within ${seconds(limitMs)} seconds.` };
  }
  if (e instanceof UnreachableError) {
    return {
      kind: 'unreachable',
      message: messageOf(e),
      hint: isLocal(conn.baseUrl) ? 'Could not reach the server. Check the address and that it is running.' : 'Could not reach the server. Check the address.',
    };
  }
  if (e instanceof LlmError) {
    if (e.status === 401 || e.status === 403) {
      return { kind: 'key', message: e.message, hint: 'The key was refused. Check that it is complete and still valid.' };
    }
    if (e.status === 404) {
      return { kind: 'address', message: e.message, hint: 'Nothing answers at this address. Most providers need the address to end in /v1.' };
    }
  }
  return { kind: 'other', message: messageOf(e), hint: '' };
}

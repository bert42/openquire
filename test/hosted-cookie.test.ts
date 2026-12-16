import { expect, test } from 'bun:test';
import { hostedMode, loadConfig } from '../src/lib/server/config';
import { clearSessionCookie, SESSION_COOKIE, sessionToken, setSessionCookie } from '../src/lib/server/hosted/cookie';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

/**
 * A hosted config for an origin.
 * @param origin OPENQUIRE_ORIGIN
 */
function configFor(origin: string) {
  return hostedMode(loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/nonexistent-oq-cookie', OPENQUIRE_ORIGIN: origin, OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV }));
}

/** A cookie jar that records what was set and deleted. */
function jar(sent: Record<string, string> = {}) {
  const calls: { op: 'set' | 'delete'; name: string; value?: string; opts: object }[] = [];
  return {
    calls,
    get: (name: string) => sent[name],
    set: (name: string, value: string, opts?: object) => void calls.push({ op: 'set', name, value, opts: opts ?? {} }),
    delete: (name: string, opts?: object) => void calls.push({ op: 'delete', name, opts: opts ?? {} }),
  };
}

test('the session cookie is oq_session: set for 30 days with Path=/, HttpOnly, SameSite=Lax and Secure on https', () => {
  const cookies = jar();
  setSessionCookie(cookies, configFor('https://openquire.test'), 'tok');
  expect(cookies.calls).toEqual([{ op: 'set', name: 'oq_session', value: 'tok', opts: { path: '/', httpOnly: true, sameSite: 'lax', secure: true, maxAge: 30 * 86_400 } }]);
  expect(SESSION_COOKIE).toBe('oq_session');
});

test('an http:// origin leaves Secure out', () => {
  const cookies = jar();
  setSessionCookie(cookies, configFor('http://127.0.0.1:4399'), 'tok');
  expect(cookies.calls[0]!.opts).toEqual({ path: '/', httpOnly: true, sameSite: 'lax', secure: false, maxAge: 30 * 86_400 });
});

test('clearing deletes it with the same name, path and attributes, without a lifetime', () => {
  const cookies = jar();
  clearSessionCookie(cookies, configFor('https://openquire.test'));
  expect(cookies.calls).toEqual([{ op: 'delete', name: 'oq_session', opts: { path: '/', httpOnly: true, sameSite: 'lax', secure: true } }]);
});

test('the token is read from oq_session; none or an empty one is null', () => {
  expect(sessionToken(jar({ oq_session: 'tok' }))).toBe('tok');
  expect(sessionToken(jar({ other: 'tok' }))).toBe(null);
  expect(sessionToken(jar({ oq_session: '' }))).toBe(null);
});

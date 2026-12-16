import type { Cookies } from '@sveltejs/kit';
import type { HostedModeConfig } from '../config';

/** The session cookie's name. */
export const SESSION_COOKIE = 'oq_session';
/** A session cookie lasts as long as a session: 30 days. */
const SESSION_MAX_AGE_S = 30 * 86_400;

/**
 * The session cookie's attributes: Path=/; HttpOnly; SameSite=Lax; Secure (left out only for an http:// origin).
 * @param config the hosted config
 */
function attributes(config: HostedModeConfig): { path: string; httpOnly: true; sameSite: 'lax'; secure: boolean } {
  return { path: '/', httpOnly: true, sameSite: 'lax', secure: !config.hosted.origin.startsWith('http://') };
}

/**
 * The session token this browser sent, or null without one (an empty cookie counts as none).
 * @param cookies the request's cookies
 */
export function sessionToken(cookies: Pick<Cookies, 'get'>): string | null {
  return cookies.get(SESSION_COOKIE) || null;
}

/**
 * Sets (or renews) the session cookie for 30 days, with the attributes above.
 * @param cookies the request's cookies
 * @param config the hosted config (an http:// origin leaves Secure out)
 * @param token the session's token
 */
export function setSessionCookie(cookies: Pick<Cookies, 'set'>, config: HostedModeConfig, token: string): void {
  cookies.set(SESSION_COOKIE, token, { ...attributes(config), maxAge: SESSION_MAX_AGE_S });
}

/**
 * Removes the session cookie from this browser (same name, path and attributes as when it was set).
 * @param cookies the request's cookies
 * @param config the hosted config
 */
export function clearSessionCookie(cookies: Pick<Cookies, 'delete'>, config: HostedModeConfig): void {
  cookies.delete(SESSION_COOKIE, attributes(config));
}

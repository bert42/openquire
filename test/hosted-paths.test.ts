import { expect, test } from 'bun:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLIC_PATHS, publicKind } from '../src/lib/server/hosted/request';

const ROUTES = join(import.meta.dir, '..', 'src', 'routes');
const HOSTED = join(ROUTES, '(hosted)');

/** The hosted routes that need a session (or, for the health check, are answered before the public paths are tried). */
const NOT_PUBLIC = ['/account', '/account/download', '/health'];
/** Public entries no route folder serves: SvelteKit's built assets and the browser's icon, and the landing pictures in static/. */
const NOT_ROUTES = ['/_app/immutable/', '/_app/version.json', '/favicon.ico', '/landing/'];

/**
 * Every route folder under a directory (one holding a +page or +server file), as the address it serves: route groups
 * such as `(public)` are left out and a parameter such as `[slug]` becomes a sample value.
 * @param dir the directory to walk
 * @param url the address of that directory
 */
function routes(dir: string, url = ''): { url: string; folder: string }[] {
  const names = readdirSync(dir);
  const here = names.some((n) => /^\+(page|server)\b/.test(n)) ? [{ url: url || '/', folder: dir }] : [];
  const below = names
    .filter((n) => statSync(join(dir, n)).isDirectory())
    .flatMap((n) => {
      const segment = /^\(.+\)$/.test(n) ? '' : /^\[.+\]$/.test(n) ? '/sample-1.png' : `/${n}`;
      return routes(join(dir, n), url + segment);
    });
  return [...here, ...below];
}

test('every hosted route is in the public paths table unless it is listed as needing a session', () => {
  const found = routes(HOSTED);
  expect(found.length).toBeGreaterThan(10);
  for (const { url, folder } of found) {
    const expected = NOT_PUBLIC.includes(url) ? null : 'public';
    const kind = publicKind('GET', url);
    expect({ folder, public: kind === null ? null : 'public' }).toEqual({ folder, public: expected });
  }
  // and the listed ones exist, so the list cannot go stale
  for (const url of NOT_PUBLIC) expect(found.map((r) => r.url)).toContain(url);
});

test('every entry of the table is served by a hosted route (or is a built or static file), so nothing else is public', () => {
  const urls = routes(HOSTED).map((r) => r.url);
  for (const entry of PUBLIC_PATHS) {
    if (NOT_ROUTES.includes(entry.path)) continue;
    const served = entry.prefix ? urls.some((u) => u.startsWith(entry.path)) : urls.includes(entry.path);
    expect({ entry, served }).toEqual({ entry, served: true });
  }
  expect(existsSync(join(import.meta.dir, '..', 'static', 'landing'))).toBe(true);
});

test('no route of the app itself falls under a public path', () => {
  const app = readdirSync(ROUTES)
    .filter((n) => n !== '(hosted)' && statSync(join(ROUTES, n)).isDirectory())
    .flatMap((n) => routes(join(ROUTES, n), `/${n}`));
  expect(app.length).toBeGreaterThan(10);
  for (const { folder, url } of [...app, { folder: ROUTES, url: '/' }]) {
    for (const method of ['GET', 'POST']) expect({ folder, method, kind: publicKind(method, url) }).toEqual({ folder, method, kind: null });
  }
});

test('publicKind: assets for any method, files for GET and HEAD only, pages for any method; the first match wins', () => {
  expect(publicKind('POST', '/robots.txt')).toBe('asset');
  expect(publicKind('GET', '/_app/immutable/x.js')).toBe('asset');
  expect(publicKind('HEAD', '/sitemap.xml')).toBe('file');
  expect(publicKind('POST', '/sitemap.xml')).toBe(null);
  expect(publicKind('GET', '/landing/workspace.png')).toBe('file');
  expect(publicKind('POST', '/landing/workspace.png')).toBe(null);
  // the blog's files are files when read, and fall through to the blog's page prefix otherwise
  expect(publicKind('GET', '/blog/feed.xml')).toBe('file');
  expect(publicKind('POST', '/blog/feed.xml')).toBe('page');
  expect(publicKind('GET', '/blog/images/a.png')).toBe('file');
  expect(publicKind('POST', '/signin')).toBe('page');
  expect(publicKind('GET', '/auth/abc')).toBe('page');
  expect(publicKind('GET', '/auth')).toBe(null);
  expect(publicKind('GET', '/blogger')).toBe(null);
  expect(publicKind('GET', '/welcome/x')).toBe(null);
  expect(publicKind('GET', '/')).toBe(null);
});

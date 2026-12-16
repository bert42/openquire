import { expect, test } from 'bun:test';
import { hostedMode, loadConfig } from '../src/lib/server/config';
import { publicFrame } from '../src/lib/server/hosted/frame';
import { REPOSITORY_URL } from '../src/lib/server/hosted/legal';
import { load as rootLoad } from '../src/routes/+layout.server';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const config = hostedMode(loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/nonexistent-oq-frame', OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV }));
const SIGNED_IN = { id: 'a'.repeat(20), email: 'reader@example.org', suspended: false };

/**
 * The frame of a request.
 * @param path the page's pathname
 * @param signedIn whether there is an account
 * @param blog locals.blog (the blog has a visible post)
 */
function frameAt(path: string, signedIn: boolean, blog: boolean) {
  return publicFrame({ locals: { account: signedIn ? SIGNED_IN : null, blog }, url: new URL(`https://openquire.test${path}`) }, config);
}

test('the frame: signed in, the origin, the contact address and the source code', () => {
  expect(frameAt('/terms', false, false)).toEqual({ signedIn: false, blog: false, origin: 'https://openquire.test', contact: config.hosted.contact, repository: REPOSITORY_URL });
  expect(frameAt('/terms', true, false).signedIn).toBe(true);
});

test('the Blog link shows when the blog has a visible post, signed in or not', () => {
  for (const signedIn of [false, true]) {
    for (const path of ['/welcome', '/terms', '/privacy', '/signin']) {
      expect(frameAt(path, signedIn, true).blog).toBe(true);
      expect(frameAt(path, signedIn, false).blog).toBe(false);
    }
  }
});

test("the blog's own pages keep their Blog link while no post is visible yet", () => {
  expect(frameAt('/blog', false, false).blog).toBe(true);
  expect(frameAt('/blog/some-post', false, false).blog).toBe(true);
  expect(frameAt('/blogger', false, false).blog).toBe(false);
});

test("the app's top bar links the blog only for a signed-in user, from the same locals.blog", () => {
  /** The root layout's data for some locals. */
  const top = (account: typeof SIGNED_IN | null, blog: boolean) => rootLoad({ locals: { ownerId: 1, account, blog } } as unknown as Parameters<typeof rootLoad>[0]);
  expect(top(SIGNED_IN, true)).toEqual({ account: { email: 'reader@example.org' }, blog: true });
  expect(top(SIGNED_IN, false)).toEqual({ account: { email: 'reader@example.org' }, blog: false });
  expect(top(null, true)).toEqual({ account: null, blog: false });
});

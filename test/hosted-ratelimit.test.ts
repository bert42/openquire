import { expect, test } from 'bun:test';
import { makeRateLimiter } from '../src/lib/server/hosted/ratelimit';

test('allows the limit within a minute, refuses the next, and counts nothing for a refusal', () => {
  const limiter = makeRateLimiter(3);
  expect([1, 2, 3].map((i) => limiter.hit('a', 1_000 + i))).toEqual([true, true, true]);
  expect(limiter.hit('a', 1_010)).toBe(false);
  expect(limiter.hit('a', 1_020)).toBe(false);
});

test('the window slides: a request counts for exactly one minute', () => {
  const limiter = makeRateLimiter(2);
  expect(limiter.hit('a', 0)).toBe(true);
  expect(limiter.hit('a', 30_000)).toBe(true);
  expect(limiter.hit('a', 59_999)).toBe(false);
  expect(limiter.hit('a', 60_000)).toBe(true); // the one at 0 has left the window
  expect(limiter.hit('a', 60_001)).toBe(false); // 30000 and 60000 are in it
  expect(limiter.hit('a', 90_000)).toBe(true); // 30000 has left
});

test('keys are separate', () => {
  const limiter = makeRateLimiter(1);
  expect(limiter.hit('a', 0)).toBe(true);
  expect(limiter.hit('b', 0)).toBe(true);
  expect(limiter.hit('a', 1)).toBe(false);
});

test('a quiet key is forgotten and starts fresh; the default clock works', () => {
  const limiter = makeRateLimiter(1);
  for (let i = 0; i < 100; i++) limiter.hit('k' + i, 0);
  expect(limiter.hit('k0', 120_000)).toBe(true);
  const real = makeRateLimiter(1);
  expect(real.hit('x')).toBe(true);
  expect(real.hit('x')).toBe(false);
});

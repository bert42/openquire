import { expect, test } from 'bun:test';
import { checkHosted, checkLocalOnly } from '../src/lib/server/guard';

const PORT = 4317;
const req = (o: Partial<{ method: string; host: string | null; secFetchSite: string | null; origin: string | null }> = {}) => ({
  method: 'POST',
  host: `127.0.0.1:${PORT}`,
  secFetchSite: null,
  origin: null,
  ...o,
});
const HOST_REFUSAL = 'Forbidden: OpenQuire only answers on 127.0.0.1 or localhost.';
const SITE_REFUSAL = 'Forbidden: cross-site request refused.';

test('cross-origin POSTs are refused', () => {
  expect(checkLocalOnly(req({ origin: 'https://evil.example' }), PORT)).toBe(SITE_REFUSAL);
  expect(checkLocalOnly(req({ secFetchSite: 'cross-site', origin: 'https://evil.example' }), PORT)).toBe(SITE_REFUSAL);
  // another port on localhost is same-site, not same-origin
  expect(checkLocalOnly(req({ secFetchSite: 'same-site', origin: 'http://127.0.0.1:9999' }), PORT)).toBe(SITE_REFUSAL);
  expect(checkLocalOnly(req(), PORT)).toBe(SITE_REFUSAL);
});

test('a wrong host or port is refused, for any method', () => {
  expect(checkLocalOnly(req({ method: 'GET', host: `evil.example:${PORT}` }), PORT)).toBe(HOST_REFUSAL);
  expect(checkLocalOnly(req({ method: 'GET', host: '127.0.0.1:9999' }), PORT)).toBe(HOST_REFUSAL);
  expect(checkLocalOnly(req({ method: 'GET', host: '127.0.0.1' }), PORT)).toBe(HOST_REFUSAL);
  expect(checkLocalOnly(req({ method: 'GET', host: null }), PORT)).toBe(HOST_REFUSAL);
  expect(checkLocalOnly(req({ host: `evil.example:${PORT}`, origin: `http://evil.example:${PORT}` }), PORT)).toBe(HOST_REFUSAL);
});

test('same-origin POSTs pass: Origin match, Sec-Fetch-Site same-origin or none', () => {
  expect(checkLocalOnly(req({ origin: `http://127.0.0.1:${PORT}` }), PORT)).toBeNull();
  expect(checkLocalOnly(req({ host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` }), PORT)).toBeNull();
  expect(checkLocalOnly(req({ secFetchSite: 'same-origin', origin: `http://localhost:${PORT}` }), PORT)).toBeNull();
  expect(checkLocalOnly(req({ secFetchSite: 'none' }), PORT)).toBeNull();
});

test('GET and HEAD from anywhere on the right host pass', () => {
  expect(checkLocalOnly(req({ method: 'GET', secFetchSite: 'cross-site', origin: 'https://evil.example' }), PORT)).toBeNull();
  expect(checkLocalOnly(req({ method: 'HEAD', host: `LOCALHOST:${PORT}` }), PORT)).toBeNull();
});

const ORIGIN = 'https://openquire.test';
const hreq = (o: Partial<{ method: string; host: string | null; secFetchSite: string | null; origin: string | null }> = {}) => ({
  method: 'POST',
  host: 'openquire.test',
  secFetchSite: null,
  origin: null,
  ...o,
});
const HOSTED_HOST_REFUSAL = 'Forbidden: OpenQuire answers only on openquire.test.';

test('hosted: the configured origin\'s host passes, any other host is refused', () => {
  expect(checkHosted(hreq({ method: 'GET' }), ORIGIN)).toBeNull();
  expect(checkHosted(hreq({ method: 'GET', host: 'OpenQuire.TEST' }), ORIGIN)).toBeNull();
  expect(checkHosted(hreq({ method: 'GET', host: 'evil.example' }), ORIGIN)).toBe(HOSTED_HOST_REFUSAL);
  expect(checkHosted(hreq({ method: 'GET', host: 'openquire.test:8080' }), ORIGIN)).toBe(HOSTED_HOST_REFUSAL);
  expect(checkHosted(hreq({ method: 'GET', host: `127.0.0.1:${PORT}` }), ORIGIN)).toBe(HOSTED_HOST_REFUSAL);
  expect(checkHosted(hreq({ method: 'GET', host: null }), ORIGIN)).toBe(HOSTED_HOST_REFUSAL);
  expect(checkHosted(hreq({ method: 'GET', host: '127.0.0.1:4437' }), 'http://127.0.0.1:4437')).toBeNull();
});

test('hosted: a cross-site POST is refused, a same-origin one passes', () => {
  expect(checkHosted(hreq({ origin: 'https://evil.example' }), ORIGIN)).toBe(SITE_REFUSAL);
  expect(checkHosted(hreq({ secFetchSite: 'cross-site', origin: 'https://evil.example' }), ORIGIN)).toBe(SITE_REFUSAL);
  expect(checkHosted(hreq({ secFetchSite: 'same-site', origin: 'https://www.openquire.test' }), ORIGIN)).toBe(SITE_REFUSAL);
  expect(checkHosted(hreq({ origin: 'http://openquire.test' }), ORIGIN)).toBe(SITE_REFUSAL);
  expect(checkHosted(hreq(), ORIGIN)).toBe(SITE_REFUSAL);
  expect(checkHosted(hreq({ origin: ORIGIN }), ORIGIN)).toBeNull();
  expect(checkHosted(hreq({ secFetchSite: 'same-origin', origin: ORIGIN }), ORIGIN)).toBeNull();
  expect(checkHosted(hreq({ secFetchSite: 'none' }), ORIGIN)).toBeNull();
  expect(checkHosted(hreq({ method: 'GET', secFetchSite: 'cross-site', origin: 'https://evil.example' }), ORIGIN)).toBeNull();
});

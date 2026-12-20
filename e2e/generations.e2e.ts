import { expect, test } from '@playwright/test';
import { SEEDED_REQUEST, seedIds } from './fixtures';

// Read-only against the shared seeded server: the seeded generation has finished, so abort is a no-op.

test('what was sent shows the parameters, each message verbatim with its role, the estimate and the usage', async ({ page }) => {
  const { generationId } = seedIds();
  await page.goto(`/generations/${generationId}/request`);
  await expect(page).toHaveTitle('What was sent · OpenQuire');
  await expect(page.getByRole('heading', { name: 'What was sent', level: 1 })).toBeVisible();
  await expect(page.locator('[data-crumb]')).toHaveText('What was sent');
  await expect(page.locator('#left').getByRole('link', { name: '← Stories' })).toBeVisible();
  const params = page.locator('.sent-params');
  await expect(params.locator('dt')).toHaveText(['Model', 'Temperature', 'Max tokens', 'Reasoning effort']);
  await expect(params.locator('dd')).toHaveText(['mock-large', '0.8', '4000', 'low']);
  const cards = page.locator('[data-role]');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute('data-role', 'system');
  await expect(cards.nth(1)).toHaveAttribute('data-role', 'user');
  await expect(cards.nth(1).locator('[data-slot="badge"]')).toHaveText('user');
  const pre = page.locator('pre.sent-pre');
  await expect(pre).toHaveText(SEEDED_REQUEST.messages.map((m) => m.content));
  // markup in a message is text, kept with its line breaks
  await expect(pre.nth(1).locator('b')).toHaveCount(0);
  await expect(pre.nth(1)).toHaveCSS('white-space', 'pre-wrap');
  const chars = SEEDED_REQUEST.messages.reduce((n, m) => n + m.content.length, 0);
  await expect(page.locator('.sent-footer')).toContainText(`Estimated prompt size: ~${Math.ceil(chars / 4)} tokens`);
  await expect(page.locator('.sent-footer')).toContainText('Usage: not reported');
});

test('what was sent for a request whose stored copy was cleared says so, on the page and in the JSON', async ({ page, request }) => {
  const { clearedGenerationId } = seedIds();
  await page.goto(`/generations/${clearedGenerationId}/request`);
  const sentence = 'The copy of this request was cleared. Requests are kept for 7 days.';
  await expect(page.locator('.sent-cleared')).toHaveText(sentence);
  await expect(page.locator('[data-role]')).toHaveCount(0);
  const json = (await (await request.get(`/generations/${clearedGenerationId}/request.json`)).json()) as { clearedText: string };
  expect(json.clearedText).toBe(sentence);
});

test('the stream of a finished generation is one end event, uncached', async ({ request }) => {
  const { generationId } = seedIds();
  const res = await request.get(`/generations/${generationId}/stream`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/event-stream');
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(await res.text()).toBe('event: end\ndata: {"status":"done"}\n\n');
});

test('in the browser, EventSource gets the end event of a finished generation', async ({ page }) => {
  const { generationId } = seedIds();
  await page.goto('/');
  const end = await page.evaluate(
    (id) =>
      new Promise<string>((resolve) => {
        const es = new EventSource(`/generations/${id}/stream`);
        es.addEventListener('end', (e) => {
          es.close();
          resolve((e as MessageEvent<string>).data);
        });
      }),
    generationId,
  );
  expect(JSON.parse(end)).toEqual({ status: 'done' });
});

test('abort answers 204 (a finished generation is left as it is); unknown generations are 404', async ({ request, baseURL }) => {
  const { generationId } = seedIds();
  const headers = { origin: baseURL! };
  expect((await request.post(`/api/generations/${generationId}/abort`, { headers })).status()).toBe(204);
  expect(await (await request.get(`/generations/${generationId}/stream`)).text()).toContain('"status":"done"');
  expect((await request.post('/api/generations/99999/abort', { headers })).status()).toBe(404);
  expect((await request.get('/generations/99999/stream')).status()).toBe(404);
  expect((await request.get('/generations/abc/stream')).status()).toBe(404);
  expect((await request.get('/generations/99999/request')).status()).toBe(404);
});

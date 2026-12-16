import { expect, test } from 'bun:test';
import { UserError } from '../src/lib/server/errors';
import { modelRequest, refuseOverContext } from '../src/lib/server/models/request';
import type { ModelSettingsRow } from '../src/lib/server/models/settings';
import { estimateTokens } from '../src/lib/server/workbench/context';

/** A resolved settings row for a role, with the given context length. */
function settings(role: 'editor' | 'writer', contextLength: number | null): ModelSettingsRow {
  return { id: 1, role, story_id: null, connection_id: 1, model: 'm-1', temperature: 0.3, max_tokens: 900, reasoning_effort: 'low', context_length: contextLength, prompt: 'p' };
}

const MESSAGES = [
  { role: 'system' as const, content: 'You read a lighthouse story.' },
  { role: 'user' as const, content: 'The keeper climbed the stairs with two lamps. '.repeat(40) },
];

/** The refusal refuseOverContext throws, or null when it lets the request through. */
function refusal(request: ReturnType<typeof modelRequest>): UserError | null {
  try {
    refuseOverContext(request);
    return null;
  } catch (e) {
    if (e instanceof UserError) return e;
    throw e;
  }
}

test('the request carries the settings as chat parameters and the measure of its messages', () => {
  const request = modelRequest(settings('editor', 8000), MESSAGES);
  expect(request).toEqual({
    role: 'editor',
    params: { model: 'm-1', messages: MESSAGES, temperature: 0.3, maxTokens: 900, reasoningEffort: 'low' },
    estimate: estimateTokens(MESSAGES),
    limit: 8000,
  });
});

test('a request that fits, or whose context length is unknown, is not refused', () => {
  const estimate = estimateTokens(MESSAGES);
  expect(refusal(modelRequest(settings('editor', estimate), MESSAGES))).toBeNull();
  expect(refusal(modelRequest(settings('writer', null), MESSAGES))).toBeNull();
});

test('an over-long request is refused with one sentence naming both numbers and the role', () => {
  const estimate = estimateTokens(MESSAGES);
  expect(estimate).toBeGreaterThan(100);
  for (const role of ['editor', 'writer'] as const) {
    const e = refusal(modelRequest(settings(role, 100), MESSAGES))!;
    expect([e.status, e.message]).toEqual([
      400,
      `This needs about ${estimate.toLocaleString('en')} tokens, but the ${role} model takes 100. Choose a model with a larger context in the ${role} settings.`,
    ]);
  }
  expect(refusal(modelRequest(settings('editor', 1), [{ role: 'user', content: 'x'.repeat(20000) }]))!.message).toMatch(/^This needs about \d{1,3}(,\d{3})+ tokens/);
});

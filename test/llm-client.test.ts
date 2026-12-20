import { afterEach, expect, test } from 'bun:test';
import { LlmError, buildRequestBody, chatOnce, chatStream, listModels, resetReasoningNoneRefusals, sortModels, type ChatParams, type Conn } from '../src/lib/server/llm/client';
import { startMockOpenAI } from './helpers/mock-openai';

const p: ChatParams = { model: 'm', messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };
const conn: Conn = { name: 'mock', baseUrl: 'http://127.0.0.1:1/v1', apiKey: null, timeoutMs: 2000, extraHeaders: {} };

let mock: ReturnType<typeof startMockOpenAI> | null = null;
afterEach(() => {
  resetReasoningNoneRefusals();
  mock?.stop();
  mock = null;
});
function start(opts: Parameters<typeof startMockOpenAI>[0]): Conn {
  mock = startMockOpenAI(opts);
  return { ...conn, baseUrl: mock.url };
}
const chunk = (delta: object, finish?: string) => ({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] });

test('listModels maps context_length', async () => {
  const c = start({ models: [{ id: 'a', context_length: 1000 }, { id: 'b' }] });
  expect(await listModels(c)).toEqual([{ id: 'a', contextLength: 1000 }, { id: 'b', contextLength: null }]);
});

test('sortModels orders by id, case-insensitive and numeric, without mutating', () => {
  const input = ['zeta', 'Alpha', 'gpt-10', 'beta', 'gpt-2', 'alpha2'].map((id) => ({ id, contextLength: null }));
  expect(sortModels(input).map((m) => m.id)).toEqual(['Alpha', 'alpha2', 'beta', 'gpt-2', 'gpt-10', 'zeta']);
  expect(input[0]!.id).toBe('zeta');
});

test('listModels returns models sorted by id', async () => {
  const c = start({ models: [{ id: 'b-model' }, { id: 'C-model' }, { id: 'a-model' }] });
  expect((await listModels(c)).map((m) => m.id)).toEqual(['a-model', 'b-model', 'C-model']);
});

test('trailing slash on baseUrl is tolerated', async () => {
  const c = start({ models: [{ id: 'a' }] });
  expect(await listModels({ ...c, baseUrl: c.baseUrl + '/' })).toEqual([{ id: 'a', contextLength: null }]);
});

test('openrouter host gets reasoning object, off → none', () => {
  const b = buildRequestBody({ ...conn, baseUrl: 'https://openrouter.ai/api/v1' }, { ...p, reasoningEffort: 'off' }, false);
  expect(b.reasoning).toEqual({ effort: 'none' });
  expect(b.reasoning_effort).toBeUndefined();
});

test('openrouter host keeps its reasoning object for every setting', () => {
  const or = { ...conn, baseUrl: 'https://openrouter.ai/api/v1' };
  expect(buildRequestBody(or, { ...p, reasoningEffort: 'medium' }, false).reasoning).toEqual({ effort: 'medium' });
});

test('deepseek host gets thinking disabled for off, enabled for low/medium/high, and never reasoning_effort', () => {
  const ds = { ...conn, baseUrl: 'https://api.deepseek.com/v1' };
  const off = buildRequestBody(ds, { ...p, reasoningEffort: 'off' }, false);
  expect(off.thinking).toEqual({ type: 'disabled' });
  expect(off).not.toHaveProperty('reasoning_effort');
  for (const e of ['low', 'medium', 'high'] as const) {
    const b = buildRequestBody(ds, { ...p, reasoningEffort: e }, false);
    expect(b.thinking).toEqual({ type: 'enabled' });
    expect(b).not.toHaveProperty('reasoning_effort');
    expect(b).not.toHaveProperty('reasoning');
  }
});

test('other hosts get reasoning_effort, off sends none', () => {
  expect(buildRequestBody(conn, { ...p, reasoningEffort: 'high' }, true)).toMatchObject({ reasoning_effort: 'high', stream_options: { include_usage: true } });
  expect(buildRequestBody(conn, { ...p, reasoningEffort: 'medium' }, false).reasoning_effort).toBe('medium');
  const off = buildRequestBody(conn, { ...p, reasoningEffort: 'off' }, false);
  expect(off.reasoning_effort).toBe('none');
  expect(off).not.toHaveProperty('thinking');
  expect(off).not.toHaveProperty('reasoning');
});

const off: ChatParams = { ...p, reasoningEffort: 'off' };
const refuse400 = { status: 400, json: { error: { message: "Unsupported parameter: 'reasoning_effort'" } } };
const ok = { status: 200, json: { choices: [{ message: { content: 'Hi' } }] } };

test('a 400 to reasoning_effort none is retried without the field and remembered per base URL and model', async () => {
  const c = start({ chat: (b) => (b.reasoning_effort === 'none' ? refuse400 : ok) });
  expect((await chatOnce(c, off)).content).toBe('Hi');
  expect(mock!.requests.map((r) => r.body.reasoning_effort)).toEqual(['none', undefined]);
  expect(buildRequestBody(c, off, false)).not.toHaveProperty('reasoning_effort');
  await chatOnce(c, off);
  expect(mock!.requests.map((r) => r.body.reasoning_effort)).toEqual(['none', undefined, undefined]);
  expect(buildRequestBody(c, { ...off, model: 'other' }, false).reasoning_effort).toBe('none');
  expect(buildRequestBody(c, { ...off, reasoningEffort: 'low' }, false).reasoning_effort).toBe('low');
  await chatOnce(c, { ...off, model: 'other' });
  expect(mock!.requests[3]!.body.reasoning_effort).toBe('none');
});

test('the streaming path retries a 400 to reasoning_effort none the same way', async () => {
  const c = start({ chat: (b) => (b.reasoning_effort === 'none' ? refuse400 : { stream: [chunk({ content: 'Hi' }, 'stop'), '[DONE]'] }) });
  let text = '';
  await chatStream(c, off, (d) => (text += d.content ?? ''));
  expect(text).toBe('Hi');
  expect(mock!.requests.map((r) => r.body.reasoning_effort)).toEqual(['none', undefined]);
  expect(mock!.requests[1]!.body.stream_options).toEqual({ include_usage: true });
  expect(buildRequestBody(c, off, true)).not.toHaveProperty('reasoning_effort');
});

test('a 400 without reasoning_effort none is not retried', async () => {
  const c = start({ chat: () => refuse400 });
  await expect(chatOnce(c, { ...p, reasoningEffort: 'high' })).rejects.toThrow('mock 400');
  await expect(chatStream(c, { ...p, reasoningEffort: 'high' }, () => {})).rejects.toThrow('mock 400');
  expect(mock!.requests).toHaveLength(2);
});

test('a 500 to reasoning_effort none is not retried and nothing is remembered', async () => {
  const c = start({ chat: () => ({ status: 500, json: { error: { message: 'boom' } } }) });
  await expect(chatOnce(c, off)).rejects.toThrow('mock 500: boom');
  await expect(chatStream(c, off, () => {})).rejects.toThrow('mock 500: boom');
  expect(mock!.requests).toHaveLength(2);
  expect(buildRequestBody(c, off, false).reasoning_effort).toBe('none');
});

test('a 400 on the retry is the error the caller sees, and is retried only once', async () => {
  const c = start({ chat: (b) => ({ status: 400, json: { error: { message: b.reasoning_effort === 'none' ? 'no effort' : 'bad request body' } } }) });
  await expect(chatOnce(c, off)).rejects.toThrow('mock 400: bad request body');
  expect(mock!.requests).toHaveLength(2);
  await expect(chatStream(c, off, () => {})).rejects.toThrow('mock 400: bad request body');
  expect(mock!.requests).toHaveLength(3);
});

test('bearer only when key present, extra headers sent and win', async () => {
  const c = start({ models: [] });
  await listModels(c);
  await listModels({ ...c, apiKey: 'sekret', extraHeaders: { 'X-Title': 'openquire', 'Content-Type': 'application/x-test' } });
  const [a, b] = mock!.requests;
  expect(a!.headers.authorization).toBeUndefined();
  expect(a!.headers['content-type']).toBe('application/json');
  expect(b!.headers.authorization).toBe('Bearer sekret');
  expect(b!.headers['x-title']).toBe('openquire');
  expect(b!.headers['content-type']).toBe('application/x-test');
});

test('chatOnce returns content, reasoning, usage', async () => {
  const c = start({
    chat: () => ({
      status: 200,
      json: {
        choices: [{ message: { content: 'Hi', reasoning: 'hmm' } }],
        usage: { prompt_tokens: 3, completion_tokens: 4, completion_tokens_details: { reasoning_tokens: 2 } },
      },
    }),
  });
  const r = await chatOnce(c, p);
  expect(r).toMatchObject({ content: 'Hi', reasoning: 'hmm', usage: { promptTokens: 3, completionTokens: 4, reasoningTokens: 2 } });
  expect(mock!.requests[0]!.body).toMatchObject({ model: 'm', stream: false, max_tokens: 100 });
});

test('stream yields reasoning then content and usage', async () => {
  const c = start({
    chat: () => ({
      stream: [
        chunk({ reasoning: 'th' }),
        chunk({ reasoning_content: 'ink' }),
        chunk({ content: 'Hel' }),
        chunk({ content: 'lo' }, 'stop'),
        { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } },
        '[DONE]',
      ],
    }),
  });
  let reasoning = '';
  let content = '';
  const r = await chatStream(c, p, (d) => {
    reasoning += d.reasoning ?? '';
    content += d.content ?? '';
  });
  expect(reasoning).toBe('think');
  expect(content).toBe('Hello');
  expect(r.usage).toEqual({ promptTokens: 5, completionTokens: 2 });
});

test('401 json error → plain message', async () => {
  const c = start({ chat: () => ({ status: 401, json: { error: { message: 'No auth credentials found', code: 401 } } }) });
  await expect(chatOnce({ ...c, name: 'OpenRouter' }, p)).rejects.toThrow('OpenRouter 401: No auth credentials found');
});

test('non-json 502 → first 300 chars of body', async () => {
  const c = start({ chat: () => ({ status: 502, text: '<html>Bad gateway</html>' }) });
  await expect(chatOnce(c, p)).rejects.toThrow('mock 502: <html>Bad gateway');
});

test('unreachable host', async () => {
  await expect(listModels({ ...conn, name: 'walter-litellm', baseUrl: 'http://127.0.0.1:1' })).rejects.toThrow(/^walter-litellm: cannot reach 127\.0\.0\.1:1/);
});

test('timeout', async () => {
  const c = start({ chat: () => ({ stream: [{ delayMs: 500 }] }) });
  await expect(chatStream({ ...c, timeoutMs: 100 }, p, () => {})).rejects.toThrow('mock: no response within 0.1s');
});

test('error chunk mid-stream throws after delivering earlier content', async () => {
  const c = start({ chat: () => ({ stream: [chunk({ content: 'abc' }), { error: { code: 502, message: 'Provider returned error' } }] }) });
  let seen = '';
  await expect(chatStream(c, p, (d) => (seen += d.content ?? ''))).rejects.toThrow('mock 502: Provider returned error');
  expect(seen).toBe('abc');
});

test('cut stream → stream ended unexpectedly', async () => {
  const c = start({ chat: () => ({ stream: [chunk({ content: 'abc' }), { cut: true }] }) });
  await expect(chatStream(c, p, () => {})).rejects.toThrow('mock: stream ended unexpectedly');
});

test('clean end without [DONE] or finish_reason is an error', async () => {
  const c = start({ chat: () => ({ stream: [chunk({ content: 'abc' })] }) });
  await expect(chatStream(c, p, () => {})).rejects.toThrow('mock: stream ended unexpectedly');
});

test('errors thrown by onDelta propagate unchanged', async () => {
  const c = start({ chat: () => ({ stream: [chunk({ content: 'a' }), chunk({ content: 'b' }, 'stop'), '[DONE]'] }) });
  const err = await chatStream(c, p, () => {
    throw new Error('boom');
  }).catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(LlmError);
  expect(err.message).toBe('boom');
});

test('abort signal stops the stream', async () => {
  const c = start({ chat: () => ({ stream: [chunk({ content: 'a' }), { delayMs: 1000 }, chunk({ content: 'b' }, 'stop'), '[DONE]'] }) });
  const ac = new AbortController();
  const err = await chatStream(c, p, () => ac.abort(), ac.signal).catch((e) => e);
  expect(err.name).toBe('AbortError');
});

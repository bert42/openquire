import { expect, test } from 'bun:test';
import { describeFailure, TEST_TIMEOUT_MS } from '../src/lib/server/connections/status';
import { EnvNotSetError } from '../src/lib/server/connections/repo';
import { LlmError, NotModelsError, TimeoutError, UnreachableError } from '../src/lib/server/llm/client';
import { NoImagesError } from '../src/lib/server/pictures/images';

const remote = { baseUrl: 'https://api.openai.com/v1', apiKeyEnv: null };
const local = { baseUrl: 'http://127.0.0.1:11434/v1', apiKeyEnv: null };

test('a refused key gets the key hint', () => {
  for (const status of [401, 403]) {
    expect(describeFailure(new LlmError('mock 401: nope', 'mock', status, 'nope'), remote)).toEqual({
      kind: 'key',
      message: 'mock 401: nope',
      hint: 'The key was refused. Check that it is complete and still valid.',
    });
  }
});

test('a 404 gets the address hint', () => {
  expect(describeFailure(new LlmError('mock 404: no route', 'mock', 404, 'no route'), remote)).toEqual({
    kind: 'address',
    message: 'mock 404: no route',
    hint: 'Nothing answers at this address. Most providers need the address to end in /v1.',
  });
});

test('an unreachable server gets the address hint, with "and that it is running" locally', () => {
  const error = new UnreachableError('mock: cannot reach 127.0.0.1:11434 (ECONNREFUSED)', 'mock', 'refused');
  for (const baseUrl of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1']) {
    expect(describeFailure(error, { baseUrl, apiKeyEnv: null })).toEqual({
      kind: 'unreachable',
      message: 'mock: cannot reach 127.0.0.1:11434 (ECONNREFUSED)',
      hint: 'Could not reach the server. Check the address and that it is running.',
    });
  }
  expect(describeFailure(error, remote).hint).toBe('Could not reach the server. Check the address.');
});

test('the timeout hint names the test limit in seconds', () => {
  const error = new TimeoutError('mock: no response within 0.2s', 'mock');
  expect(describeFailure(error, remote, 200).hint).toBe('The server did not answer within 0.2 seconds.');
  expect(describeFailure(error, remote, 2500).hint).toBe('The server did not answer within 2.5 seconds.');
  expect(describeFailure(error, remote).hint).toBe('The server did not answer within 15 seconds.');
  expect(TEST_TIMEOUT_MS).toBe(15000);
});

test('an unset environment variable gets its own sentence', () => {
  const error = new EnvNotSetError('OpenRouter', 'OPENROUTER_API_KEY');
  expect(describeFailure(error, { baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' })).toEqual({
    kind: 'env',
    message: 'OpenRouter: environment variable OPENROUTER_API_KEY is not set',
    hint: 'The variable OPENROUTER_API_KEY is not set where OpenQuire runs.',
  });
});

test('an answer that is not a model list has its own sentence and no hint', () => {
  expect(describeFailure(new NotModelsError('mock', '{"nope":true}'), remote)).toEqual({
    kind: 'not-models',
    message: 'The server answered, but not with a model list.',
    hint: '',
  });
});

test('a connection without an images endpoint has its own sentence and hint', () => {
  expect(describeFailure(new NoImagesError('mock'), remote)).toEqual({
    kind: 'no-images',
    message: 'This connection answers, but it does not offer picture generation.',
    hint: 'Choose a connection and model that make pictures; many chat providers and local models do not.',
  });
});

test('anything else keeps the message and gets no hint', () => {
  expect(describeFailure(new LlmError('mock 500: exploded', 'mock', 500, 'exploded'), remote)).toEqual({ kind: 'other', message: 'mock 500: exploded', hint: '' });
  expect(describeFailure(new Error('disk on fire'), remote)).toEqual({ kind: 'other', message: 'Unexpected error: disk on fire', hint: '' });
});

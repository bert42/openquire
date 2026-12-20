# llm

The client for any OpenAI-compatible `/chat/completions` endpoint (and `/models`), with its SSE reader.

- `client.ts` owns `Conn`, `LlmError` (and `TimeoutError`, `UnreachableError`, `NotModelsError`), `listModels`, `chatOnce`, `chatStream` and `buildRequestBody`. `request` is the one helper that sends: it owns the abort controller, the idle timeout and the error sentences.
- `sse.ts` reads a `text/event-stream` body into its `data:` payloads.

## Reasoning effort

There is no parameter every backend accepts, so `buildRequestBody` chooses the shape by the connection's host:

| Host | off | low / medium / high |
| --- | --- | --- |
| `openrouter.ai` | `reasoning: {effort: 'none'}` | `reasoning: {effort: <level>}` |
| `api.deepseek.com` | `thinking: {type: 'disabled'}` | `thinking: {type: 'enabled'}` (no `reasoning_effort`; per the DeepSeek docs `thinking` decides the mode) |
| any other host | `reasoning_effort: 'none'` | `reasoning_effort: <level>` |

Some models reject `reasoning_effort: 'none'` (OpenAI models without reasoning answer HTTP 400). `chatOnce` and `chatStream` post through `postChat`: when a request that carried `reasoning_effort: 'none'` is answered with HTTP 400 (before any of the answer was read), the (base URL, model) pair is remembered in a module-level set and the same request is sent once more without the field. If the retry fails too, its error is the one the caller gets. Only a 400 on a request with `'none'` triggers this; the memory lasts until the process restarts, and `resetReasoningNoneRefusals()` clears it (tests). From then on `buildRequestBody` leaves the field out for that pair.

The request body stored as "what was sent" (`workbench/generations.ts` builds it with `buildRequestBody` before sending) can therefore show `reasoning_effort: 'none'` on the one request where the fallback happened, although the request that finally succeeded did not carry it. That is accepted.

A model that cannot stop thinking still thinks: "off" is a request, not a guarantee, and its thinking still spends the output limit.

The image path (`pictures/images.ts`) does not use any of this.

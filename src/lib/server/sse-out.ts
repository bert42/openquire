import type { EndStatus, GenerationRow, Listener } from './workbench/generations';

/** Interval between keep-alive comments, so proxies and the browser keep an idle stream open. */
const KEEPALIVE_MS = 15_000;
const INTERRUPTED = 'Interrupted (server restarted)';

/** The `end` event's data: how the generation finished, and why when it failed. */
export type StreamEnd = { status: EndStatus; error?: string };

/**
 * How a generation that is not running in this process ended, from its row. A row still pending or streaming was left
 * so by a server that stopped mid-run (startup marks those too; this covers a row read just before that).
 * @param gen the generation row
 */
function endOfRow(gen: GenerationRow): StreamEnd {
  if (gen.status === 'pending' || gen.status === 'streaming') return { status: 'error', error: INTERRUPTED };
  return gen.error ? { status: gen.status, error: gen.error } : { status: gen.status };
}

/**
 * The server-sent events of one generation. While it runs in this process: everything streamed so far (one replay),
 * then the live deltas (`event: delta`, data `{"content"?, "reasoning"?}`), then one `event: end` (data
 * `{"status", "error"?}`) and the stream closes; a `: keep-alive` comment goes out every keepAliveMs meanwhile. A
 * generation not running here answers exactly one `end`, built from its row. Cancelling the stream (the browser going
 * away) only stops listening: the generation itself goes on.
 * @param gen the generation row, read just before
 * @param deps the engine's isRunning and subscribe for the generation's database, and the keep-alive interval (default 15 s)
 */
export function generationEvents(
  gen: GenerationRow,
  deps: { isRunning: (genId: number) => boolean; subscribe: (genId: number, l: Listener) => () => void; keepAliveMs?: number },
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let stop = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      const send = (event: 'delta' | 'end', data: object) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const finish = (end: StreamEnd) => {
        send('end', end);
        stop();
        controller.close();
      };
      // Checked synchronously with subscribe, so a run cannot end between the check and the subscription.
      if (!deps.isRunning(gen.id)) {
        finish(endOfRow(gen));
        return;
      }
      const keepAlive = setInterval(() => write(': keep-alive\n\n'), deps.keepAliveMs ?? KEEPALIVE_MS);
      let off = () => {};
      stop = () => {
        closed = true;
        clearInterval(keepAlive);
        off();
      };
      off = deps.subscribe(gen.id, {
        onDelta(d) {
          const data: { content?: string; reasoning?: string } = {};
          if (d.content) data.content = d.content;
          if (d.reasoning) data.reasoning = d.reasoning;
          if (data.content !== undefined || data.reasoning !== undefined) send('delta', data);
        },
        onEnd(status, error) {
          if (!closed) finish(error ? { status, error } : { status });
        },
      });
    },
    cancel() {
      stop();
    },
  });
}

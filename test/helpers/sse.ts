/** One parsed server-sent event (or keep-alive comment) of a response body. */
export type SseItem = { event: string; data: unknown } | { comment: string };

/**
 * Splits an event-stream body into its events (data parsed as JSON) and comments, in order.
 * @param body the whole text of the stream
 */
export function parseSse(body: string): SseItem[] {
  return body
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      if (block.startsWith(':')) return { comment: block.slice(1).trim() };
      const lines = block.split('\n');
      const event = lines.find((l) => l.startsWith('event: '))?.slice(7) ?? 'message';
      const data = lines
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n');
      return { event, data: JSON.parse(data) as unknown };
    });
}

/**
 * Reads a byte stream to its end as text.
 * @param stream the stream
 */
export async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

/**
 * Parses a Server-Sent Events body and yields each event's `data:` payload.
 * Multi-line data is joined with "\n"; comment lines (starting with ":") are skipped.
 * @param body The response body stream.
 * @param onBytes Optional hook called whenever bytes arrive (used for idle timeouts).
 */
export async function* parseSSE(body: ReadableStream<Uint8Array>, onBytes?: () => void): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];

  /** Handles one line; returns a payload when it completes an event. */
  const handleLine = (line: string): string | null => {
    if (line === '') {
      if (data.length === 0) return null;
      const payload = data.join('\n');
      data = [];
      return payload;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    if (field !== 'data') return null;
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    data.push(value);
    return null;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onBytes?.();
      buffer += decoder.decode(value, { stream: true });
      let m: RegExpExecArray | null;
      while ((m = /\r\n|\n|\r/.exec(buffer)) !== null) {
        const line = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        const payload = handleLine(line);
        if (payload !== null) yield payload;
      }
    }
    buffer += decoder.decode();
    if (buffer !== '') handleLine(buffer);
    const tail = handleLine('');
    if (tail !== null) yield tail;
  } finally {
    reader.cancel().catch(() => {});
  }
}

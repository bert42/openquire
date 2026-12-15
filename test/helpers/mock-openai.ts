export type MockReply =
  | { status: number; json?: any; text?: string; delayMs?: number }
  | { stream: (string | object | { delayMs: number } | { cut: true })[] }
  | { hang: true };

export type MockRequest = { method: string; path: string; headers: Record<string, string>; body: any };

/** Starts a local OpenAI-compatible mock server on a free port, or on `opts.port` when given. */
export function startMockOpenAI(
  opts: { models?: any[]; modelsReply?: (headers: Record<string, string>) => MockReply | null; chat?: (body: any) => MockReply; images?: (body: any) => MockReply; port?: number } = {},
) {
  const requests: MockRequest[] = [];
  const server = Bun.serve({
    port: opts.port ?? 0,
    hostname: '127.0.0.1',
    // Bun closes a connection silent for 10 s by default: a reply's delays (the e2e SLOW reply waits 12 s) must survive.
    idleTimeout: 60,
    async fetch(req) {
      const url = new URL(req.url);
      const raw = req.method === 'POST' ? await req.text() : '';
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const headers = Object.fromEntries(req.headers);
      requests.push({ method: req.method, path: url.pathname, headers, body });
      if (url.pathname === '/v1/models') {
        const special = opts.modelsReply?.(headers) ?? null;
        if (special) {
          if ('hang' in special) return await new Promise<Response>(() => {});
          if ('stream' in special) return new Response('a model reply cannot stream', { status: 500 });
          if (special.text !== undefined) return new Response(special.text, { status: special.status });
          return Response.json(special.json ?? {}, { status: special.status });
        }
        return Response.json({ data: opts.models ?? [] });
      }
      if (url.pathname === '/v1/images/generations') {
        const reply: MockReply = opts.images ? opts.images(body) : { status: 404, json: { error: { message: 'no images endpoint' } } };
        if ('hang' in reply) return await new Promise<Response>(() => {});
        if ('stream' in reply) return new Response('an image reply cannot stream', { status: 500 });
        if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
        if (reply.text !== undefined) return new Response(reply.text, { status: reply.status });
        return Response.json(reply.json ?? {}, { status: reply.status });
      }
      if (url.pathname === '/v1/chat/completions') {
        const reply: MockReply = opts.chat ? opts.chat(body) : { status: 200, json: {} };
        if ('hang' in reply) return await new Promise<Response>(() => {});
        if ('stream' in reply) {
          const enc = new TextEncoder();
          const items = reply.stream;
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              for (const item of items) {
                if (typeof item === 'object' && 'delayMs' in item) {
                  await new Promise((r) => setTimeout(r, (item as any).delayMs));
                } else if (typeof item === 'object' && 'cut' in item) {
                  // close early; the declared Content-Length is never satisfied, so the client sees a cut
                  controller.close();
                  return;
                } else {
                  const payload = typeof item === 'string' ? item : JSON.stringify(item);
                  controller.enqueue(enc.encode(`data: ${payload}\n\n`));
                }
              }
              controller.close();
            },
          });
          return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', ...(items.some((i) => typeof i === 'object' && 'cut' in i) ? { 'Content-Length': '1000000' } : {}) } });
        }
        if (reply.text !== undefined) return new Response(reply.text, { status: reply.status });
        return Response.json(reply.json ?? {}, { status: reply.status });
      }
      return new Response('not found', { status: 404 });
    },
  });
  return {
    /** Base URL to use as Conn.baseUrl (includes /v1). */
    url: `http://127.0.0.1:${server.port}/v1`,
    requests,
    stop: () => server.stop(true),
  };
}

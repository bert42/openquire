# src/lib/client

Browser-side modules shared by the screens: autosave, toasts, confirm texts, keyboard and clipboard helpers, the
highlight of the review screen, and the two modules that follow a generation run as it streams.

## Following a generation

A generation (one model run) streams over SSE at `/generations/<id>/stream`; the server replays everything streamed so
far to each new connection and ends with one `end` event.

- `stream.svelte.ts` (`createGenerationStream`) is the deep core: it follows one stream, collects `content` and
  `reasoning`, re-attaches once after a dropped connection and gives up with the lost-connection sentence
  ("Lost the connection to OpenQuire. Reload the page to see the latest text.") when the re-attach fails too. Only the
  follower uses it.
- `follower.svelte.ts` (`createFollower`) is the module every page or block that starts a run uses. Its interface:
  - `stored`: a reactive getter for the run the loaded page data knows about (`{ id, live }` or null). A live one is
    attached at once (a reload, coming back to the page), each run only once.
  - `refresh`: re-reads the page data once the run has ended, so the page shows the stored result, never the streamed
    buffer; `onEnd(status)` is called after it (to flash a button, say).
  - `follow(id)`: follows a run an action has just started, before the page data says it is live.
  - `live`: streaming, being re-read after the end, or live on the server and not given up on.
  - `error`: the lost-connection sentence while the stored run is still live but the stream gave up; pages show it
    with `role="alert"` near the control that started the run.
  - `stop()`: posts `/api/generations/<id>/abort` for the followed (or stored live) run and resolves 'fail' when that
    failed, which an ActionButton's onclick shows as a red flash.

  Once nothing runs the followed run is forgotten (the database may hand the next run the same id), but never while
  the stream itself is live. The follower must be created during component initialisation: it sets up an effect, whose
  teardown detaches the stream when the component goes away.

Tests: `test/client/stream.test.ts` and `test/client/follower.test.ts` play the server with the fake EventSource in
`test/helpers/fake-event-source.ts`; the follower runs inside an effect root (`test/helpers/follower-harness.svelte.ts`).

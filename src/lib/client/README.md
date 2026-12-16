# src/lib/client

Browser-side modules shared by the screens: autosave, toasts, confirm texts, keyboard and clipboard helpers, the
highlight of the review screen, the review screen's model, and the two modules that follow a generation run as it
streams.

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

## The review screen

`src/routes/review/[id]/+page.svelte` keeps the state, the wiring and the markup; the rules it applies live in modules
that need no DOM and are tested in `bun test`:

- `review-model.ts` is the page's model. Its interface:
  - `editParagraph(lead, paragraphs, n)`: what the hand edit's box starts with and its `compose(value)`, the whole text
    with paragraph `n` replaced. It joins with `joinText` from `#lib/text/paragraphs`, the same split/join rule the
    server uses (`lead` + each paragraph's `source` + `gap` is the current text), so the screen has no join of its
    own and an edit never changes the blank lines between paragraphs.
  - `select(selection, n, extend)`: the gutter's selection rule (first pick, grow, Shift from the anchor, shrink,
    clear). It returns the next run and anchor, and `fresh` when a new selection started: the page then clears the
    instruction and the finding it came from.
  - `activeFinding`, `marksFor`, `cardsFor`: which finding's card is open, which findings a paragraph underlines,
    and which cards sit beside a paragraph or a rewrite's run.
  - `checkView(review, live, streamError)`: what the bar and the margin say about the check (status, stale note,
    message, notice, reasoning), with their exact texts.
- `highlight.ts` underlines the findings in a rendered paragraph, with the quote normalisation shared with the server
  (`#lib/text/quote`).
- `stack-notes.ts` is the Svelte action that stacks the margin notes; its pure core `stackOffsets` is unit tested, the
  DOM part only through the review e2e tests.

Tests: `test/client/review-model.test.ts`; the split/join rule itself in `test/text-paragraphs.test.ts`.

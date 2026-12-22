# src/lib/client

Browser-side modules shared by the screens: autosave, toasts, confirm texts, keyboard and clipboard helpers, the
highlight of the review screen, the review screen's model, the module that applies a form action's result, and the two
modules that follow a generation run as it streams.

## The Stories page's view

`stories-view.ts` keeps how the Stories page lays out its cards: `'rows'` (the default) or `'posters'`.
`applyView(view)` stores it in `localStorage` (`openquire.stories.view`; rows clears the key) and sets
`<html data-stories-view="posters">`, which the styles of the page and of `StoryCard` follow; `storedView()` reads it
back. `src/app.html` sets the same attribute from the same key before the first paint, so a reload does not flash the
other layout.

## Banned phrases

`banned-marks.ts`: the `bannedMarks` action wraps a story's banned phrases found in rendered text in
`<mark class="banned">` (the draft card), and takes the marks out again when the text or the list changes.

## Card export

`card-export.ts`: `exportCard(characterId)` reads the sheet from `GET /characters/<id>/card`, and downloads a
SillyTavern card: the portrait redrawn as a PNG with the card written into it (`embedCard` of `#lib/text/st-card`), or
a `.json` card when there is no portrait. It throws a sentence for the writer when the sheet or portrait cannot be read.

## The Map page's view

`map-view.ts` keeps which drawing the Map page shows: `'journey'` (the default) or `'sky'` (the Constellation).
`applyMapView(view)` stores it in `localStorage` (`openquire.map.view`; journey clears the key) and sets
`<html data-map-view>`, and `readMapView()` reads it back; the page reads it on mount and the Journey / Constellation
switch writes it. A view that cannot be stored is still applied.

## Action results

`results.svelte.ts` is where a form action's answer reaches the page. The answer's types (the refusal, its scope, the
notice) live in `#lib/results/scopes`, shared with the server; see its README for the scopes. Its interface:

- `createRefusals<S>()`: the refusal of a page's or block's last action, kept in the block's own state (page.form is
  cleared by an invalidation running at the same time, an autosave's, so it is not read from there). `note(result)`
  keeps a failure's refusal until the next result (a success, a redirect or an error clears it); `for(scope)` answers
  it only to the place it belongs to, `current` to a block that shows any of its scopes in one line; `set(refusal)`
  keeps one decided in the browser (a card that could not save). `note` can be handed on as it is
  (`onresult={refusals.note}`). The scope type is named once, so `for` with a scope the page does not have does
  not compile.
- `submitting(options)` (and `refusals.submit(options)`, the same with the refusal noted): the SubmitFunction of a
  form. It runs `before` (answering false cancels the post), notes the result, follows a run the success started
  (`follow(generationId)`), calls `onResult`, applies the result without a reset unless `reset` (with `stay` a
  refusal is applied without leaving the page), shows a success's notice and calls `after`. The special flows (the
  notes "start again?" question, the plan's add of a beat, the review's Save to chapter and its leaving actions, the
  draft card's Accept and Revert) keep their own SubmitFunctions and use the pieces.
- `showNotice(data)`: shows the `notice` of an answer as a toast, once per answer: the ActionButton that sent the form
  (from page.form) and the page (from the result, after a navigation or once the button is gone) may both hand in the
  same answer, and only the first shows it.

Tests: `test/client/results.test.ts`.

## The story page's guide gate

`guide-gate.svelte.ts` (`createGuideGate`) is the story page's one gate for "a guide change is in flight". Generate (and
Regenerate), Use in guide, Use as guide and the Ideas tab's "+", "−" and "+ all" each post the guide text the page
holds, which stays the old text until the page is re-read after another of them; so only one may be out at a time.
`guard(writer, submit)` wraps a form's SubmitFunction: it is cancelled while the gate is held, else the gate is held
from the submit until the result is applied (or the post is cancelled or throws). `holder` names the writer whose post
is out; the page's other writers are disabled while it is set (the Ideas tab only for a Generate or a Use; its own
second click is dropped). Tests: `test/client/guide-gate.test.ts` (run with the whole `bun test`: the runes preload
is not ready for a single file run alone).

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

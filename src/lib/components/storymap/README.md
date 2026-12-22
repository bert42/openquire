# storymap components

The Map page's drawings and status, fed by `data.storymap.view` and the geometry in `#lib/text/story-map-layout`:

- `Journey.svelte`: the tension curve through the chapters, coloured by mood (`MOOD_COLOR`'s darker light-mode variants
  are CSS variables on the wrapper, and the dark-mode palette on `.dark`), theme bands behind it, each chapter as an
  SVG `<a href="/chapters/<id>">` with the accessible name `Chapter N: <title>`, and under the axis the "Who was around"
  strip (`aroundRows`: the twelve people in the most chapters, at least two first, the always-present cast left out; the page names them in its "In every chapter" line, and `Constellation.svelte` leaves them out of its small stars too). Titles go through `mapTitle`.
  A chapter without facts is a hollow dot at mid height with `Not read yet`; the curve counts it as tension 5.
- `Constellation.svelte`: always the night sky, whatever the app theme: a star per chapter (size and heat by tension,
  colour by mood), the path of lines coloured by theme, theme names as constellation labels, and people as small stars
  around their chapter joined by an arc when they return. Background stars use the mockup's fixed seed (7).
- `MapCard.svelte`: the card shown over a hovered or focused chapter: `Chapter N · <place> · tension T/10`, the title,
  the event and `With: a, b`; `Not read yet` for a chapter without facts. Text only through Svelte text nodes.
- `MapStatus.svelte`: the standing line (`mapStandingLine`, `data-map-standing`), then in order: the live run's
  `Reading chapter N… (M left)` or `Naming the themes…` with Stop (following the generation with `createFollower`), the
  lost-connection error, the trial or no-editor sentence with its settings link, the failure line (`role="alert"`) and
  the `Draw the map` (no facts) or `Update the map` (pending or stale themes) button. It also shows the map scope's
  refusals in `ErrorSlot`.

Both drawings sit in a wrapper with `overflow-x: auto`; the SVG's width is `max(100%, <layout width>px)` so it fills a
wider page and scrolls sideways once the story is long enough. Hover or focus sets the active chapter and shows
`MapCard` over the drawing; every chapter is a real link, so the map works with a keyboard.

Tests: `test/story-map-layout.test.ts`, `test/story-map-text.test.ts` and `e2e/story-map.e2e.ts`.

- `Circle.svelte`: the third view: the central character (portrait when a cast member has one) with everyone else
  round them, placed by `circleLayout` (distance by bond, dot size by chapters), coloured by side, joined by faint
  lines when two share a chapter; each person links to the chapter they first appear in and shows a card on hover.

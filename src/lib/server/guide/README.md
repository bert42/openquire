# guide

The progress behind the "Getting started" checklist.

- `progress.ts` has one function, `progress(db, ownerId)`. It reads counts of what exists, never any text, and
  returns the seven steps in fixed order (`connection`, `models`, `character`, `story`, `generate`, `edit`,
  `save`), each done or not, plus `finished`, `newestStoryId` and `modelsTarget`.
- Each step ticks by its own rule, so any order works: a connection row exists; the global writer and the global editor
  settings each have a connection and a non-empty model; the owner has a character; the owner has a story; a draft of
  the owner's has generated text, or a chapter not in the trash exists; a draft has edited text, or a chapter not in the
  trash has more than one revision; a chapter not in the trash exists.
- `finished` is true when `save` is done, even if `edit` never ticked. `newestStoryId` is the owner's latest story
  (where "Show me" for steps 5 to 7 goes). `modelsTarget` is `writer` until the global writer has a connection and a
  model, then `editor`.
- The facade is `data.guide.progress(ownerId)`. Nothing here calls a model or changes data, and no table was added;
  that the card is hidden is remembered in the browser.

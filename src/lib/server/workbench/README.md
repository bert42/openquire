# workbench

The story Workbench's engine: brainstorm, guide, draft versions, generation runs, and the context a writing request is
built from.

- `actions.ts` is the owner-checked engine API the facade (`data.workbench`) wraps: question and guide autosaves, hand
  edits, Ask, Use as guide, Use as draft (`draftFromAnswer`: the latest answer becomes the next draft version with no
  model run; such a version has no generation row, and Accept takes it as finished), Generate, draft selection and Revert, Accept, `setPlanChapter`/`draftFromPlanCard` (a planned card becomes the thread's guide and the thread writes that card), and `setPov` (follow the story, the narrator,
  or a cast member; refusals are 404 for an unknown or another owner's thread, 409 for an accepted or rework thread,
  400 for a character not in the cast). It also loads `workbenchState`, which carries the active thread's resolved
  point of view (`thread.pov`) and what a Generate request sends (`sent`: the title when it is sent, the premise when set, chapters, notes, cast
  and the point-of-view name).
  `sent.summaries` is set when the story sends older chapters as summaries and at least one has a summary: how many
  chapters are older than the window and how many of those have none (and go in full).
- `context.ts` is pure: `buildMessages` assembles the exact chat messages, `estimateTokens` and `budget` the meter. The
  story's title goes in as one line `Story title: <title>` right after the writer prompt (`storyTitleLine`: not when
  blank or `Untitled`), in every request kind. The
  premise goes into the system message as `## What this story is` after the writer prompt and before the cast; planned
  chapters go in as `## Planned ahead` after the notes, and only for a brainstorm or a plan ask (never a draft request
  or a rewrite).
- Banned phrases (`stories.banned_phrases`, migration 26, parsed by `#lib/text/banned`): `buildMessages` sends them as
  a system message just before the final user message of a draft request and a partial rewrite, never with a
  brainstorm or a plan ask. `workbenchState` gives the parsed list on the draft (`draft.banned`, for the card's line
  and marks) and its size in `sent.banned`. The list is saved through `saveStoryField`, which refuses one over its limits.
- `window.ts` is pure too: `chapterShares` decides which chapters go in full and which as summaries for a story that
  sends older chapters as summaries (`stories.summarize_older`, the newest `stories.full_chapters` in full). An older
  chapter without a summary goes in full, so no chapter is ever left out; with the switch off, or when no older chapter
  has a summary, `buildMessages` gives exactly the messages it always gave. The summaries go at the end of the system
  message under `## Earlier chapters, summarised` (inside the one user message for a plan ask). The summaries themselves
  are written by `summaries/`.
- `threads.ts` owns thread and message rows and the request builders: `contextFor` for a draft, a brainstorm or a plan
  ask and `rewriteContextFor` for a partial rewrite return the `ModelRequest` (`models/request.ts`) with the budget, and both use `threadPov(...).effectiveId` for the cast's point of view
  and `{{char}}`; `meterFor` estimates a Generate request with the active thread's saved guide.
- `drafts.ts` holds draft versions and `acceptDraft`: Accept stores the thread's effective point of view on the new
  chapter and opens a fresh thread that follows the story. A thread that used a planned card in its guide marks that card
  written; the fresh thread follows no card until one is used.
- `runs.ts` is the run lifecycle every chat kind shares, on top of `generations.ts`: `startRun(db, prepare)` takes a
  kind's plan (scope, kind, resolved connection, the `ModelRequest` of `models/request.ts`, an optional trial ticket,
  `insert` for the kind's own row and `finish` for its onEnd), refuses a request over the model's context unless the
  plan says `overContext: 'allow'` (the brainstorm, the draft and the partial rewrite, whose pages show a budget
  instead), inserts the row and starts the generation in one transaction, and turns every refusal on the way into the
  user's sentence (`toUserError`). The editor check, rewrite, notes run, cast run, plan ask, character sheet, brainstorm and draft
  all start through it; a kind keeps only its prompt, its row and its reply parsing. `replyOutcome` is the one
  `ok`/`cut`/`unreadable` decision (cut: the completion tokens reached the request's `max_tokens`). `runState`
  (none, running, failed, stopped, done), `stopRun` and `discardRuns` (stop, then delete the target's generation
  rows) serve the kinds that follow one target row (character drafts, picture drafts, rewrites); `untilEnded` waits on
  a run's end through `subscribe` (Try again on a rewrite). Picture runs keep their own start
  (`startPictureGeneration` for a portrait, `startStoryPictureGeneration` for a story picture: an image request, no
  chat request, no outcome) but use `runState`, `stopRun` and `discardRuns`. A story picture's scene run is an
  ordinary chat kind (`scene`) started through `startRun`.
- `generations.ts` starts, streams and aborts runs, and stores each request exactly as sent, for `REQUEST_KEEP_DAYS` (7) days: `clearOldRequests(db, now, days)` replaces the body of every finished generation older than that with the stub `{"cleared":true,"max_tokens":n}` (max_tokens only when the body had a number, so the over-limit messages keep working; the rows stay). `tidyOnOpen(db)` runs it where `markInterrupted` runs (local and hosted runtimes) and VACUUMs when free pages exceed 2 MB (a failure is logged, never stops startup); starting a run repeats the clear at most once an hour per database. `requestView` reports `cleared`, and "what was sent" shows `requestClearedText()` instead of the messages. A run is scoped to exactly
  one of a thread, a story (a notes run, a cast run, a plan ask, or a story picture's scene and picture) or the owner's library (a
  `sheet` run writing into `character_drafts`, a `picture` run into `picture_drafts`). Kinds are `brainstorm`, `draft`,
  `check`, `rewrite`, `notes`, `sheet`, `picture`, `plan` (writes into `plan_runs`), `scene` and `story_picture` (both
  write into `story_picture_drafts`) and `cast` (writes into `cast_runs`; migration 21 allows the kind and creates `cast_runs`, `cast_suggestions` and
  `cast_snapshots`, migration 23 `cast_people`; the run is started by `castsuggest/runs.ts`, which may start several generations into one run when it reads a long story in parts). Generation ids are never reused (migration 19, `AUTOINCREMENT`; migration 21 rebuilds the table the same way), so a run that was
  discarded and ends later can never write over a newer run's row. One live story-scoped run: an ask, a notes run and a cast run
  block each other, but not a draft being written in a thread, and the `scene` and `story_picture` kinds stand outside
  the rule (they neither wait nor make anyone wait); `StoryBusyError` carries the live run's kind, and `toUserError` answers with that kind's
  sentence and page (`NOTES_BUSY_TEXT` and the notes, `PLAN_BUSY_TEXT` and the plan, or `CAST_BUSY_TEXT` "The editor is still reading for the cast. Wait for it or press Stop." and the cast, label "open the cast"). One live run per draft: a second `sheet` start on the same draft throws `DraftBusyError`,
  while different drafts and thread or story runs do not block each other. `liveRuns` lists the owner's live runs and
  links a sheet run to `/characters/new?draft=<id>` (a new character) or `/characters/<characterId>` (an expansion), a
  plan run to `/stories/<id>/plan`, a cast run to `/stories/<id>/cast`, a story picture's scene or picture to `/stories/<id>/settings`, and the other kinds
  as before.
- A chapter summary run (kind `summary`, target `summary_runs`, started by `summaries/`) is story-scoped but outside that
  rule: `liveStoryGenerationId` does not count it and `startGeneration` does not refuse it for a live notes run, cast
  run or plan ask, nor the other way round. Its page is the chapter's (`liveRuns`).

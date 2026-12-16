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
- `context.ts` is pure: `buildMessages` assembles the exact chat messages, `estimateTokens` and `budget` the meter. The
  story's title goes in as one line `Story title: <title>` right after the writer prompt (`storyTitleLine`: not when
  blank or `Untitled`), in every request kind. The
  premise goes into the system message as `## What this story is` after the writer prompt and before the cast; planned
  chapters go in as `## Planned ahead` after the notes, and only for a brainstorm or a plan ask (never a draft request
  or a rewrite).
- `threads.ts` owns thread and message rows and the request builders: `contextFor` for a draft, a brainstorm or a plan
  ask and `rewriteContextFor` for a partial rewrite return the `ModelRequest` (`models/request.ts`) with the budget, and both use `threadPov(...).effectiveId` for the cast's point of view
  and `{{char}}`; `meterFor` estimates a Generate request with the active thread's saved guide.
- `drafts.ts` holds draft versions and `acceptDraft`: Accept stores the thread's effective point of view on the new
  chapter and opens a fresh thread that follows the story. A thread that used a planned card in its guide marks that card
  written; the fresh thread follows no card until one is used.
- `generations.ts` starts, streams and aborts runs, and stores each request exactly as sent. A run is scoped to exactly
  one of a thread, a story (a notes run or a plan ask) or the owner's library (a `sheet` run writing into
  `character_drafts`). Kinds are `brainstorm`, `draft`, `check`, `rewrite`, `notes`, `sheet`, `picture` and `plan` (the
  last writes into `plan_runs`). One live story-scoped run: an ask and a notes run block each other, but not a draft
  being written in a thread. One live run per draft: a second `sheet` start on the same draft throws `DraftBusyError`,
  while different drafts and thread or story runs do not block each other. `liveRuns` lists the owner's live runs and
  links a sheet run to `/characters/new?draft=<id>` (a new character) or `/characters/<characterId>` (an expansion), a
  plan run to `/stories/<id>/plan`, and the other kinds as before.

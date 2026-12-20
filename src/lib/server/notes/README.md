# notes

Suggestions for a story's Story notes, made by the editor, which the author applies one by one (or all at once) and can undo from a small history.

- `apply.ts` is pure text work on the notes: `applyChange` gives the notes after one change or null when it cannot be applied, `applicable` answers whether it would succeed, `headings` lists the notes' headings (re-exported from `src/lib/text/headings.ts`, which the Workbench's strip also reads). It never touches the database.
- `reply.ts` reads a notes reply leniently (`parseSuggestions`): JSON from a fence or prose, or a bare array; bad suggestions are dropped; at most 60.
- `prompts.ts` holds the fixed notes instruction and request assembly (`buildNotesMessages`). The editor's own prompt, model and limits are the shared model settings (`models/settings.ts`).
- `runs.ts` owns `notes_runs` and `notes_suggestions`: `startNotesRun` starts a `notes` generation scoped to the story (not a thread) through `workbench/runs.ts` (`startRun`), `finishNotesRun` (its `onEnd`) stores the reply's suggestions; the cut/unreadable decision is `replyOutcome`.
- `actions.ts` is what the facade (`data.notes`) calls: `state` loads the whole `NotesState` of `/stories/<id>/notes`, the rest check ownership before handing on. `suggest` and `distill` start a run; `apply`, `skip`, `applyAll` and `restore` change the notes.

## Invariants

- Notes are free text: an apply changes only the lines the suggestion names. Every other byte is kept, line endings included.
- Nothing reaches `stories.notes` without an explicit Apply, Apply all or Restore by the author. A run never changes the notes; it only proposes.
- Only a run with a readable reply ends `ok`. An unreadable reply records `cut` when it used the whole output limit, else `unreadable`; an error or abort records nothing. In all three cases the older set of suggestions is left untouched and still pending.
- A story has at most one live story-scoped generation (a notes run, a cast run or a plan ask). A start while one is live is refused with the live run's sentence and a link to its page: `NOTES_BUSY_TEXT` ("The editor is still reading for the notes. Wait for it or press Stop.", open the notes) while a notes run is live, `PLAN_BUSY_TEXT` ("The co-author is still looking ahead for the plan. Wait for it or press Stop.", open the plan) while an ask is, `CAST_BUSY_TEXT` ("The editor is still reading for the cast. Wait for it or press Stop.", open the cast) while a cast run is. Thread work (writing, checking, rewriting) is not blocked by it and does not block it.
- A request over the editor model's context is refused with the shared over-long sentence (`models/request.ts`) before the undecided suggestions are asked about. Starting a run while suggestions are undecided is refused (409, extra `code: 'pending'` and `count`) unless `replace` is true. When the new run ends readable, every pending suggestion of the story's earlier runs is marked `skipped`, so only one set is ever undecided.
- Suggestions are only applied while their run is the story's newest run with outcome `ok`; otherwise the apply is refused with "These suggestions were replaced by a newer run; reload the page". A suggestion changes state once: applied or skipped suggestions cannot be applied or skipped again.
- The first apply of a run snapshots the notes as they were (`reason 'suggestions'`) and stores the id on the run; later applies of the same run reuse it. `notes_after` holds the notes after the latest apply, so `restore.changedSince` can say whether the notes were edited by hand since.
- `applyAll` applies pending suggestions in seq order, each against the notes the previous left, in one transaction and with one snapshot. One whose line is gone stays pending; the counts say how many were applied and how many are left.
- `restore` snapshots the current notes (`reason 'restore'`) and then sets the notes back to the chosen snapshot, so a restore can itself be undone. Suggestion states do not change.
- A replace or remove acts on the first matching line inside the named section when that section is found, else the first matching line in the whole notes; never on both occurrences.
- An add under a missing section is appended at the end as a new section in the style of the notes' last heading (`## Name` when there is none); in empty notes it makes `## Name` and a `- ` line. An add with no section is appended at the end.
- Every action in `actions.ts` resolves a suggestion or snapshot to its story and answers 404 unless `stories.get(db, ownerId, storyId)` finds it. Ownership is checked before the state rules, so nothing of another owner's is changed.

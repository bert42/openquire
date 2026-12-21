# summaries

What the writer gets in place of an older chapter: a short summary per chapter, written by the editor and correctable
by the author. Which chapters go as summaries is decided in `workbench/window.ts`; this module only writes and keeps
the summaries.

- `prompts.ts` holds the fixed summary instruction (`SUMMARY_INSTRUCTION`, not editable) and `buildSummaryMessages`:
  the editor prompt and the instruction as the system message, the cast's names and the one chapter as the user message.
- `runs.ts` starts and ends a run. `startSummary` goes through `workbench/runs.ts` (`startRun`) with the story as its
  scope and the generation kind `summary`, writing into a `summary_runs` row (migration 25) that remembers the
  fingerprint (`fingerprint`: SHA-256 of the chapter text) of what was sent. `finishSummary` (its `onEnd`) stores a
  finished, non-blank reply as `chapters.summary` with that fingerprint in `chapters.summary_of`.
- `actions.ts` is what the facade (`data.summaries`) calls, each owner-checked first (404): `standing` (the Older
  chapters card and the Workspace line), `forChapter` (the chapter page's Summary box), `setOptions`, `write`,
  `catchUp`, `stop`, `save`; and `afterAccept`, which the facade calls after a chapter is accepted.

## Invariants

- Nothing here decides what a request holds. A chapter without a summary goes to the writer in full (`window.ts`), so a
  failed, stopped or never-started summary can never drop a chapter from a request.
- A summary run is story-scoped but is no notes run, cast run or plan ask: `liveStoryGenerationId` does not count it,
  and starting one is not refused by a live one of those. The only busy rule is per chapter: one live summary run for a
  chapter ("A summary of this chapter is already being written."). It still counts towards a hosted account's runs.
- Accepting never waits for a summary and never fails because of one: `afterAccept` swallows every refusal (editor not
  set up, the chapter over the editor's context, the run limit, the free trial) and starts nothing when the story's
  switch is off.
- A stored summary changes neither `chapters.updated_at` nor the chapter's revisions.
- Only a run that ended `done` with text stores anything. An error, an abort or an empty reply leaves the chapter as it
  was.
- A catch-up is a chain: a run started with `chain = 1` that stored a summary starts the story's next chapter without
  one (story order, every live chapter, the window's included). It ends at the first run that stores nothing, at a
  refused start, at Stop, or when no chapter lacks a summary. A restart of the server ends it too; the button starts it
  again where it stopped.
- A summary is out of date (`stale`) when the chapter text's fingerprint differs from `summary_of`. It is still sent.
  A hand edit (`save`) takes the current text's fingerprint, so it counts as fresh; a blank text removes the summary.
- The summary instruction asks for 150 to 250 words; a hand edit may be up to 4000 characters.
- A summary never runs on the free trial: `standing.available` says `trial` (hosted, the editor has no connection of
  its own) or `no-editor`, and the pages disable their buttons with the matching sentence.

# builder

The writer drafts a whole character sheet from a couple of sentences, or expands a character that already exists, as a
proposal the author accepts.

- `reply.ts` reads a sheet reply leniently (`parseSheet`): the JSON may sit in a fence or among prose, and a bare array, no object or an empty object is not a sheet. Missing text fields come back empty; `tags` may be an array or one comma-separated string, trimmed, blanks and tags over 30 characters dropped, duplicates dropped ignoring case, at most 12 (extras dropped, never refused). It reuses `rawObject` from `review/reply.ts`.
- `prompts.ts` holds the fixed `BUILDER_INSTRUCTION` (one JSON object with exactly `name`, `tags`, `personality`, `looks`, `voice`; 3-6 lower-case tags; 80-150 word third-person personality; 30-60 word looks of the person only; 30-60 word voice with sample lines; keep the author's facts; give an age; no romantic or sexual trait to anyone under 18) and the two message builders: `sheetMessages(description)` and `expandMessages(current, note)`. An expansion asks for the whole sheet, keeps the name and changes only what the note asks for or what is empty. The writer's own prompt is never sent.
- `drafts.ts` owns `character_drafts` and the sheet runs: `startSheet`, `startExpansion`, `draft`, `openDrafts`, `createFromDraft`, `expansion`, `applyExpansion`, `discardDraft`, `stopDraft`, and the run's `finishDraft`. Runs start through `workbench/runs.ts` (`startRun`, so every refusal comes out as a `UserError`), and status, stop and discard use its `runState`, `stopRun` and `discardRuns`.

## The draft life cycle

- A **new-character draft** has `character_id` NULL and holds the author's description. It is listed on the Characters page by `openDrafts`, newest first.
- An **expansion draft** has `character_id` set and holds the note. One open expansion per character: `startExpansion` aborts any live run of the old one, deletes its sheet generations and the draft, then inserts a new one. It is not listed by `openDrafts`; it shows on the character's sheet.
- Each run is an ordinary `generations` row with `kind 'sheet'`, the owner's library as its scope (`owner_id`), and the draft id as its target. The model's reply and reasoning stream into the draft's `reply` and `reasoning`.
- When a run ends `done`, `finishDraft` parses the reply: a readable sheet records `outcome 'ok'` and `proposal_json`, an unreadable one records `'unreadable'` with no proposal (also when the reply used the whole output limit: `character_drafts.outcome` allows only `'ok'` and `'unreadable'`, and the pages have no cut sentence for a draft, so a builder run never records `'cut'`). An error or abort records nothing.
- Status is derived, never stored: a live generation is `running`; the newest generation's `error` or `aborted` gives `failed` or `stopped`; otherwise `outcome 'ok'`/`'unreadable'` gives `ready`/`unreadable`; a draft with no generation is `empty`.
- **Create** (`createFromDraft`) writes the sheet as the author edited it to a new character in one transaction (all five fields), then deletes the draft. A blank name is a 400 and a name another character has is a 409; in both cases the draft, with the author's edits, stays for another try.
- **Apply** (`applyExpansion`) writes only the chosen fields that are still proposals, then deletes the draft. The comparison uses the character's text as it is now: a field whose proposal equals it (or whose proposal is empty) is not a proposal. Tags compare as normalised sets ignoring case; the name is never proposed or written.
- **Discard** (`discardDraft`) aborts a live run, deletes the draft's sheet generations and the draft. **Stop** (`stopDraft`) aborts the live run only, keeping the draft and its description for Draft again. Every call is owner-checked and answers 404 for another owner's draft or character.
- Deleting a character deletes her expansion draft by foreign key.

## The busy rule

One live run per draft. A second `startSheet` on a draft whose sheet run is pending or streaming is refused (`DraftBusyError`, answered as "The writer is still drafting this character. Wait for it or press Stop."); because the description update and the start share one transaction, the draft is left untouched. Drafts do not block each other, a thread's work or a story's notes run.

## Request and storage

The run uses the writer's **global** connection and model (`resolveGlobalModel`) with its temperature, token limit and reasoning setting (`models/request.ts`); with no global connection or model it is refused (`NotConfiguredError`, answered with the writer settings link). A request over the global writer settings' context length is refused with the writer's over-long sentence (`refuseOverContext`) before anything is stored. Each draft stores its owner, optional character, description, reply, reasoning, model, usage, outcome, proposal and creation time. Tests never touch the real database.

The facade group `data.builder` mirrors these functions with `ownerId` first and no `db` or `env`.

The pages: `/characters/new` follows a new-character draft (with `?draft=<id>`), lists five editable fields and posts **Create character**; the Characters page lists `openDrafts` beside the New character card. A character's sheet shows `expansion`'s fields beside the current text, each **Use** or **Keep mine**, and posts only the chosen ones to `applyExpansion`. Both pages attach to a live run's stream and reload when it ends.

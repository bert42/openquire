# plan

A story's plan: its premise, an outline of planned chapters, and asks that bring directions from the writer.

- `outline.ts` owns `plan_chapters`. A card has a position, a title, beats as lines of text, and the written
  chapter it became (`chapter_id`, null while planned). `beatsOf` is the one place a beats box is read into lines (a
  leading `- ` or `• ` is dropped). `planned` is every card that is not written yet, or whose written chapter is in the
  trash, so trashing a chapter puts its card back and restoring it takes the card away again. `move` swaps a card only
  with the neighbouring planned card (so written rows never move it); `remove` deletes it and renumbers the story's
  cards densely; `markWritten` sets the chapter only while the card is planned, so a later Accept never marks a card
  twice.
- `actions.ts` is the owner-checked API the facade (`data.plan`) wraps. `state` returns the page's data: the story's
  premise and lean, the written chapters (each with the card that led to it, when any) and the planned cards numbered on
  from the written ones. The other functions add, save (`title` or `beats`, as typed), move and delete a card; another
  owner's story or card is a 404.
- The page is `/stories/<id>/plan`: the premise autosaves through the story autosave; each card's title and beats
  autosave through `/api/plan-chapters/<id>/autosave`; move and delete are form actions. The empty outline says
  "Nothing planned yet. Ask for directions below, or add a chapter by hand."

## Asking for directions

- `prompts.ts` holds the fixed plan instruction (the reply shape cannot be broken by settings) and `planRequest`,
  which names next chapters or an ending, the count, and the author's lean. `reply.ts` reads the JSON leniently
  (`rawObject`: a fence or prose around it is fine) and cuts it to four directions, eight chapters and eight beats each,
  a 120-character title, a 600-character pitch and a 300-character beat; a chapter with neither title nor beat is
  dropped, and so is a direction with no such chapter. No direction readable means `unreadable` (or `cut` when the
  model used its whole output limit).
- `runs.ts` saves the lean on the story, builds the writer request through `contextFor` (premise, cast, notes, written
  chapters and `## Planned ahead`), inserts a `plan_runs` row and starts a story-scoped writer generation into it. It starts through `workbench/runs.ts` (`startRun`), so a request over the writer model's context is refused
  with the shared over-long sentence. One story-scoped run at a time: an ask is refused while a notes run, a cast run or
  another ask is live, and a notes or cast run while an ask is live; the refusal names the live run (`PLAN_BUSY_TEXT`
  "The co-author is still looking ahead for the plan. Wait for it or press Stop." with a link to the plan,
  `NOTES_BUSY_TEXT` with a link to the notes, or `CAST_BUSY_TEXT` with a link to the cast). The reader puts miscounted brackets right (`balanced` in `reply.ts`: a real writer model closed its nested JSON two
  brackets short), and the page's state reads again any run stored as unreadable (`rereadUnreadable`), so a reply already
  paid for is not lost to a reader fix. `finishAsk` stores the directions as `plan_directions` rows when the run is readable; earlier directions
  stay. `askState`/`askRuns` give the page its live run, its failure sentence and the directions grouped by ask; `take`
  appends each chapter of a direction to the outline through `outline.add` and deletes it; `dismiss` and `dismissRun`
  remove one or a whole ask's directions. `addBeat` appends one beat of a direction to a planned card's stored beats (`appendBeat`: a new last line, with the `- ` or `• ` prefix of the last non-blank line), or with target `'new'` makes a card at the end titled with the direction chapter; `addDirectionChapter` adds a whole chapter as a card. Each runs in one transaction and returns `{ cardId, number }` (the number the page shows), refusing with 404 for a gone direction or index and 409 for a target that is not planned. **The request:** a plan ask sends the written chapters inside its one user message ("## The story so far", then the fixed instruction, the ask and a closing reminder), never as the model's own earlier replies: after a long run of chapters as assistant turns the writer answers with the next chapter instead of JSON. **Prose replies:** when the newest ask is unreadable and its reply is long text with no directions object (`proseReply`), the page says so and **Use as draft** keeps it as the next draft of the active thread (`useReplyAsDraft`). **Used marks:** `plan_directions.used_json` is a list of `{ c, b, card?, made?, thread? }` (`b` null: the whole chapter; `card`: the planned card it went to; `made`: the add created that card), no duplicates; unreadable JSON counts as none. A marked beat or chapter is refused a second add (409). **On the page** an add or a removal changes a card's stored beats under its autosaving box, so the Plan page makes the card read-only (the target card for an add, every planned card for a removal), saves what is typed, posts, and lifts the lock once the page has been re-read: the box never holds typing newer than the change, whose next save would write it away. `askRuns` shows each chapter and beat as `used` (a beat is used by its own mark or its chapter's) and a beat as `added` when the mark is its own. **Undo:** `removeBeat` takes the beat's line out of the card it went to (`dropBeat`: the last line that reads as the beat; a mark with no card looks through the planned cards), deletes a card that add made when it is left empty with its title unchanged, and clears the mark; `removeDirectionChapter` deletes the card a whole-chapter add made while its title and beats are unchanged, and clears the mark. A line or card edited since is left alone. `take` ignores the marks. Every wrapper is owner-checked. **Use in guide** calls `draftFromPlanCard` on the story's active thread: it adds the
card's title and beats to the guide and sets the thread's `plan_chapter_id`; Accept then marks that card written through
`outline.markWritten`; the fresh thread follows no card until the author uses one (nothing guesses). The Workspace reads
`WorkbenchState.plan` (the first planned chapter, and the card its thread used) for the line above the Guide. A stopped
ask is not a failure. A rework cannot take a card, and accepting one
does not put a written card back.

**Beats into the guide.** A beat can also go straight into a thread's guide: its mark is `{ c, b, thread }` (no `card`). `addBeatToGuide` appends the beat as a new last line (`appendBeat` on the posted guide, else the saved one), saves it on the thread and marks the beat, in one transaction; `addChapterToGuide` does it for every unmarked beat of a chapter (the chapter's title first when the guide is blank), each with its own `thread` mark and never a whole-chapter mark, and refuses 409 when none is left; `removeBeatFromGuide` takes the last line that reads as the beat out (an edited line stays) and clears the mark either way. A beat with any mark is refused 409 (`That beat is already in a guide.` when the mark has a `thread`), and the Plan page's `addBeat` refuses it the same way. Only the thread that took a beat may take it back: another (an accepted thread's successor) gets 409 `That beat belongs to an earlier chapter.`, and the Plan page's `removeBeat` treats a `thread` mark as not there (404) so no card is touched. A rework thread and an accepted one are refused as `draftFromPlanCard` refuses them. `askRuns` shows such a beat as `used`, not `added`, with `guideThread` set. The owner-checked wrappers `guideAddBeat`, `guideAddChapter` and `guideRemoveBeat` (404 for another owner's story or a direction of another story) write into the story's active thread; `ideas` gives the ask bar and the asks of kind `next` (`IdeasState`), null for another owner's story.

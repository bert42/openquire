# storymap

What the Map page draws: the facts the editor reads out of each chapter (tension, mood, place, key event, who was there)
and the named stretches (themes) it proposes over them. The parsing and the drawing's layout are pure functions in
`#lib/text/story-map` and `#lib/text/story-map-layout`; this module only runs the editor and stores what it wrote.

- `prompts.ts` holds the two fixed instructions (`MAP_INSTRUCTION` for one chapter's facts and `THEMES_INSTRUCTION`
  for the themes; neither is editable). `buildMapMessages` puts the editor prompt and the chapter instruction in the
  system message, then the cast's names, the names found in earlier chapters (at most 40, cast names left out) and the
  one chapter in the user message. `buildThemesMessages` sends one line per chapter that has facts: `Chapter 3: <title>
  (<place>). <event>`.
- `runs.ts` starts and ends a run through `workbench/runs.ts` (`startRun`) with the story as its scope and the
  generation kind `map`, writing into a `map_runs` row (migration 27). `chapter_id` null marks a themes run; `body_of`
  is then the themes fingerprint. A chapter run remembers the fingerprint (`fingerprint`: SHA-256 of the chapter text)
  of what was sent; a themes run remembers `themesFingerprint` of the live chapters that have facts, as `id:map_of`
  joined by `|`, in story order. `finishMap` (its `onEnd`) stores a finished chapter reply's parsed facts as
  `chapters.map_facts` with that fingerprint in `chapters.map_of`, or writes the themes mapped to chapter ids into
  `stories.map_themes` with `map_themes_of`, and then starts the next run of the chain.
- `actions.ts` is what the facade (`data.storymap`) calls, each owner-checked first (404): `view` (the Map page's
  standing, chapters, themes as current chapter numbers and always-present cast), `draw` (calls `startNext`) and
  `stop`. `availability` is the summaries module's check, exported and reused.

## Invariants

- Nothing starts a model call by itself: only the page's `draw` action (its Draw the map / Update the map button) does.
- A chain reads the live chapters that have text and are new or changed, oldest first, one run at a time, then asks for
  the themes when at least four live chapters have facts and the stored themes were made from a different set. A
  chapter whose text changed after it was read still draws from its old facts (`stale`), is counted in the standing's
  `pending` and is read again by the next `draw`. Empty chapters are skipped.
- A map run is story-scoped but is no notes run, cast run, plan ask or summary run: it neither waits for one nor makes
  one wait. The only busy rule is one map run per story at a time ("The map is already being drawn. Wait for it or
  press Stop."). It still counts towards a hosted account's runs, and it is not available on the free trial.
- Only a run that ended `done` stores anything. A chapter reply with no readable JSON object or no usable tension
  stores nothing, leaves `stored = 0`, ends the chain and is reported as failed. An error, an abort or a Stop leaves
  what is already stored. An unreadable themes reply is kept as an empty list so the run is not repeated forever.
- Storing facts or themes changes neither `chapters.updated_at` nor the chapter's revisions.
- Themes are stored as chapter ids, so reordering does not shift them. A theme is drawn only when both its chapters
  are live and still in one unbroken run of the current story order; its chapter numbers are the current ones.
- A story's newest map run that is an error, or ended `done` without storing, is what the page reports as `failed`
  (naming the chapter, or the themes). A stopped run or an older failure is not shown.
- The `always` list is the cast members whose names appear (ignoring case) in the people of every chapter that has
  facts; chapters without facts are left out of that check.

## The Circle

After the chapters and the themes the chain makes one more story-level run (`map_runs.part = 'people'`, migration 28):
`circleInput` works out the centre (`circlePeople`: the cast member named in the most chapters, else the person named
most) and up to 24 others; `buildPeopleMessages` sends each chapter as told (its summary, else its key event), the
centre and the people with their chapters under the fixed `PEOPLE_INSTRUCTION`; `parseBonds` keeps a bond (1 to 5), a
side and a few words per listed name. The result is stored on the story (`map_people`, with `map_people_of`: the
fingerprint of the facts and the centre), an empty list included; a reply with no list stores nothing and shows as
"The model's answer for the circle could not be read. Try again.". The view always draws the people from the facts as
they are now and joins the stored judgement by name, so a person the editor has not judged yet is still drawn
(`bond: null`). A themes run now continues the chain, so the Circle follows it.

## One person, one name

The stored facts keep the names as the editor gave them. `mergeNames` (`#lib/text/story-map`) folds variants together
whenever they are read for drawing (`view`) or for the Circle (`circleInput`): the cast's spelling for another case, a
short name into the only longer name it is the first or last words of, and a title before a surname into the only name
with that surname. Ambiguous names are left alone.

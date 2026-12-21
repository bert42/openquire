# pictures

A separate connection and model make a character's portrait and a story's picture, each with its own editable style. A
picture is generated as a candidate the author keeps or discards; the character's (or story's) picture changes only on
Keep.

- `settings.ts` owns the single row of `picture_settings`: the connection, the model, one of three sizes
  (`1024x1024` by default, `1024x1536`, `1536x1024`; for portraits only), the portrait style and the scene style for
  story pictures (`sceneStyle`, column `scene_style` from migration 19). `pictureSettings.get` creates the row with
  `DEFAULT_PICTURE_STYLE` and `DEFAULT_SCENE_STYLE` on first read, and gives a row from before migration 19 (blank scene
  style) the default scene style; `save` changes only the fields given and refuses a bad size, a connection that does
  not exist, or a blank style or scene style (400, with the field named: `style`, `sceneStyle`). A deleted connection
  leaves the row with no connection. `STORY_PICTURE_SIZE` (`1536x1024`) is what a story picture is always asked for.
- `resolvePictureModel` needs both a connection and a model and throws `PicturesNotConfiguredError` otherwise; the
  error maps to a 400 whose link goes to Settings → Pictures. Nothing is sent to a picture service to test it.
- `picture_drafts` (migration 14) holds at most one candidate per character (`UNIQUE character_id`, deleted with the
  character): the prompt sent, and the bytes and type once the model has answered.

A story's kept picture is separate from the portrait's tables: `story_pictures`
(migration 18; story id as key, deleted with the story) holds one picture per story with its type, bytes, version and
position (0 top to 100 bottom, 50 by default). `stories/picture.ts` (`storyPicture`) sets it with the same rules as a
character's picture (type from the bytes, 5 MB, the hosted picture limit and room, a version from the shared
`media/version.ts` clock that never repeats) and refuses a position that is not an integer from 0 to 100. It is
reached through `data.stories` (`picture`, `pictureInfo`, `setPicture`, `setPicturePosition`, `removePicture`) and
served at `/stories/<id>/picture` (and `/position` for the slider); every call answers 404 for another owner's story.

The picture settings are global; there is no per-story override. The facade group `data.pictures` exposes
`settings()`, `defaultStyle()`, `defaultSceneStyle()` and `saveSettings(form)` (form fields `connection_id`, `model`,
`model_custom`, `size`, `style`, `sceneStyle`); the tab at `/settings/pictures` is the only writer.

The style is added after the character's Looks for every picture. Looks and the style are never changed by generating
one.

## The candidate life cycle

- One candidate per character (`picture_drafts.character_id` is unique). `state` derives its status from the newest
  `picture` run: pending or streaming is `running`, an error is `failed`, an abort is `stopped`, a done run is `ready`;
  a draft with no run is `empty`. It also says whether pictures are `configured` (a connection that still exists and a
  model), so the sheet can disable the button and link to Settings → Pictures.
- `startPictureRun` replaces whatever came before: it aborts a live run, deletes the old draft and its runs, inserts a
  fresh draft and starts a picture generation owned by the library. Without a prompt the draft's prompt is
  `promptFor(looks, style)` (the trimmed Looks, a blank line, the style) and a blank Looks is a 400 with the field
  `looks`. With a prompt (the author edited it in the window, for this one picture) it is sent as typed after trimming;
  blank or over 4000 characters is a 400. No settings is `PicturesNotConfiguredError`. `state` carries `hasLooks` and
  that default `prompt` for the window.
- The run is an ordinary `generations` row with kind `picture`, the owner's library as its scope, the draft as its
  target, and the exact image request as `request_json`. Its bytes are written to the draft only on success, and only
  when the draft still exists: a draft that went with its deleted character leaves the bytes dropped, with no crash and
  no activity entry.
- Keep is done by the browser (`PictureMaker.svelte`): it fetches the candidate, first adds it to the character's
  gallery (`addToGallery`: a 1536 px view picture and a 320 px thumb, WebP), then shrinks it with `shrinkImage` exactly
  as an upload is shrunk (`shrinkImage`, 768 px by default, WebP) and posts it to the ordinary picture route with
  `gallery_id` so the saved portrait is marked in the gallery (so the 5 MB, PNG/JPEG/WebP and gallery-limit rules hold
  and cards stay light), then discards the candidate. When the gallery refuses the picture (its limit, a full account)
  the portrait is still saved without `gallery_id` and the refusal sentence is shown beside it; when the portrait post
  fails after a gallery add, the gallery picture stays and the error shows as before. A portrait failure leaves the
  candidate and the saved picture as they were. There is no server-side keep. `discard` aborts a live run and deletes the draft and its runs;
  `stop` aborts the run only, leaving the prompt for another try. Status, stop and discard go through `workbench/runs.ts`
  (`runState`, `stopRun`, `discardRuns`); the start stays `startPictureGeneration`, since a picture sends an image
  request and has no reply to read. Every call is owner-checked and answers 404 for
  another owner's character or draft.

## The story picture

A story picture is made from the story itself, in two runs: the co-author writes a scene, then the pictures connection
paints it. There is no server-side keep: as for a portrait, the browser fetches the candidate, shrinks it, posts it to
`/stories/<id>/picture` and then discards the candidate.

- `scene.ts` (pure) builds the scene request: `buildSceneMessages` gives one system message (the story's writer prompt
  and the cast, names filled as in a notes run) and one user message (the story notes, the premise, the last
  `CHAPTER_TAIL_WORDS` (1,500) words of the newest chapter outside the trash that has text, the picked angle, then the
  fixed `SCENE_INSTRUCTION`: one paragraph of about 120 words, a wide scene, no people, no faces, no text, the interest in
  a horizontal band). Blank parts are left out. Each request gets one of `SCENE_ANGLES` at random, so two tries differ;
  the temperature is the writer's own. `scenePrompt(scene, style)` is the picture's prompt: the scene, a blank line,
  the scene style.
- `story_picture_drafts` (migration 19) holds at most one candidate per story (`UNIQUE story_id`, deleted with the
  story; ids never reused, `AUTOINCREMENT`): the angle, the scene run's reply, reasoning, model and usage, the picture's
  prompt once it starts, an error the runs cannot carry (a blank scene, a picture that could not start), and the bytes
  and type once painted. No status is stored.
- `story.ts` (facade group `data.storyPictures`, every call 404 for another owner's story or candidate):
  - `state` says whether pictures are `configured`, whether the story is on the free `trial` (a hosted account where
    neither the story's writer settings nor the global ones name a connection: then the card shows "Not available on
    the free trial. Add your own API key to make a story picture." and `start` refuses with it, linking to Settings →
    Connections; the sentence and link ride in the state as `trialRefusal`, so the card and `start` say the same), whether
    it `hasSource` (notes, a premise or a chapter with text; asked of the database, no chapter body is read, and the card
    disables Make a picture and says the "nothing to read" sentence when it is false), the kept picture's version and
    position, and the candidate. The candidate's status comes from its newest run of either kind: the scene running is
    `writing`, the picture running is `painting`, an error is `failed` (the run's sentence), an abort is `stopped`, a
    done picture is `ready`. A scene done with nothing after it is `failed` with the stored error ("The co-author gave no
    scene. Try again." for a blank reply), else "The picture was interrupted. Try again." (the server stopped between
    the two). `generationId` is that newest run, the one Stop acts on.
  - `start` refuses on the trial, then with nothing to read ("Write some notes or a chapter first, so there is a story
    to picture.", 400), then without pictures set up (`PicturesNotConfiguredError`), all before any request; it then
    starts the scene through `startRun` (kind `scene`, the story's effective writer via `resolveModel`, a request over
    the writer's context refused with the shared sentence). Only once the run can start is the old candidate replaced:
    a live run of either kind stopped, its runs and row deleted. `finishScene` (the scene run's onEnd) starts the
    picture (`startStoryPictureGeneration`, kind `story_picture`) at `STORY_PICTURE_SIZE` whatever the size setting.
  - `stop` stops whichever run is live and keeps the candidate; `discard` stops it and deletes the runs and the
    candidate; `candidate` gives the painted bytes (served at `/stories/<id>/picture/draft`, `private, no-store`, 404
    when there are none).
- Both runs are story-scoped generations, so the activity indicator (linking to `/stories/<id>/settings`), "what was
  sent", Stop and the hosted run limit apply, and they go with a deleted story. They stand outside the story's
  one-live-run rule (a notes run or a plan ask neither waits for them nor blocks them) and outside the card's "worked
  on" time (`stories.cards` leaves the two kinds out), so making a picture never moves a story up the Stories page.
- The raw candidate is not held to the hosted picture limit (a 1536x1024 PNG is often larger): only to the 20 MB
  download ceiling and the account's room. The kept picture, after the browser's shrink, meets the limit.

### The story picture in the browser

- `components/stories/StoryPictureMaker.svelte` is the Story picture card, the first card of `/stories/<id>/settings`
  (its load reads `data.storyPictures.state` and the story's Stories-page card; the actions `makePicture`,
  `stopPicture` and `discardPicture` call `start`, `stop` and `discard`, a refusal is scoped `picture`). It follows the
  newest run with `createFollower`, as the character's maker does, so leaving the page and coming back finds the run
  still followed. `data-story-picture-status` is `none|writing|painting|ready|failed|stopped`.
- The kept picture shows with **Remove** (the confirm dialog) and a preview of the Stories card; its **Position** slider
  saves when let go (`POST /stories/<id>/picture/position`). A candidate shows its scene ("What the co-author pictured"),
  the same preview and a slider that is sent with **Keep**. The preview is `StoryCard` with its `preview` prop (a box, not
  a link), so it is the card as the Stories page draws it. **Keep** shrinks with `shrinkImage(blob, 1600)` (WebP).
- The trial line, the disabled button with the link to Settings → Pictures, and the "nothing to read" sentence come from
  `state` and `start` as described above. Settings → Pictures edits the scene style beside the portrait style
  (`sceneStyle`, with Reset to default).

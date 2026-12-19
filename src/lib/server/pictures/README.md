# pictures

A separate connection and model make a character's portrait, with one editable style. A picture is generated as a
candidate the author keeps or discards; the character's picture changes only on Keep.

- `settings.ts` owns the single row of `picture_settings`: the connection, the model, one of three sizes
  (`1024x1024` by default, `1024x1536`, `1536x1024`) and the style. `pictureSettings.get` creates the row with
  `DEFAULT_PICTURE_STYLE` on first read; `save` changes only the fields given and refuses a bad size, a connection that
  does not exist, or a blank style (400, with the field named). A deleted connection leaves the row with no connection.
- `resolvePictureModel` needs both a connection and a model and throws `PicturesNotConfiguredError` otherwise; the
  error maps to a 400 whose link goes to Settings → Pictures. Nothing is sent to a picture service to test it.
- `picture_drafts` (migration 14) holds at most one candidate per character (`UNIQUE character_id`, deleted with the
  character): the prompt sent, and the bytes and type once the model has answered.

A story's kept picture is separate from all of this (the candidate and its maker come later): `story_pictures`
(migration 18; story id as key, deleted with the story) holds one picture per story with its type, bytes, version and
position (0 top to 100 bottom, 50 by default). `stories/picture.ts` (`storyPicture`) sets it with the same rules as a
character's picture (type from the bytes, 5 MB, the hosted picture limit and room, a version from the shared
`media/version.ts` clock that never repeats) and refuses a position that is not an integer from 0 to 100. It is
reached through `data.stories` (`picture`, `pictureInfo`, `setPicture`, `setPicturePosition`, `removePicture`) and
served at `/stories/<id>/picture` (and `/position` for the slider); every call answers 404 for another owner's story.

The picture settings are global; there is no per-story override. The facade group `data.pictures` exposes
`settings()`, `defaultStyle()` and `saveSettings(form)`; the tab at `/settings/pictures` is the only writer.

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
- Keep is done by the browser (`PictureMaker.svelte`): it fetches the candidate, shrinks it with `shrinkImage` exactly
  as an upload is shrunk (768 px, WebP), posts it to the ordinary picture route (so the 5 MB and PNG/JPEG/WebP rules
  hold and cards stay light), then discards the candidate. A failure at any point leaves the candidate and the saved
  picture as they were. There is no server-side keep. `discard` aborts a live run and deletes the draft and its runs;
  `stop` aborts the run only, leaving the prompt for another try. Status, stop and discard go through `workbench/runs.ts`
  (`runState`, `stopRun`, `discardRuns`); the start stays `startPictureGeneration`, since a picture sends an image
  request and has no reply to read. Every call is owner-checked and answers 404 for
  another owner's character or draft.

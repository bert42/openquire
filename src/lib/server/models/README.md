# models

The model settings shared by the two roles that call a model: the editor and the writer.

- `settings.ts` owns `model_settings`. `modelSettings(role)` gives one role's access: the global row (`story_id` NULL, created on first read with that role's defaults) and a story's own row, which `setOverride` copies from the global one. `editorSettings` keeps the editor's old behaviour; `writerSettings` starts a fresh global row with the default writer prompt, temperature 0.8 and 24000 tokens.
- `resolveModel(role, db, storyId, env)` picks the effective row and a `Conn`, and throws `NotConfiguredError(role, storyId, overridden)` when it has no connection or no model. `errors.toUserError` turns that into the role's sentence and the right page: the story's own writer/editor page when it overrides, else Settings › Writer/Editor. An optional `purpose` (`'brainstorm'`, `'chapter'`, `'other'`) matters only with a hosted trial policy: see the Trial section of `hosted/README.md`.

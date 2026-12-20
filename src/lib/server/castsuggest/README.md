# castsuggest

Suggestions for a cast member's four texts, made by the editor from the story's chapters, which the author applies one by one (or all at once) and can undo from a small history per character. This slice holds the tables and the pure text work; runs and actions are built on it.

- `apply.ts` is pure text work on one text: `applyChange(text, change, fill?)` gives the text after one change or null when it cannot be applied, `applicable` answers whether it would succeed. `CastField` is `personality | looks | voice | story` (`story` is `story_characters.layer`); name, tags and picture are never proposed or written. It never touches the database.
- `reply.ts` reads a cast reply leniently (`parseCastSuggestions`): JSON from a fence or prose, or a bare array; null when no list reads; bad suggestions are dropped; at most 60. `nameKey` folds case and whitespace so a reply's `character` can be matched to a cast member.
- `prompts.ts` holds the fixed cast instruction (`CAST_INSTRUCTION`) and request assembly (`buildCastMessages`). The editor's own prompt, model and limits are the shared model settings.
- Tables (migration 21, `db.ts`): `cast_runs` (one per ask; `read_to` is the highest chapter number it read; `outcome` ok, unreadable or cut), `cast_suggestions` (per character and field, `state` pending, skipped or applied; `snapshot_id` is her texts before the run's first apply to her) and `cast_snapshots` (a character's four texts in one story, `reason` suggestions or restore). `generations.kind` also allows `cast`.

## Invariants

- Nothing reaches a character's text without an explicit Apply, Apply all or Restore by the author. A run only proposes.
- Matching: the quoted passage is trimmed, then its first exact occurrence in the raw text is used. Failing that, and only when a `fill` is given (names filled the way the cast was shown to the editor), the first occurrence in the filled text that starts and ends on a token boundary is used; a token is one whole placeholder (`{{char}}`, `{{user}}`, `<bot>`, `<user>`, any case, as `fillNames` reads them) or one plain character. The match is mapped back to the raw text, so a placeholder outside the passage is kept untouched, and one inside a replaced or removed passage goes with it. A quote that starts or ends inside a filled name cannot be mapped: null, never a changed field. The `fill` must work on a string piece by piece (as `fillNames` does) and must not trim.
- A replace or remove whose passage is gone, a replace to a blank or identical text, and an add of a blank text cannot be applied (null).
- An add appends the trimmed text: alone to a blank text, after a newline when the text has more than one line or its last line is a list item (`- `), else after one space; no separator is doubled. A remove closes the gap: no doubled space, no stranded space at a line's end, no empty line or bare list marker left behind. Every other byte is kept, line endings included.
- A change changes one text of one character; the same character in two stories shares her library texts, so an apply always works on the text as it is now.

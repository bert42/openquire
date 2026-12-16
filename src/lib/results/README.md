# src/lib/results

What a form action answers, shared by the server and the browser so both sides name the same types. It has no
runtime dependencies; the server answers through `#lib/server/respond`, the browser reads the answer through
`#lib/client/results.svelte`.

`scopes.ts`:

- `Refusal<S>`: the one shape a refused action has on the wire: `{ error, field?, link?, code?, count?, scope }`.
  `RefusalView` is the part a block shows (`error`, `link`); `RefusalCode` the codes a page acts on
  (`'chapter-changed'`, `'pending'`; `UserError` takes its code from here).
- `Notice` / `Noticed`: a successful answer that shows a toast carries it under the one key `notice`
  (`{ message, category }`). There is no other key for a success message.
- The scopes: each page declares the places on it that show a refusal once, as a union type (`ReviewScope`,
  `NotesScope`, `WorkbenchScope`, `PlanScope`, `ChapterScope`, `CastScope`, `ImportScope`, `TrashScope`,
  `NewCharacterScope`, `CharacterScope`, `SettingsScope`), with a function for each parameterised place
  (`findingScope(id)`, `suggestionScope(id)`, `connectionScope(id)`, `testScope(id)`) used by the action and the page
  alike. `Scope` is all of them. `'storyline'` belongs to the story page's actions but shows on every page with a
  storyline.
- `refusalIn<S>(form, scope)`: the refusal in an applied form result (`page.form`, a page's `form` prop) when it
  belongs to that place, else null; the page's scope type must be named (`refusalIn<TrashScope>(form, 'trash')`).
  Its second type parameter types the values an action sends back with its refusal (Create's `name`, say).
  `isRefusal(v)` is the guard behind it.

## The seam

- Server: a `+page.server.ts` makes its refuse once, `const refuse = refuser<ReviewScope>();`, then answers
  `return refuse(e, 'bar')` (or `refuse(e, findingScope(id), extra)`). A scope of another page, or one spelled
  wrong, does not compile. On a page with scopes, a refusal decided in the action itself is `refuse(new UserError(text, 400), scope)`, not a
  hand-built `fail(...)` (pages with one place to show a refusal still answer `failure` or `fail` without a scope). A success with a toast answers `noticed(message, { scope, ... }, category?)`.
- Browser: a block that keeps its refusal in its own state (page.form is cleared by an invalidation running at the same
  time) uses `createRefusals<ReviewScope>()` and asks `refusals.for('bar')`; one that reads the applied form uses
  `refusalIn`. Where the page reads a success's scope from its typed `form` (`form?.scope === 'writer'`), SvelteKit's
  generated types already reject a name the actions do not answer with.

Adding an action with a new place to show its refusal is one more name in its page's union.

Tests: `test/client/results.test.ts` (the browser side, with `@ts-expect-error` lines that `bun run check` verifies) and
`test/respond.test.ts` (`refuser`, `noticed`).

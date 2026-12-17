# Contributing to OpenQuire

## Before you send code

OpenQuire is AGPL-3.0. Outside code is taken only under a contributor agreement, so that the licence can be managed in one place; please open an issue to talk about a change before you write it. Bug reports and ideas are welcome as issues at any time.

Ground rules for a change:

- TypeScript only. JSDoc on every function. A README in every module under `src/lib/server/`.
- Tests come with the change: unit tests for server code, a browser test for anything a user can see.
- No test may call a real model or touch a real database: use `:memory:`, a temp file, and the mock provider.
- Every control that calls a model carries the spark mark (`ActionButton` with `model`); nothing calls a model on page load.

## Run

```
bun install
bun run dev      # http://127.0.0.1:4317, with hot reload
bun run start    # production build, then serves it on 127.0.0.1 (build/ via adapter-bun)
```

Built with Bun, SvelteKit 3 (Svelte 5, `@sveltejs/adapter-bun`), Vite 8, TypeScript 6, Tailwind 4 with shadcn-svelte components, and bun:sqlite.

`start` sets `HOST=127.0.0.1`, `PORT` from `OPENQUIRE_PORT` and `ORIGIN` to the same address. SvelteKit's built-in CSRF check (form posts) compares the request's `Origin` with `ORIGIN`, so pages opened on `127.0.0.1:<port>` pass it; `csrf.trustedOrigins` adds only `http://localhost:<port>` (see `vite.config.ts`), which the local-only guard also allows. That list is fixed at build time from `OPENQUIRE_PORT` (default 4317): `start` builds and serves with the same value, so set `OPENQUIRE_PORT` before `bun run start`, not only before `bun ./build`. `bun run dev` skips SvelteKit's check. On top of it, the guard in `src/hooks.server.ts` (`src/lib/server/guard.ts`) checks `Sec-Fetch-Site`, `Origin` and `Host` on every request, the JSON and beacon endpoints included.

To run your own hosted copy (the multi-user site with sign-in by emailed link, as at <https://openquire.ai>), see `src/lib/server/hosted/README.md`: its configuration, the container image and the operator's duties.

Request bodies up to 128 MiB are accepted (adapter-bun's default would be 512 KiB, too small for a chat export or an import); `BODY_SIZE_LIMIT` in the environment overrides it.

## Config (environment)

- `OPENQUIRE_PORT` - port, default `4317`.
- `OPENQUIRE_DB` - SQLite path, default `$HOME/.local/share/openquire/openquire.db` (directory created on start).
- `OPENQUIRE_MODE` - unset or `local` is the app as described here; `hosted` is the multi-user site (sign-in by emailed link, one database per user), configured as in `src/lib/server/hosted/README.md`. Local mode reads no cookie and has no sign-in pages.
- Hosted safety (hosted mode only; see "Safety" in `src/lib/server/hosted/README.md`): `OPENQUIRE_MASTER_KEY` (base64 of exactly 32 bytes) or `OPENQUIRE_MASTER_KEY_FILE` (a file holding the same), exactly one of them; `OPENQUIRE_TEST_ALLOW_OUTBOUND` (comma-separated `host:port` pairs exempt from the outbound rule, for the test suites' mock provider only: never set it on a real server); and the limits `OPENQUIRE_LIMIT_STORIES` (20), `_CHAPTERS` (200 per story), `_CHARACTERS` (100), `_PICTURE_BYTES` (2097152), `_USER_BYTES` (52428800), `_BODY_BYTES` (10485760), `_RUNS` (2), `_REQUESTS_PER_MINUTE` (60), `_CONNECTION_TESTS_PER_HOUR` (10), each written in full as `OPENQUIRE_LIMIT_<NAME>`.
- API keys - a connection can name an environment variable (for example `OPENAI_API_KEY`) that holds its key; set it in the shell that starts OpenQuire. The key is then read from the environment and never stored.

Styling is Tailwind v4 (`@tailwindcss/vite`) with shadcn-svelte / bits-ui components and the Bookish theme tokens in `src/app.css`. Fonts, scripts and styles are served locally, never from a CDN: the story text's font, Source Serif 4, comes from the `@fontsource-variable/source-serif-4` package and is built into the app (imported in `src/routes/+layout.svelte`, named in `--font-story`).
- `OPENQUIRE_STARTERS` - `general` leaves out the starter characters rated mature.

## Tests

```
bun test            # unit and route tests (bun:test, happy-dom for client code)
bun run check       # svelte-kit sync + svelte-check (types)
bunx playwright install chromium   # once, for the e2e suite
bun run test:e2e                   # builds, then runs Playwright against the production build (about 2 minutes:
                                   # files with their own server run in parallel, E2E_WORKERS=4 by default)
bun run test:e2e -- e2e/stories.e2e.ts   # one file (E2E_SKIP_BUILD=1 reuses the last build)
```

The e2e suite runs a scratch database and a mock OpenAI-compatible provider (`e2e/seed.ts`, `e2e/mock.ts`) on its own ports; it never touches your real database.

## Code layout and the data-facade rule

- `src/lib/server/` - everything that touches the database, the model or the filesystem: `db.ts` (migrations), `data.ts` (the data facade), `runtime.ts` (config + facade, process-wide), `services.ts`, `llm/`, `connections/` (stored connection status), `workbench/`, `review/`, `notes/`, `export/`, `import/`.
- **Routes import only `#lib/server/data` and `#lib/server/runtime`** from the server layer, never `db` or the service modules directly (`test/boundaries.test.ts` enforces it). That keeps one seam for a future owner/user id.
- `#lib/*` is the alias for `src/lib/*` (declared in `package.json` `imports`; SvelteKit 3 has no `$lib`). `.svelte` files import as `#lib/components/X.svelte`; directory modules need `/index`.
- `src/lib/components/` - screens' components; `ui/` is shadcn-svelte; `src/lib/client/` - autosave, toast, streaming, keyboard and clipboard helpers. `src/lib/connections/providers.ts` holds the four provider choices the add form offers.
- `src/lib/server/notes/` - the story-notes suggestions (read its `README.md`): text operations, reply reader, request assembly, runs, ownership-checked actions.
- `src/lib/server/plan/`, `guide/`, `builder/`, `pictures/`, `starters/` - the Plan area, the Getting started progress, character drafting, portraits and the starter characters; each has a `README.md`.

## Database migrations

Migrations are the ordered `MIGRATIONS` list in `src/lib/server/db.ts`; the index plus one is the `PRAGMA user_version` after it. They are append-only: never edit one that has shipped. Each runs in one transaction with its version number; one that rebuilds a table other tables refer to is a `{ sql, foreignKeysOff: true }` entry and is checked with `PRAGMA foreign_key_check` before it commits. Every migration gets a test that migrates a database of the version before it. How a user's database is backed up before a migration is in the [manual](docs/manual.md#where-the-data-lives).

## Drag and drop library

Library: [svelte-dnd-action](https://github.com/isaachagoel/svelte-dnd-action) (0.9.x). Its current docs cover Svelte 5 (the `onconsider` / `onfinalize` attribute handlers; peer dependency `svelte ^5`), it is one action on the existing `<ol>` with no wrapper components, and it brings keyboard reordering and screen-reader announcements with it. The dnd-kit Svelte adapter was the fallback and was not needed. It was judged against two needs:

- **Reordering cards** - its core use: a sortable list of any elements, by pointer, touch or keyboard. Good fit.
- **Dropping an item from another list onto a card** - it moves items between lists (zones) that share a `type`, but a drop lands at a position in the target list, not "on" an element. Dropping onto a card means making each card its own one-item zone and reading the drop there, or doing our own hit test. Workable, not natural; if that need grows, dnd-kit's droppable targets fit it better.

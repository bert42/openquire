# Hosted mode

Code that only runs when `OPENQUIRE_MODE=hosted`. The hooks import `index.ts`, but in local mode `hosted()` only reads
`OPENQUIRE_MODE` and returns null: no config, no accounts database, no timer, no cookie.

Only `src/hooks.server.ts` and the pages under `src/routes/(hosted)/` may import hosted code, and only through
`index.ts` (`test/boundaries.test.ts` checks it).

## Modes and data layout

`OPENQUIRE_MODE=hosted` turns this on; unset or `local` is the single-user app, unchanged. On disk:

```
<OPENQUIRE_DATA>/
  accounts.db                   users, sign-in links, sessions
  users/<id>/openquire.db       one user's whole app database (today's schema) and its migration backups
```

A user id is a random 20-character string of `a-z0-9`, and it is the directory name.

## accounts.ts

The accounts database (`<OPENQUIRE_DATA>/accounts.db`), with its own migrations by `PRAGMA user_version`.

- Sign-in by an emailed link: `issueLink` stores a hash of a random token (valid 20 minutes); `redeemLink` uses it once, creates the account if the address is new, confirms it and starts a session.
- Sessions last 30 days, renewed on use; only their hash is stored. `sessionAccount`, `endSession`, `endAllSessions`.
- `countLinks` and `countNewAccounts` feed the sign-up limits (per address and per address group).
- `normaliseEmail` trims and lower-cases; it does not strip plus-addressing or dots.

## runtimes.ts

One runtime per user: `userRuntime(config, userId, email, accounts)` opens `<OPENQUIRE_DATA>/users/<userId>/openquire.db` (created on
first use, migrated with the local backup-first rule, crash-left generations marked interrupted, request copies older than 7 days cleared, and a VACUUM when over 2 MB is free) and builds its data
facade. A user id must be 20 characters of `a-z0-9`, so it can only name one directory under `users/`. Runtimes are
cached; `closeIdle` closes those unused for 15 minutes that have no live generation (`hasLiveWork`). When anything
fails after the database file was opened (marking interrupted runs, building the facade), it is closed again and
nothing is cached.

A request runs inside `withRuntime(rt, …)` (from `runtime.ts`), and `runtime()` returns that context's runtime; in
hosted mode it throws outside one. Live generations are kept per database, so a run id of one user never reaches
another's, and a run keeps writing into the database it started in after its request ends.

Each user database also gets its outbound policy, its connection limits (see "Outbound addresses") and its key codec
(see "Stored keys") here. A local runtime sets none of them.

A user's data layer is not given the process environment: `createData` gets only `DATA_ENV_KEYS` (`dataEnv`). The data
layer reads the environment in two places only: `OPENQUIRE_STARTERS` (which starters are offered), the one variable
passed on, and a connection's key named by variable (`resolveConn`), which hosted mode refuses. So no server variable
(`OPENQUIRE_MASTER_KEY` among them) can reach a user's request.

Each user database also gets its account limits (see "Limits"); the size of the user's directory is measured by
`directoryBytes` and kept for 10 seconds (`cachedSize`).

Config: `OPENQUIRE_DATA`, `OPENQUIRE_ORIGIN`, `OPENQUIRE_OPERATOR` (who runs the site), `OPENQUIRE_OPERATOR_COUNTRY` and `OPENQUIRE_CONTACT` (all required; see "Public pages"), `OPENQUIRE_TRUSTED_HOPS` (default 2), exactly one of `OPENQUIRE_MAIL_DIR` and `OPENQUIRE_SMTP_HOST` (with `OPENQUIRE_MAIL_FROM` and the other `OPENQUIRE_SMTP_*`; see "Sign-in" and "Running it in a container"), `OPENQUIRE_TURNSTILE_SECRET` and `OPENQUIRE_TURNSTILE_SITEKEY`,
`OPENQUIRE_TEST_ALLOW_OUTBOUND` and `OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR` (default 10), the trial's variables (see "Trial") and exactly one of
`OPENQUIRE_MASTER_KEY` and `OPENQUIRE_MASTER_KEY_FILE` (see "Stored keys"). The limits (see "Limits") are config too.
`OPENQUIRE_TEST_ALLOW_OUTBOUND` is for the test suites' mock provider only: never set it on a real server.

## index.ts

`hosted()` is the process state (config and the open `accounts.db`), made on first use in hosted mode and kept on
`globalThis`; the first call also starts the idle sweep (`startIdleSweep`: every minute `checkAccounts` and `closeIdle`, and old
events and deleted accounts' leftover directories at most once an hour; once per process, unref'd). `checkAccounts` is
how the server notices what the admin tool did from another process: a cached runtime whose account row is gone is
dropped (its runs abandoned, its database closed); one whose account is suspended has its live runs stopped the normal way
(partial text kept, status `aborted`) and stays open. `hooks.server.ts` calls it from `init`, so a bad setting stops the start. `hostedOr404()` is what
the hosted pages call: in local mode they answer 404.

The state's config is a `HostedModeConfig` (`config.ts`: a `Config` whose `hosted` settings are known to be there), narrowed
once by `hostedMode(config)` in `hosted()` and `adminState`; so the hosted code and its pages read `h.config.hosted.origin`
and the like without a null check or a non-null assertion.

## request.ts: the hosted request path

`hostedHandle` runs every hosted request. `/health` goes first (GET/HEAD resolve at once with no Host check, session, runtime or
rate count; other methods answer 405); the rest:

1. `checkHosted` (`guard.ts`): the Host must be `OPENQUIRE_ORIGIN`'s host; anything but GET/HEAD must be same-origin
   (Sec-Fetch-Site, or an Origin equal to `OPENQUIRE_ORIGIN`). SvelteKit's own CSRF check uses `ORIGIN`, which the
   deployment sets to the same address.
2. A body over `OPENQUIRE_LIMIT_BODY_BYTES` answers 413 "That is too much at once (<n> MB at most)." (by its
   Content-Length; a body without a usable one, none or not a whole number, is counted as it is read from a copy of the
   request). Without a session the cap is 64 KB (the sign-in form is tiny), so an anonymous sender cannot make the
   server read megabytes; the account's limit applies once the session is known. Built assets are exempt.
3. Built assets (`/_app/immutable/…`, `/_app/version.json`, `/favicon.ico`, `/robots.txt`) resolve at once, without
   touching the accounts database. So do the landing pictures (`/landing/…`), the blog's pictures (`/blog/images/…`), its
   feed (`/blog/feed.xml`) and `/sitemap.xml` (GET/HEAD only). These and the public pages of step 4 are one table,
   `PUBLIC_PATHS`, read by `publicKind(method, path)` (`asset`, `file` or `page`; null means a session is needed).
   `test/hosted-paths.test.ts` walks the folders under `src/routes/(hosted)/`: each must be in the table unless it is listed
   there as needing a session (`/account`, `/account/download`, `/health`), each table entry must be served by one (or be a
   built or static file), and no route of the app itself may fall under it. A new public page is registered there.
4. Elsewhere the `oq_session` cookie is looked up (`sessionAccount`); a suspended account keeps its session
   (`locals.account.suspended`, see "Suspension"). `locals.account` and `locals.ownerId` (always 1: each user database has one owner) are set, and
   `locals.blog` (whether the blog has a visible post) for a signed-in request and for the public pages: the one place that
   asks the blog (see "Blog and SEO"). The sign-in page, the
   sign-in links (`/signin`, `/auth/…`) and the public pages (`/welcome`, `/terms`, `/privacy`, `/blog` and `/blog/…`) then resolve without a runtime, without
   the rate count and for a suspended account too.
5. Without a session (or with one whose account was deleted while the request waited for its body): a page view
   (GET/HEAD asking for HTML, or a page's data request) is sent to `/signin` (303; exactly `/` goes to `/welcome`); anything else answers 401 "Sign in
   first.". A suspended account is then held to what it may use (see "Suspension"), and `/account/download` to 5 an hour.
6. With one: first the rate limit (`ratelimit.ts`, `makeRateLimiter`: a sliding minute per account id; over
   `OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE` answers 429 "Slow down a little. Try again in a minute."). Only page views (a GET/HEAD asking for HTML, or a page's data
   request) and state-changing requests (anything but GET/HEAD) except autosave posts (`/api/…/autosave`) count; portrait
   and picture GETs, generation streams, the activity poll and built assets never do. Then a page view renews the cookie (30 days), and the request resolves inside
   `withRuntime(userRuntime(config, account.id, account.email, accounts), …)`. Loads, actions, endpoints and everything they start (a stream's
   start, a generation's callbacks) see that runtime; `test/hosted-request.test.ts` checks a page load, the stream and
   abort endpoints and a resolve that awaits and yields.

## cookie.ts: the session cookie

The cookie is `oq_session`, `Path=/; HttpOnly; SameSite=Lax; Secure` (no `Secure` for an `http://` origin), kept 30 days.
`cookie.ts` owns its name and attributes: `sessionToken(cookies)` reads it (none or empty is null), `setSessionCookie(cookies,
config, token)` sets or renews it, `clearSessionCookie(cookies, config)` removes it with the same attributes. The request
path reads and renews it, `/auth/<token>` sets it, `/account` clears it.

## Sign-in: signin.ts, address.ts, mail.ts, throwaway-domains.ts

`requestLink` handles the sign-in form. In order: a valid address ("Enter a valid email address."), not a throwaway
domain ("That email provider is not accepted here. Use a lasting address."), Turnstile when both keys are set (POST to
Cloudflare's siteverify through an injected `fetch`; "The check that you are a person did not pass. Try again."), then
the limits ("Too many sign-in links for now. Try again in an hour."): 5 links per address and 10 per address group per
hour. It then issues a link and mails `<origin>/auth/<token>`; a link whose mail could not be sent is removed again, so it does
not count against the limits. The answer is the same whether or not the address has
an account.

`finishSignIn` uses a link (the button on `/auth/<token>`). An address with an account always signs in; a new one makes
its account only while its address group has made fewer than 30 accounts in the last day. Otherwise nothing is made,
the link stays unused and the sign-in page says "Too many new accounts from your network today. Try again tomorrow.".

`clientAddress` reads the visitor from `X-Forwarded-For`, `OPENQUIRE_TRUSTED_HOPS` entries from the right (default 2:
Traefik appends the Cloudflare edge, Cloudflare the visitor); entries further left are ignored, and too few entries mean
the socket address. `addressGroup` is the IPv4 /24 or IPv6 /64.

`sendMail(config, { to, subject, text, html? })` sends one mail (the text part, plus an optional HTML part as multipart/alternative) one of two ways, exactly one of which the config must name (the start stops
otherwise: "Hosted mode needs a way to send mail: set OPENQUIRE_SMTP_HOST (and OPENQUIRE_MAIL_FROM), or OPENQUIRE_MAIL_DIR for
development, not both"):

- `OPENQUIRE_MAIL_DIR` (development, tests): each mail is written as `<dir>/<timestamp>-<random>.json` (`to`, `subject`, `text` and, when it has one, `html`).
- `OPENQUIRE_SMTP_HOST`: through nodemailer, one transport per process, reused. From is `OPENQUIRE_MAIL_FROM`, Reply-To the contact
  address (`OPENQUIRE_CONTACT`), `Auto-Submitted: auto-generated`. The sign-in mail (`signin-mail.ts`) carries both parts: its HTML is table-based with inline styles, 520 px wide, no images or external resources, every value escaped, and the link is the same URL as in the text. Port 465 means TLS from the start; every other
  port requires STARTTLS, and a server that does not offer it is refused before anything (the login included) is sent. The
  server's certificate is always checked. Connecting, the greeting and a silent socket each time out after 15 seconds. A
  failed send logs its cause (code and message; the password and login blanked out) and throws "The mail could not be sent",
  which the sign-in form turns into its usual sentence. Tests pass a trusted certificate and a short timeout as a third
  argument no deployment sets.

See "Running it in a container" for the variables.

## Pages (src/routes/(hosted)/)

The pages with the public chrome (`/welcome`, `/signin`, `/terms`, `/privacy`, `/blog` and its articles, with the blog's
files) sit in the route group `(public)/`, whose layout load returns the public frame (see "Public pages"). `/auth/…`,
`/account`, `/health`, `/robots.txt` and `/sitemap.xml` sit beside it.

- `/welcome`, `/terms`, `/privacy`: the public pages (see "Public pages").
- `/blog`, `/blog/<slug>`, `/blog/images/<file>`, `/blog/feed.xml`, `/sitemap.xml`, `/robots.txt`: see "Blog and SEO".
- `/signin`: the form and, under its button, the 18-and-agree line linking the Terms and the Privacy notice; a signed-in visitor goes on to `/`.
- `/auth/<token>`: reads the link read-only and shows "Press the button to finish signing in as <address>." and a
  **Sign in as <address>** button; with a session for another address also "You are signed in as <other> now; this
  will switch accounts.". An unknown, used or expired link shows the expired sentence instead. Opening it changes
  nothing (mail scanners that open links cannot use them up); the button's POST uses the link, ends the browser's old
  session, sets the cookie and goes to `/`. A used, expired or unknown link goes to `/signin?expired=1`, a new account over the network limit to
  `/signin?new-accounts=1`; the sign-in page shows the matching sentence.
- `/account`: the address, **Download everything**, **Sign out**, **Sign out everywhere** and **Delete my account…** (see
  "Download and deletion"). The top bar links the address here.
- `/account/download`: the zip of everything (see "Download and deletion").

In local mode they all answer 404.

## Outbound addresses (src/lib/server/policy/outbound.ts)

The server only fetches public https addresses for a hosted user. The rule lives outside `hosted/`, in
`policy/outbound.ts`, and knows nothing about accounts: `userRuntime` attaches an `OutboundPolicy` (`allow`, `resolve`) to
the user's database with `setOutboundPolicy`, and the two places that fetch for a user, `llm/client.ts` (chat, model
lists, the images endpoint) and `pictures/images.ts` (a picture link a provider returned), go through
`outboundFetch(db, url, init)`. A database without a policy (local mode) gets plain `fetch`, unchanged.

The rule, checked immediately before every fetch: the URL is `https:` on port 443 with no user name or password; a host
that is an IP literal (in any spelling the URL parser accepts, such as `2130706433` or `[::ffff:127.0.0.1]`) must be
public; a host name must resolve (A and AAAA, through the system resolver) only to public addresses. Not public:
0.0.0.0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.168/16, 198.18/15, 224/4 and above, ::/96
(:: and ::1 among them), fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96 mapping any of those, 64:ff9b::/96 and
64:ff9b:1::/48 (NAT64), 2002::/16 (6to4) and 2001::/32 (Teredo): the tunnel forms can carry an inside IPv4 address.

The connection goes to the addresses that passed the check, not to a second lookup of the name: the request is sent to
the IP address (IPv4 first) with the name as the `Host` header and as the TLS server name, so the certificate is still
checked against the name. A name that answers the check with a public address and the connection with an inside one
(DNS rebinding) reaches nothing. The next checked address is tried only when a connection could not be opened
(refused, unreachable), never after a request may have been sent.

Redirects are not followed (`redirect: 'manual'`); a 3xx answer fails with "The server at <host> redirected, which is
not allowed here.". The one exception is a picture link, a GET that carries no key: `pictures/images.ts` passes
`{ redirects: 3 }`, and each hop goes through the whole rule before anything is sent to it (a fourth hop fails with
"redirected too many times"). A refusal sends nothing and surfaces as the connection's usual error: "<name>: This address is not allowed
here: use a public https address.".

Saving a connection checks the part that needs no lookup (scheme, port, credentials, IP literal) and refuses a key from an
environment variable ("API keys from environment variables are not available here."); a stored row that names one
anyway (an older database, a row changed some other way) is refused with the same sentence at request time, before the
environment is read. The add-connection card offers no Local server and no environment-variable field in hosted mode.

Limits (per database, in memory, so a restart forgets them; set with `setConnectionLimits`): the explicit tests (Save
and test, Test again, Try a model) count against `OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR` (default 10); a refused
Save and test saves nothing. Model lists (the settings pages list them when they load) are kept per connection for 10
minutes and dropped when the connection is saved, deleted or fails a test (a test that works refills it); a fetch on a
miss counts against its own cap of 60 an hour (`MODEL_LISTS_PER_HOUR`), not against the tests. Over either: "Too many
connection tests for now. Try again in an hour." (429; a model list shows it as its warning). Local mode keeps no list
and counts nothing.

`OPENQUIRE_TEST_ALLOW_OUTBOUND` lists comma-separated `host:port` pairs exempt from the rule (redirects are still
refused). It exists only so the test suites can reach their mock provider on 127.0.0.1. **Never set it on a real
server.**

What it does not cover: the name is looked up again by `fetch` itself, so a DNS server that answers differently within
that moment (rebinding) is not stopped by this check alone; the host's own firewall is the backstop.

## Limits (src/lib/server/policy/limits.ts)

Per account, set per database by `userRuntime` (`setLimits`; no limits means local mode, where nothing is checked). Each
is overridable by its variable; the defaults:

| Variable | Default | Refusal |
| --- | --- | --- |
| `OPENQUIRE_LIMIT_STORIES` | 20 | "You have reached the limit of 20 stories. Delete one to make room." (409) |
| `OPENQUIRE_LIMIT_CHAPTERS` (per story) | 200 | "… limit of 200 chapters in this story. …" (409) |
| `OPENQUIRE_LIMIT_CHARACTERS` | 100 | "… limit of 100 characters. …" (409) |
| `OPENQUIRE_LIMIT_GALLERY` (per character) | 30 | "You have reached the limit of 30 pictures for this character. Delete one to make room." (409) |
| `OPENQUIRE_LIMIT_PICTURE_BYTES` | 2097152 | "A picture can be 2 MB at most." (413) |
| `OPENQUIRE_LIMIT_USER_BYTES` | 52428800 | "Your account is full (50 MB). Delete stories, characters or pictures to make room." (413) |
| `OPENQUIRE_LIMIT_BODY_BYTES` | 10485760 | "That is too much at once (10 MB at most)." (413, request path) |
| `OPENQUIRE_LIMIT_RUNS` | 2 | "Two things are already running. Wait for one to finish or stop it." (409) |
| `OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE` | 60 | "Slow down a little. Try again in a minute." (429, request path) |
| `OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR` | 10 | see "Outbound addresses" |

The checks sit in the one function that adds each kind of row, so every route is covered without touching routes:
`stories.create` (stories; and the size), `chapters.add` (chapters; also what an import, Accept and Use as draft call, and
the size) and `chapters.restore` (chapters), `characters.create` (characters, and so a card import, a starter, and the
New story form's new characters; and the size), `setPicture` (picture size and room, also for a card's picture and a
starter's portrait), `addGalleryPicture` (the per-character gallery limit, picture size and room) and a story's
`storyPicture.set` (the same two checks), the picture run (a candidate over the picture limit, or arriving in a full account, is not kept; the
run ends in error with the sentence; a picture fetched from a link is capped at the picture limit while downloading; a
story picture candidate is the exception: it is held only to the 20 MB download ceiling and the room, since the browser
shrinks it before it is kept and the kept picture meets the picture limit) and
`startGeneration`/`startPictureGeneration`/`startStoryPictureGeneration` (runs: the live-run map of the database,
pictures included; a story picture is two runs in turn, its scene and then its picture, each counted). Trashed chapters do
not count towards the chapter limit, so a restore is refused when the story is full. The user's directory size
(database, journal and backups) is read at most every 10 seconds, so a refusal can outlast a deletion by that long.

What the size limit (`checkRoom`) covers: every write that adds data is refused once the directory is at the limit:
a new story, chapter, character, picture (set, a candidate kept, or a gallery picture with its thumb), a chapter revision (every kind but the one written
when a chapter is trashed), a new draft version and a message (a brainstorm question or the empty answer started
with it). It does not cover what replaces text in place: autosave of a field's own text, a revision that is folded into
the last edit step, trashing, deleting or removing a picture, so freeing space always works. Sizes read below 10 MB with
one decimal when not whole ("1.5 MB"), whole megabytes otherwise ("2 MB", "50 MB").

## Stored keys (src/lib/server/policy/keys.ts)

In hosted mode a connection's API key is stored sealed: `connections.api_key` holds
`enc:v1:<nonce base64url>:<ciphertext+tag base64url>`, AES-256-GCM under the master key, a fresh 12-byte nonce per
value, and the user id (the account id that names the user's directory) as associated data, so a value copied into
another user's database does not open there. Like the outbound rule, the codec lives outside `hosted/` and knows nothing
about accounts: `userRuntime` attaches `makeCodec(config.hosted.masterKey, userId)` to the user's database with
`setKeyCodec`. `connections.save` stores `seal(key)` when the database has a codec; `resolveConn` (every request: chat,
model lists, tests, pictures) and the masked display on the settings page open it first. A database without a codec
(local mode) stores and sends keys as typed, unchanged.

A stored value that cannot be opened (not `enc:v1:`, such as a plain key saved before this change; sealed with another
master key or for another user; damaged) is never sent: the connection fails with "<name>: This connection's key could
not be read. Enter it again." and the settings page shows the key fully hidden (`••••`). Nothing is migrated silently;
the user enters the key again.

The master key is read once at start (`readMasterKey`, from `config.ts`) from `OPENQUIRE_MASTER_KEY` (the base64 of
exactly 32 bytes; make one with `openssl rand -base64 32`) or `OPENQUIRE_MASTER_KEY_FILE` (a file holding the same, such
as a Podman secret). Exactly one must be set, and the value must decode to 32 bytes, or the start stops with a plain
message. It is kept only in memory (`config.hosted.masterKey`), never written under the data directory, and never
handed to a user's data layer (`dataEnv`). It protects the data directory and its backups, not a running, compromised
host. Rotating it (re-sealing every stored key) is not built yet.

## Trial (policy/trial.ts, hosted/trial.ts)

A free trial on the operator's key: one brainstorm answer (`'brainstorm'`), one chapter (`'chapter'`) and one editor
check (`'check'`) per person.
The story map (`storymap/`) and chapter summaries never run on the trial: their availability check names `'trial'`
and their pages say so, and they resolve only on the editor's own connection.
The config, the counters, the per-database policy, its use at model resolution and in a run, and the pages that show it
are described below.

- Config (all hosted mode): `OPENQUIRE_TRIAL_BASE_URL`, `OPENQUIRE_TRIAL_MODEL` and exactly one of
  `OPENQUIRE_TRIAL_API_KEY` / `OPENQUIRE_TRIAL_API_KEY_FILE` (a file holding the key, trimmed): all set, or none (then
  `hosted.trial` is null and every state is `off`). Optional positive whole numbers: `OPENQUIRE_TRIAL_BRAINSTORM_TOKENS`
  1500, `OPENQUIRE_TRIAL_CHAPTER_TOKENS` 2500 and `OPENQUIRE_TRIAL_CHECK_TOKENS` 2000 (output caps), `OPENQUIRE_TRIAL_INPUT_TOKENS` 8000 (largest request),
  `OPENQUIRE_TRIAL_DAILY_TOKENS` 2000000; `OPENQUIRE_TRIAL_REASONING` off (default), low, medium or high; `OPENQUIRE_TRIAL_EDITOR_MODEL`, the editor
  check's model (default the trial model; same connection and reasoning effort). A partial set
  stops the start. The key is never passed to a user's data layer (`dataEnv`).
- `policy/trial.ts` knows nothing about accounts: `TrialPolicy` (the shared `conn`, model, caps, `state`, `begin`,
  `finish`) is attached to a user's database with `setTrial` and read with `trialOf` (null: local mode). It also holds
  the refusal sentences (each with a link to the Connections page), `TRIAL_WRAPPING` and `TRIAL_LENGTH_LINE`.
- `hosted/trial.ts` keeps the counters in `accounts.db` (migration 2: `trial_use` per trial key and kind, `trial_days` per
  UTC day; migration 4 rebuilt `trial_use` so its `kind` CHECK allows `'check'`, keeping its rows). `trialKey(email)` makes one person one key: lower-case, the local part cut at the first `+`, and for gmail.com /
  googlemail.com the dots removed and the domain written gmail.com. `beginTrial` is one `BEGIN IMMEDIATE` transaction: it
  refuses a used, running (a `live_since` older than 15 minutes is ignored) or spent kind (3 attempts), then a day whose
  budget the reserve would pass, and otherwise counts the attempt and reserves the tokens. `finishTrial` clears running,
  marks the kind used when text was written, and settles the reserve to the tokens used on the day it was reserved.
  `openAccounts` sets `busy_timeout` to 5000 ms, as another process (the admin tool) will write to `accounts.db` too, and
  `synchronous = NORMAL` (safe with WAL: only a power loss can lose the last commits).
- The trial connection ("Free trial", 120 s, `trusted: true`) is operator config, so `llm/client.ts` does not hold it to
  the outbound rule for user-typed addresses.
- `userRuntime` attaches the policy (`trialPolicyFor`). Both the account's address and the accounts database are
  required (a blank address throws), so `runtimes.ts` never opens `accounts.db` itself. `beginTrial` returns a run token,
  so a run given up as stale cannot end a newer one; a stale run's reserve is credited back when the next one begins. A
  late `finishTrial` with an older token still counts (it marks the kind used when it wrote text and adds its tokens to
  today) but leaves the newer run's running mark, token and reserve alone.
- A restart while a trial run is in flight costs its user nothing: the run is marked interrupted, and at the next start
  `hosted()` calls `releaseTrialRuns`, which takes the attempt back, credits the reserve on the day it was reserved and
  clears the running mark, so the kind can run again at once. It is called only there (one server process); the admin
  tool never calls it.

**At model resolution** (`models/settings.ts`). Only when the database has a trial policy and the role's settings have
no usable connection or no model; a database without one (local mode) resolves exactly as before.
`resolveModel(role, db, storyId, env, purpose)` takes a `Purpose` (`'brainstorm'`, `'chapter'`, `'check'` or `'other'`):

1. The writer, a trial purpose, and both the story's effective writer settings and the global writer settings name no
   connection (or one that is gone): while that kind is `left`
   the request runs on the trial (the settings copied with the trial's model, the kind's output cap and the trial's
   reasoning effort; the temperature stays the writer's; `conn` is the trial's, and `trial` names kind and policy). A
   kind that is `running`, `used` or `spent` is refused with its sentence when the account has no connection row.
   The same rule, read for the editor: the editor's `'check'` (and nothing else the editor does: notes suggestions,
   distill, rewrite, plan stay on rule 2) runs on the trial when the story's effective editor settings and the global
   editor settings name no connection (or one that is gone) and the check is `left`, with the trial's editor model, the
   check cap, the trial's reasoning effort and the editor's temperature; used: "That was the free editor check. Add your
   own key to check more." (409, linked to the Connections page). An account whose editor has its own connection never
   checks on the trial.
2. Otherwise, with no connection row at all: the needs-key sentence (400). `resolveGlobalModel` (the character builder)
   and `resolvePictureModel` do the same (`refuseWithoutKey`).
3. Otherwise the error of today (`NotConfiguredError`, `PicturesNotConfiguredError`).

So an account whose global writer has a connection never uses the trial for a brainstorm or a chapter, not even through a story's own settings with
no connection (that story gets `NotConfiguredError` for its settings), and with a connection but no writer model the editor
and the plan ask say "not configured" while the Ask and Generate still use the trial.

**In a run** (`workbench/threads.ts`, `review/checks.ts`, `workbench/generations.ts`). `startCheck` passes `check`; on the
trial its messages are wrapped (no length line), the too-long sentence applies, and its ticket goes with the run like
the writer's (no empty-story refusal: a check needs a draft with text). A check reply cut at the check cap is recorded
as `cut`, as any check. `contextFor` passes `brainstorm` for an Ask and
`chapter` for Generate (`other` for a plan ask; a partial rewrite is always `other`). On the trial `writerRequest`
wraps the messages (`wrapTrial`: `TRIAL_WRAPPING` and a blank line before the system message's text, and for a
chapter `TRIAL_LENGTH_LINE` after the last user message), refuses a story with nothing in it (`storyIsEmpty`: no cast,
a blank premise and notes, no chapters) with "Add a character or a premise first, so your free answer has something to
work with." (409, linked to the story's cast; `emptyStoryRefusal`) so the one free answer is not spent on the title alone,
refuses with the too-long sentence (413) when
`trialEstimate` of the wrapped request passes `inputTokens` (before anything is counted), and returns a
`TrialTicket` (`trialTicket`). `trialEstimate` sums per message the UTF-8 bytes of its content divided by three
(rounded up), so non-Latin text cannot slip under the cap the way it would with `estimateTokens` (characters / 4); the
local meter keeps `estimateTokens`. `ask` and `generate` hand the ticket to `startGeneration`, which calls `begin`
(reserving the trialEstimate plus the kind's cap) as the last step of the transaction that adds the generation row: a refusal there (running,
used, spent, budget) rolls back the generation row and the caller's message or draft rows. The account's limit on runs
is checked before it, so a run refused by that limit counts no attempt. When the run ends in any way (done, error,
stopped) `finish` runs exactly once, after the outcome is stored and before the listeners hear the end; a throw from it
is logged. A trial run that ends in error stores and shows the fixed sentence "The free trial could not answer just
now. Try again in a moment." (the provider's own text can name the operator's gateway, model or a masked key; it goes to
`console.error` only). It counts the kind as used when the text is not blank, and settles the reserve to the provider's
`promptTokens + completionTokens`, or without usage to the trialEstimate plus the text's UTF-8 bytes divided by three. So
a failed attempt (no text, no usage) is charged its input estimate against the day's budget. The trial key
is only in the `Conn`, so `generations.request_json` (the request body) never holds it; a `Conn` made from a
connections row (`resolveConn`) never carries `trusted`.

**On the pages** (`trialStatus(db)` in `policy/trial.ts`, `data.trial.status()`). The status is null in local mode and when no
trial is configured; otherwise it holds each kind's state and `active`: the writer's global settings name no connection
(or one that is gone). `GuideProgress.trial` carries it. `GuideProgress.onTrial` is true while the trial is active, the
account has no connection of its own, and at least one kind is left or running; then the guide's connection and models
steps are done, so the next step is the character, and the Getting started card reads "Try it on our key: 1 brainstorm
answer, 1 chapter and 1 editor check, free." with a link "or add your own connection", and "The trial picks the model.".
Once every kind is used or spent, or with a connection of its own, the steps and the card are as in local mode (the next step is adding
a connection).
The global writer settings page shows, while `active`, a notice (`data-testid="trial-notice"`, text from
`client/trial.ts`): "Using the free trial: 1 brainstorm answer, 1 chapter and 1 editor check. Left: <what is left>." (a
running kind counts as left), or "The free trial is used. Add a connection to keep writing." when none is left, with an "Add a connection"
link. A refusal's link is shown wherever a refusal is (the workspace's Ask and Generate, the editor's Check).

## Wording not fixed by the plan

Worded in the build, to be checked:

- Turnstile refusal: "The check that you are a person did not pass. Try again."
- Mail that could not be sent: "The sign-in mail could not be sent. Try again later."
- Hosted guard, wrong host: "Forbidden: OpenQuire answers only on <host>."
- The sign-in mail's first sentence: "Open this link to sign in to OpenQuire:"
- A redirect refused by the outbound rule: "The server at <host> redirected, which is not allowed here."
- The hosted add-connection card's Other help line: "Any OpenAI-compatible https address, usually ending in /v1."
- A missing master key: "Hosted mode needs OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE: the base64 of a 32-byte
  key (make one with: openssl rand -base64 32)"; both set: "Set only one of OPENQUIRE_MASTER_KEY and
  OPENQUIRE_MASTER_KEY_FILE, not both"; a wrong length: "OPENQUIRE_MASTER_KEY must be the base64 of exactly 32 bytes
  (got <n>)" (for the file: "OPENQUIRE_MASTER_KEY_FILE must hold …").

## Browser tests

`e2e/hosted.e2e.ts` starts its own server (port 4437, hosted mode, a temporary data and mail directory) and drives two
browser contexts: no session is sent to `/welcome` for `/` and to `/signin` elsewhere (and a write and `/api/activity` answer 401); sign-in through the
mailed link and the **Sign in** button (opening the link alone does not use it up); two accounts both have a story
with id 1 and each sees only their own; the other account asking for a generation by id gets 404; **Sign out everywhere**
ends a second browser's session; signing in again brings the stories back. A fresh browser opening `/` lands on `/welcome`
(headline, trial line, eight pictures that load, the footer's mailto link); **Try it** leads to the sign-in page with its
agreement line; `/terms` and `/privacy` show the operator, country and contact with no `{{`; a signed-in browser opening
`/welcome` lands on `/`.

The server there also has the trial configured (pointing at the mock provider, `OPENQUIRE_TRIAL_*`), so a new account's
card starts at 2 of 7. A third account (cara@example.org) is checked on the trial: the card and the writer settings notice;
an Ask, a second Ask refused with its sentence and link, a Generate, a Regenerate refused, the editor's Check refused with
the needs-key sentence; the notice reading "The free trial is used."; no file under the data directory holding the trial
key; and the first account, which has its own connection, still generating on it.

A suspended account (eve@example.org, suspended and unsuspended by `bun scripts/admin.ts` with the server's environment)
going to `/` lands on `/account` with the suspended notice and no Delete, still downloads its zip, and after `unsuspend`
sees its stories again.

A fourth account (dora@example.org) uses its trial Ask, downloads everything from the account page (a zip starting
`PK`), types a wrong address (nothing is deleted, the story stays), deletes itself (the deleted sentence on `/signin`),
and signing up again with the same address shows no stories and a second Ask refused as used.

## Safety

The safety rules are described where they live: "Outbound addresses" (what the server will fetch for a user), "Limits"
(what an account may hold or do) and "Stored keys" (API keys sealed under the master key), plus the request path's body
cap and rate limit. In short, with the variables:

- `OPENQUIRE_MASTER_KEY` or `OPENQUIRE_MASTER_KEY_FILE` (exactly one): the key that seals stored API keys.
- `OPENQUIRE_TEST_ALLOW_OUTBOUND`: `host:port` pairs exempt from the outbound rule, for the test suites' mock provider
  only. **Never set it on a real server.**
- The ten `OPENQUIRE_LIMIT_*` variables of the table under "Limits".

What this protects against: a user pointing the server at its own network (private, loopback, link-local and tunnel
addresses, redirects, credentials in a URL, a name that resolves to such an address), a user running the server's
environment keys, one account filling the disk or the model with work, a flood of requests, and a stolen data
directory or backup yielding API keys.

What it does not protect against: DNS rebinding inside the fetch itself (the host firewall is the backstop), a
compromised running host (it holds the master key in memory), and a user spending their own provider key as they like.
Limits are per process and in memory where noted (the request rate and the connection-test counts), so a restart forgets them.

The browser test (`e2e/hosted.e2e.ts`, with `OPENQUIRE_LIMIT_STORIES=2` and `OPENQUIRE_LIMIT_GALLERY=2`) also checks: the
add-connection card offers OpenRouter, OpenAI and Other only; `http://10.0.0.5/v1` and `https://127.0.0.1/v1` are refused
and nothing is saved; the mock connection (allowed for tests) works end to end and its key is not in the database files on
disk; a third story is refused with the limit sentence and the form keeps what was typed; a third gallery picture is
refused with its limit sentence and two remain.

## Events, usage numbers and what the request path records

`accounts.db` migration 3 adds `events`, `usage`, `usage_days` and `audit` (written by deletions and the operator tool; it never
holds an address). Nothing here holds story text: counts, sizes and kinds only.

- `events.ts`: `recordEvent` (kinds `signup`, `signup-refused`, `limit`, `rate-limit`, `broken`), `recentEvents` (newest first, by account
  and/or kind), `pruneEvents` (older than 90 days, as they hold addresses; the idle sweep runs it at most once an hour) and
  `makeThrottle(ms)`, which lets the first call per key through and the next only after the interval (in memory, per process).
- `usage.ts`: `refreshUsage` writes an account's stories, chapters (not trashed), characters and directory bytes;
  `countRequest` and `countRun` add to today's (UTC) `usage_days` row (an account that is gone counts nothing); `usageOf`
  reads the last measurement and today's numbers. `directoryBytes` lives here (`runtimes.ts` re-exports it).
- `signin.ts` records `signup` (a link made a new account; account, address, client address) and `signup-refused` with the
  detail (one per refusal group, an IPv4 /24 or an IPv6 /48, and detail per minute, and at most 60 a minute in the whole
  process; a failure to write one is logged and changes no answer) `throwaway-domain`, `turnstile`, `too-many-links` or `too-many-new-accounts`. An invalid address and an existing
  account signing in record nothing.
- `request.ts` counts every request the rate limiter lets through (a refused one counts nothing), records a `rate-limit` event
  (one per account per minute), and refreshes the usage after a state-changing request other than an autosave (once per account per
  minute). When `userRuntime` throws (a database that cannot be opened or migrated) nothing is cached and the directory is left
  as it was: a `broken` event (one per account per hour, the message cut to 200 characters) and a 503 "Your data could not be
  updated. We have been told and will fix it." (plain text; a minimal HTML page only for a real page navigation, a GET/HEAD accepting text/html that is not a data request). A user directory this call created is removed again when opening fails.
- `runtimes.ts` hands the limits two callbacks (`policy/limits.ts`: `refused`, told the kind just before a check throws, and
  `started`, told by `noteRun` when a chat or picture run starts): a `limit` event (the kind as detail, one per kind per account per
  minute) and `countRun`. `closeIdle` refreshes a runtime's usage before closing it. Bookkeeping errors are logged and never
  break the request or run they record.
- `trialFingerprint(email)` = `sha256:` + hex SHA-256 of `openquire-trial:` + `trialKey(email)`: `trial_use.trial_key` holds it, so the
  trial record survives the account's deletion without the address.
- Config: `OPENQUIRE_CONTACT` (required; the email address shown to users; `hosted.contact`). Unset, or a value without `@`, stops the start.

## Suspension

An account whose `status` is `suspended` (set by the operator) keeps its session: `locals.account` is
`{ id, email, suspended: true }`. It may use `GET /account` (and its data request), the account page's `signout` and
`everywhere` actions and `GET /account/download`. Anything else: a page view is sent to `/account` (303), any other
request answers 403 "This account is suspended." (so a story POST, a generation stream and `/api/activity` are refused).
The account page shows "This account is suspended. You can still download your data." and, "If you think this is a mistake, write to <contact>."; it has no Delete.

## Download and deletion (export/zip.ts, export/everything.ts, delete.ts)

**Download everything** (`GET /account/download`, a link on the account page styled as an outline button, with "(your
stories, characters and pictures, as a zip file)" muted beside it) answers `application/zip`, named
`openquire-<YYYY-MM-DD>.zip`: `zip([...everything, account.json])`. `everything(db, ownerId)` (outside `hosted/`, through
the facade's `account.exportAll`) gives `stories/<n>-<slug>.html` (`renderStoryHtml`) and `.json` (title, premise, notes,
chapters' title and body in order without the trashed ones, planned chapters' title and beats), `characters.json` (each
character's own fields by name: id, name, personality, voice, looks, tags, created_at, updated_at; no owner or internal
columns, no picture bytes; with `picture` naming its file or null and `gallery` listing its gallery picture files in id
order, empty when none), `characters/<id>-<slug>.<png|jpg|webp>` for each portrait and
`characters/<id>-<slug>-gallery/<pictureId>.<png|jpg|webp>` for each gallery view picture (thumbs are not exported).
`<n>` is the story's place in creation order and `<slug>` is `slugOf(title)` (`untitled` for a blank title), so
names are distinct and safe whatever a title holds. `account.json` is `{ email, createdAt }`. `zip` writes deflate
entries with UTF-8 names and refuses an unsafe name (empty, leading `/`, a backslash, colon or control character, an
empty, `.` or `..` part) or a repeated one. The download never counts against the request rate; a sixth within an hour
answers 429 "Too many downloads for now. Try again in an hour." (in memory, per process).

**Delete my account**: the account page's "Delete my account…" button reveals the form ("This deletes your stories,
characters, pictures and settings for good. It cannot be undone. Type your email address to confirm." and **Delete
everything**). The typed text, trimmed and lower-cased, must be the account's address, or the page says "That is not this
account's address. Nothing was deleted."; on a match the account is deleted, the cookie dropped, and `/signin?deleted=1`
says "Your account and everything in it was deleted.".

`deleteAccount(h, id, action, reason?)` (`self-delete` here; `delete` for the operator): checks the id is 20 characters
of a-z0-9 and that `<dataDir>/users/<id>` resolves directly under `<dataDir>/users` (else it throws and removes nothing);
`dropRuntime` (`runtimes.ts`: `abandonRuns` aborts the user's live runs, which then write nothing to the database and call
no onEnd, their listeners still hear the end; the database is closed and the runtime forgotten); one accounts.db
transaction deletes the account row (sessions, `usage` and `usage_days` go with it), its sign-in links (by address) and its
events (by account id and by address), and writes an `audit` row (no address); only then renames the directory to
`users/.deleted-<id>-<ms>` (a name `userRuntime` never opens; skipped when there is none) and removes it. A failed
transaction throws and has touched nothing on disk (the account page then says "Your account could not be deleted just
now. Try again later." and the account stays signed in). Once the rows are gone the account is deleted: a failed rename
leaves `users/<id>` in place (the admin tool's `stats` counts it as an orphan directory; it is never removed
automatically) and a failed removal leaves `users/.deleted-*`, which the idle sweep (`removeDeleted`) removes at most
once an hour; both are logged and the call returns normally. `trial_use` stays: it
holds only the fingerprint, so the same address signing up again gets no fresh trial. A deleted account's open browser
is sent to `/signin`; its directory is not created again (the request path checks the account still exists before it
opens a runtime, and skips the usage refresh for an account gone in its own request).

## Operator tool (admin.ts, scripts/admin.ts)

`bun run admin <command>`, run on the server with the server's environment: it checks the command and its arguments
first (a usage mistake exits 2 having opened and created nothing), loads the same config (`loadConfig(process.env)`) and
opens the existing `<OPENQUIRE_DATA>/accounts.db` beside the running server (the database waits up to 5 seconds for the
server's lock). Without one it stops with "No accounts database at <path>: check OPENQUIRE_DATA." (exit 1) and creates
nothing. In local mode it stops with "The admin tool is for hosted mode: run it with the server's environment
(OPENQUIRE_MODE=hosted and the rest).". An unknown command or a missing argument prints the usage and exits 2; an
unknown address prints "No account with that address." and exits 1. `--reason` is required and not blank where listed
("Give a reason: --reason \"…\"", exit 2). Times are UTC (`YYYY-MM-DD HH:MM`), sizes MB with one decimal. Every table
cell and listed value has its control characters (C0, DEL, C1: so escape sequences and line breaks) removed before it
is printed, as addresses, titles, names and event details come from users or the network. `scripts/admin.ts` only reads
the arguments and prints; each command is a function of `hosted/admin.ts` that takes the hosted state first and returns
data (`stats`, `users`, `stuck`, `user`, `peek`, `setSuspended`, `removeAccount`, `rotateMasterKey`).

- `stats`: accounts (confirmed, suspended), accounts seen in the last day, week and month, the free trial's calls and
  tokens today, the size of the whole data directory and, only when there are any, orphan directories: `users/<id>`
  directories with no account row (a deletion whose rename failed), never removed automatically.

  ```
  accounts            2 (2 confirmed, 0 suspended)
  active              1 in a day, 2 in a week, 2 in a month
  trial today         3 calls, 4120 tokens
  disk                0.5 MB
  orphan directories  1 (no account; remove by hand after checking)
  ```

- `users [--since YYYY-MM-DD] [--stuck | --broken | --top size|characters|requests|runs]`: the accounts, newest first,
  from the last usage measurement and today's counts (counts and sizes only). `--since`: created on or after that UTC
  day. `--top`: the 20 highest by size, characters, or today's requests or runs. `--broken`: accounts with a `broken`
  event in the last 30 days. `--stuck`: addresses that were sent a sign-in link and have no account (from the links
  table; with `--since`, sent since then).

  ```
  EMAIL             STATUS  CREATED           LAST SEEN         STORIES  CHARACTERS   MB  REQUESTS TODAY  RUNS TODAY  ID
  ione@example.org  active  2026-12-14 21:08  2026-12-14 21:30        1           1  0.5               1           0  9e2fjlkfk1llhtpqx18o
  mara@example.org  active  2026-12-10 09:12  2026-12-14 20:02        1           1  0.5              14           2  sm25yy6esdyk9n4oln54

  EMAIL             LINKS  LAST SENT
  lost@example.org      2  2026-12-14 21:08
  ```

- `user <email>`: that account's line and its 30 newest events.

  ```
  email        mara@example.org
  id           sm25yy6esdyk9n4oln54
  status       active
  created      2026-12-10 09:12
  last seen    2026-12-14 20:02
  stories      1
  characters   1
  size         0.5 MB
  today        14 requests, 2 runs

  AT                KIND    DETAIL  ADDRESS
  2026-12-10 09:12  signup          203.0.113.7
  ```

- `peek <email> [--story <n>] [--out <file>] --reason "<text>"`: for support. Writes an `audit` row (`peek`, the reason,
  no address) before anything is read or printed, then opens `users/<id>/openquire.db` read-only
  (`new Database(path, { readonly: true })`, never `openDb` or `userRuntime`, so the file is not changed and a database
  that needs a migration is not migrated) and lists the stories (their place in creation order, title, live chapters,
  words) and the characters' names. A database whose schema is too old for today's queries prints "This account's data
  is from an older version and cannot be listed until its owner signs in again." and exits 1. With `--story <n>` it
  writes that story's HTML export to `--out` or `./peek-<id>-<n>.html`, readable by its owner only (0600).

  ```
  N  TITLE           CHAPTERS  WORDS
  1  The Lighthouse         1      6

  characters  Mara
  wrote       /root/peek-sm25yy6esdyk9n4oln54-1.html
  ```

- `suspend <email> --reason "<text>"` and `unsuspend <email> --reason "<text>"`: change the status and write an `audit`
  row; sessions are kept, so a suspended account may sign in, see its account page and download (see "Suspension").
  New requests are held at once; the server stops the account's live runs within a minute (`checkAccounts`), and until
  then a streaming run goes on. Prints "Suspended. The account can still sign in and download its data." or "No longer
  suspended.".
- `delete <email> --reason "<text>" --yes`: `deleteAccount(h, id, 'delete', reason)` (see "Download and deletion").
  Without `--yes` nothing is deleted ("Nothing was deleted: add --yes to delete this account and everything in it.",
  exit 2). The person's session ends at once (the request path finds no account). The running server has its own copy of
  the user's runtime: its idle sweep drops it within a minute (`checkAccounts`); until then a run streaming there goes on.
  Prints "Deleted the account and everything in it.".
- `rotate-master-key --new-key-file <path> --server-stopped`: run with the server stopped (without `--server-stopped`
  nothing changes: "Nothing was changed: stop the server first, then run this again with --server-stopped.", exit 2).
  The flag is trusted, not checked: a server left running keeps sealing new keys with the old master key, and those are
  unreadable after the restart with the new one. The file holds the base64 of exactly 32 bytes ("The new key file must
  hold the base64 of exactly 32 bytes (got <n>)"). For each `users/<id>/` database, in one transaction per user: every
  `connections.api_key` starting `enc:v1:` that opens with the current key is sealed again with the new one (the user id
  as associated data); one that already opens with the new key is counted "already new" and left; one that opens with
  neither is listed unreadable and left. Plain values are not touched. A user database that cannot be opened, is locked
  or has no connections table is listed as failed and the run goes on. So a run stopped halfway can be run again. One
  `audit` row (`rotate-master-key`, account `*`, the counts as reason) is always written. Exits 1 when anything is
  unreadable or failed. Then set the new key in `OPENQUIRE_MASTER_KEY` or its file and start the server. The migration
  backups inside `users/<id>/` are not rewritten: they keep the keys sealed under the old master key, so keep the old
  key as long as those backups (or remove them).

  ```
  users 12, rewritten 9, already new 0, unreadable 1, failed 0

  Unreadable with either key (left as they are):
  USER                  CONNECTION
  9e2fjlkfk1llhtpqx18o           2

  Now start the server with the new key.
  ```

## Public pages (welcome, terms, privacy; hosted/legal.ts, components/hosted/)

Config, all required in hosted mode (the start stops with "Hosted mode needs <NAME>, ..."): `OPENQUIRE_OPERATOR` (the name
of the person or company running the site), `OPENQUIRE_OPERATOR_COUNTRY` (`hosted.operator: { name, country }`) and
`OPENQUIRE_CONTACT`. Examples and tests use "Test Operator" and "Testland", never a real person.

- `/welcome`: the landing page: headline, the **Try it** and **Install it yourself** buttons (the trial line is shown when a
  trial is configured), eight pictures (`static/landing/*.png`, copies of `docs/screenshots/`, lazy-loaded with width and
  height set), "Coming from SillyTavern?" (cards and chat chapters can be imported), "What you should know", the footer; title, description and Open Graph tags (`og:image` is
  `<origin>/landing/workspace.png`). A signed-in visitor goes on to `/`. A signed-out page view of exactly `/` goes here
  (every other path still goes to `/signin`).
- `/terms`, `/privacy`: `src/lib/legal/terms.md` and `privacy.md` (final wording; do not edit) rendered by `legalHtml(which,
  config)`. The Markdown is rendered first and the placeholders `{{origin}}`, `{{operator}}`, `{{country}}` and `{{contact}}`
  are put in afterwards as escaped plain text, so an operator called `<script>` or `*x*` is shown as typed; a placeholder
  with no value throws. The texts are bundled with the server (Vite glob import; the test runner reads them from the
  source tree). A suspended account may read both.
- The footer (`PublicFooter.svelte`) on the landing, both legal pages, the blog and the sign-in page: Blog (when there is
  one, see "Blog and SEO"), Terms, Privacy, Report abuse (`mailto:<contact>`), Source code (`https://github.com/bert42/openquire`).
- The public frame (`frame.ts`): `publicFrame({ locals, url }, config)` is what the chrome shows (`App.PublicFrame`:
  `signedIn`, `blog`, `origin`, `contact`, `repository`). The `(public)` layout (`src/routes/(hosted)/(public)/+layout.server.ts`)
  returns it as `frame`, and `PublicNav`, `PublicFooter` and `PublicShell` read it from the page data
  (`components/hosted/frame.ts`, `frameOf`, which throws outside that layout), so no page load or page passes these on by
  hand; a page that needs the origin for its head tags reads `data.frame.origin`.
- On the request path these pages (and `/landing/…`) resolve with no runtime, no user directory, no rate count and no event,
  with or without a (even forged) cookie; `test/hosted-public.test.ts` checks it.

## Blog and SEO (hosted/blog.ts, hosted/seo.ts, components/hosted/)

A few articles on the hosted site, never a content farm; a self-hosted install has no blog. The posts are not in this
repository: they live in the Ansible repository and are copied to the server, so publishing is an Ansible run.

- Config: `OPENQUIRE_BLOG_DIR` (optional, hosted only; `hosted.blogDir`). Unset: no blog (`/blog…` answers 404, no page
  links it, the sitemap has no posts and robots.txt no `Allow: /blog`). Set but not a readable directory: the start stops
  with "OPENQUIRE_BLOG_DIR must be a readable directory (got "<dir>")".
- The folder: `<dir>/<slug>.md` and `<dir>/images/<file>`. The slug is the file name without `.md` and must match
  `^[a-z0-9]+(-[a-z0-9]+)*$`; other files are ignored. A post starts with front matter between two `---` lines, simple
  `key: value` lines (quotes around a value are dropped; no YAML library):

  ```
  ---
  title: Keeping a cast straight across thirty chapters
  description: The meta description and the list's teaser.
  date: 2026-12-10
  updated: 2026-12-14
  image: cast-library.png
  icon: users
  ---
  ```

  `title`, `description` and `date` (`YYYY-MM-DD`) are required; `updated` (a date), `image` (a file name in
  images/, the social picture) and `icon` are optional. `icon` names the small icon shown beside the title in lists and
  above it on the article: one of `book-open`, `brain`, `compass`, `drama`, `feather`, `key-round`, `library`,
  `lightbulb`, `list-checks`, `map`, `notebook-pen`, `pen-line`, `repeat`, `route`, `scroll-text`, `search-check`,
  `shield-check`, `sparkles`, `users`, `waypoints` (`components/hosted/PostIcon.svelte`); none, or a name not in that
  list, shows the feather. A file with missing or bad front matter is skipped with one
  `console.warn` naming the file and the reason (again only after the file changes); it never breaks the site. A post
  dated after today's UTC date is hidden everywhere (list, page, sitemap, feed) until that day.
- `openBlog` reads the folder on every request, but re-reads (and re-renders) only a file whose modification time or
  size changed, so a copied file shows without a restart. `blogOf(config)` keeps one per folder for the process.
- The body is rendered by `renderMarkdown` with an image resolver only the blog passes: `![alt](images/name.png)`
  becomes `<img src="/blog/images/name.png" alt="alt" loading="lazy">` (a path under images/ whose name breaks the
  picture rule shows the alt text). Story text keeps its own rule. Link other posts as `[text](/blog/slug)`. The posts
  are trusted operator content; raw HTML in them is still escaped like everywhere else.
- Pages and files, all under `src/routes/(hosted)/`, all public (signed out, signed in, suspended), all 404 in local mode:
  - `/blog`: the list, newest first: title, date, description, reading time (words / 220, rounded, at least 1 min).
  - `/blog/<slug>`: the article (title, date and "Updated" when set, reading time, the text), then "Try OpenQuire" (**Try
    it** to `/signin` for a visitor, **Open OpenQuire** to `/` when signed in) and up to three other posts.
  - `/blog/images/<file>`: the name must match `^[a-z0-9][a-z0-9._-]*\.(png|jpe?g|webp)$` and the real path (symlinks
    resolved) must be inside images/; served with its content type and `cache-control: public, max-age=86400`.
  - `/blog/feed.xml`: RSS 2.0 of the visible posts (title, link, guid, pubDate, description), XML-escaped.
  - `/sitemap.xml`: `/welcome`, `/terms`, `/privacy`, and with the blog on `/blog` and each visible post with its
    `lastmod` (updated, else date). Absolute addresses from `OPENQUIRE_ORIGIN`.
  - `/robots.txt`: an allow-list (`/$`, `/welcome`, `/blog` when the blog is on, `/terms`, `/privacy`, `/sitemap.xml`,
    `/landing/`, `/_app/`), `Disallow: /`, then `Sitemap: <origin>/sitemap.xml` (`robotsTxt`).
- Head tags: the list and the article have their title ("Blog · OpenQuire", "<post title> · OpenQuire"), meta
  description, `<link rel="canonical">`, Open Graph (the article: `og:type article`, its image or
  `/landing/workspace.png`, `article:published_time`), `twitter:card summary_large_image` and the feed's
  `<link rel="alternate">`; the article also a JSON-LD `BlogPosting` whose author is `OPENQUIRE_OPERATOR`, written by
  `jsonLdScript` with `<`, `>` and `&` as `\u` escapes. `/welcome`, `/terms` and `/privacy` have their canonical link too.
- Look: `PublicShell.svelte` (header and footer) around the legal texts and the blog; `Prose.svelte` holds the reading
  styles both use (pictures take the column's width, rounded, with a border). With the blog on, the header (landing,
  legal texts, blog) and the footer (also on the sign-in page) link **Blog**; on a phone the header then drops the plain
  "Sign in" link, since **Create account** opens the same form. The landing page also shows the three newest posts
  under "From the blog". Whether to link the blog is asked once per request: the request path sets `locals.blog` (at
  least one visible post) for a signed-in request and for the public pages. The public frame links the blog when it is
  set, and always on `/blog` and `/blog/…` (the list keeps its link while no post is visible yet); inside the app, the
  root layout passes it to the top bar only for a signed-in user, so `Shell.svelte` (and the error page) needs nothing
  from `hosted/`.
- Tests: `test/hosted-blog.test.ts`, `test/hosted-seo.test.ts`, the config and request-path tests; `e2e/blog.e2e.ts`
  (a hosted server with a blog folder on 4438 and one without on 4439) and `e2e/blog-local.e2e.ts` (local mode 404s).

## Running it in a container

The `Containerfile` makes the image in two stages on the official Bun image, pinned to Bun 1.4 (the minor version the repo is
developed and tested with): the first installs with the frozen lockfile and runs `bun run build`; the second holds the
production `node_modules`, `build/`, `package.json`, and `src/`, `scripts/` and `tsconfig.json` (the admin tool runs from source). It
runs as the image's non-root `bun` user and starts `bun ./build`. `.containerignore` keeps the repository's history, tests, local
databases and env files out of the build.

```
podman build -t openquire -f Containerfile .
podman run -d --name openquire -p 127.0.0.1:3000:3000 -v openquire-data:/data --env-file openquire.env openquire
```

The built server listens where `HOST` and `PORT` say; the image sets `HOST=0.0.0.0 PORT=3000 OPENQUIRE_PORT=3000`. Local mode is
unchanged: `bun run start` still sets `HOST=127.0.0.1`, and `config.host` stays `127.0.0.1` (nothing reads it to listen).
Keep the published port on a private address; the proxy in front is what the public reaches.

| Variable | Required? | What it is |
| --- | --- | --- |
| `OPENQUIRE_MODE` | yes | `hosted` |
| `OPENQUIRE_DATA` | yes | the data directory: mount a volume there (`/data` in the example); the accounts database and every user's directory live in it, and the `bun` user (uid 1000) must be able to write to it |
| `OPENQUIRE_ORIGIN` | yes | the public address, e.g. `https://openquire.example.org`; the Host header must match it |
| `ORIGIN` | yes | the same address: SvelteKit's own form check reads it |
| `OPENQUIRE_MASTER_KEY` or `OPENQUIRE_MASTER_KEY_FILE` | exactly one | the base64 of 32 bytes that seals stored API keys |
| `OPENQUIRE_OPERATOR`, `OPENQUIRE_OPERATOR_COUNTRY` | yes | who runs the site; named in the Terms and the Privacy notice |
| `OPENQUIRE_CONTACT` | yes | the address for abuse reports and privacy requests; also the Reply-To of every mail |
| `OPENQUIRE_SMTP_HOST` | one way to send mail | the SMTP server (use this in production) |
| `OPENQUIRE_MAIL_FROM` | with SMTP | the sender, e.g. `OpenQuire <noreply@example.org>` |
| `OPENQUIRE_SMTP_PORT` | no | default 587 (STARTTLS required); 465 means TLS from the start |
| `OPENQUIRE_SMTP_USER` | no | the login; then exactly one of the next two is required |
| `OPENQUIRE_SMTP_PASSWORD` / `OPENQUIRE_SMTP_PASSWORD_FILE` | with a user | the password, or a file holding it (trimmed) |
| `OPENQUIRE_SMTP_TLS_SERVERNAME` | no | the name on the server's certificate when the host is an address |
| `OPENQUIRE_MAIL_DIR` | the other way | write mails to files instead (development and tests only; not with SMTP) |
| `OPENQUIRE_BLOG_DIR` | no | the blog's folder (see "Blog and SEO"); mount it read-only. Unset: no blog |
| `OPENQUIRE_TRUSTED_HOPS`, `OPENQUIRE_TURNSTILE_SECRET` and `_SITEKEY`, the trial's and the limits' variables | no | see the sections above |

**Health check:** `GET /health` answers 200 `ok` (plain text) when `SELECT 1` works on `accounts.db`, else 503 `not ok`. It is public,
needs no session, opens no runtime, is never rate-counted and is exempt from the Host check (a probe calls the container by
address); anything but GET and HEAD answers 405. In local mode it answers 404. The image has no curl; inside it, `bun -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"` is a probe.

**Admin tool:** it runs inside the container, with the server's environment:
`podman exec openquire bun run admin stats` (and the other commands, see "Operator tool").

## Not built yet

The deployment itself (the proxy, the database replication and the monitoring around the image).

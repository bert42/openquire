# OpenQuire roadmap

OpenQuire is a local-first workbench for co-writing long fiction with a language model, chapter by chapter. This file says what exists, what is next and what is planned further out. Dates are when a thing was decided or finished, not promises.

## Principles

- **Open source, AGPL-3.0.** Anyone can run it locally, with a local model or their own API keys. (Decided 2026-12-12.)
- **Your writing is yours.** It stays in a database on your machine.
- **The author decides.** The model drafts, an editor model checks and suggests; nothing changes your text or your notes without your say.

## Done

- **Core workbench:** stories, chapters, story notes, idea pad, brainstorm, guide, draft versions, accept, revisions, import, HTML export.
- **Continuity editor (2026-12-12):** a second model reads a draft or an accepted chapter against the earlier chapters and the story notes and reports problems beside the paragraph; fixes by patch, by a rewrite of chosen paragraphs, or by hand; history; rework of accepted chapters.
- **Story-notes upkeep (2026-12-12):** the editor proposes line-level changes to the notes from a chapter or from the whole story; each is applied, edited or skipped; the notes keep a history.

- **Navigation and Settings (2026-12-12):** a top bar, a Stories page of cards, Settings in tabs, and a guided connection setup that says plainly whether a connection works.
- **Character library, cast and narrator (2026-12-13):** characters are a shared library (name, Personality, Voice, tags, picture); a story has a cast, each member with an optional per-story layer, and a point of view (the narrator or one of the cast); the writer has its own settings, global with a per-story override; a new story picks its characters.
- **Starter characters (2026-12-13):** sixteen ready-made adult characters with portraits, from gentle romance to the not human, to copy into the library.
- **Workspace (2026-12-13):** Guide and Generate first, the draft under them, brainstorm below; a context strip of story notes (a chip per heading, opening the field in place), cast and what a request sends, with the token meter; a point of view per chapter, following the story until chosen, fixed on Accept and kept by a rework; dialogs and selects animate again.
- **Character drafting (2026-12-13):** describe a character in a couple of sentences and the writer drafts the whole sheet - Name, Tags, Personality, Looks and Voice - to edit before Create; an existing sheet is expanded field by field, each change applied or kept by the author; Looks joins Personality and Voice in the sheet, the starter characters and what the writer reads about the cast.
- **Character pictures (2026-12-13):** a portrait made from a character's Looks by a separate pictures connection and style; the author keeps, discards or replaces the candidate, stops a slow one, and follows it from the activity indicator if they leave the sheet.
- **Plan area (2026-12-13):** a story premise and an outline of written and planned chapters; ask the writer "Where next?" or "How could this end?" for three directions, with the whole story as context; take a direction's chapters into the outline, dismiss them, or use a planned card in the guide; accepting the chapter marks that card written.- **Mixing directions (2026-12-14):** a "+" beside each beat and chapter of a direction adds it to a chosen planned chapter or as a new one; what was added is dimmed and a "−" takes it out again.
- **Smaller things (2026-12-14):** a brainstorm answer that is already a chapter can be used as the draft; paragraphs for a rewrite are picked with plain clicks; a draft opens its review with "Review & rework".
- **Getting started (2026-12-14):** a card on the Stories page lists the seven steps to a first saved chapter, ticks them from what exists, and "Show me" opens the right page with the element ringed and a one-line hint.
- **A README for newcomers (2026-12-14):** a short README with screenshots from a demo story, the page-by-page detail moved to `docs/manual.md` and the developer detail to `CONTRIBUTING.md`.

## Next, in this order

Getting ready for the public launch:

1. **A hosted version** to try OpenQuire before installing it: an account, then your own API key, or a small trial. Its design is still open beyond the principles above.

## Later

- **Use as draft from directions:** let any direction's chapter become the draft itself, not only the guide.
- **Ideas assigned to future chapters, plot threads.**
- **Icons** on the story's buttons (Cast, Writer, Editor, Plan, Story notes and the rest).
- **Albums** or categories for stories.
- **Languages:** the interface in several languages; stories written in several languages.
- **Review polish:** a keyboard stepper through findings.

# OpenQuire

**Write long fiction with a language model, chapter by chapter, and stay the author.**

OpenQuire is a writing workbench that runs on your own machine. You plan a story, brainstorm with a co-author model, draft a chapter from a short guide, let a second "editor" model check it against everything written so far, fix what it finds, and keep the chapter. Your stories stay in one file on your disk. It works with a local model or with your own API key.

![The Workspace: the guide, Generate and the draft, with the writer's directions beside them](docs/screenshots/workspace.png)

## Try it without installing

<https://openquire.ai> is the same app, hosted. Sign in with an email address (a new address gets an account), and you get one brainstorm answer, one short chapter and one editor check for free on our key. After that, add your own API key (OpenRouter, OpenAI or any compatible provider) and carry on. Stories there are private, but the operator may check stored content to keep illegal material out; see the [Terms](https://openquire.ai/terms) and the [Privacy notice](https://openquire.ai/privacy). For full privacy, install it locally as described below.

## What it does

- **Bring what you already have.** Import chapters from pasted text, Markdown files or a SillyTavern chat, and SillyTavern character cards as they are. After an import the editor can read the chapters and build the cast: it finds the people in them and drafts a sheet for each, and you choose who to add.
- **A character library.** Characters have a sheet (personality, looks, voice) and a portrait, and are shared between stories. Sixteen ready-made starter characters come with it; the writer can also draft a sheet from two sentences.
- **Characters that keep up with the story.** After many chapters people are no longer who their sheets say. The editor reads the chapters and proposes changes to each sheet, passage by passage; you apply or skip each one.
- **A workspace per story.** Write a guide for the next chapter, press Generate, read the draft, regenerate or edit it, and accept it as the next chapter. A strip above shows what every request sends and how much of the model's context it uses.
- **Brainstorm before you write.** Ask the co-author about the next chapter; turn its answer into the guide.
- **A plan.** Give the story a premise, ask "Where next?" or "How could this end?", and mix the directions it offers, beat by beat, into an outline of planned chapters.
- **An editor that only suggests.** A second model reads a draft against the earlier chapters and your story notes, and reports contradictions beside the paragraph, each with a patch you can apply, rewrite or dismiss. Nothing changes your text without your click.
- **A map of the story.** The editor reads each chapter once and draws what it found: a tension curve with the stretches the story falls into, a constellation of chapters and the people in them, and a circle of everyone the main character met, nearer the more they matter. Nothing is sent until you ask for it.
- **Story notes that keep up.** The editor proposes line-by-line updates to your notes after a chapter; you apply, edit or skip each one.
- **A picture for every story.** With an image model connected, the co-author pictures a scene from the story and paints it for the story's card; characters get portraits the same way.
- **Yours to take away.** Export a story as one self-contained HTML file. Every chapter keeps its revisions.

| | |
|---|---|
| ![The Stories page: a card per story with its cast and a painted scene](docs/screenshots/stories.png) | ![The character library](docs/screenshots/characters.png) |
| Your stories, each with its cast and its own picture | The character library |
| ![The editor's finding beside the paragraph, with its patch](docs/screenshots/review.png) | ![Directions from the writer, with one beat already added to the plan](docs/screenshots/plan.png) |
| The editor's finding, with a patch | Mixing a plan from the writer's directions |

![The Cast page: a person the editor found in the chapters, with a drafted sheet and the buttons Add to cast and Skip](docs/screenshots/cast.png)

The editor found someone in the chapters who had no sheet yet, and drafted one from what the text shows.

![The Map page: a tension curve through ten chapters with two named stretches, and a strip of who was around in each chapter](docs/screenshots/map.png)

The Map: how tense each chapter is, the stretches the story falls into, and who was around.

| | |
|---|---|
| ![The Constellation: a star per chapter in a night sky, with the people as small stars around them](docs/screenshots/map-constellation.png) | ![The Circle: the main character's portrait with eight people around her, coloured by whose side they are on](docs/screenshots/map-circle.png) |
| The same story as a constellation | Who is who: nearer means they matter more |

## Quick start

You need [Bun](https://bun.sh) 1.4 or newer (the version OpenQuire is developed and tested on; older ones are untried).

```
git clone https://github.com/bert42/openquire.git
cd openquire
bun install
bun run start
```

The first start builds the app and prints a few hundred lines; it is ready when the last line says `Listening on http://127.0.0.1:4317/`. Stop it with Ctrl-C. To update: `git pull`, `bun install`, `bun run start` again.

Open <http://127.0.0.1:4317>. The **Getting started** card on the first page walks you through the rest: add a connection, choose the writer and editor models, pick a character, create a story, generate a chapter, edit it, save it.

![The Getting started card](docs/screenshots/getting-started.png)

Tested on macOS and Linux. Windows has not been tried yet.

## Models

A connection is any OpenAI-compatible endpoint: **OpenRouter**, **OpenAI**, a local **Ollama** or **LM Studio** server, or any other address. The key can be typed in or read from an environment variable, in which case it is never stored. The writer and the editor can be different models; a story can have its own.

Every control that calls a model is marked with a small spark, so nothing spends your credits without your click.

## Your data

Everything lives in one SQLite file, by default `~/.local/share/openquire/openquire.db` (set `OPENQUIRE_DB` to move it, `OPENQUIRE_PORT` to change the port). Back it up by copying that file. Before an update changes the database, OpenQuire writes a backup copy beside it.

**OpenQuire is for one person on one machine.** The server listens on `127.0.0.1` only and has no login. Do not expose it to a network; to reach it from another of your machines, use an SSH tunnel (`ssh -L 4317:127.0.0.1:4317 <host>`). Change the port with `OPENQUIRE_PORT` and start with `bun run start`, which builds for that port. The `Containerfile` in the repository builds the hosted site's image and is not meant for running OpenQuire at home.

## More

- [The manual](docs/manual.md): every page and what it does.
- [ROADMAP.md](ROADMAP.md): what exists and what is planned.
- [CONTRIBUTING.md](CONTRIBUTING.md): running the tests, the code layout, and how to contribute.

## Licence

[AGPL-3.0](LICENSE).

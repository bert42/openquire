# starters

Ready-made characters shipped with OpenQuire, offered on the Characters page. Picking one copies it into the user's library as an ordinary character (`characters/service.ts` `addStarter`); after that it is theirs to change or delete, and nothing links it back here.

- `characters.json`: the sheets (band, rating, name, a line for the card, tags, Personality, Looks, Voice, and a `sample`: a few lines of the character in a story, 80 to 400 characters, shown in the starter's detail window on the Characters page and never copied into the library). `pictures/<slug>.webp`: the portrait, 768 px.
- **Every starter is an adult, without exception.** Each Personality states an age or plainly says the character is long grown; each portrait must show an unmistakable adult, clothed. A test checks the sheets; pictures are checked by eye before they are added.
- Sheets describe a person, never an explicit scene. `rating` is `general` or `mature`; with `OPENQUIRE_STARTERS=general` only general ones are offered (meant for a hosted trial), and `/starters/<slug>/picture` answers 404 for a starter that is not offered (`data.characters.starterOffered`).
- `index.ts` is plain data and filtering; `pictures.ts` needs Vite (`import.meta.glob`), so only routes import it, never code that unit tests load.
- The portraits were generated with OpenAI's gpt-image-2 (2026-12-13). OpenAI assigns the rights in generated images to the user, for personal and commercial use within its terms and content policy (checked by Bert, 2026-12-13); they ship under the repository's licence.
- To add one: an entry in the JSON (sample included), a 768 px WebP under `pictures/` with the same slug.

# src/lib/text

Pure text rules with no dependencies, shared by the server and the browser so both sides apply one implementation.

- `paragraphs.ts`: the paragraph rule of a draft's text. `splitText` cuts a text into numbered blocks separated by blank
  lines, keeping the exact `lead` and each block's `gap`; `joinText` is its inverse (`joinText(splitText(t)) === t`,
  CRLF and trailing whitespace included). The server's `review/paragraphs.ts` re-exports it; the review screen's model
  (`#lib/client/review-model`) joins a hand-edited paragraph back with it.
- `quote.ts`: the quote normalisation shared by the server's `locateQuote` and the review screen's highlight.
- `headings.ts`: the notes' heading rule, shared by the suggestions engine and the Workbench's strip.
- `cast-line.ts`: the cast line of a story card.
- `same-name.ts`: when two names count as the same.
- `banned.ts`: a story's banned phrases. `parseBanned` reads the box (one phrase per line), `bannedProblem` is the
  save's refusal (over 100 phrases, or one over 80 characters), `bannedInstruction` what the writer is told,
  `findBanned` the search in a text (any case, any spacing, whole words, the longer of two overlapping phrases) and
  `bannedLine` the line under a draft.
- `st-card.ts`: writing a SillyTavern character card from a sheet. `cardDescription` merges Personality, Looks
  ("Appearance:") and Voice ("Voice:"); `cardJson(sheet, 2 | 3)` is the card object, with the three fields kept apart
  under `data.extensions.openquire`; `embedCard(png, sheet)` writes it into a PNG as a `chara` (version 2) and a `ccv3`
  (version 3) tEXt chunk before IEND, replacing card chunks already there; `cardFileName` is the download's name. No
  Node APIs: the browser builds the file. The server's `import/st-card.ts` reads cards.
- `titles.ts`: the chapter title rule. `extractTitle` finds the first heading (levels 1 to 3) among the first five
  non-empty lines, `stripLeadingHeading` removes it, and `setTitle` writes a title back as that heading (the chapter
  page's Title box).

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
- `titles.ts`: the chapter title rule. `extractTitle` finds the first heading (levels 1 to 3) among the first five
  non-empty lines, `stripLeadingHeading` removes it, and `setTitle` writes a title back as that heading (the chapter
  page's Title box).

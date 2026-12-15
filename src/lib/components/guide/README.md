# guide components

The interface of the getting-started checklist (the progress itself is read by the server's guide module, the step list and Show me links are in `src/lib/client/guide.ts`).

- `GettingStarted.svelte`: the card on the Stories page (`#getting-started`, a line per step with `data-step`, `data-done`, `data-next`), and the `#getting-started-toggle` button that shows it again. Open by default until finished or hidden; the hidden choice is read from `localStorage` after mount.
- `GuideRing.svelte`: mounted once in `Shell.svelte`. When the address has `?guide=<step>` and the page holds an element with `data-guide` naming that step (a space-separated list is allowed), it scrolls to it, sets `data-guide-active` (the ring, styled here) and shows the hint (`#guide-hint`, `role="status"`). A click or key press inside the element, Escape, or leaving the page ends it, and the `guide` parameter is taken out of the address with `replaceState`. A closed `<details>` that holds the element is opened. Reduced motion turns off the pulse and the smooth scroll.

Pages only carry the `data-guide` attribute; they know nothing else about the guide.

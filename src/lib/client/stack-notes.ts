import type { ActionReturn } from 'svelte/action';

/** One block of margin notes: where it would sit by itself (its paragraph's top) and how tall it is. */
export type NoteBox = { top: number; height: number };

/**
 * How far each block of margin notes has to move down so that none overlaps the one before it. A block starts at its
 * paragraph's top when there is room, else right under the previous block. Empty blocks (height 0) take no room.
 * @param boxes the blocks top to bottom, in one coordinate system
 * @param gap room kept between two blocks
 * @returns one shift (0 or more) per block
 */
export function stackOffsets(boxes: NoteBox[], gap = 0): number[] {
  let floor = -Infinity;
  return boxes.map(({ top, height }) => {
    if (!(height > 0)) return 0;
    const at = Math.max(top, floor);
    floor = at + height + gap;
    return at - top;
  });
}

/** The layout with the notes beside the text (below this the notes sit under their paragraph, in the flow). */
const WIDE = '(min-width: 900px)';

/**
 * Svelte action for the review grid: takes each row's notes (`.para-notes-inner` in its `.para-notes` cell) out of
 * the row's height, so a tall card no longer leaves a gap under a short paragraph, and stacks them down the margin
 * without overlap. It sets `data-stacked` on the node (the styles take the notes out of the flow only then), a
 * `--note-shift` on each block, and `--notes-overflow` on the node: the room the last blocks need below the last row.
 * It lays out again when the node or a block changes size or the rows change. Below 900 px it does nothing.
 * @param node the element that holds the rows
 */
export function stackNotes(node: HTMLElement): ActionReturn {
  const wide = window.matchMedia(WIDE);
  let frame = 0;
  let watched = new Set<HTMLElement>();

  /** Measures every block, then writes the shifts. */
  const layout = (): void => {
    frame = 0;
    const inners = [...node.querySelectorAll<HTMLElement>('.para-notes-inner')];
    for (const el of watched) if (!inners.includes(el)) sizes.unobserve(el);
    for (const el of inners) if (!watched.has(el)) sizes.observe(el);
    watched = new Set(inners);
    if (!wide.matches) {
      delete node.dataset.stacked;
      node.style.removeProperty('--notes-overflow');
      for (const el of inners) el.style.removeProperty('--note-shift');
      return;
    }
    node.dataset.stacked = '';
    const boxes = inners.map((el) => ({ top: (el.parentElement ?? el).getBoundingClientRect().top, height: el.offsetHeight }));
    const shifts = stackOffsets(boxes);
    const lastRow = [...node.querySelectorAll<HTMLElement>('.para-row')].at(-1);
    const end = lastRow ? lastRow.getBoundingClientRect().bottom : 0;
    let over = 0;
    inners.forEach((el, i) => {
      const box = boxes[i];
      const shift = shifts[i] ?? 0;
      el.style.setProperty('--note-shift', `${Math.round(shift)}px`);
      if (box && box.height > 0) over = Math.max(over, box.top + shift + box.height - end);
    });
    node.style.setProperty('--notes-overflow', `${Math.max(0, Math.ceil(over))}px`);
  };

  /** Lays out once in the next frame, however many changes asked for it. */
  const schedule = (): void => {
    if (!frame) frame = requestAnimationFrame(layout);
  };

  const sizes = new ResizeObserver(schedule);
  const rows = new MutationObserver(schedule);
  sizes.observe(node);
  rows.observe(node, { childList: true, subtree: true });
  wide.addEventListener('change', schedule);
  layout();

  return {
    destroy() {
      if (frame) cancelAnimationFrame(frame);
      sizes.disconnect();
      rows.disconnect();
      wide.removeEventListener('change', schedule);
    }
  };
}

import type { ActionReturn } from 'svelte/action';

/** Default cap of an auto-growing textarea, as a share of the viewport height. */
export const AUTOGROW_MAX = 0.6;

/**
 * Fits a textarea's height to its content, up to a share of the viewport, then it scrolls. Never moves the caret,
 * the textarea's own scroll position or the page's.
 * @param ta the textarea
 * @param share the cap, as a share of the viewport height
 */
export function fit(ta: HTMLTextAreaElement, share: number = AUTOGROW_MAX): void {
  const max = Math.round(window.innerHeight * share);
  // Already at the cap and still overflowing (a long chapter): nothing to resize. Collapsing it to measure would drop
  // its inner scroll position, and the browser would then re-scroll the caret line to the bottom edge on every key.
  if (ta.clientHeight >= max - 1 && ta.scrollHeight > ta.clientHeight) {
    ta.style.overflowY = 'auto';
    return;
  }
  // Re-measuring needs a momentary collapse; keep the inner and page scroll positions across it.
  const innerTop = ta.scrollTop;
  const pageY = window.scrollY;
  ta.style.height = 'auto';
  const h = ta.scrollHeight;
  ta.style.height = `${Math.min(h, max)}px`;
  ta.style.overflowY = h > max ? 'auto' : 'hidden';
  ta.scrollTop = innerTop;
  if (window.scrollY !== pageY) window.scrollTo(window.scrollX, pageY);
}

/**
 * Svelte action: the textarea grows with its content as you type, up to a share of the viewport height.
 * @param node the textarea
 * @param max the cap, as a share of the viewport height (default 0.6)
 */
export function autogrow(node: HTMLTextAreaElement, max?: number): ActionReturn<number | undefined> {
  let share = max ?? AUTOGROW_MAX;
  const onInput = () => fit(node, share);
  node.addEventListener('input', onInput);
  fit(node, share);
  return {
    update(next) {
      share = next ?? AUTOGROW_MAX;
      fit(node, share);
    },
    destroy() {
      node.removeEventListener('input', onInput);
    },
  };
}

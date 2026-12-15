import type { ActionReturn } from 'svelte/action';

/** Pixels below the visible band that still count as "in view". */
const FOLLOW_SLACK = 40;

/** The element that scrolls for a followed element: its nearest scrollable ancestor, else the page. */
function scrollerOf(el: HTMLElement): Element {
  for (let node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === 'auto' || oy === 'scroll') return node;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** Whether a scroller is the page itself. */
const isPage = (scroller: EventTarget | null) =>
  scroller === (document.scrollingElement ?? document.documentElement) || scroller === document.body || scroller === document;

/** The visible band of a scroller, in viewport coordinates. */
function viewportOf(scroller: Element): { top: number; bottom: number } {
  if (isPage(scroller)) return { top: 0, bottom: window.innerHeight };
  const r = scroller.getBoundingClientRect();
  return { top: r.top, bottom: r.top + scroller.clientHeight };
}

/** Whether an element's bottom edge is inside its scroller's visible band (with a little slack below). */
function bottomInView(el: HTMLElement): boolean {
  const v = viewportOf(scrollerOf(el));
  const b = el.getBoundingClientRect().bottom;
  return b >= v.top && b <= v.bottom + FOLLOW_SLACK;
}

/**
 * Svelte action: while text streams into the node, keeps its bottom edge in view, but only if that edge was in view
 * (within 40 px below the visible band) before it grew. It scrolls the node's scroller (its nearest scrollable
 * ancestor, else the page) just enough, never past the node; scrolling the edge out of view stops following, and
 * scrolling it back resumes.
 * @param node the growing element
 * @param tick anything that changes whenever the node has grown (the streamed text, say)
 */
export function followTail(node: HTMLElement, tick: unknown): ActionReturn<unknown> {
  void tick;
  let following = bottomInView(node);

  /** The user (or anything) scrolled: re-read whether the edge is in view, if it was the node's scroller. */
  const onScroll = (e: Event) => {
    const scroller = scrollerOf(node);
    if (scroller === e.target || (isPage(scroller) && isPage(e.target))) following = bottomInView(node);
  };
  document.addEventListener('scroll', onScroll, true);

  return {
    update() {
      if (following) {
        const scroller = scrollerOf(node);
        const below = node.getBoundingClientRect().bottom - viewportOf(scroller).bottom;
        if (below > 0) scroller.scrollTop += below;
      }
      following = bottomInView(node);
    },
    destroy() {
      document.removeEventListener('scroll', onScroll, true);
    },
  };
}

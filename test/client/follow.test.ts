import { afterEach, beforeEach, expect, test } from 'bun:test';
import { followTail } from '#lib/client/follow';
import { startDom, stopDom } from './dom';

beforeEach(() => startDom());
afterEach(async () => {
  await stopDom();
});

/**
 * Fakes layout for a followed element: it spans [top, bottom] in its scroller's content and the scroller shows
 * [scrollTop, scrollTop + viewport]. The page (or the container) has more content below the element. Each append
 * makes the element taller and tells the action, as a Svelte update with a new tick would.
 */
function layout(el: HTMLElement, scroller: HTMLElement, opts: { top: number; bottom: number; content: number; viewport: number; page: boolean }) {
  let scrollTop = 0;
  let bottom = opts.bottom;
  let tick = 0;
  const origin = opts.page ? 0 : 50; // where a container sits in the viewport
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => (scrollTop = Math.max(0, Math.min(v, opts.content - opts.viewport))),
  });
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => opts.content });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => opts.viewport });
  if (opts.page) {
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => opts.viewport });
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => scroller });
  } else {
    scroller.getBoundingClientRect = () => ({ top: origin, bottom: origin + opts.viewport, left: 0, right: 0, width: 0, height: opts.viewport, x: 0, y: origin, toJSON() {} }) as DOMRect;
  }
  el.getBoundingClientRect = () => {
    const t = origin + opts.top - scrollTop;
    const b2 = origin + bottom - scrollTop;
    return { top: t, bottom: b2, left: 0, right: 0, width: 0, height: b2 - t, x: 0, y: t, toJSON() {} } as DOMRect;
  };
  const action = followTail(el, tick);
  return {
    append(by: number) {
      bottom += by;
      opts.content += by;
      el.insertAdjacentHTML('beforeend', '<p>more</p>');
      action.update?.(++tick);
    },
    scrollTo(v: number, target: EventTarget) {
      scroller.scrollTop = v;
      target.dispatchEvent(new Event('scroll', { bubbles: target === document }));
    },
  };
}

test("follow keeps the streaming element's bottom in view, never the page bottom below it", () => {
  // The streaming reply ends at 700px; the guide and draft cards below it make the page 2000px tall.
  document.body.innerHTML = '<div id="messages"><article id="s"><p>start</p></article></div><section id="guide" style="height:1200px"></section>';
  const s = document.querySelector('#s') as HTMLElement;
  const page = document.documentElement;
  const geo = layout(s, page, { top: 100, bottom: 700, content: 2000, viewport: 768, page: true });

  geo.append(200); // bottom at 900: 132px below the fold
  expect(page.scrollTop).toBe(132); // just enough to show the bottom edge, not 1232 (the page bottom)

  geo.append(50);
  expect(page.scrollTop).toBe(182);

  // The user scrolls up: the bottom edge leaves the view, following stops.
  geo.scrollTo(0, document);
  geo.append(100);
  expect(page.scrollTop).toBe(0);

  // Back where the bottom edge shows: following resumes.
  geo.scrollTo(300, document); // bottom (1050) is at 750 in the viewport
  geo.append(100);
  expect(page.scrollTop).toBe(382);

  // Scrolled past the element (reading the draft below): appends never pull the page back up or down.
  geo.scrollTo(1300, document);
  geo.append(100);
  expect(page.scrollTop).toBe(1300);
});

test('follow inside a scroll container stops when the user scrolls up and resumes at the edge', () => {
  document.body.innerHTML = '<div id="box" style="overflow-y: auto"><div id="s"><p>start</p></div><div style="height:500px"></div></div>';
  const s = document.querySelector('#s') as HTMLElement;
  const box = document.querySelector('#box') as HTMLElement;
  const geo = layout(s, box, { top: 0, bottom: 180, content: 700, viewport: 200, page: false });

  geo.append(100); // bottom at 280, viewport shows 0..200
  expect(box.scrollTop).toBe(80);

  // A small nudge (under 40px) keeps following.
  geo.scrollTo(60, box); // bottom 20px below the band
  geo.append(10);
  expect(box.scrollTop).toBe(90);

  geo.scrollTo(0, box); // bottom 90px below the band: stop
  geo.append(10);
  expect(box.scrollTop).toBe(0);
});

test('an element whose end starts out of view is not followed until the user scrolls to it', () => {
  document.body.innerHTML = '<article id="s"><p>start</p></article>';
  const s = document.querySelector('#s') as HTMLElement;
  const page = document.documentElement;
  const geo = layout(s, page, { top: 100, bottom: 1000, content: 2000, viewport: 768, page: true });
  geo.append(100);
  expect(page.scrollTop).toBe(0);
});


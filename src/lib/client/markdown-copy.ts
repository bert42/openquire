import type { ActionReturn } from 'svelte/action';

// Copy keeps Markdown: a selection inside a rendered Markdown area (the brainstorm answer, the draft read view, the
// chapter read view) is copied as Markdown text plus its HTML, and "Save selection to pad" uses the same conversion.

/** Parents whose whitespace-only text children are layout, not content. */
const BLOCK_PARENTS = new Set(['UL', 'OL', 'BLOCKQUOTE', 'DIV', 'ARTICLE', 'SECTION', 'BODY']);
/** Inline elements: text inside them continues the line of what comes before. */
const INLINE = new Set(['STRONG', 'B', 'EM', 'I', 'A', 'DEL', 'S', 'SPAN', 'U', 'MARK', 'SMALL', 'SUB', 'SUP']);

const ELEMENT = 1;
const TEXT = 3;
const FRAGMENT = 11;

/**
 * True when a node begins a line of the output (first in its block, or right after a <br> or a block).
 * @param node a text node or an inline element
 */
function startsLine(node: Node): boolean {
  const prev = node.previousSibling;
  if (prev) return prev.nodeName === 'BR' || (prev.nodeType === ELEMENT && !INLINE.has(prev.nodeName) && prev.nodeName !== 'CODE' && prev.nodeName !== 'IMG' && prev.nodeName !== 'INPUT');
  const p = node.parentNode;
  return !p || p.nodeType === FRAGMENT || !INLINE.has(p.nodeName) || startsLine(p);
}

/**
 * Escapes literal Markdown in text: inline characters everywhere, block markers only where a line starts.
 * @param t the text
 * @param atStart whether the text begins a line
 */
function escapeText(t: string, atStart: boolean): string {
  const s = t.replace(/[\\*_`\[\]]/g, '\\$&');
  const block = (ws: string, tok: string, rest: string) => ws + (tok === '>' ? '\\>' : /^\d/.test(tok) ? tok.slice(0, -1) + '\\.' : '\\' + tok) + rest;
  const re = /^([ \t]*)(#{1,6}(?= |$)|[-+](?= |$)|>|\d+\.(?= |$))(.*)$/gm;
  return s.replace(re, (m: string, ws: string, tok: string, rest: string, off: number) => (off === 0 && !atStart ? m : block(ws, tok, rest)));
}

/**
 * The longest run of backticks in a string.
 * @param s the text
 */
const maxTicks = (s: string): number => Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));

/**
 * The children of a node rendered one after another.
 * @param node the parent
 */
const kids = (node: Node): string => Array.from(node.childNodes, (c) => render(c)).join('');

/**
 * A GFM pipe table.
 * @param el the table
 */
function table(el: Element): string {
  const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.children)
      .filter((c) => c.tagName === 'TH' || c.tagName === 'TD')
      .map((c) => kids(c).trim().replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')),
  );
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (!rows.length || !cols) return '';
  const line = (r: string[]) => '| ' + Array.from({ length: cols }, (_, i) => r[i] || '').join(' | ') + ' |';
  const out = [line(rows[0]!), line(Array<string>(cols).fill('---')), ...rows.slice(1).map(line)];
  return out.join('\n') + '\n\n';
}

/**
 * Wraps inline content in a Markdown mark; whitespace at its edges stays outside, and empty content gives nothing.
 * @param inner the rendered content
 * @param m the mark (**, *, ~~ or `)
 */
function mark(inner: string, m: string): string {
  const t = inner.trim();
  if (!t) return inner;
  const lead = inner.slice(0, inner.indexOf(t));
  return lead + m + t + m + inner.slice(lead.length + t.length);
}

/**
 * One list item: its marker, its text, and continuation lines indented under it.
 * @param li the item
 * @param marker "- " or "<n>. "
 */
function item(li: Element, marker: string): string {
  const text = kids(li).trim().replace(/\n{2,}/g, '\n').replace(/^(\[[ x]\]) +/, '$1 ');
  return marker + text.split('\n').map((l, i) => (i === 0 || l === '' ? l : '  ' + l)).join('\n');
}

/**
 * A list's items, one per line, numbered from its start attribute when ordered.
 * @param el the UL or OL
 */
function list(el: Element): string {
  const ordered = el.tagName === 'OL';
  let n = ordered ? parseInt(el.getAttribute('start') || '1', 10) : 0;
  if (ordered && Number.isNaN(n)) n = 1;
  const lines: string[] = [];
  for (const li of Array.from(el.children)) {
    if (li.tagName !== 'LI') continue;
    lines.push(item(li, ordered ? n++ + '. ' : '- '));
  }
  return lines.join('\n') + '\n\n';
}

/**
 * One DOM node as Markdown text.
 * @param node the node
 */
function render(node: Node): string {
  if (node.nodeType === TEXT) {
    const t = node.textContent || '';
    const p = node.parentNode;
    const blockLevel = !p || p.nodeType === FRAGMENT || BLOCK_PARENTS.has(p.nodeName);
    return blockLevel && t.trim() === '' ? '' : escapeText(t, startsLine(node));
  }
  if (node.nodeType !== ELEMENT && node.nodeType !== FRAGMENT) return '';
  if (node.nodeType === FRAGMENT) return kids(node);
  const el = node as Element;
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return '#'.repeat(Number(tag[1])) + ' ' + kids(el).trim() + '\n\n';
  switch (tag) {
    case 'P':
      return kids(el).trim() + '\n\n';
    case 'UL':
    case 'OL':
      return list(el);
    case 'LI':
      // a fragment that starts inside a list item has lost its list
      return item(el, '- ') + '\n';
    case 'STRONG':
    case 'B':
      return mark(kids(el), '**');
    case 'EM':
    case 'I':
      return mark(kids(el), '*');
    case 'DEL':
    case 'S':
      return mark(kids(el), '~~');
    case 'IMG': {
      const src = el.getAttribute('src');
      if (!src) return '';
      const alt = (el.getAttribute('alt') || '').replace(/[[\]]/g, '\\$&');
      return '![' + alt + '](' + src.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29') + ')';
    }
    case 'INPUT':
      if ((el.getAttribute('type') || '').toLowerCase() !== 'checkbox') return '';
      return el.hasAttribute('checked') || (el as HTMLInputElement).checked ? '[x] ' : '[ ] ';
    case 'TABLE':
      return table(el);
    case 'CODE': {
      const code = el.textContent || '';
      if (code.trim() === '') return code;
      const ticks = maxTicks(code);
      const d = '`'.repeat(ticks + 1);
      const pad = ticks && (code.startsWith('`') || code.endsWith('`')) ? ' ' : '';
      return ticks ? d + pad + code + pad + d : mark(code, '`');
    }
    case 'PRE': {
      const code = el.textContent || '';
      const c = el.querySelector('code');
      const lang = c && /(?:^|\s)language-([\w+#.-]+)/.exec(c.getAttribute('class') || '');
      const fence = '`'.repeat(Math.max(3, maxTicks(code) + 1));
      return fence + (lang ? lang[1] : '') + '\n' + code.replace(/\n+$/, '') + '\n' + fence + '\n\n';
    }
    case 'BLOCKQUOTE':
      return (
        kids(el)
          .trim()
          .split('\n')
          .map((l) => (l === '' ? '>' : '> ' + l))
          .join('\n') + '\n\n'
      );
    case 'BR':
      return '\n';
    case 'HR':
      return '* * *\n\n';
    case 'A': {
      const text = kids(el);
      const href = el.getAttribute('href');
      return href && text.trim() ? '[' + text.trim() + '](' + href + ')' : text;
    }
    default:
      return kids(el);
  }
}

/**
 * Markdown for a fragment of rendered Markdown (what a Range's cloneContents gives).
 * @param fragment the selected fragment
 * @returns the Markdown text, trimmed, with no more than one blank line in a row
 */
export function htmlToMarkdown(fragment: DocumentFragment): string {
  return render(fragment).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The fragment a range selects; a range inside one list gets that list around it, so items keep their markers and
 * numbers.
 * @param range the selected range
 */
function fragmentOf(range: Range): DocumentFragment {
  const frag = range.cloneContents();
  const anc = range.commonAncestorContainer;
  if (anc.nodeType !== ELEMENT || ((anc as Element).tagName !== 'UL' && (anc as Element).tagName !== 'OL')) return frag;
  const listEl = anc as Element;
  const wrap = listEl.cloneNode(false) as Element;
  if (listEl.tagName === 'OL') {
    let start = parseInt(listEl.getAttribute('start') || '1', 10);
    if (Number.isNaN(start)) start = 1;
    let skipped = 0;
    for (const li of Array.from(listEl.children)) {
      if (li.tagName !== 'LI') continue;
      let hit = true;
      try {
        hit = range.intersectsNode(li);
      } catch {
        hit = true;
      }
      if (hit) break;
      skipped++;
    }
    wrap.setAttribute('start', String(start + skipped));
  }
  wrap.appendChild(frag);
  const out = document.createDocumentFragment();
  out.appendChild(wrap);
  return out;
}

/** The selection's Markdown and HTML. */
export type SelectedText = { markdown: string; html: string };

/**
 * The Markdown and HTML of the current selection when all of it lies inside an element.
 * @param area the element the selection must lie in
 * @param sel the selection; defaults to the window's
 * @returns null when nothing is selected, the selection reaches outside area, or it holds no text
 */
export function selectionIn(area: Element, sel: Selection | null = window.getSelection()): SelectedText | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!area.contains(range.commonAncestorContainer)) return null;
  const frag = fragmentOf(range);
  const box = document.createElement('div');
  box.appendChild(frag.cloneNode(true));
  const markdown = htmlToMarkdown(frag);
  return markdown === '' ? null : { markdown, html: box.innerHTML };
}

/**
 * Svelte action for a rendered-Markdown container: copying a selection that lies wholly inside it puts the Markdown
 * in text/plain and the HTML in text/html. Any other copy keeps the browser's default.
 * @param node the container
 */
export function markdownCopy(node: HTMLElement): ActionReturn {
  /** Replaces the clipboard contents of a copy from inside the node. */
  const onCopy = (e: ClipboardEvent) => {
    const data = e.clipboardData;
    if (!data) return;
    const picked = selectionIn(node);
    if (!picked) return;
    data.setData('text/plain', picked.markdown);
    data.setData('text/html', picked.html);
    e.preventDefault();
  };
  document.addEventListener('copy', onCopy);
  return {
    destroy() {
      document.removeEventListener('copy', onCopy);
    },
  };
}

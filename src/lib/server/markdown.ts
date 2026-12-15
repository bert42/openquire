import { Marked } from 'marked';

/**
 * Escapes text for safe inclusion in HTML.
 * @param s plain text
 * @returns the text with &, <, >, " and ' escaped
 */
export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** True for URLs that are relative, # anchors, or http(s)/mailto. Anything else (javascript:, data:, ...) is unsafe. */
function safeUrl(href: string): boolean {
  const u = href.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  return !scheme || ['http', 'https', 'mailto'].includes(scheme[1]!.toLowerCase());
}

const md = new Marked({
  renderer: {
    // Raw HTML is shown as text, never rendered.
    html: ({ text }) => escapeHtml(text),
    // Links and images with unsafe URLs become plain text (returning false keeps the default renderer).
    link(token) {
      return safeUrl(token.href) ? false : this.parser.parseInline(token.tokens);
    },
    image(token) {
      return safeUrl(token.href) ? false : escapeHtml(token.text);
    },
  },
});

/**
 * Renders Markdown to HTML. Raw HTML in the input is escaped, not rendered.
 * @param src Markdown source
 * @returns HTML string
 */
export function renderMarkdown(src: string): string {
  return md.parse(src, { async: false });
}

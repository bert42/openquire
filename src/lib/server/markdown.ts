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

/** Options of renderMarkdown that only some callers use. */
export type MarkdownOptions = {
  /**
   * Where an image's picture comes from: given the written address (already checked as safe), the src to use, or null to
   * show the alt text instead. With it, images get `loading="lazy"`. Only the blog passes one.
   */
  image?: (href: string) => string | null;
};

/**
 * A renderer like the default one whose images go through a resolver and load lazily.
 * @param resolve the image resolver (see MarkdownOptions.image)
 */
function withImages(resolve: (href: string) => string | null): Marked {
  return new Marked({
    renderer: {
      html: ({ text }) => escapeHtml(text),
      link(token) {
        return safeUrl(token.href) ? false : this.parser.parseInline(token.tokens);
      },
      image(token) {
        const src = safeUrl(token.href) ? resolve(token.href) : null;
        if (src === null) return escapeHtml(token.text);
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(token.text)}"${title} loading="lazy">`;
      },
    },
  });
}

/**
 * Renders Markdown to HTML. Raw HTML in the input is escaped, not rendered.
 * @param src Markdown source
 * @param options an image resolver (the blog only); without one images render as before
 * @returns HTML string
 */
export function renderMarkdown(src: string, options: MarkdownOptions = {}): string {
  if (options.image) return withImages(options.image).parse(src, { async: false });
  return md.parse(src, { async: false });
}

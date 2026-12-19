import { escapeHtml, renderMarkdown } from '../markdown';
import type { StoryRow } from '../stories/repo';
import type { ChapterRow } from '../storyline/repo';
import { stripLeadingHeading } from '#lib/text/titles';

const STYLE = `
  :root { --bg: #f7f1e8; --glow: #fffaf1; --ink: #241f1a; --dim: #776b5f; --accent: #a4472b; --accent-soft: #8a3d27; --rule: #e2d8ca; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #14100f; --glow: #241b18; --ink: #e8ddd4; --dim: #9a8c80; --accent: #c86b4a; --accent-soft: #e0a07f; --rule: #2c2320; }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: radial-gradient(1200px 600px at 50% -10%, var(--glow) 0%, var(--bg) 60%) no-repeat var(--bg); color: var(--ink); font-family: "Source Serif 4", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif; line-height: 1.72; font-size: 19px; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 3.2rem 1.4rem 6rem; }
  header { text-align: center; border-bottom: 1px solid var(--rule); padding-bottom: 1.8rem; margin-bottom: 2.6rem; }
  .kicker, .toc-label, .ch-no { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: 0.28em; text-transform: uppercase; font-size: 0.66rem; color: var(--dim); }
  .kicker { margin-bottom: 1.1rem; }
  h1 { font-size: 2.15rem; line-height: 1.15; margin: 0 0 0.6rem; font-weight: 600; letter-spacing: 0.01em; }
  .byline { font-size: 0.82rem; color: var(--accent-soft); font-style: italic; }
  .lede { color: var(--dim); font-style: italic; text-align: center; font-size: 0.95rem; margin: 1.6rem auto 0; max-width: 30rem; }
  nav.toc { text-align: center; margin-bottom: 3rem; padding-bottom: 2rem; border-bottom: 1px solid var(--rule); }
  nav.toc ol { list-style: none; margin: 0.9rem 0 0; padding: 0; }
  nav.toc a { display: inline-block; color: var(--ink); text-decoration: none; padding: 0.12rem 0; font-size: 0.95rem; }
  nav.toc a:hover, nav.toc a:focus-visible { color: var(--accent); }
  section { margin-bottom: 4rem; }
  h2 { text-align: center; font-size: 1.6rem; line-height: 1.2; font-weight: 600; margin: 0 0 2rem; }
  h2 .ch-no { display: block; margin-bottom: 0.7rem; font-weight: 400; }
  h3, h4, h5, h6 { font-size: 1.05rem; margin: 2rem 0 0.8rem; }
  main p { margin: 0 0 1.35rem; }
  main p.first::first-letter { font-size: 3.4rem; line-height: 0.8; float: left; padding: 0.32rem 0.6rem 0 0; color: var(--accent); font-weight: 600; }
  .break { text-align: center; color: var(--accent); letter-spacing: 0.5em; margin: 2.4rem 0; font-size: 0.9rem; }
  em { color: var(--accent-soft); font-style: italic; }
  a { color: var(--accent); }
  blockquote { margin: 0 0 1.35rem; padding-left: 1.1rem; border-left: 2px solid var(--rule); color: var(--dim); font-style: italic; }
  img { max-width: 100%; }
  .close { margin-top: 3.2rem; padding-top: 1.8rem; border-top: 1px solid var(--rule); color: var(--accent); text-align: center; letter-spacing: 0.5em; font-size: 0.9rem; }
  .close .tag { margin-top: 1.4rem; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.62rem; letter-spacing: 0.2em; text-transform: uppercase; color: var(--dim); }
  .close .tag a { color: inherit; text-decoration: none; border-bottom: 1px solid var(--rule); }
  .close .tag a:hover, .close .tag a:focus-visible { color: var(--accent); }
  @media (max-width: 480px) { body { font-size: 17px; } h1 { font-size: 1.8rem; } }
  @media print {
    :root { --bg: #fff; --glow: #fff; --ink: #000; --dim: #444; --accent: #000; --accent-soft: #000; --rule: #bbb; }
    body { background: #fff; font-size: 11.5pt; }
    .wrap { max-width: none; padding: 0; }
    section { break-before: page; }
    h2 { break-after: avoid; }
  }
`;

/**
 * Moves heading levels in a chapter body down two steps (h1→h3, h2→h4, ... capped at h6),
 * so they sit under the chapter's own h2 and the story's h1.
 * @param html rendered chapter body (raw HTML in the source is already escaped, so every tag here came from Markdown)
 */
export function demoteHeadings(html: string): string {
  return html.replace(/<(\/?)h([1-6])(?=[\s>])/g, (_m, slash: string, level: string) => `<${slash}h${Math.min(Number(level) + 2, 6)}`);
}

/** The story's end: the ornament, and where it was written. */
const CLOSE = '<div class="close"><span aria-hidden="true">— • —</span><div class="tag">Written with <a href="https://openquire.ai/">OpenQuire</a></div></div>';

/**
 * Dresses a rendered chapter body for reading: the first paragraph gets the drop cap, and every rule (a Markdown
 * "---" or "***", the usual scene break) becomes a centred ornament.
 * @param html rendered chapter body, headings already demoted
 */
export function dressBody(html: string): string {
  return html.replace(/<hr\s*\/?>/g, '<div class="break" role="separator">— • —</div>').replace(/<p>/, '<p class="first">');
}

/**
 * A chapter's heading: a title that starts with its own number ("Chapter 3 · The First Storm", also with ":" or a
 * dash) is set as a small label over the title; any other title stands alone.
 * @param title the chapter's title
 */
export function chapterHeading(title: string): string {
  const m = title.match(/^(chapter\s+[\p{L}\p{N}]+)\s*[·:—–-]\s*(\S.*)$/iu);
  return m ? `<h2><span class="ch-no">${escapeHtml(m[1]!)}</span> ${escapeHtml(m[2]!)}</h2>` : `<h2>${escapeHtml(title)}</h2>`;
}

/**
 * Navigation bar shown only in the in-app preview (?inline=1), never in the downloaded file: back to the story and a
 * download link. Plain links, styled inline, so the preview still needs no JavaScript.
 * @param storyId the story the preview belongs to
 */
function previewBar(storyId: number): string {
  const link = 'color:inherit;text-decoration:none;font-weight:600';
  return `<style>@media print { nav[data-preview-bar] { display: none !important; } }</style><nav data-preview-bar style="position:sticky;top:0;z-index:1;display:flex;gap:1.5rem;justify-content:center;padding:.6rem 1rem;font:14px system-ui,sans-serif;background:rgba(127,127,127,.12);backdrop-filter:blur(6px);border-bottom:1px solid rgba(127,127,127,.25)"><a style="${link}" href="/stories/${storyId}">← Back to story</a><a style="${link}" href="/stories/${storyId}/export.html">Download HTML</a></nav>`;
}

/**
 * Renders a story as one self-contained HTML document with no script: a centred title block, a contents list from two
 * chapters on, each chapter with its heading, a drop cap and ornaments for scene breaks, light or dark with the
 * reader's system, and plain black on white with a page per chapter in print.
 * Notes, idea pad, brainstorms and guides are never included.
 * @param story the story (title, kicker, byline, lede)
 * @param chapters non-deleted chapters in story order
 * @returns the full HTML document
 */
export function renderStoryHtml(story: StoryRow, chapters: ChapterRow[], opts: { previewOf?: number } = {}): string {
  const head = [
    story.kicker.trim() ? `<div class="kicker">${escapeHtml(story.kicker)}</div>` : '',
    `<h1>${escapeHtml(story.title)}</h1>`,
    story.byline.trim() ? `<div class="byline">${escapeHtml(story.byline)}</div>` : '',
    story.lede.trim() ? `<p class="lede">${escapeHtml(story.lede)}</p>` : '',
  ].join('');
  // a contents list is worth showing from two chapters on
  const toc =
    chapters.length < 2
      ? ''
      : `<nav class="toc" aria-label="Contents"><div class="toc-label">Contents</div><ol>${chapters.map((c) => `<li><a href="#ch-${c.position}">${escapeHtml(c.title)}</a></li>`).join('')}</ol></nav>`;
  const body = chapters
    .map((c) => `<section id="ch-${c.position}">${chapterHeading(c.title)}${dressBody(demoteHeadings(renderMarkdown(stripLeadingHeading(c.body))))}</section>`)
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(story.title)}</title><style>${STYLE}</style></head>
<body>${opts.previewOf !== undefined ? previewBar(opts.previewOf) : ''}<div class="wrap"><header>${head}</header>${toc}<main>
${body}
</main>${chapters.length > 0 ? CLOSE : ''}</div></body></html>
`;
}

/**
 * File-name slug for a story title: lowercase, non-alphanumerics become '-', trimmed.
 * @param title story title
 * @returns slug, or 'story' when nothing is left
 */
export function slugOf(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'story';
}

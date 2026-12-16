import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { Config } from '../config';
import { renderMarkdown } from '../markdown';

/** A post's slug: its file name without `.md`. Lower-case letters and digits in words joined by single hyphens. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A picture's file name in `images/`: no slash, no leading dot, a PNG, JPEG or WebP ending. */
export const IMAGE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*\.(png|jpe?g|webp)$/;
/** A post's icon name: lower-case words joined by hyphens (the page knows a fixed set and falls back to a feather). */
export const ICON_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Words read per minute, for the reading time. */
const WORDS_PER_MINUTE = 220;
/** The content type of each picture ending. */
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** One published post, ready to show. */
export type Post = {
  slug: string;
  title: string;
  /** The meta description and the list's teaser. */
  description: string;
  /** `YYYY-MM-DD`: the day it is published (hidden before it). */
  date: string;
  /** `YYYY-MM-DD` when it was last changed, or null. */
  updated: string | null;
  /** The social picture's file name in images/, or null. */
  image: string | null;
  /** The name of the small icon beside its title, or null (the page then shows its default). */
  icon: string | null;
  /** The body as HTML (the operator's trusted Markdown, rendered by renderMarkdown). */
  html: string;
  /** Reading time in whole minutes, at least 1. */
  minutes: number;
};

/** What a blog folder offers; every call reads the folder again (cheaply: unchanged files are not re-read). */
export type Blog = {
  /** The visible posts (dated today or earlier, UTC), newest first. */
  posts(): Post[];
  /** A visible post by slug, or null. */
  post(slug: string): Post | null;
  /** Up to three other visible posts, newest first. */
  others(slug: string): Post[];
  /** A picture in images/ by file name: its real path and content type, or null when the name or the file is not allowed. */
  image(name: string): { path: string; type: string } | null;
};

/**
 * Splits a post's text into its front matter (simple `key: value` lines between two `---` lines) and its body.
 * A value in matching single or double quotes loses them; blank lines and lines starting with # are skipped.
 * @param text the whole file
 * @returns the keys and the body, or what is wrong
 */
export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } | { error: string } {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return { error: 'it does not start with a --- line' };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { error: 'the front matter has no closing --- line' };
  const meta: Record<string, string> = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i]!.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!m) return { error: `front matter line ${i} is not "key: value"` };
    let value = m[2]!.trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    meta[m[1]!] = value;
  }
  return { meta, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '') };
}

/**
 * Whether a string is a real calendar date written `YYYY-MM-DD`.
 * @param s the string
 */
function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * The reading time of a text: its words / 220, rounded, at least one minute. HTML tags are not counted.
 * @param text plain text or HTML
 */
export function readingMinutes(text: string): number {
  const words = text.replace(/<[^>]*>/g, ' ').split(/\s+/).filter((w) => w !== '').length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/**
 * Where a post's picture is loaded from: `images/<name>` (with an allowed name) becomes `/blog/images/<name>`; any
 * other path under images/ is dropped (its alt text shows); other safe addresses are kept.
 * @param href the address written in the Markdown
 */
function postImage(href: string): string | null {
  if (!href.startsWith('images/')) return href;
  const name = href.slice('images/'.length);
  return IMAGE_NAME_PATTERN.test(name) ? `/blog/images/${name}` : null;
}

/**
 * Reads one post: checks its front matter and renders its body (HTML comments in it are left out).
 * @param slug the file name without .md
 * @param text the file's text
 * @returns the post, or what is wrong with it
 */
export function parsePost(slug: string, text: string): Post | { error: string } {
  const fm = parseFrontMatter(text);
  if ('error' in fm) return fm;
  const { meta, body } = fm;
  for (const key of ['title', 'description', 'date'] as const) {
    if (!meta[key]) return { error: `${key} is missing` };
  }
  for (const key of ['date', 'updated'] as const) {
    const v = meta[key];
    if (v !== undefined && v !== '' && !isDate(v)) return { error: `${key} is not a YYYY-MM-DD date (got "${v}")` };
  }
  const image = meta.image || null;
  if (image !== null && !IMAGE_NAME_PATTERN.test(image)) return { error: `image is not a picture file name in images/ (got "${image}")` };
  const icon = meta.icon || null;
  if (icon !== null && !ICON_NAME_PATTERN.test(icon)) return { error: `icon is not an icon name (got "${icon}")` };
  // an author's note in an HTML comment is never shown
  const html = renderMarkdown(body.replace(/<!--[\s\S]*?-->/g, ''), { image: postImage });
  return { slug, title: meta.title!, description: meta.description!, date: meta.date!, updated: meta.updated || null, image, icon, html, minutes: readingMinutes(html) };
}

/**
 * Today's date in UTC, `YYYY-MM-DD`.
 * @param now the moment
 */
export function todayUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Opens a blog folder: `<dir>/<slug>.md` posts and `<dir>/images/` pictures. Nothing is read until asked; each call
 * lists the folder and re-reads only the files whose modification time or size changed, so a copied file shows without
 * a restart. A file with missing or bad front matter is skipped and warned about once per change; a folder that cannot
 * be read gives no posts (warned once until it can be read again). A post dated after today (UTC) is hidden.
 * @param dir the folder
 * @param opts the clock (tests set it) and where warnings go (console.warn)
 */
export function openBlog(dir: string, opts: { now?: () => Date; warn?: (message: string) => void } = {}): Blog {
  const now = opts.now ?? (() => new Date());
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  /** Per file name: the modification time and size it was read at, and what it gave. */
  const cache = new Map<string, { key: string; result: Post | { error: string } }>();
  let folderWarned = false;

  /** Every valid post, read or taken from the cache, in no order. */
  function all(): Post[] {
    let names: string[];
    try {
      names = readdirSync(dir);
      folderWarned = false;
    } catch (e) {
      if (!folderWarned) warn(`The blog folder ${dir} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
      folderWarned = true;
      return [];
    }
    const seen = new Set<string>();
    const posts: Post[] = [];
    for (const name of names) {
      if (!name.endsWith('.md')) continue;
      const slug = name.slice(0, -3);
      if (!SLUG_PATTERN.test(slug)) continue;
      const path = join(dir, name);
      let result: Post | { error: string };
      try {
        const st = statSync(path);
        if (!st.isFile()) continue;
        const key = `${st.mtimeMs}:${st.size}`;
        const hit = cache.get(name);
        if (hit && hit.key === key) result = hit.result;
        else {
          result = parsePost(slug, readFileSync(path, 'utf8'));
          cache.set(name, { key, result });
          if ('error' in result) warn(`Blog post ${path} skipped: ${result.error}`);
        }
      } catch {
        continue; // removed between the listing and the read
      }
      seen.add(name);
      if (!('error' in result)) posts.push(result);
    }
    for (const name of cache.keys()) if (!seen.has(name)) cache.delete(name);
    return posts;
  }

  /** The visible posts, newest first (ties by slug). */
  function visible(): Post[] {
    const today = todayUtc(now());
    return all()
      .filter((p) => p.date <= today)
      .sort((a, b) => (a.date === b.date ? a.slug.localeCompare(b.slug) : a.date < b.date ? 1 : -1));
  }

  return {
    posts: visible,
    post: (slug) => (SLUG_PATTERN.test(slug) ? (visible().find((p) => p.slug === slug) ?? null) : null),
    others: (slug) => visible().filter((p) => p.slug !== slug).slice(0, 3),
    image(name) {
      if (!IMAGE_NAME_PATTERN.test(name)) return null;
      try {
        const base = realpathSync(join(dir, 'images'));
        const path = realpathSync(join(base, name));
        if (!path.startsWith(base + sep) || !statSync(path).isFile()) return null;
        return { path, type: IMAGE_TYPES[name.slice(name.lastIndexOf('.') + 1)]! };
      } catch {
        return null;
      }
    },
  };
}

/** The open blog per folder, so its cache lives as long as the process. */
const blogs = new Map<string, Blog>();

/**
 * The site's blog, or null when the config names no blog folder (or is not hosted).
 * @param config the config
 */
export function blogOf(config: Config): Blog | null {
  const dir = config.hosted?.blogDir;
  if (!dir) return null;
  let blog = blogs.get(dir);
  if (!blog) blogs.set(dir, (blog = openBlog(dir)));
  return blog;
}

/**
 * Whether the site has a blog with at least one visible post: the public pages link to the blog only then, so a
 * blog folder that is still empty (or holds only posts dated ahead) shows no link to an empty list.
 * @param config the config
 */
export function blogHasPosts(config: Config): boolean {
  return (blogOf(config)?.posts().length ?? 0) > 0;
}

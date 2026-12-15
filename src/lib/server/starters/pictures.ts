/** The starters' portraits, bundled with the server so they work the same in dev and in a build. */

// Vite inlines each file as a data URL at build time; nothing is read from disk at run time.
const urls = import.meta.glob('./pictures/*.webp', { eager: true, query: '?inline', import: 'default' }) as Record<string, string>;

/**
 * A starter's portrait.
 * @param slug the starter's slug
 * @returns the WebP bytes, or null when there is no picture for that slug
 */
export function starterPicture(slug: string): { mime: 'image/webp'; bytes: Uint8Array } | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const url = urls[`./pictures/${slug}.webp`];
  if (!url) return null;
  return { mime: 'image/webp', bytes: Uint8Array.from(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')) };
}

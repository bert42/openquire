/** When two names (a character's name, a story's title) count as the same. Pure, no dependencies. */

/**
 * The key two names are compared by: trimmed, inner runs of whitespace collapsed to one space, lower case. Two names
 * with one key are the same name.
 * @param s a name or title as typed
 */
export function nameKey(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

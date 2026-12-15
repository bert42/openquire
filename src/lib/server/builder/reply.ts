/** Reading the builder's sheet reply: lenient, never throws. */

import { rawObject } from '../review/reply';

/** A character sheet as the builder proposes it. */
export type Sheet = { name: string; tags: string[]; personality: string; looks: string; voice: string };

/** The keys a reply must hold at least one of to be a sheet at all. */
const SHEET_KEYS = ['name', 'tags', 'personality', 'looks', 'voice'] as const;

/** Tags beyond this many are dropped, as are tags longer than MAX_TAG_LENGTH characters. */
const MAX_TAGS = 12;
const MAX_TAG_LENGTH = 30;

/** A string field trimmed, or '' when it is not a string. */
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The tags of a reply: an array of strings or one comma-separated string. Each is trimmed; blanks, non-strings and tags
 * longer than 30 characters are dropped; duplicates are dropped ignoring case (the first spelling stays); at most 12 are
 * kept, extras dropped rather than refused. Anything else gives no tags.
 * @param value the raw `tags` value
 */
function normaliseTags(value: unknown): string[] {
  const raw: string[] = Array.isArray(value)
    ? value.filter((t): t is string => typeof t === 'string')
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    const tag = item.trim();
    if (!tag || tag.length > MAX_TAG_LENGTH) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length === MAX_TAGS) break;
  }
  return tags;
}

/**
 * Reads a character sheet out of a builder reply. The JSON may sit in a code fence or among prose. A reply is readable
 * only when a real object with at least one of the five keys is found: a bare array, no object, or an empty object is not
 * a sheet. Missing fields and non-string text fields come back ''. Tags are normalised as normaliseTags says.
 * @param reply the model's whole reply
 * @returns readable false (and an empty sheet) only when no sheet object could be read
 */
export function parseSheet(reply: string): { readable: boolean; sheet: Sheet } {
  const sheet: Sheet = { name: '', tags: [], personality: '', looks: '', voice: '' };
  const obj = rawObject(reply);
  if (!obj || !SHEET_KEYS.some((k) => k in obj)) return { readable: false, sheet };
  sheet.name = str(obj.name);
  sheet.tags = normaliseTags(obj.tags);
  sheet.personality = str(obj.personality);
  sheet.looks = str(obj.looks);
  sheet.voice = str(obj.voice);
  return { readable: true, sheet };
}

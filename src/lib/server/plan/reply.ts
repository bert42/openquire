import { rawObject } from '../review/reply';

/** One chapter inside a direction: a short title and its concrete beats. */
export type PlannedChapter = { title: string; beats: string[] };

/** One direction: a title, a pitch and the chapters it would write next. */
export type Direction = { title: string; pitch: string; chapters: PlannedChapter[] };

/** The limits a reply is cut to, so a runaway answer cannot fill the outline. */
export const DIRECTION_LIMITS = { directions: 4, chapters: 8, beats: 8, title: 120, pitch: 600, beat: 300 } as const;

/** A string cut to a limit (measured in characters). */
const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/** A string field trimmed, or '' when it is not a string. */
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** One direction cleaned up, or null when it has no chapter with a title or a beat. */
function cleanDirection(raw: unknown): Direction | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const chapters: PlannedChapter[] = [];
  if (Array.isArray(r.chapters)) {
    for (const rawChapter of r.chapters) {
      if (chapters.length === DIRECTION_LIMITS.chapters) break;
      if (!rawChapter || typeof rawChapter !== 'object') continue;
      const c = rawChapter as Record<string, unknown>;
      const title = cut(text(c.title), DIRECTION_LIMITS.title);
      const beats: string[] = [];
      if (Array.isArray(c.beats)) {
        for (const beat of c.beats) {
          if (beats.length === DIRECTION_LIMITS.beats) break;
          const b = cut(text(beat), DIRECTION_LIMITS.beat);
          if (b !== '') beats.push(b);
        }
      }
      if (title === '' && beats.length === 0) continue;
      chapters.push({ title, beats });
    }
  }
  if (chapters.length === 0) return null;
  return { title: cut(text(r.title), DIRECTION_LIMITS.title), pitch: cut(text(r.pitch), DIRECTION_LIMITS.pitch), chapters };
}

/**
 * The reply's JSON with its brackets put right, for a model that loses count of them in a deeply nested answer: text
 * from the first `{`, where a closer that does not match what is open first closes what is open down to its partner
 * (a closer with no partner is dropped), and whatever is still open at the end is closed (an unfinished string too).
 * Strings are left alone. Null when the reply has no `{`.
 * @param reply the model's whole reply
 */
export function balanced(reply: string): string | null {
  const start = reply.indexOf('{');
  if (start < 0) return null;
  let out = '';
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = start; i < reply.length; i++) {
    const ch = reply[i]!;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      open.push(ch === '{' ? '}' : ']');
      out += ch;
    } else if (ch === '}' || ch === ']') {
      const at = open.lastIndexOf(ch);
      if (at < 0) continue;
      while (open.length - 1 > at) out += open.pop();
      open.pop();
      out += ch;
      if (open.length === 0) return out;
    } else {
      out += ch;
    }
  }
  if (inString) out += '"';
  out = out.replace(/[,:\s]+$/, '');
  while (open.length > 0) out += open.pop();
  return out;
}

/**
 * The object a plan reply holds: as every other reply is read (whole, fenced, or among prose), and when that fails,
 * from the reply with its brackets put right.
 * @param reply the model's whole reply
 */
function objectOf(reply: string): Record<string, unknown> | null {
  const plain = rawObject(reply);
  if (plain) return plain;
  const fixed = balanced(reply);
  return fixed === null ? null : rawObject(fixed);
}

/**
 * Reads the directions out of a plan reply, leniently: the JSON may sit in a fence or among prose, and extra fields are
 * ignored, and brackets the model miscounted are put right (`balanced`). Limits: at most 4 directions, 8 chapters each, 8 beats each, a title of 120 characters, a pitch of 600 and a
 * beat of 300; a chapter with neither a title nor a beat is dropped, and so is a direction with no such chapter.
 * @param reply the model's whole reply
 * @returns readable false (and no directions) when no direction could be read
 */
export function parseDirections(reply: string): { readable: boolean; directions: Direction[] } {
  const obj = objectOf(reply);
  const list = obj && Array.isArray(obj.directions) ? (obj.directions as unknown[]) : null;
  if (list === null) return { readable: false, directions: [] };
  const directions: Direction[] = [];
  for (const raw of list) {
    if (directions.length === DIRECTION_LIMITS.directions) break;
    const direction = cleanDirection(raw);
    if (direction) directions.push(direction);
  }
  return directions.length > 0 ? { readable: true, directions } : { readable: false, directions: [] };
}

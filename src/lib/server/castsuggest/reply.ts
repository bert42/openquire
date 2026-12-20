import { rawList, rawObject } from '../review/reply';
import type { CastChange, CastField } from './apply';

/** One suggestion as read from a reply: who, which text, the change, the editor's reason and the chapter it came from. */
export type ParsedCastSuggestion = CastChange & { character: string; field: CastField; reason: string; chapter: number | null };

const OPS: readonly string[] = ['add', 'replace', 'remove'];

/** What a reply may call each field, lower case. "in this story" is the label the cast block gives the story's layer. */
const FIELDS: Record<string, CastField> = { personality: 'personality', looks: 'looks', voice: 'voice', story: 'story', 'in this story': 'story' };

/** Suggestions beyond this many are dropped. */
const MAX_SUGGESTIONS = 60;

/** A passage with its outer newlines gone, or '' when it is not a string. */
const passage = (v: unknown): string => (typeof v === 'string' ? v.replace(/^\n+|\n+$/g, '') : '');

/** A string trimmed, or '' when it is not a string. */
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * A name as a key for matching a reply's character to a cast member: outer space gone, inner runs of space collapsed,
 * case folded.
 * @param name a name as the editor wrote it or as the cast has it
 */
export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The chapter number a suggestion names: a positive whole number (a numeric string counts), else null. */
function chapterOf(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && Math.trunc(n) >= 1 ? Math.trunc(n) : null;
}

/**
 * Reads the suggestions out of a cast reply. The JSON may sit in a code fence or among prose; a bare array is accepted
 * too. A suggestion is dropped when its field is not personality, looks, voice or story ("in this story" counts as
 * story, any case); when its op is not add, replace or remove; when its character is blank; when an add or replace has
 * a blank new text; when a replace or remove has a blank old passage; or when a replace's old and new are equal after
 * trimming. The character is kept as written (match it with `nameKey`). At most 60 are kept.
 * @param reply the model's whole reply
 * @returns the suggestions in reply order, or null when no suggestions list could be read
 */
export function parseCastSuggestions(reply: string): ParsedCastSuggestion[] | null {
  const list = rawList(reply, 'suggestions');
  if (list === null) return null;
  const out: ParsedCastSuggestion[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const field = FIELDS[trimmed(r.field).toLowerCase().replace(/\s+/g, ' ')];
    const op = trimmed(r.op).toLowerCase();
    const character = trimmed(r.character);
    if (!field || !OPS.includes(op) || character === '') continue;
    const old = passage(r.old);
    const next = passage(r.new);
    if ((op === 'add' || op === 'replace') && next.trim() === '') continue;
    if ((op === 'replace' || op === 'remove') && old.trim() === '') continue;
    if (op === 'replace' && old.trim() === next.trim()) continue;
    out.push({ character, field, op: op as CastChange['op'], old, new: next, reason: trimmed(r.reason), chapter: chapterOf(r.chapter) });
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

/** One person a reply proposes for the cast: a name, a drafted sheet (any text may be blank) and where they stand in this story. */
export type ParsedCastPerson = { name: string; personality: string; looks: string; voice: string; story: string; reason: string; chapter: number | null };

/** People beyond this many are dropped. */
const MAX_PEOPLE = 12;

/**
 * Reads the people a cast reply proposes for the cast (its `people` list). A reply without the list proposes nobody. A
 * person without a name is dropped, as is a second one with the same name (`nameKey`); texts are trimmed and a text that
 * is not a string is blank. At most 12 are kept.
 * @param reply the model's whole reply
 * @returns the people in reply order, or null when the reply holds no object with a people list
 */
export function parseCastPeople(reply: string): ParsedCastPerson[] | null {
  const obj = rawObject(reply);
  if (!obj || !Array.isArray(obj.people)) return null;
  const out: ParsedCastPerson[] = [];
  const seen = new Set<string>();
  for (const raw of obj.people) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const name = trimmed(r.name).replace(/\s+/g, ' ');
    if (name === '' || seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    out.push({ name, personality: trimmed(r.personality), looks: trimmed(r.looks), voice: trimmed(r.voice), story: trimmed(r.story), reason: trimmed(r.reason), chapter: chapterOf(r.chapter) });
    if (out.length === MAX_PEOPLE) break;
  }
  return out;
}

import { rawList } from '../review/reply';
import type { Change, Op } from './apply';

/** One suggestion as read from a reply: the change and the editor's reason. */
export type ParsedSuggestion = Change & { reason: string };

const OPS: readonly Op[] = ['add', 'replace', 'remove'];

/** Suggestions beyond this many are dropped. */
const MAX_SUGGESTIONS = 60;

/** A string field with its outer newlines gone, or '' when it is not a string. */
const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/^\n+|\n+$/g, '') : '');

/**
 * Reads the suggestions out of a notes reply. The JSON may sit in a code fence or among prose; a bare array is accepted
 * too. A suggestion is dropped when its op is not add, replace or remove; when an add or replace has a blank new line;
 * when a replace or remove has a blank old line; or when a replace's old and new lines are equal after trimming. At most
 * 60 are kept.
 * @param reply the model's whole reply
 * @returns readable false (and no suggestions) only when no suggestions list could be read
 */
export function parseSuggestions(reply: string): { readable: boolean; suggestions: ParsedSuggestion[] } {
  const list = rawList(reply, 'suggestions');
  if (list === null) return { readable: false, suggestions: [] };
  const suggestions: ParsedSuggestion[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const op = r.op;
    if (!OPS.includes(op as Op)) continue;
    const section = str(r.section);
    const old = str(r.old);
    const next = str(r.new);
    const reason = str(r.reason);
    if ((op === 'add' || op === 'replace') && next.trim() === '') continue;
    if ((op === 'replace' || op === 'remove') && old.trim() === '') continue;
    if (op === 'replace' && old.trim() === next.trim()) continue;
    suggestions.push({ op: op as Op, section, old, next, reason });
    if (suggestions.length === MAX_SUGGESTIONS) break;
  }
  return { readable: true, suggestions };
}

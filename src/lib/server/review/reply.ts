/** Reading the editor's check reply: lenient, never throws. */

export type Category = 'physical_state' | 'count' | 'voice' | 'continuity' | 'other';

/** How sure the editor is of a finding: 'possible' is one it was in doubt about. */
export type Confidence = 'sure' | 'possible';

/** One finding as read from a reply, cleaned up (see parseFindings). */
export type ParsedFinding = { paragraph: number; quote: string; category: Category; confidence: Confidence; title: string; explanation: string; patch: string | null };

const CATEGORIES: readonly Category[] = ['physical_state', 'count', 'voice', 'continuity', 'other'];

/** Findings beyond this many are dropped. */
const MAX_FINDINGS = 50;

/** JSON.parse that answers undefined instead of throwing. */
function tryParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** The text from the first `open` to the last `close`, or null when there is no such pair. */
function between(text: string, open: string, close: string): string | null {
  const a = text.indexOf(open);
  const b = text.lastIndexOf(close);
  return a >= 0 && b > a ? text.slice(a, b + 1) : null;
}

/**
 * The JSON object a reply holds, tolerating a code fence or prose around it: the whole reply when it parses as an
 * object, else the text from the first `{` to the last `}`. A bare array is never taken as an object, even when its
 * items are objects. Null when no object reads.
 * @param reply the model's whole reply
 */
export function rawObject(reply: string): Record<string, unknown> | null {
  const exact = tryParse(reply.trim());
  if (Array.isArray(exact)) return null;
  if (exact && typeof exact === 'object') return exact as Record<string, unknown>;
  const obj = between(reply, '{', '}');
  if (obj === null) return null;
  const v = tryParse(obj);
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * The raw list under `key` of a reply: from an object with that array, else from a bare array; null when neither reads.
 * @param reply the model's whole reply
 * @param key the object key that holds the list ('findings', 'suggestions')
 */
export function rawList(reply: string, key: string): unknown[] | null {
  const obj = rawObject(reply);
  if (obj && Array.isArray(obj[key])) return obj[key] as unknown[];
  const arr = between(reply, '[', ']');
  if (arr !== null) {
    const v = tryParse(arr);
    if (Array.isArray(v)) return v;
  }
  return null;
}

/** A string field trimmed, or '' when it is not a string. */
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** One raw finding cleaned up, or null when it is to be dropped. */
function clean(raw: unknown, paragraphCount: number): ParsedFinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const title = str(r.title);
  const explanation = str(r.explanation);
  if ((title === '' && explanation === '') || typeof r.quote !== 'string') return null;
  const category = CATEGORIES.includes(r.category as Category) ? (r.category as Category) : 'other';
  const patch = typeof r.patch === 'string' && r.patch.trim() !== '' ? r.patch : null;
  const n = Math.trunc(Number(r.paragraph));
  const paragraph = Math.min(Math.max(Number.isFinite(n) ? n : 1, 1), Math.max(paragraphCount, 1));
  const confidence: Confidence = str(r.confidence).toLowerCase() === 'possible' ? 'possible' : 'sure';
  return { paragraph, quote: r.quote, category, confidence, title, explanation, patch };
}

/**
 * Reads the findings out of an editor reply. The JSON may sit in a code fence or among prose (taken from the first
 * `{` to the last `}`); a bare array of findings is accepted too. A finding is dropped when its title and explanation
 * are both blank or its quote is not a string; an unknown category becomes 'other'; a confidence other than 'possible' becomes 'sure'; a non-string or blank patch becomes
 * null; the paragraph is made a whole number within 1..paragraphCount. At most 50 findings are kept.
 * @param reply the model's whole reply
 * @param paragraphCount how many paragraphs the checked text has
 * @returns readable false (and no findings) only when no findings list could be read
 */
export function parseFindings(reply: string, paragraphCount: number): { readable: boolean; findings: ParsedFinding[] } {
  const list = rawList(reply, 'findings');
  if (list === null) return { readable: false, findings: [] };
  const findings: ParsedFinding[] = [];
  for (const raw of list) {
    const f = clean(raw, paragraphCount);
    if (f) findings.push(f);
    if (findings.length === MAX_FINDINGS) break;
  }
  return { readable: true, findings };
}

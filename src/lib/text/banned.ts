/**
 * A story's banned phrases: the list as typed, the instruction the writer gets, and the search for them in a text.
 * Pure, shared by the server (the request, the save's checks) and the browser (the draft's line and marks).
 */

/** The most phrases a story's list holds. */
export const BANNED_MAX = 100;
/** The longest phrase, in characters. */
export const BANNED_MAX_LENGTH = 80;

/** One place a banned phrase stands in a text: offsets (end exclusive) and the phrase as the list spells it. */
export type BannedHit = { start: number; end: number; phrase: string };

/**
 * The list as typed, one phrase per line: trimmed, inner spaces collapsed, blank lines and repeats (ignoring case) dropped.
 * @param text the Banned phrases box
 */
export function parseBanned(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const phrase = line.trim().replace(/\s+/g, ' ');
    const key = phrase.toLowerCase();
    if (phrase === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
  }
  return out;
}

/**
 * Why a list cannot be saved, as a sentence, or null when it can.
 * @param text the Banned phrases box
 */
export function bannedProblem(text: string): string | null {
  const phrases = parseBanned(text);
  if (phrases.length > BANNED_MAX) return `A story can have ${BANNED_MAX} banned phrases at most; this list has ${phrases.length}.`;
  const long = phrases.find((p) => p.length > BANNED_MAX_LENGTH);
  if (long) return `A banned phrase can be ${BANNED_MAX_LENGTH} characters at most. Shorten the one starting "${long.slice(0, 30)}…".`;
  return null;
}

/**
 * What the writer is told, or '' for an empty list.
 * @param phrases the parsed list
 */
export function bannedInstruction(phrases: string[]): string {
  if (phrases.length === 0) return '';
  return ['Never use any of these words or phrases in the text you write, in any capitalisation. Say it another way:', ...phrases.map((p) => '- ' + p)].join('\n');
}

const LETTER = /[\p{L}\p{N}]/u;

/** The pattern of one phrase: any run of spaces between its words, either kind of apostrophe, whole words only. */
function patternOf(phrase: string): RegExp {
  const body = phrase
    .split(' ')
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’‘]/g, "['’‘]"))
    .join('\\s+');
  const lead = LETTER.test(phrase[0]!) ? '(?<![\\p{L}\\p{N}])' : '';
  const tail = LETTER.test(phrase[phrase.length - 1]!) ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(lead + body + tail, 'giu');
}

/**
 * Every place a banned phrase stands in a text, in order. Upper and lower case count as the same, a phrase matches
 * whole words only ("ever" is not found in "never"), and where two phrases overlap the longer one is kept.
 * @param text the text to search
 * @param phrases the parsed list
 */
export function findBanned(text: string, phrases: string[]): BannedHit[] {
  const all: BannedHit[] = [];
  for (const phrase of phrases) {
    if (phrase === '') continue;
    for (const m of text.matchAll(patternOf(phrase))) all.push({ start: m.index, end: m.index + m[0].length, phrase });
  }
  all.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: BannedHit[] = [];
  for (const hit of all) if (out.length === 0 || hit.start >= out[out.length - 1]!.end) out.push(hit);
  return out;
}

/**
 * The line under a draft: how many were found and which, or null when none were.
 * @param hits what findBanned gave
 * @example "3 banned phrases found: “barely above a whisper” (2), “tapestry”."
 */
export function bannedLine(hits: BannedHit[]): string | null {
  if (hits.length === 0) return null;
  const counts = new Map<string, number>();
  for (const hit of hits) counts.set(hit.phrase, (counts.get(hit.phrase) ?? 0) + 1);
  const named = [...counts].map(([phrase, n]) => (n > 1 ? `“${phrase}” (${n})` : `“${phrase}”`));
  return `${hits.length === 1 ? '1 banned phrase found' : `${hits.length} banned phrases found`}: ${named.join(', ')}.`;
}

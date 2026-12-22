/** The moods a chapter can have in the story map. */
export const MOODS = ['calm', 'warm', 'uneasy', 'tense', 'dark', 'bright'] as const;

/** One mood of the story map. */
export type Mood = (typeof MOODS)[number];

/** What the editor notes about one chapter for the story map. */
export type ChapterFacts = {
  tension: number;
  mood: Mood;
  place: string;
  event: string;
  people: string[];
};

/** One named stretch of chapters: chapter numbers when parsed, ids when stored. */
export type Theme = { name: string; from: number; to: number };

/** One stored theme, pointing at chapters by id so reordering does not shift it. */
export type StoredTheme = { name: string; fromId: number; toId: number };

const PLACE_MAX = 40;
const EVENT_MAX = 200;
const PERSON_MAX = 40;
const PEOPLE_MAX = 8;
const THEME_NAME_MAX = 40;
const THEMES_MAX = 12;

/**
 * The first balanced bracketed text in a reply, ignoring brackets inside JSON strings. A code fence or prose around it
 * is tolerated.
 * @param reply the model's reply
 * @param open the opening bracket
 * @param close the closing bracket
 */
function balanced(reply: string, open: string, close: string): string | null {
  const start = reply.indexOf(open);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < reply.length; i++) {
    const ch = reply[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return reply.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Parses a JSON text without throwing.
 * @param text the JSON text
 */
function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The first balanced `{...}` in the reply (a code fence or prose around it tolerated), parsed.
 * @param reply the model's reply
 * @returns the parsed value, or null when there is no object or it does not parse
 */
export function jsonIn(reply: string): unknown | null {
  const value = parseJson(balanced(reply, '{', '}'));
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * A number or numeric string as a finite number, else null.
 * @param value the candidate
 */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/**
 * A whole number, else null.
 * @param value the candidate
 */
function wholeOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * A text field trimmed and cut to a length; anything that is not a string becomes blank.
 * @param value the candidate
 * @param max the most characters kept
 * @param collapse whether runs of whitespace become one space
 */
function textOf(value: unknown, max: number, collapse = false): string {
  if (typeof value !== 'string') return '';
  const text = collapse ? value.trim().replace(/\s+/g, ' ') : value.trim();
  return text.slice(0, max);
}

/**
 * Reads one chapter's facts from the editor's reply. Fenced JSON and prose around it are tolerated; a number or numeric
 * string is accepted for the tension and rounded into 1..10; an unknown mood becomes uneasy; text is trimmed and cut,
 * and people are de-duplicated ignoring case.
 * @param reply the model's reply
 * @returns the facts, or null when there is no JSON object or no usable tension
 */
export function parseFacts(reply: string): ChapterFacts | null {
  const raw = jsonIn(reply);
  if (raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const tension = numberOf(obj.tension);
  if (tension === null) return null;
  const mood = typeof obj.mood === 'string' ? obj.mood.trim().toLowerCase() : '';
  const people: string[] = [];
  if (Array.isArray(obj.people)) {
    const seen = new Set<string>();
    for (const item of obj.people) {
      if (typeof item !== 'string') continue;
      const name = item.trim().slice(0, PERSON_MAX);
      if (name === '') continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      people.push(name);
      if (people.length === PEOPLE_MAX) break;
    }
  }
  return {
    tension: Math.min(10, Math.max(1, Math.round(tension))),
    mood: (MOODS as readonly string[]).includes(mood) ? (mood as Mood) : 'uneasy',
    place: textOf(obj.place, PLACE_MAX),
    event: textOf(obj.event, EVENT_MAX, true),
    people,
  };
}

/**
 * Reads a story's themes from the editor's reply: `{"themes":[...]}` or a bare array. Keeps entries with a non-blank
 * name and whole chapter numbers inside the story with at least two chapters, sorted by their first chapter; an entry
 * overlapping one already kept is dropped, and at most twelve are kept.
 * @param reply the model's reply
 * @param chapterCount how many chapters the story has
 * @returns the themes in story order, or an empty list when the reply is unreadable
 */
export function parseThemes(reply: string, chapterCount: number): Theme[] {
  const obj = jsonIn(reply);
  let list: unknown = obj !== null ? (obj as Record<string, unknown>).themes : undefined;
  if (!Array.isArray(list)) list = parseJson(balanced(reply, '[', ']'));
  if (!Array.isArray(list)) return [];
  const candidates: Theme[] = [];
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const name = textOf(entry.name, THEME_NAME_MAX);
    if (name === '') continue;
    const from = wholeOf(entry.from);
    const to = wholeOf(entry.to);
    if (from === null || to === null) continue;
    if (from < 1 || from >= to || to > chapterCount) continue;
    candidates.push({ name, from, to });
  }
  candidates.sort((a, b) => a.from - b.from);
  const kept: Theme[] = [];
  for (const theme of candidates) {
    if (kept.length === THEMES_MAX) break;
    const last = kept.at(-1);
    if (last && theme.from <= last.to) continue;
    kept.push(theme);
  }
  return kept;
}

/**
 * Reads the facts stored on a chapter; blank or broken text gives null.
 * @param json the stored JSON
 */
export function storedFacts(json: string): ChapterFacts | null {
  if (json.trim() === '') return null;
  return parseFacts(json);
}

/**
 * Reads the themes stored on a story; blank, broken or non-list text gives an empty list, and entries without a name or
 * whole chapter ids are dropped.
 * @param json the stored JSON
 */
export function storedThemes(json: string): StoredTheme[] {
  if (json.trim() === '') return [];
  const parsed = parseJson(json.trim());
  if (!Array.isArray(parsed)) return [];
  const themes: StoredTheme[] = [];
  for (const raw of parsed) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const name = textOf(entry.name, THEME_NAME_MAX);
    const fromId = wholeOf(entry.fromId);
    const toId = wholeOf(entry.toId);
    if (name === '' || fromId === null || toId === null) continue;
    themes.push({ name, fromId, toId });
  }
  return themes;
}

/**
 * Where a story stands with its map, as the Map page's standing line says it.
 * @param s how many chapters there are, how many have facts, how many are new or changed, and whether the themes are stale
 */
export function mapStandingLine(s: { total: number; read: number; pending: number; themesStale: boolean }): string {
  if (s.total === 0) return 'No chapters yet.';
  if (s.read === 0) return 'The map has not been drawn yet.';
  if (s.pending > 0) return s.pending === 1 ? '1 chapter is new or changed.' : `${s.pending} chapters are new or changed.`;
  if (s.themesStale) return 'The themes are older than the chapters.';
  return 'The map is up to date.';
}

/**
 * A chapter's title as the map labels it: a leading "Chapter N" (with its separator) is dropped, since the map shows
 * the number itself; a title that is nothing else, or blank, becomes "Chapter N".
 * @param title the chapter title as stored
 * @param number the chapter's number in the story
 * @returns the label
 */
export function mapTitle(title: string, number: number): string {
  const rest = title.trim().replace(/^chapter\s+\d+\s*[·:.,\-–—]*\s*/i, '').trim();
  return rest === '' ? `Chapter ${number}` : rest;
}

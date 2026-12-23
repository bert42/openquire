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
export function mapStandingLine(s: { total: number; read: number; pending: number; themesStale: boolean; circleStale?: boolean }): string {
  if (s.total === 0) return 'No chapters yet.';
  if (s.read === 0) return 'The map has not been drawn yet.';
  if (s.pending > 0) return s.pending === 1 ? '1 chapter is new or changed.' : `${s.pending} chapters are new or changed.`;
  if (s.themesStale) return 'The themes are older than the chapters.';
  if (s.circleStale) return 'The circle is older than the chapters.';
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

/** What a side character is to the central character: on their side, against them, both, or neither. */
export const SIDES = ['with', 'against', 'both', 'neither'] as const;
export type Side = (typeof SIDES)[number];

/** One person of the Circle as the editor judged them: how much they matter (1 to 5), which side, and a few words. */
export type Bond = { name: string; bond: number; side: Side; words: string };

/** The Circle as stored on a story: who is at the centre and the judged people. */
export type StoredCircle = { center: string; people: Bond[] };

const BOND_WORDS_MAX = 60;
/** The most people the Circle holds. */
export const CIRCLE_MAX = 24;

/**
 * Reads the Circle's bonds from the editor's reply: `{"people":[...]}` or a bare array. Only the listed names are kept
 * (compared ignoring case, the listed spelling wins, the first entry per name); the bond is rounded into 1..5 (3 when
 * unusable), an unknown side becomes neither, the words are trimmed and cut to 60 characters.
 * @param reply the model's reply
 * @param names the names that were asked about
 * @returns the bonds in the order of `names`, or null when the reply holds no list at all
 */
export function parseBonds(reply: string, names: string[]): Bond[] | null {
  const obj = jsonIn(reply);
  let list: unknown = obj !== null ? (obj as Record<string, unknown>).people : undefined;
  if (!Array.isArray(list)) list = parseJson(balanced(reply, '[', ']'));
  if (!Array.isArray(list)) return null;
  const found = new Map<string, Omit<Bond, 'name'>>();
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const key = textOf(entry.name, PERSON_MAX).toLowerCase();
    if (key === '' || found.has(key)) continue;
    const n = numberOf(entry.bond);
    const side = typeof entry.side === 'string' ? entry.side.trim().toLowerCase() : '';
    found.set(key, {
      bond: n === null ? 3 : Math.min(5, Math.max(1, Math.round(n))),
      side: (SIDES as readonly string[]).includes(side) ? (side as Side) : 'neither',
      words: textOf(entry.words, BOND_WORDS_MAX, true),
    });
  }
  const bonds: Bond[] = [];
  for (const name of names) {
    const hit = found.get(name.trim().toLowerCase());
    if (hit) bonds.push({ name, ...hit });
  }
  return bonds;
}

/**
 * Reads the Circle stored on a story; blank or broken text gives null.
 * @param json the stored JSON
 */
export function storedCircle(json: string): StoredCircle | null {
  if (json.trim() === '') return null;
  const parsed = parseJson(json.trim());
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const center = textOf(obj.center, PERSON_MAX);
  if (center === '' || !Array.isArray(obj.people)) return null;
  const names = obj.people.map((p) => (p !== null && typeof p === 'object' ? textOf((p as Record<string, unknown>).name, PERSON_MAX) : '')).filter((name) => name !== '');
  return { center, people: parseBonds(JSON.stringify({ people: obj.people }), names) ?? [] };
}

/** Who the Circle is drawn around and who stands around them, from the people named in each chapter. */
export type CirclePeople = { center: string | null; people: { name: string; chapters: number[] }[] };

/**
 * Works out the Circle's people from the chapters' facts. The centre is the cast member named in the most chapters
 * (the earlier cast member on a tie); with no cast member in any chapter, the person named in the most chapters.
 * Everyone else is merged ignoring case (the first spelling wins); the 24 named in the most chapters are kept, in the
 * order they first appear. `chapters` are zero-based chapter places.
 * @param people the names in each chapter
 * @param castNames the story's cast, in cast order
 */
export function circlePeople(people: string[][], castNames: string[]): CirclePeople {
  const byKey = new Map<string, { name: string; chapters: number[] }>();
  people.forEach((names, i) => {
    for (const raw of names) {
      const name = raw.trim();
      if (name === '') continue;
      const key = name.toLowerCase();
      let row = byKey.get(key);
      if (!row) byKey.set(key, (row = { name, chapters: [] }));
      if (!row.chapters.includes(i)) row.chapters.push(i);
    }
  });
  if (byKey.size === 0) return { center: null, people: [] };
  let centerKey: string | null = null;
  let center: string | null = null;
  let best = 0;
  for (const raw of castNames) {
    const count = byKey.get(raw.trim().toLowerCase())?.chapters.length ?? 0;
    if (count > best) {
      best = count;
      centerKey = raw.trim().toLowerCase();
      center = raw.trim();
    }
  }
  if (centerKey === null) {
    for (const [key, row] of byKey) {
      if (row.chapters.length > best) {
        best = row.chapters.length;
        centerKey = key;
        center = row.name;
      }
    }
  }
  const others = [...byKey.entries()].filter(([key]) => key !== centerKey).map(([, row]) => row);
  const kept = [...others].sort((a, b) => b.chapters.length - a.chapters.length || a.chapters[0]! - b.chapters[0]!).slice(0, CIRCLE_MAX);
  kept.sort((a, b) => a.chapters[0]! - b.chapters[0]! || others.indexOf(a) - others.indexOf(b));
  return { center, people: kept };
}

/** Words that stand before a name as a title or rank. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'doctor', 'sir', 'lady', 'lord', 'captain', 'sergeant', 'lieutenant', 'colonel', 'general', 'officer', 'professor', 'father', 'mother', 'sister', 'brother', 'master', 'mistress', 'king', 'queen', 'prince', 'princess', 'magistrate', 'judge']);

/**
 * Gives one person one name across a story's chapters. A name that is a cast member's name in another case becomes the
 * cast's spelling. A shorter name becomes a longer one when it is that name's first or last words ("Ixil" for
 * "Ixil of the Ninth Tide", "Corvane" for "Magistrate Corvane") and exactly one such longer name is known: a cast
 * member's when one fits, else one found in the chapters. A name with a title before a surname ("Captain Brandt")
 * becomes the one known name that ends in that surname ("Ilse Brandt"). Anything ambiguous is left as it is. Repeats inside a chapter
 * that this creates are dropped.
 * @param people the names in each chapter
 * @param castNames the story's cast
 * @returns the same chapters with the merged names
 */
export function mergeNames(people: string[][], castNames: string[]): string[][] {
  const cast = castNames.map((name) => name.trim()).filter((name) => name !== '');
  const found: string[] = [];
  const seen = new Set<string>();
  for (const names of people) {
    for (const raw of names) {
      const name = raw.trim();
      if (name === '' || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      found.push(name);
    }
  }
  /** The longer names of a list that a name is the first or last words of. */
  const longer = (name: string, list: string[]): string[] => {
    const key = name.toLowerCase();
    const hits = new Map<string, string>();
    for (const other of list) {
      const o = other.toLowerCase();
      if (o !== key && (o.startsWith(key + ' ') || o.endsWith(' ' + key))) hits.set(o, other);
    }
    return [...hits.values()];
  };
  const resolved = new Map<string, string>();
  /** The name a found name stands for, following a chain of longer names at most a few steps. */
  const resolve = (name: string, depth = 0): string => {
    const key = name.toLowerCase();
    const known = resolved.get(key);
    if (known !== undefined) return known;
    let out = name;
    const exact = cast.find((c) => c.toLowerCase() === key);
    if (exact !== undefined) out = exact;
    else {
      const inCast = longer(name, cast);
      if (inCast.length === 1) out = inCast[0]!;
      else if (inCast.length === 0 && depth < 4) {
        const inFound = longer(name, found);
        if (inFound.length === 1) out = resolve(inFound[0]!, depth + 1);
        else if (inFound.length === 0) {
          // "Captain Brandt" for "Ilse Brandt": without its title the name is the last word of exactly one known name
          const words = name.split(/\s+/);
          if (words.length > 1 && TITLES.has(words[0]!.toLowerCase().replace(/\.$/, ''))) {
            const bare = words.slice(1).join(' ');
            const fits = longer(bare, cast).length === 1 ? longer(bare, cast) : longer(bare, cast).length === 0 ? longer(bare, found.filter((f) => f.toLowerCase() !== key)) : [];
            if (fits.length === 1) out = resolve(fits[0]!, depth + 1);
          }
        }
      }
    }
    resolved.set(key, out);
    return out;
  };
  return people.map((names) => {
    const kept: string[] = [];
    const keys = new Set<string>();
    for (const raw of names) {
      const name = raw.trim();
      if (name === '') continue;
      const merged = resolve(name);
      if (keys.has(merged.toLowerCase())) continue;
      keys.add(merged.toLowerCase());
      kept.push(merged);
    }
    return kept;
  });
}
